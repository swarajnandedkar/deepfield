// FITS plumbing for the Timeline's images: header cards, a plain-FITS writer, tile decompression (fpack RICE_1 / GZIP_1),
// cutting a box out of a FITS file held in memory, and cutting one out of a remote file with HTTP Range requests.
// Dependency-free (node:zlib only). Everything returns a plain single-HDU FITS that public/js/wcs.js parseFits() reads.
import { gunzipSync, inflateSync, constants } from 'node:zlib';

const D = Math.PI / 180, BLOCK = 2880;
const pad = (n) => Math.ceil(n / BLOCK) * BLOCK;

/** One header unit starting at byte o. Returns { h: {KEY: value}, raw: [80-char cards], end: offset after the header, done }. */
export function header(buf, o = 0) {
  const h = {}, raw = []; let done = false;
  for (; o + 80 <= buf.length && !done; o += 80) {
    const c = buf.toString('latin1', o, o + 80), k = c.slice(0, 8).trim();
    if (k === 'END') { done = true; break; }
    raw.push(c);
    if (c[8] === '=') { const v = c.slice(10).trim(); h[k] ??= v[0] === "'" ? v.slice(1).split("'")[0].trim() : v.split('/')[0].trim(); }
  }
  return { h, raw, end: pad(o + 80), done };
}
const dataBytes = (h) => (+h.NAXIS ? Array.from({ length: +h.NAXIS }, (_, i) => +h[`NAXIS${i + 1}`]).reduce((a, b) => a * b, 1) * Math.abs(+h.BITPIX) / 8 : 0) + (+h.PCOUNT || 0);
/** Every HDU of a FITS file in memory: [{ h, raw, data: offset, size }]. */
export function hdus(buf) {
  const out = [];
  for (let o = 0; o < buf.length;) { const x = header(buf, o); if (!x.done) break; const size = dataBytes(x.h); out.push({ h: x.h, raw: x.raw, data: x.end, size }); o = x.end + pad(size); }
  return out;
}

const STRUCT = /^(SIMPLE|XTENSION|BITPIX|NAXIS\d*|EXTEND|PCOUNT|GCOUNT|TFIELDS|TTYPE\d+|TFORM\d+|TDIM\d+|THEAP|BSCALE|BZERO|BLANK|CHECKSUM|DATASUM|Z[A-Z]+\d*|EXTNAME|EXTVER|INHERIT)$/;
const card = (k, v, note = '') => { const s = typeof v === 'string' ? `'${v.padEnd(8)}'` : typeof v === 'boolean' ? (v ? 'T' : 'F').padStart(20) : (Number.isInteger(v) ? String(v) : v.toExponential(15).toUpperCase()).padStart(20); return `${k.padEnd(8)}= ${s}${note ? ` / ${note}` : ''}`.padEnd(80).slice(0, 80); };
/**
 * A single-HDU FITS. pixels: Float32Array | Int16Array | Int32Array | Buffer of big-endian bytes (then give bitpix).
 * keep: cards from the original header(s); structural ones are dropped and CRPIX is shifted by the cut's origin.
 */
