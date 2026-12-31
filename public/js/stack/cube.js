// Reads a TESScut zip as its bytes arrive and keeps only what a moving-object search needs:
// the time, quality flag and brightness image of every exposure. Runs unchanged in Node and in a browser
// (feed it Uint8Array chunks from fs.createReadStream or from fetch().body.getReader()).
//
// TESScut zips hold one FITS file, stored without compression (zip method 0), so the bytes can be read as they come.

const BYTES = { L: 1, B: 1, A: 1, I: 2, J: 4, K: 8, E: 4, D: 8 };
const latin1 = new TextDecoder('latin1');

/** FITS header cards in one 2880-byte block. Returns true when the END card was seen. */
function cards(block, into) {
  const t = latin1.decode(block);
  for (let i = 0; i < 36; i++) {
    const c = t.slice(i * 80, i * 80 + 80), k = c.slice(0, 8).trim();
    if (k === 'END') return true;
    if (c[8] === '=') { const v = c.slice(10).trim(); into[k] = v[0] === "'" ? v.slice(1).split("'")[0].trim() : v.split('/')[0].trim(); }
  }
  return false;
}

/** Where each column sits inside a binary-table row. */
export function layout(h) {
  const cols = {}; let at = 0;
  for (let i = 1; i <= +h.TFIELDS; i++) {
    const m = h[`TFORM${i}`].match(/^(\d*)([LBAIJKED])/), count = m[1] === '' ? 1 : +m[1], size = BYTES[m[2]];
    const dim = h[`TDIM${i}`]?.match(/\((\d+),\s*(\d+)\)/);
    cols[h[`TTYPE${i}`]] = { index: i, at, type: m[2], count, bytes: count * size, nx: dim ? +dim[1] : 1, ny: dim ? +dim[2] : 1 };
    at += count * size;
  }
  if (at !== +h.NAXIS1) throw new Error(`row is ${h.NAXIS1} bytes but the columns add up to ${at}`);
  return cols;
}

/** The cutout's own map of pixel to sky, in the shape public/js/wcs.js uses. */
export function columnWcs(h, i) {
  const n = (k) => Number(h[k]), sx = n(`1CDLT${i}`), sy = n(`2CDLT${i}`);
  return { crval: [n(`1CRVL${i}`), n(`2CRVL${i}`)], crpix: [n(`1CRPX${i}`), n(`2CRPX${i}`)], cd: [n(`11PC${i}`) * sx, n(`12PC${i}`) * sx, n(`21PC${i}`) * sy, n(`22PC${i}`) * sy] };
}

export class CubeReader {
  /**
   * bin: average this many consecutive exposures as they arrive (1 keeps every exposure).
   * badBits: when binning, exposures whose QUALITY has any of these bits set are left out of the average.
   */
  constructor({ bin = 1, badBits = 0, keepBackground = false, onHeader = null } = {}) {
    Object.assign(this, { bin, badBits, keepBackground, onHeader });
    this.done = false; this.bytesIn = 0; this.rows = 0;
    this.primary = {}; this.table = null; this.header = {};
    this.expect(30, this.zipHeader);
  }
  expect(n, then) { this.want = n; this.have = 0; this.then = then; if (!this.buf || this.buf.length < n) this.buf = new Uint8Array(n); }
  skip(n, then) { if (n === 0) return then.call(this); this.skipping = n; this.afterSkip = then; }

  /** Bytes of the zip, in order, in pieces of any size. */
  push(u8) {
    this.bytesIn += u8.length;
    this.feed(u8);
  }
  feed(u8) {
    let o = 0;
    while (o < u8.length && !this.done) {
      if (this.skipping) { const k = Math.min(this.skipping, u8.length - o); o += k; this.skipping -= k; if (!this.skipping) this.afterSkip.call(this); continue; }
      const take = Math.min(this.want - this.have, u8.length - o);
      this.buf.set(u8.subarray(o, o + take), this.have); this.have += take; o += take;
      if (this.have === this.want) this.then.call(this, this.buf.subarray(0, this.want));
    }
    return o;
  }

