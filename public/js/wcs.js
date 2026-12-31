// Reads FITS images and lays them on a common grid: north up, east left, centred on one position.
const D = Math.PI / 180;

export function parseFits(buf) {
  const view = new DataView(buf); let o = 0;
  while (o < buf.byteLength) {
    const h = {}; let end = false;
    while (!end && o < buf.byteLength) { const block = new TextDecoder('latin1').decode(new Uint8Array(buf, o, Math.min(2880, buf.byteLength - o))); o += 2880; for (let i = 0; i < 36; i++) { const c = block.slice(i * 80, i * 80 + 80), k = c.slice(0, 8).trim(); if (k === 'END') { end = true; break; } if (c[8] === '=') { const v = c.slice(10).trim(); h[k] = v[0] === "'" ? v.slice(1).split("'")[0].trim() : v.split('/')[0].trim(); } } }
    const w = +h.NAXIS1 || 0, t = +h.NAXIS2 || 0, bits = +h.BITPIX, size = Math.abs(bits) / 8, n = +h.NAXIS ? w * (t || 1) * (+h.NAXIS3 || 1) : 0;
    if (+h.NAXIS >= 2 && w > 1 && t > 1 && h.XTENSION !== 'BINTABLE') {
      const read = { '-32': (p) => view.getFloat32(p), '-64': (p) => view.getFloat64(p), 8: (p) => view.getUint8(p), 16: (p) => view.getInt16(p), 32: (p) => view.getInt32(p) }[bits], scale = h.BSCALE ? +h.BSCALE : 1, zero = h.BZERO ? +h.BZERO : 0, blank = h.BLANK === undefined ? NaN : +h.BLANK, data = new Float32Array(w * t).fill(NaN);
      if (!read) throw new Error('unknown FITS pixel type');
      for (let i = 0; i < data.length && o + (i + 1) * size <= buf.byteLength; i++) { const v = read(o + i * size); if (v !== blank) data[i] = v * scale + zero; }
      const img = { w, h: t, data, header: h, wcs: wcsFrom(h) }; return h.BSOFTEN ? linearise(img, +h.BSOFTEN, +h.BOFFSET || 0) : img;
    }
    o += Math.ceil((n * size + (+h.PCOUNT || 0)) / 2880) * 2880;
  }
  throw new Error('no image in this FITS file');
}
/** Pan-STARRS stores brightness on an asinh scale (Waters et al. 2020); this restores true, linear brightness. */
export function linearise(img, soften = 1, offset = 0) { const a = 2.5 / Math.LN10; for (let i = 0; i < img.data.length; i++) img.data[i] = offset + soften * 2 * Math.sinh(img.data[i] / a); return img; }
/** The archive's red and infrared Pan-STARRS maps are on that scale but the blue one is not. Compressed values never pass about 30, so look before undoing it. */
export function lineariseMap(img) { let top = -Infinity; for (const v of img.data) if (v > top) top = v; return top < 40 ? linearise(img) : img; }
export function wcsFrom(h) {
  const n = (k, d = 0) => (h[k] === undefined || h[k] === '' ? d : Number(h[k])); let cd;
  if (h.CD1_1 !== undefined) cd = [n('CD1_1'), n('CD1_2'), n('CD2_1'), n('CD2_2')];
  else { const a = n('CROTA2') * D, x = n('CDELT1', 1), y = n('CDELT2', 1); cd = h.PC1_1 !== undefined ? [n('PC1_1', 1) * x, n('PC1_2') * x, n('PC2_1') * y, n('PC2_2', 1) * y] : [x * Math.cos(a), -y * Math.sin(a), x * Math.sin(a), y * Math.cos(a)]; }
  const w = { crval: [n('CRVAL1'), n('CRVAL2')], crpix: [n('CRPIX1'), n('CRPIX2')], cd }, type = h.CTYPE1 || '';
  if (/SIP/.test(type)) { const poly = (p) => { const out = []; for (const k in h) { const m = k.match(new RegExp(`^${p}_(\\d)_(\\d)$`)); if (m) out.push([+m[1], +m[2], Number(h[k])]); } return out; }; w.sip = [poly('A'), poly('B')]; }
  if (/TPV/.test(type) || (/TAN$/.test(type) && h.PV1_1 !== undefined && h.PV2_1 !== undefined)) w.pv = [1, 2].map((a) => Array.from({ length: 17 }, (_, i) => n(`PV${a}_${i}`, i === 1 ? 1 : 0)));
  return w;
}
const tpv = (c, x, y) => { const r = Math.hypot(x, y); return c[0] + c[1] * x + c[2] * y + c[3] * r + c[4] * x * x + c[5] * x * y + c[6] * y * y + c[7] * x ** 3 + c[8] * x * x * y + c[9] * x * y * y + c[10] * y ** 3 + c[11] * r ** 3 + c[12] * x ** 4 + c[13] * x ** 3 * y + c[14] * x * x * y * y + c[15] * x * y ** 3 + c[16] * y ** 4; };