export function writeFits({ w, h, pixels, bitpix, keep = [], shift = [0, 0], extra = {} }) {
  let body;
  if (Buffer.isBuffer(pixels)) body = pixels;
  else {
    bitpix = pixels instanceof Float32Array ? -32 : pixels instanceof Int16Array ? 16 : 32;
    body = Buffer.allocUnsafe(pixels.length * Math.abs(bitpix) / 8);
    if (bitpix === -32) for (let i = 0; i < pixels.length; i++) body.writeFloatBE(pixels[i], i * 4);
    else if (bitpix === 16) for (let i = 0; i < pixels.length; i++) body.writeInt16BE(pixels[i], i * 2);
    else for (let i = 0; i < pixels.length; i++) body.writeInt32BE(pixels[i], i * 4);
  }
  const cards = [card('SIMPLE', true), card('BITPIX', bitpix), card('NAXIS', 2), card('NAXIS1', w), card('NAXIS2', h)], seen = new Set();
  for (const [k, v] of Object.entries(extra)) if (v !== undefined && v !== null) { cards.push(card(k, v)); seen.add(k); }
  for (const c of keep) {
    const k = c.slice(0, 8).trim();
    if (!k || c[8] !== '=' || STRUCT.test(k) || seen.has(k)) continue;
    seen.add(k);
    const m = k.match(/^CRPIX([12])$/);
    cards.push(m ? card(k, Number(c.slice(10).split('/')[0]) - shift[m[1] - 1]) : c);
  }
  cards.push('END'.padEnd(80));
  const head = Buffer.from(cards.join('').padEnd(pad(cards.length * 80), ' '), 'latin1');
  return Buffer.concat([head, body, Buffer.alloc(pad(body.length) - body.length)]);
}

/**
 * Take out the marks that cosmic rays leave on a detector. Light that came through the air and the telescope is blurred over fwhm pixels,
 * so next to a star's brightest pixel the light can only fall off so fast; a ray hits one or two pixels and its neighbours stay dark.
 * Changes pixels in place (the mark becomes local sky) and returns how many marks there were. Needs a blur of three pixels or more.
 */
export function uncosmic(pixels, w, h, fwhm) {
  if (!(fwhm >= 2.7)) return 0;
  const some = []; for (let i = 0; i < pixels.length; i += 97) if (pixels[i] === pixels[i]) some.push(pixels[i]);
  some.sort((a, b) => a - b); const sky = some[some.length >> 1], dev = some.map((v) => Math.abs(v - sky)).sort((a, b) => a - b), noise = 1.4826 * dev[dev.length >> 1]; if (!(noise > 0)) return 0;
  // At worst a star's centre lies half a pixel off, and the neighbour on the far side is one and a half pixels away. Half of that leaves room for noise.
  const least = 0.5 * Math.exp((-4 * Math.LN2 * (1.5 ** 2 - 0.5 ** 2)) / fwhm ** 2); let marks = 0;
  for (let y = 3; y < h - 3; y++) for (let x = 3; x < w - 3; x++) {
    const o = y * w + x, v = pixels[o] - sky; if (!(v > 10 * noise) || !(v >= pixels[o - 1] - sky && v >= pixels[o + 1] - sky && v >= pixels[o - w] - sky && v >= pixels[o + w] - sky)) continue;
    if (!(Math.min(pixels[o - 1], pixels[o + 1], pixels[o - w], pixels[o + w]) - sky < least * v)) continue;
    // The whole track goes: everything joined to this pixel that stands out from the sky, up to 60 pixels.
    marks++; const queue = [o]; let n = 0; while (queue.length && n < 60) { const q = queue.pop(); if (!(pixels[q] - sky > 3 * noise)) continue; pixels[q] = sky; n++; const X = q % w, Y = Math.floor(q / w); if (X < 1 || Y < 1 || X > w - 2 || Y > h - 2) continue; for (const j of [-w, 0, w]) for (const i of [-1, 0, 1]) if (i || j) queue.push(q + i + j); }
  }
  return marks;
}

/**
 * Bright stars burn out and leave a blank middle. Fill blanks that lie wholly inside the picture, starting from the brightest value on
 * their edge and rising a little towards the middle, so that a star is a star again with its peak in the right place.
 */