  zipHeader(b) {
    const v = new DataView(b.buffer, b.byteOffset, 30);
    if (v.getUint32(0, true) !== 0x04034b50) throw new Error('the archive did not send a cutout');
    this.zip = { flags: v.getUint16(6, true), method: v.getUint16(8, true), packed: v.getUint32(18, true), size: v.getUint32(22, true) };
    const name = v.getUint16(26, true), extra = v.getUint16(28, true);
    this.expect(name, (n) => { this.zip.name = latin1.decode(n); this.skip(extra, () => { if (this.zip.method !== 0) throw new Error('the archive sent a compressed file, which this page cannot read'); this.hdu = 0; this.h = {}; this.expect(2880, this.headerBlock); }); });
  }
  headerBlock(b) {
    if (!cards(b, this.h)) return this.expect(2880, this.headerBlock);
    const h = this.h;
    if (this.hdu === 0) { this.primary = h; this.hdu = 1; this.h = {}; return this.expect(2880, this.headerBlock); }   // the primary HDU has no data
    if (h.XTENSION === 'BINTABLE' && !this.table) return this.startTable(h);
    this.aperture = h; this.done = true;   // the APERTURE image that follows repeats the WCS; nothing more is needed
  }
  startTable(h) {
    this.table = h; this.header = { ...this.primary, ...h };
    const c = this.cols = layout(h), f = c.FLUX;
    this.nx = f.nx; this.ny = f.ny; this.npx = f.count; this.total = +h.NAXIS2; this.rowBytes = +h.NAXIS1;
    this.wcs = columnWcs(h, f.index);
    const n = Math.ceil(this.total / this.bin);
    this.time = new Float64Array(n); this.timecorr = new Float32Array(n); this.cadence = new Int32Array(n); this.quality = new Int32Array(n); this.used = new Uint16Array(n);
    this.flux = new Float32Array(n * this.npx);
    if (this.keepBackground) this.bkg = new Float32Array(n * this.npx);
    this.n = 0; this.inBin = 0;
    this.swap = new Uint8Array(4 * this.npx); this.frame = new Float32Array(this.swap.buffer);
    this.onHeader?.(this);
    this.expect(this.rowBytes, this.row);
  }
  /** Big-endian floats to native, a whole image at a time. */
  image(b, at) {
    const s = this.swap; for (let i = 0, j = at, n = 4 * this.npx; i < n; i += 4, j += 4) { s[i] = b[j + 3]; s[i + 1] = b[j + 2]; s[i + 2] = b[j + 1]; s[i + 3] = b[j]; }
    return this.frame;
  }
  row(b) {
    const v = new DataView(b.buffer, b.byteOffset, this.rowBytes), c = this.cols, k = this.n, P = this.npx;
    const t = v.getFloat64(c.TIME.at), q = v.getInt32(c.QUALITY.at);
    if (this.bin === 1) {
      this.time[k] = t; this.timecorr[k] = v.getFloat32(c.TIMECORR.at); this.cadence[k] = v.getInt32(c.CADENCENO.at); this.quality[k] = q; this.used[k] = 1;
      this.flux.set(this.image(b, c.FLUX.at), k * P);
      if (this.bkg) this.bkg.set(this.image(b, c.FLUX_BKG.at), k * P);
      this.n++;
    } else {
      // Running average of the good exposures in this group.
      if (t === t && !(q & this.badBits)) {
        const f = this.image(b, c.FLUX.at), out = this.flux, o = k * P;
        // At the edge of a detector some pixels are blank in every image. Only an image that is blank all over is left out.
        let some = false; for (let i = 0; i < P && !some; i++) some = f[i] === f[i];
        if (some) { for (let i = 0; i < P; i++) out[o + i] += f[i]; this.time[k] += t; this.timecorr[k] += v.getFloat32(c.TIMECORR.at); this.used[k]++; if (!this.cadence[k]) this.cadence[k] = v.getInt32(c.CADENCENO.at); }
      }
      if (++this.inBin === this.bin || this.rows + 1 === this.total) this.closeBin();
    }
    if (++this.rows === this.total) return this.skip((2880 - ((this.rows * this.rowBytes) % 2880)) % 2880, () => { this.hdu = 2; this.h = {}; this.expect(2880, this.headerBlock); });
    this.have = 0;
  }
  closeBin() {
    const k = this.n, u = this.used[k], P = this.npx;
    if (u) { const o = k * P, out = this.flux; for (let i = 0; i < P; i++) out[o + i] /= u; this.time[k] /= u; this.timecorr[k] /= u; this.n++; } else { this.time[k] = 0; this.cadence[k] = 0; }
    this.inBin = 0;
  }
  /** What was read. Arrays are trimmed to the exposures that exist. */
  result() {
    const n = this.n, P = this.npx;
    return { nx: this.nx, ny: this.ny, n, time: this.time.subarray(0, n), timecorr: this.timecorr.subarray(0, n), cadence: this.cadence.subarray(0, n), quality: this.quality.subarray(0, n), used: this.used.subarray(0, n),
      flux: this.flux.subarray(0, n * P), bkg: this.bkg?.subarray(0, n * P), wcs: this.wcs, header: this.header, zip: this.zip, rowsRead: this.rows, rowBytes: this.rowBytes, bin: this.bin };
  }
}

/** Sky position to zero-based cutout pixel (x along NAXIS1) and back, for a plain tangent-plane WCS. */
export function projector(w) {
  const D = Math.PI / 180, [a, b, c, d] = w.cd, det = a * d - b * c, s0 = Math.sin(w.crval[1] * D), c0 = Math.cos(w.crval[1] * D);
  return {
    toPix(ra, dec) {
      const dr = (ra - w.crval[0]) * D, s = Math.sin(dec * D), q = Math.cos(dec * D), den = s0 * s + c0 * q * Math.cos(dr);
      const x = (q * Math.sin(dr)) / den / D, y = (c0 * s - s0 * q * Math.cos(dr)) / den / D;
      return [(d * x - b * y) / det + w.crpix[0] - 1, (-c * x + a * y) / det + w.crpix[1] - 1];
    },
    toSky(px, py) {
      const u = px - (w.crpix[0] - 1), v = py - (w.crpix[1] - 1), x = (a * u + b * v) * D, y = (c * u + d * v) * D, r = Math.hypot(x, y);
      if (r < 1e-15) return [w.crval[0], w.crval[1]];
      const t = Math.atan(r);
      return [(w.crval[0] + Math.atan2(x * Math.sin(t), r * c0 * Math.cos(t) - y * s0 * Math.sin(t)) / D + 360) % 360, Math.asin(Math.cos(t) * s0 + (y * Math.sin(t) * c0) / r) / D];
    },
  };
}