/** Zero-based pixel coordinates of a sky position, with the telescope's distortion undone. */
export function project(w) {
  const [a, b, c, d] = w.cd, det = a * d - b * c, sd = Math.sin(w.crval[1] * D), cd = Math.cos(w.crval[1] * D), sum = (p, u, v) => p.reduce((t, [i, j, k]) => t + k * u ** i * v ** j, 0);
  return (ra, dec) => {
    const dr = (ra - w.crval[0]) * D, s = Math.sin(dec * D), q = Math.cos(dec * D), den = sd * s + cd * q * Math.cos(dr); if (den <= 0) return [NaN, NaN];
    let x = (q * Math.sin(dr)) / den / D, y = (cd * s - sd * q * Math.cos(dr)) / den / D;
    if (w.pv) { const X = x, Y = y; for (let i = 0; i < 12; i++) { const ex = tpv(w.pv[0], x, y) - X, ey = tpv(w.pv[1], y, x) - Y; x -= ex; y -= ey; if (Math.abs(ex) + Math.abs(ey) < 1e-9) break; } }
    let u = (d * x - b * y) / det, v = (-c * x + a * y) / det;
    if (w.sip) { const U = u, V = v; for (let i = 0; i < 12; i++) { const nu = U - sum(w.sip[0], u, v), nv = V - sum(w.sip[1], u, v), e = Math.abs(nu - u) + Math.abs(nv - v); u = nu; v = nv; if (e < 1e-4) break; } }
    return [u + w.crpix[0] - 1, v + w.crpix[1] - 1];
  };
}
/** Sky position of a point on the common grid. */
export function gridSky(ra, dec, fov, N, px, py) {
  const t = Math.tan((fov / 2) * D), x = -((px + 0.5) / N * 2 - 1) * t, y = -((py + 0.5) / N * 2 - 1) * t, r = Math.hypot(x, y), s0 = Math.sin(dec * D), c0 = Math.cos(dec * D); if (r < 1e-15) return [ra, dec];
  const c = Math.atan(r); return [(ra + Math.atan2(x * Math.sin(c), r * c0 * Math.cos(c) - y * s0 * Math.sin(c)) / D + 360) % 360, Math.asin(Math.cos(c) * s0 + (y * Math.sin(c) * c0) / r) / D];
}
/** Lay an image on the N by N grid. shift moves the result by whole or part pixels, to correct a small pointing error. */
export function resample(img, ra, dec, fov, N, shift = [0, 0]) {
  let { w, h, data } = img, toPix = project(img.wcs), bin = 1;
  const p0 = toPix(...gridSky(ra, dec, fov, N, N / 2, N / 2)), p1 = toPix(...gridSky(ra, dec, fov, N, N / 2 + 1, N / 2)), step = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
  // When the original is much finer than the grid, average its pixels first so that faint detail is not skipped over.
  if (step >= 1.8) { bin = Math.floor(step + 0.2); const W = Math.floor(w / bin), H = Math.floor(h / bin), out = new Float32Array(W * H); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { let s = 0, n = 0; for (let j = 0; j < bin; j++) for (let i = 0; i < bin; i++) { const v = data[(y * bin + j) * w + x * bin + i]; if (v === v) { s += v; n++; } } out[y * W + x] = n ? s / n : NaN; } data = out; w = W; h = H; }
  const out = new Float32Array(N * N).fill(NaN);
  // Geometry is smooth, so work it out on a coarse mesh and interpolate between.
  const M = 24, mesh = []; for (let j = 0; j <= M; j++) for (let i = 0; i <= M; i++) mesh.push(toPix(...gridSky(ra, dec, fov, N, (i / M) * N - 0.5 - shift[0], (j / M) * N - 0.5 - shift[1])));
  for (let py = 0; py < N; py++) for (let px = 0; px < N; px++) {
    const gx = ((px + 0.5) / N) * M, gy = ((py + 0.5) / N) * M, i = Math.min(M - 1, Math.floor(gx)), j = Math.min(M - 1, Math.floor(gy)), fx = gx - i, fy = gy - j, q = j * (M + 1) + i, A = mesh[q], B = mesh[q + 1], C = mesh[q + M + 1], E = mesh[q + M + 2], mix = (k) => (A[k] * (1 - fx) + B[k] * fx) * (1 - fy) + (C[k] * (1 - fx) + E[k] * fx) * fy;
    const x = (mix(0) + 0.5) / bin - 0.5, y = (mix(1) + 0.5) / bin - 0.5, x0 = Math.floor(x), y0 = Math.floor(y); if (!(x0 >= 0 && y0 >= 0 && x0 < w - 1 && y0 < h - 1)) continue;
    const u = x - x0, v = y - y0, k = y0 * w + x0; out[py * N + px] = (data[k] * (1 - u) + data[k + 1] * u) * (1 - v) + (data[k + w] * (1 - u) + data[k + w + 1] * u) * v;
  }
  return out;
}