export function fillCores(pixels, w, h, most = 600) {
  const seen = new Uint8Array(pixels.length);
  for (let o = 0; o < pixels.length; o++) {
    if (seen[o] || pixels[o] === pixels[o]) continue;
    const hole = [o]; seen[o] = 1; let edge = -Infinity, open = false;
    for (let i = 0; i < hole.length; i++) { const x = hole[i] % w, y = Math.floor(hole[i] / w); for (const [X, Y] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) { if (X < 0 || Y < 0 || X >= w || Y >= h) { open = true; continue; } const q = Y * w + X; if (pixels[q] === pixels[q]) { if (pixels[q] > edge) edge = pixels[q]; } else if (!seen[q]) { seen[q] = 1; hole.push(q); } } }
    if (open || hole.length > most || !(edge > -Infinity)) continue;
    // Peel the blank from outside in: each layer is two percent brighter than the one around it.
    const left = new Set(hole); for (let layer = 1; left.size; layer++) { const rim = [...left].filter((q) => [q - 1, q + 1, q - w, q + w].some((n) => !left.has(n))); for (const q of rim) { left.delete(q); pixels[q] = edge + Math.abs(edge) * 0.02 * layer; } }
  }
  return pixels;
}

const DROP = /^(CD\d_\d|PC\d_\d|PC00\d00\d|CDELT\d|CROTA\d|BSOFTEN|BOFFSET|(A|B|AP|BP)_(\d_\d))$/;
/**
 * The same cut, with neighbouring pixels averaged so that neither side is longer than most. The browser lays images on a
 * 400-pixel grid, so more than that is only a slower download. h: the header, for the scaling and the geometry.
 */
export function shrink({ w, h: t, pixels, bitpix, keep, shift, extra, header: H }, most = 1000) {
  const k = Math.ceil(Math.max(w, t) / most); if (k < 2) return writeFits({ w, h: t, pixels, bitpix, keep, shift, extra });
  const scale = Buffer.isBuffer(pixels) || !(pixels instanceof Float32Array) ? Number(H.BSCALE ?? 1) : 1, zero = Buffer.isBuffer(pixels) || !(pixels instanceof Float32Array) ? Number(H.BZERO ?? 0) : 0, blank = Number(H.BLANK ?? H.ZBLANK ?? NaN), whole = !(pixels instanceof Float32Array) && bitpix > 0;
  const raw = Buffer.isBuffer(pixels) ? { 8: (i) => pixels[i], 16: (i) => pixels.readInt16BE(i * 2), 32: (i) => pixels.readInt32BE(i * 4), '-32': (i) => pixels.readFloatBE(i * 4), '-64': (i) => pixels.readDoubleBE(i * 8) }[bitpix] : (i) => pixels[i];
  // Pan-STARRS stores brightness on an asinh scale; averages only mean something on true, linear brightness.
  const soft = Number(H.BSOFTEN) || 0, base = Number(H.BOFFSET) || 0, a = 2.5 / Math.LN10, W = Math.floor(w / k), T = Math.floor(t / k), out = new Float32Array(W * T);
  for (let y = 0; y < T; y++) for (let x = 0; x < W; x++) {
    let sum = 0, n = 0; for (let j = 0; j < k; j++) for (let i = 0; i < k; i++) { const q = raw((y * k + j) * w + x * k + i); if (whole ? q === blank : !(q === q)) continue; let v = q * scale + zero; if (soft) v = base + soft * 2 * Math.sinh(v / a); sum += v; n++; }
    out[y * W + x] = n * 2 >= k * k ? sum / n : NaN;
  }
  // Pixels are k times as wide: the matrix grows by k, the reference pixel moves, and each distortion term scales with its power.
  const [c1, c2, c3, c4] = cdOf(H), geo = { CRPIX1: (Number(H.CRPIX1) - shift[0] - 0.5) / k + 0.5, CRPIX2: (Number(H.CRPIX2) - shift[1] - 0.5) / k + 0.5, CD1_1: c1 * k, CD1_2: c2 * k, CD2_1: c3 * k, CD2_2: c4 * k };
  for (const q in H) { const m = q.match(/^[AB]_(\d)_(\d)$/); if (m) geo[q] = Number(H[q]) * k ** (Number(m[1]) + Number(m[2]) - 1); }
  return writeFits({ w: W, h: T, pixels: out, keep: keep.filter((c) => !DROP.test(c.slice(0, 8).trim())), extra: geo });
}

