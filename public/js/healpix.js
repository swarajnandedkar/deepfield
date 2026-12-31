// Which tiles of a sky map cover a place. Sky maps (HiPS) cut the sky into HEALPix pixels in nested order: 12 at order 0, and each splits
// into four at the next order. Runs in the browser and in Node; checked against healpy 1.20.1 in test/offline.test.mjs.
import { galactic } from './astro.js';

const D = Math.PI / 180, HALF = Math.PI / 2, mod = (x, m) => ((x % m) + m) % m;
const JRLL = [2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4], JPLL = [1, 3, 5, 7, 0, 2, 4, 6, 1, 3, 5, 7];

const spread = (v) => { let r = 0, m = 1; for (let i = 0; v; i++, v = Math.floor(v / 2), m *= 4) if (v % 2) r += m; return r; };
const squeeze = (v) => { let r = 0, m = 1; for (; v; v = Math.floor(v / 4), m *= 2) if (v % 2) r += m; return r; };
const vec = (lon, lat) => { const c = Math.cos(lat * D); return [c * Math.cos(lon * D), c * Math.sin(lon * D), Math.sin(lat * D)]; };
const gap = (a, b) => 2 * Math.asin(Math.min(1, Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) / 2));

/** The nested pixel that holds a position. lon and lat are in the map's own frame, in degrees. */
export function pixelAt(order, lon, lat) {
  const n = 2 ** order, z = Math.sin(lat * D), za = Math.abs(z), tt = mod(lon * D / HALF, 4); let face, ix, iy;
  if (za <= 2 / 3) {
    const t1 = n * (0.5 + tt), t2 = n * z * 0.75, jp = Math.floor(t1 - t2), jm = Math.floor(t1 + t2), fp = Math.floor(jp / n), fm = Math.floor(jm / n);
    face = fp === fm ? (fp % 4) + 4 : fp < fm ? fp : fm + 8; ix = jm % n; iy = n - (jp % n) - 1;
  } else {
    const k = Math.min(3, Math.floor(tt)), tp = tt - k, t = n * Math.sqrt(3 * (1 - za)), jp = Math.min(n - 1, Math.floor(tp * t)), jm = Math.min(n - 1, Math.floor((1 - tp) * t));
    if (z >= 0) { face = k; ix = n - jm - 1; iy = n - jp - 1; } else { face = k + 8; ix = jp; iy = jm; }
  }
  return face * n * n + spread(ix) + 2 * spread(iy);
}
/** A point inside a nested pixel as a unit vector; (0.5, 0.5) is its centre and (0,0), (1,0), (1,1), (0,1) its corners. */
function inPixel(order, pix, dx, dy) {
  const n = 2 ** order, face = Math.floor(pix / (n * n)), p = pix - face * n * n, x = (squeeze(p) + dx) / n, y = (squeeze(Math.floor(p / 2)) + dy) / n, jr = JRLL[face] - x - y;
  let nr = 1, z;
  if (jr < 1) { nr = jr; z = 1 - nr * nr / 3; } else if (jr > 3) { nr = 4 - jr; z = nr * nr / 3 - 1; } else z = (2 - jr) * 2 / 3;
  const t = mod(JPLL[face] * nr + x - y, 8), phi = nr < 1e-15 ? 0 : (0.5 * HALF * t) / nr, s = Math.sqrt(Math.max(0, 1 - z * z));
  return [s * Math.cos(phi), s * Math.sin(phi), z];
}
export function pixelCentre(order, pix) { const v = inPixel(order, pix, 0.5, 0.5); return [mod(Math.atan2(v[1], v[0]) / D, 360), Math.asin(v[2]) / D]; }
/** The largest distance from a pixel's centre to its edge, in radians (the HEALPix library's max_pixrad). */
const reach = (order) => { const n = 2 ** order, t = (1 - 1 / n) ** 2, zb = 1 - t / 3, a = Math.PI / (4 * n), s = Math.sqrt(5) / 3; return gap([s * Math.cos(a), s * Math.sin(a), 2 / 3], [Math.sqrt(1 - zb * zb), 0, zb]); };