// ---------- Where a sky box falls on an image ----------

/** The CD matrix, whichever way the header spells it (CD, PC+CDELT, PCnnnmmm+CDELT, CDELT+CROTA). */
export function cdOf(h) {
  const n = (k, d = 0) => (h[k] === undefined || h[k] === '' ? d : Number(h[k]));
  if (h.CD1_1 !== undefined || h.CD1_2 !== undefined) return [n('CD1_1'), n('CD1_2'), n('CD2_1'), n('CD2_2')];
  const x = n('CDELT1', 1), y = n('CDELT2', 1), a = n('CROTA2') * D;
  if (h.PC1_1 !== undefined) return [n('PC1_1', 1) * x, n('PC1_2') * x, n('PC2_1') * y, n('PC2_2', 1) * y];
  if (h.PC001001 !== undefined) return [n('PC001001', 1) * x, n('PC001002') * x, n('PC002001') * y, n('PC002002', 1) * y];
  return [x * Math.cos(a), -y * Math.sin(a), x * Math.sin(a), y * Math.cos(a)];
}
/** Zero-based pixel of a sky position, gnomonic projection only (distortion terms move things by a few pixels at most). */
export function toPixel(h) {
  const [a, b, c, d] = cdOf(h), det = a * d - b * c, r0 = +h.CRVAL1, d0 = +h.CRVAL2 * D, px = +h.CRPIX1, py = +h.CRPIX2;
  return (ra, dec) => {
    const dr = (ra - r0) * D, s = Math.sin(dec * D), q = Math.cos(dec * D), den = Math.sin(d0) * s + Math.cos(d0) * q * Math.cos(dr);
    const x = (q * Math.sin(dr)) / den / D, y = (Math.cos(d0) * s - Math.sin(d0) * q * Math.cos(dr)) / den / D;
    return [(d * x - b * y) / det + px - 1, (-c * x + a * y) / det + py - 1];
  };
}
/** Pixel rectangle [x0, y0, x1, y1) covering a fov-degree box at ra, dec, clipped to the image; null when it misses. */
export function boxOn(h, w, t, ra, dec, fov, margin = 4) {
  const f = toPixel(h), r = fov / 2, k = Math.cos(dec * D) || 1e-6, xs = [], ys = [];
  for (const i of [-1, 0, 1]) for (const j of [-1, 0, 1]) { const [x, y] = f(ra + (i * r) / k, dec + j * r); xs.push(x); ys.push(y); }
  const x0 = Math.max(0, Math.floor(Math.min(...xs)) - margin), y0 = Math.max(0, Math.floor(Math.min(...ys)) - margin), x1 = Math.min(w, Math.ceil(Math.max(...xs)) + margin + 1), y1 = Math.min(t, Math.ceil(Math.max(...ys)) + margin + 1);
  return x1 - x0 > 2 && y1 - y0 > 2 ? [x0, y0, x1, y1] : null;
}

// ---------- Tile-compressed images (fpack) ----------

/** CFITSIO's Rice decoder (ricecomp.c), for 1, 2 and 4-byte pixels. Returns Int32Array of nx values. */
export function rice(c, nx, bytepix = 4, nblock = 32) {
  const fsbits = bytepix === 1 ? 3 : bytepix === 2 ? 4 : 5, fsmax = bytepix === 1 ? 6 : bytepix === 2 ? 14 : 25, bbits = bytepix * 8, out = new Int32Array(nx), wrap = bytepix === 1 ? (v) => v & 255 : bytepix === 2 ? (v) => (v << 16) >> 16 : (v) => v | 0;
  let p = 0, last = 0; for (let i = 0; i < bytepix; i++) last = (last << 8) | c[p++];
  last = bytepix === 4 ? last | 0 : last;
  let b = c[p++], nbits = 8;
  for (let i = 0; i < nx;) {
    nbits -= fsbits; while (nbits < 0) { b = ((b << 8) | c[p++]) >>> 0; nbits += 8; }
    const fs = (b >>> nbits) - 1; b &= (1 << nbits) - 1;
    const imax = Math.min(i + nblock, nx);
    if (fs < 0) for (; i < imax; i++) out[i] = last;
    else if (fs === fsmax) for (; i < imax; i++) {
      let k = bbits - nbits, diff = k >= 32 ? 0 : (b << k) >>> 0;
      for (k -= 8; k >= 0; k -= 8) { b = c[p++]; diff = (diff | (b << k)) >>> 0; }
      if (nbits > 0) { b = c[p++]; diff = (diff | (b >>> -k)) >>> 0; b &= (1 << nbits) - 1; } else b = 0;
      if (bbits < 32) diff &= (2 ** bbits) - 1;
      diff = diff & 1 ? ~(diff >>> 1) : diff >>> 1; last = out[i] = wrap(diff + last);
    } else for (; i < imax; i++) {
      while (b === 0) { nbits += 8; b = c[p++]; }
      const nzero = nbits - (32 - Math.clz32(b)); nbits -= nzero + 1; b ^= 1 << nbits;
      nbits -= fs; while (nbits < 0) { b = ((b << 8) | c[p++]) >>> 0; nbits += 8; }
      let diff = ((nzero << fs) | (b >>> nbits)) >>> 0; b &= (1 << nbits) - 1;
      diff = diff & 1 ? ~(diff >>> 1) : diff >>> 1; last = out[i] = wrap(diff + last);
    }
  }
  return out;
}
let RAND;
const rand = () => { if (!RAND) { RAND = new Float64Array(10000); let seed = 1; for (let i = 0; i < 10000; i++) { const t = 16807 * seed; seed = t - 2147483647 * Math.floor(t / 2147483647); RAND[i] = seed / 2147483647; } } return RAND; };

/** The layout of a tile-compressed image HDU: which table column holds what, and how to turn stored integers into values. */
export function tiled(h) {
  if (h.ZIMAGE !== 'T' || !/^(RICE_1|RICE_ONE|GZIP_1)$/.test(h.ZCMPTYPE)) throw new Error(`cannot read ${h.ZCMPTYPE || 'this'} compression`);
  const w = +h.ZNAXIS1, t = +h.ZNAXIS2;
  if ((+h.ZTILE1 || w) !== w || (+h.ZTILE2 || 1) !== 1) throw new Error('only row-by-row tiles are supported');
  const cols = []; let at = 0;
  for (let i = 1; i <= +h.TFIELDS; i++) { const f = h[`TFORM${i}`], m = f.match(/^(\d*)([PQ]?)([A-Z])/), size = m[2] === 'P' ? 8 : m[2] === 'Q' ? 16 : (+m[1] || 1) * { B: 1, I: 2, J: 4, K: 8, E: 4, D: 8, L: 1, A: 1 }[m[3]]; cols.push({ name: h[`TTYPE${i}`], at, desc: m[2], type: m[3] }); at += size; }
  const z = {}; for (let i = 1; h[`ZNAME${i}`]; i++) z[h[`ZNAME${i}`]] = +h[`ZVAL${i}`];
  return { w, t, row: +h.NAXIS1, rows: +h.NAXIS2, heap: +h.THEAP || +h.NAXIS1 * +h.NAXIS2, cols, zbitpix: +h.ZBITPIX, bytepix: z.BYTEPIX || 4, block: z.BLOCKSIZE || 32, cmp: h.ZCMPTYPE, quant: h.ZQUANTIZ || 'NO_DITHER', seed: +h.ZDITHER0 || 0, zblank: h.ZBLANK === undefined ? null : +h.ZBLANK, zscale: h.ZSCALE === undefined ? 1 : +h.ZSCALE, zzero: h.ZZERO === undefined ? 0 : +h.ZZERO };
}
const descriptor = (table, L, r, c) => { const o = r * L.row + c.at; return c.desc === 'Q' ? [Number(table.readBigInt64BE(o)), Number(table.readBigInt64BE(o + 8))] : [table.readInt32BE(o), table.readInt32BE(o + 4)]; };
/**
 * Decode image rows y0..y1-1. table: the binary table's fixed part; heapAt(offset, length) returns heap bytes.
 * Integer images come back as stored (BSCALE/BZERO stay in the header); float images come back as true values.
 */