/** Does a pixel touch a disc? c is the disc's centre as a unit vector, r its radius in radians, home the pixel that holds the centre. */
function touches(order, p, c, r, home) {
  if (p === home) return true;
  if (gap(c, inPixel(order, p, 0.5, 0.5)) > r + reach(order)) return false;
  // That test lets in a few neighbours that the disc misses, so walk the pixel's outline to drop them.
  const EDGE = 8; let near = Infinity, step = 0, last = null;
  for (const [x0, y0, x1, y1] of [[0, 0, 1, 0], [1, 0, 1, 1], [1, 1, 0, 1], [0, 1, 0, 0]]) for (let i = 0; i <= EDGE; i++) {
    const v = inPixel(order, p, x0 + (x1 - x0) * i / EDGE, y0 + (y1 - y0) * i / EDGE); near = Math.min(near, gap(c, v));
    if (i && last) step = Math.max(step, gap(last, v)); last = v;
  }
  return near <= r + step / 2;   // an edge can dip at most half a step closer between two samples
}
const kids = (list) => list.flatMap((p) => [4 * p, 4 * p + 1, 4 * p + 2, 4 * p + 3]), FACES = Array.from({ length: 12 }, (_, i) => i);
/** Nested pixels at one order that touch a disc. lon, lat and radius in degrees, in the map's own frame. A few that only nearly touch are included. */
export function discPixels(order, lon, lat, radius) {
  const c = vec(lon, lat), r = radius * D; let keep = FACES;
  for (let o = 0; ; o++) { const far = r + reach(o); keep = keep.filter((p) => gap(c, inPixel(o, p, 0.5, 0.5)) <= far); if (o === order) break; keep = kids(keep); }
  const home = pixelAt(order, lon, lat);
  return keep.filter((p) => touches(order, p, c, r, home)).sort((a, b) => a - b);
}
const own = (ra, dec, frame) => (/^gal/i.test(frame) ? galactic(ra, dec) : [mod(ra, 360), dec]);
/** Tile numbers at one order covering a disc on the sky. ra, dec and radius are ICRS degrees; frame is the map's hips_frame. 180 is the whole sky. */
export const tilesFor = (ra, dec, radius, order, frame = 'equatorial') => (radius >= 180 ? Array.from({ length: 12 * 4 ** order }, (_, i) => i) : discPixels(order, ...own(ra, dec, frame), radius));
/** Of the tiles one order deeper than `parents`, those that touch the disc. */
export function tilesUnder(parents, ra, dec, radius, order, frame) { const all = kids(parents); return radius >= 180 ? all : all.filter((p) => tileIn(p, ra, dec, radius, order, frame)); }
export function tileIn(p, ra, dec, radius, order, frame = 'equatorial') { if (radius >= 180) return true; const [lon, lat] = own(ra, dec, frame); return touches(order, p, vec(lon, lat), radius * D, pixelAt(order, lon, lat)); }
/** Roughly how many tiles that is, without listing them. */
export const tileCount = (radius, order) => { const all = 12 * 4 ** order; return radius >= 180 ? all : Math.min(all, Math.ceil(all * (1 - Math.cos(Math.min(Math.PI, radius * D + 0.75 * Math.sqrt(4 * Math.PI / all)))) / 2)); };
/** Where a tile lives under a map's address: Norder3/Dir0/Npix412.png */
export const tilePath = (order, pix, ext) => `Norder${order}/Dir${Math.floor(pix / 10000) * 10000}/Npix${pix}.${ext}`;

// ---------- Which part of the sky a map covers ----------
/**
 * Reads a map's Moc.fits, its own statement of what it covers: a table of pixels of many sizes, each stored as 4^(order + 1) + pixel number.
 * Returns { gal, orders, cells }, or null when it is not a file of that kind.
 */
export function readMoc(buf) {
  const d = new DataView(buf), head = {}; let at = 0;
  for (let part = 0; part < 2; part++) for (let end = false; !end; at += 2880) {   // an empty first part, then the table's own header, in blocks of 36 lines of 80 letters
    if (at + 2880 > buf.byteLength) return null;
    const block = new TextDecoder('ascii').decode(new Uint8Array(buf, at, 2880));
    for (let i = 0; i < 36 && !end; i++) { const line = block.slice(i * 80, i * 80 + 80), k = line.slice(0, 8).trim(); if (k === 'END') end = true; else if (part && line[8] === '=') head[k] = line.slice(10).split('/')[0].replace(/'/g, '').trim(); }
  }
  const size = { '1J': 4, J: 4, '1K': 8, K: 8 }[head.TFORM1], count = +head.NAXIS2; if (!size || head.ORDERING !== 'NUNIQ' || +head.NAXIS1 !== size || !(at + count * size <= buf.byteLength)) return null;
  const cells = new Set(), orders = new Set();
  for (let i = 0; i < count; i++) { const v = size === 4 ? d.getInt32(at + i * 4) : Number(d.getBigInt64(at + i * 8)); if (v >= 4) { cells.add(v); orders.add(Math.floor(Math.log2(v) / 2) - 1); } }
  return { gal: head.COORDSYS === 'G', orders: [...orders].sort((a, b) => a - b), cells };
}
/** Does a map cover any of a circle on the sky? ra, dec and radius in ICRS degrees. Looks at the centre and at two rings of eight points. */
export function covers(moc, ra, dec, radius = 0) {
  const inside = (r, d) => { const [lon, lat] = own(r, d, moc.gal ? 'galactic' : 'equatorial'); return moc.orders.some((o) => moc.cells.has(4 ** (o + 1) + pixelAt(o, lon, lat))); };
  if (inside(ra, dec)) return true;
  const s = Math.sin(dec * D), c = Math.cos(dec * D);
  if (radius > 0) for (const r of [radius / 2, radius]) for (let k = 0; k < 8; k++) {
    const a = k * 45 * D, sr = Math.sin(r * D), cr = Math.cos(r * D), s2 = Math.max(-1, Math.min(1, s * cr + c * sr * Math.cos(a)));
    if (inside(ra + Math.atan2(Math.sin(a) * sr * c, cr - s * s2) / D, Math.asin(s2) / D)) return true;
  }
  return false;
}