export function untile(L, table, heapAt, y0 = 0, y1 = L.t, x0 = 0, x1 = L.w) {
  const col = (n) => L.cols.find((c) => c.name === n), cd = col('COMPRESSED_DATA'), gz = col('GZIP_COMPRESSED_DATA'), cs = col('ZSCALE'), cz = col('ZZERO'), cb = col('ZBLANK'), W = x1 - x0, float = L.zbitpix < 0,
    out = float ? new Float32Array(W * (y1 - y0)) : L.zbitpix === 16 ? new Int16Array(W * (y1 - y0)) : new Int32Array(W * (y1 - y0)), R = rand();
  for (let y = y0; y < y1; y++) {
    const [n, off] = descriptor(table, L, y, cd), o = (y - y0) * W;
    if (n === 0 && gz) {
      // A tile the compressor could not quantise: stored losslessly as gzipped big-endian floats.
      const [gn, goff] = descriptor(table, L, y, gz), raw = gunzipSync(heapAt(goff, gn));
      for (let x = x0; x < x1; x++) out[o + x - x0] = L.zbitpix === -64 ? raw.readDoubleBE(x * 8) : raw.readFloatBE(x * 4);
      continue;
    }
    const bytes = heapAt(off, n);
    let v;
    if (L.cmp === 'GZIP_1') { const raw = (bytes[0] === 0x1f ? gunzipSync : inflateSync)(bytes), bp = raw.length / L.w; v = new Int32Array(L.w); for (let x = 0; x < L.w; x++) v[x] = bp === 2 ? raw.readInt16BE(x * 2) : bp === 4 ? raw.readInt32BE(x * 4) : raw[x]; if (float && bp === 4 && !cs) { for (let x = x0; x < x1; x++) out[o + x - x0] = raw.readFloatBE(x * 4); continue; } }
    else v = rice(bytes, L.w, L.bytepix, L.block);
    if (!float) { for (let x = x0; x < x1; x++) out[o + x - x0] = v[x]; continue; }
    const scale = cs ? table.readDoubleBE(y * L.row + cs.at) : L.zscale, zero = cz ? table.readDoubleBE(y * L.row + cz.at) : L.zzero, blank = cb ? table.readInt32BE(y * L.row + cb.at) : L.zblank, dither = /^SUBTRACTIVE_DITHER/.test(L.quant);
    // Subtractive dithering (FITS 4.0, section 10.2): the same pseudo-random offsets the compressor added are taken off again.
    let is = (y + L.seed - 1) % 10000, nr = Math.floor(R[is] * 500);
    for (let x = 0; x < L.w; x++) {
      const q = v[x]; let val;
      if (q === blank || (dither && q === -2147483647)) val = NaN;
      else if (L.quant === 'SUBTRACTIVE_DITHER_2' && q === -2147483646) val = 0;
      else val = dither ? (q - R[nr] + 0.5) * scale + zero : q * scale + zero;
      if (dither && ++nr === 10000) { is = (is + 1) % 10000; nr = Math.floor(R[is] * 500); }
      if (x >= x0 && x < x1) out[o + x - x0] = val;
    }
  }
  return out;
}

// ---------- A box out of a FITS file held in memory ----------

/** The image HDUs of a file, each as { h, raw (primary + own cards), w, t, read(x0,y0,x1,y1) -> typed pixels or BE bytes }. */
export function images(buf) {
  if (buf[0] === 0x1f && buf[1] === 0x8b) buf = gunzipSync(buf);
  const all = hdus(buf), first = all[0], out = [];
  for (const u of all) {
    const own = u === first ? u.raw : [...u.raw, ...first.raw], h = u === first ? u.h : { ...first.h, ...u.h };
    if (u.h.ZIMAGE === 'T') {
      const L = tiled(u.h), table = buf.subarray(u.data, u.data + L.row * L.rows), heap = buf.subarray(u.data + L.heap);
      out.push({ h, raw: own, w: L.w, t: L.t, bitpix: L.zbitpix < 0 ? -32 : L.zbitpix, read: (x0, y0, x1, y1) => untile(L, table, (o, n) => heap.subarray(o, o + n), y0, y1, x0, x1) });
    } else if (+u.h.NAXIS >= 2 && +u.h.NAXIS1 > 1 && +u.h.NAXIS2 > 1 && u.h.XTENSION !== 'BINTABLE' && u.h.XTENSION !== 'TABLE') {
      const w = +u.h.NAXIS1, t = +u.h.NAXIS2, bp = Math.abs(+u.h.BITPIX) / 8;
      out.push({ h, raw: own, w, t, bitpix: +u.h.BITPIX, read: (x0, y0, x1, y1) => { const b = Buffer.allocUnsafe((x1 - x0) * (y1 - y0) * bp); for (let y = y0; y < y1; y++) buf.copy(b, (y - y0) * (x1 - x0) * bp, u.data + (y * w + x0) * bp, u.data + (y * w + x1) * bp); return b; } });
    }
  }
  return out;
}
// Pan-STARRS spells its rotation matrix PC001001 and so on, which few readers know; say the same thing as a CD matrix.
const oldStyle = (h) => { if (h.PC001001 === undefined || h.CD1_1 !== undefined || h.PC1_1 !== undefined) return {}; const [a, b, c, d] = cdOf(h); return { CD1_1: a, CD1_2: b, CD2_1: c, CD2_2: d }; };
const scaling = (h) => ({ BSCALE: h.BSCALE === undefined ? undefined : +h.BSCALE, BZERO: h.BZERO === undefined ? undefined : +h.BZERO, BLANK: h.BLANK === undefined ? (h.ZBLANK === undefined ? undefined : +h.ZBLANK) : +h.BLANK, ...oldStyle(h) });
/**
 * Cut a fov-degree box out of a FITS file in memory (plain, gzipped or fpacked; one or many extensions).
 * With several extensions (a mosaic camera), the one holding most of the box wins. fov null keeps the whole image.
 */
export function crop(buf, ra, dec, fov, { cosmic = false } = {}) {
  let best = null;
  for (const im of images(buf)) {
    const box = fov === null || im.h.CRVAL1 === undefined ? [0, 0, im.w, im.t] : boxOn(im.h, im.w, im.t, ra, dec, fov);
    if (box && (!best || (box[2] - box[0]) * (box[3] - box[1]) > best.area)) best = { im, box, area: (box[2] - box[0]) * (box[3] - box[1]) };
  }
  if (!best) throw new Error('the position is outside this image');
  let { im, box: [x0, y0, x1, y1] } = best, pixels = im.read(x0, y0, x1, y1);
  if (cosmic && im.bitpix === -32) { if (Buffer.isBuffer(pixels)) pixels = Float32Array.from({ length: pixels.length / 4 }, (_, i) => pixels.readFloatBE(i * 4)); uncosmic(pixels, x1 - x0, y1 - y0, Number(im.h.FWHM)); }
  const float = pixels instanceof Float32Array || im.bitpix < 0;
  return shrink({ w: x1 - x0, h: y1 - y0, pixels, bitpix: im.bitpix, keep: im.raw, shift: [x0, y0], extra: float ? oldStyle(im.h) : scaling(im.h), header: im.h });
}

// ---------- A box out of a remote FITS file, by HTTP Range ----------

/**
 * range(from, to) must return a Buffer of bytes from..to inclusive. Reads the headers, then only the rows (or tiles) needed.
 * Works on plain FITS (Hubble products at MAST) and on fpacked files (Pan-STARRS warps). maxBytes caps the pixel download.
 */
export async function remoteCrop(range, ra, dec, fov, { first = 115200, maxBytes = 48e6 } = {}) {
  let head = await range(0, first - 1), o = 0, primary = null;
  for (let i = 0; i < 8; i++) {
    let x = header(head, o);
    while (!x.done) { if (head.length > 2e6) throw new Error('header too long'); head = Buffer.concat([head, await range(head.length, head.length + first - 1)]); x = header(head, o); }
    primary ??= x;
    const h = x === primary ? x.h : { ...primary.h, ...x.h }, raw = x === primary ? x.raw : [...x.raw, ...primary.raw];
    if (x.h.ZIMAGE === 'T') {
      const L = tiled(x.h), box = boxOn(h, L.w, L.t, ra, dec, fov);
      if (!box) throw new Error('the position is outside this image');
      const [x0, y0, x1, y1] = box, table = await range(x.end + y0 * L.row, x.end + y1 * L.row - 1), view = { ...L }, cd = L.cols.find((c) => c.name === 'COMPRESSED_DATA');
      // Tiles sit in the heap in row order, so the rows wanted are one contiguous run of bytes.
      let lo = Infinity, hi = 0; for (let r = 0; r < y1 - y0; r++) for (const c of L.cols.filter((q) => q.desc)) { const [n, off] = descriptor(table, L, r, c); if (n > 0) { lo = Math.min(lo, off); hi = Math.max(hi, off + n); } }
      if (hi - lo > maxBytes) throw new Error('too wide a field for this image');
      const heap = await range(x.end + L.heap + lo, x.end + L.heap + hi - 1), pixels = untile(view, Buffer.concat([Buffer.alloc(y0 * L.row), table]), (off, n) => heap.subarray(off - lo, off - lo + n), y0, y1, x0, x1);
      return shrink({ w: x1 - x0, h: y1 - y0, pixels, bitpix: pixels instanceof Float32Array ? -32 : pixels instanceof Int16Array ? 16 : 32, keep: raw, shift: [x0, y0], extra: pixels instanceof Float32Array ? oldStyle(h) : scaling(h), header: h });
    }
    if (+x.h.NAXIS >= 2 && +x.h.NAXIS1 > 1 && +x.h.NAXIS2 > 1 && x.h.XTENSION !== 'BINTABLE') {
      const w = +x.h.NAXIS1, t = +x.h.NAXIS2, bp = Math.abs(+x.h.BITPIX) / 8, box = boxOn(h, w, t, ra, dec, fov);
      if (!box) throw new Error('the position is outside this image');
      const [x0, y0, x1, y1] = box;
      if ((y1 - y0) * w * bp > maxBytes) throw new Error('too wide a field for this image');
      const rows = await range(x.end + y0 * w * bp, x.end + y1 * w * bp - 1), W = x1 - x0, pixels = Buffer.allocUnsafe(W * (y1 - y0) * bp);
      for (let y = 0; y < y1 - y0; y++) rows.copy(pixels, y * W * bp, (y * w + x0) * bp, (y * w + x1) * bp);
      return shrink({ w: W, h: y1 - y0, pixels, bitpix: +x.h.BITPIX, keep: raw, shift: [x0, y0], extra: +x.h.BITPIX > 0 ? scaling(h) : oldStyle(h), header: h });
    }
    o = x.end + pad(dataBytes(x.h));
    if (o >= head.length) head = Buffer.concat([head, Buffer.alloc(o - head.length), await range(o, o + first - 1)]);
  }
  throw new Error('no image in this FITS file');
}
