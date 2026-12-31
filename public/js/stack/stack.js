// Shift-and-stack for a cube of exposures, with typed arrays only: no imports, so it runs in Node, a browser page or a Web Worker.
//
// The idea: a faint moving object is lost in the noise of every exposure. Slide each exposure back along a guessed
// motion so the object stays on one pixel, add them up, and it rises out of the noise by the square root of the number of exposures.
// Stars do not move, so they must be removed first or they smear into streaks that swamp everything.

export const ZEROPOINT = 20.44;   // TESS magnitude that gives 1 electron per second (TESS Instrument Handbook)
export const ARCSEC_PER_PX = 21;

/** Median of the first n values of a, by quickselect. Reorders a. */
export function select(a, n = a.length, k = n >> 1) {
  let lo = 0, hi = n - 1;
  while (hi > lo) {
    const p = a[(lo + hi) >> 1]; let i = lo, j = hi;
    while (i <= j) { while (a[i] < p) i++; while (a[j] > p) j--; if (i <= j) { const t = a[i]; a[i] = a[j]; a[j] = t; i++; j--; } }
    if (k <= j) hi = j; else if (k >= i) lo = i; else break;
  }
  return a[k];
}
/** Median and robust scatter (1.4826 x median absolute deviation) of the first n values of scratch. Reorders it. */
function spread(scratch, n) {
  if (!n) return [0, 0];
  const m = select(scratch, n); for (let i = 0; i < n; i++) scratch[i] = Math.abs(scratch[i] - m);
  return [m, 1.4826 * select(scratch, n)];
}

/** A point source's light, split over pixels: Gaussian of width sigma (pixels) centred at fx, fy inside the central pixel, on a (2R+1)-square stamp. */
export function psfStamp(sigma, fx = 0, fy = 0, R = 3) {
  const erf = (x) => { const t = 1 / (1 + 0.3275911 * Math.abs(x)), y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x); return x < 0 ? -y : y; };
  const part = (c) => Array.from({ length: 2 * R + 1 }, (_, i) => 0.5 * (erf((i - R + 0.5 - c) / (Math.SQRT2 * sigma)) - erf((i - R - 0.5 - c) / (Math.SQRT2 * sigma))));
  const gx = part(fx), gy = part(fy), k = new Float32Array((2 * R + 1) ** 2);
  for (let j = 0; j <= 2 * R; j++) for (let i = 0; i <= 2 * R; i++) k[j * (2 * R + 1) + i] = gx[i] * gy[j];
  return k;
}

/**
 * Add a made-up moving point source to raw exposures, to test what the search can find.
 * mag: TESS magnitude. x0, y0: pixel position at time t0. vx, vy: pixels per day. Changes flux in place.
 */
export function plant(cube, { mag, x0, y0, vx, vy, t0, sigma = 0.7 }) {
  const { nx, ny, n, time, flux } = cube, P = nx * ny, F = 10 ** (-0.4 * (mag - ZEROPOINT)), R = 3;
  for (let f = 0; f < n; f++) {
    const x = x0 + vx * (time[f] - t0), y = y0 + vy * (time[f] - t0), cx = Math.round(x), cy = Math.round(y);
    if (cx < -R || cy < -R || cx >= nx + R || cy >= ny + R) continue;
    const k = psfStamp(sigma, x - cx, y - cy, R);
    for (let j = -R; j <= R; j++) for (let i = -R; i <= R; i++) { const X = cx + i, Y = cy + j; if (X >= 0 && Y >= 0 && X < nx && Y < ny) flux[f * P + Y * nx + X] += F * k[(j + R) * (2 * R + 1) + i + R]; }
  }
}

/**
 * Remove everything that does not move, and work out how much each pixel of each exposure can be trusted.
 *
 * cube: { nx, ny, n, time, quality, flux } as CubeReader gives it.
 * badBits   exposures with any of these QUALITY bits are dropped (0 keeps all).
 * star      'median': subtract each pixel's median over the whole sector. 'running': subtract a running median in time
 *           (window days wide), which also follows slow drifts. 'none': leave the stars in.
 * inner     leave the images within this many days of the moment itself out of the running median, so that a slow object is not subtracted from itself.
 * spike     drop exposures whose noise is more than this many times the typical exposure's (0 keeps all).
 * weights   true: weight every pixel of every exposure by 1/variance. false: plain sum.
 * clip      ignore single pixels more than this many sigma from zero (0 keeps all). Removes cosmic rays and bright asteroids, and anything else visible in one exposure.
 * psf       width in pixels of the Gaussian used as the matched filter (0 for none).
 * mesh      subtract a smooth surface from each exposure after the stars are gone, fitted on mesh x mesh blocks (0 for a single level).
 * Returns { A, B, t, n, nx, ny, t0, frames, ... }: A is signal/variance and B is 1/variance, both already matched-filtered, for the kept exposures only.
 */
export function clean(cube, { badBits = 0, star = 'running', window = 4, inner = 0, spike = 3, weights = true, clip = 0, psf = 0.8, hat = false, mesh = 3, t0 = null } = {}) {
  const { nx, ny, time, quality } = cube, P = nx * ny, started = Date.now();
  // 1. Which exposures to use at all.
  let keep = [];
  // Pixels past the edge of the detector are blank (or zero) in every image. They carry no weight anywhere below.
  const blank = new Uint8Array(P).fill(1); for (let f = 0; f < cube.n; f += Math.max(1, cube.n >> 5)) for (let i = 0; i < P; i++) { const v = cube.flux[f * P + i]; if (v === v && v !== 0) blank[i] = 0; }
  const live = []; for (let i = 0; i < P; i++) if (!blank[i]) live.push(i); if (live.length < 200) throw new Error('almost all of this patch lies outside the detector');
  for (let f = 0; f < cube.n; f++) { if (!(time[f] === time[f] && time[f] > 0) || (quality[f] & badBits)) continue; let some = 0; for (let q = 0; q < live.length; q += 7) { const v = cube.flux[f * P + live[q]]; if (v === v && v !== 0) some++; } if (some * 7 > live.length * 0.5) keep.push(f); }
  let n = keep.length; const d = new Float32Array(n * P), scratch = new Float32Array(Math.max(P, n));
  // 2. Take off each exposure's sky level: the median pixel.
  const sky = new Float32Array(n);
  for (let k = 0; k < n; k++) { const src = cube.flux.subarray(keep[k] * P, keep[k] * P + P); let q = 0; for (const i of live) if (src[i] === src[i]) scratch[q++] = src[i]; const m = sky[k] = select(scratch, q); for (let i = 0; i < P; i++) d[k * P + i] = blank[i] ? 0 : src[i] - m; }
  const t = Float64Array.from(keep, (f) => time[f]);
  // 3. Take off what stays put: each pixel's own typical value.
  if (star === 'median') {
    for (const i of live) { let q = 0; for (let k = 0; k < n; k++) { const v = d[k * P + i]; if (v === v) scratch[q++] = v; } const m = q ? select(scratch, q) : 0; for (let k = 0; k < n; k++) d[k * P + i] -= m; }
  } else if (star === 'running') {
    // Medians at knots a quarter-window apart, joined by straight lines: close to a true running median at a fraction of the cost.
    const half = window / 2, step = inner ? inner / 2 : window / 4, knots = []; for (let x = t[0]; x < t[n - 1] + step; x += step) knots.push(x);
    const lo = new Int32Array(knots.length), hi = new Int32Array(knots.length);
    for (let j = 0, a = 0, b = 0; j < knots.length; j++) { while (a < n && t[a] < knots[j] - half) a++; while (b < n && t[b] <= knots[j] + half) b++; lo[j] = a; hi[j] = b; }
    const base = new Float32Array(knots.length);
    for (const i of live) {
      for (let j = 0; j < knots.length; j++) { let m = 0; for (let k = lo[j]; k < hi[j]; k++) if (!inner || Math.abs(t[k] - knots[j]) >= inner) { const v = d[k * P + i]; if (v === v) scratch[m++] = v; } base[j] = m > 4 ? select(scratch, m) : NaN; }
      for (let j = 0; j < knots.length; j++) if (base[j] !== base[j]) { let q = j; while (q < knots.length && base[q] !== base[q]) q++; base[j] = q < knots.length ? base[q] : (j ? base[j - 1] : 0); }
      for (let k = 0, j = 0; k < n; k++) { while (j < knots.length - 2 && t[k] >= knots[j + 1]) j++; const u = Math.min(1, Math.max(0, (t[k] - knots[j]) / step)); d[k * P + i] -= base[j] * (1 - u) + base[Math.min(knots.length - 1, j + 1)] * u; }
    }
  }
  // 4. What is left of the sky in each exposure: a level, or a smooth surface through block medians. Then that exposure's noise.
  const noise = new Float32Array(n), G = mesh, block = new Float32Array(G * G);
  for (let k = 0; k < n; k++) {
    const img = d.subarray(k * P, k * P + P);
    if (G > 1) {
      for (let gy = 0; gy < G; gy++) for (let gx = 0; gx < G; gx++) { let m = 0; const x1 = Math.floor(((gx + 1) * nx) / G), y1 = Math.floor(((gy + 1) * ny) / G); for (let y = Math.floor((gy * ny) / G); y < y1; y++) for (let x = Math.floor((gx * nx) / G); x < x1; x++) { const i = y * nx + x; if (!blank[i] && img[i] === img[i]) scratch[m++] = img[i]; } block[gy * G + gx] = m > 8 ? select(scratch, m) : 0; }
      for (let y = 0; y < ny; y++) { const v = Math.min(G - 1, Math.max(0, ((y + 0.5) / ny) * G - 0.5)), j = Math.min(G - 2, Math.floor(v)), fy = v - j; for (let x = 0; x < nx; x++) { const u = Math.min(G - 1, Math.max(0, ((x + 0.5) / nx) * G - 0.5)), i = Math.min(G - 2, Math.floor(u)), fx = u - i; img[y * nx + x] -= (block[j * G + i] * (1 - fx) + block[j * G + i + 1] * fx) * (1 - fy) + (block[(j + 1) * G + i] * (1 - fx) + block[(j + 1) * G + i + 1] * fx) * fy; } }
    }
    let q = 0; for (const i of live) if (img[i] === img[i]) scratch[q++] = img[i]; const [m, s] = spread(scratch, q); for (const i of live) img[i] -= m; noise[k] = s;
  }
  // 5. Drop exposures far noisier than the rest (scattered light from the Earth and Moon, pointing trouble).
  scratch.set(noise); const typical = select(scratch, n), used = [];
  for (let k = 0; k < n; k++) if (noise[k] > 0 && (!spike || noise[k] < spike * typical)) used.push(k);
  // 6. Each pixel's own noise relative to its exposures': pixels under bright stars never settle down.
  const rel = new Float32Array(P).fill(1);
  if (weights) {
    for (const i of live) { let m = 0; for (const k of used) { const v = d[k * P + i]; if (v === v) scratch[m++] = Math.abs(v / noise[k]); } rel[i] = m ? Math.max(0.5, 1.4826 * select(scratch, m)) : 1; }
    live.forEach((i, q) => { scratch[q] = rel[i]; }); const mid = select(scratch, live.length); for (let i = 0; i < P; i++) rel[i] = Math.max(1, rel[i] / mid);
  }
  // 7. Signal over variance (A) and one over variance (B), then the matched filter: A with the PSF, B with its square.
  const N = used.length, A = new Float32Array(N * P), B = new Float32Array(N * P), tt = new Float64Array(N), frames = new Int32Array(N), sig = new Float32Array(N); let clipped = 0;
  const ref = t0 ?? (t[0] + t[n - 1]) / 2, R = psf > 0 ? (hat ? 3 : 2) : 0, ker = psf > 0 ? psfStamp(psf, 0, 0, R) : new Float32Array([1]), tmpA = new Float32Array(P), tmpB = new Float32Array(P), S = 2 * R + 1;
  // A zero-sum filter (the PSF minus its own mean) ignores any smooth glow left under the object.
  if (hat && R) { let m = 0; for (const v of ker) m += v; m /= ker.length; for (let i = 0; i < ker.length; i++) ker[i] -= m; }
  for (let j = 0; j < N; j++) {
    const k = used[j], s = weights ? noise[k] : typical; tt[j] = t[k] - ref; frames[j] = keep[k]; sig[j] = noise[k];
    for (let i = 0; i < P; i++) { const v = d[k * P + i], e = s * rel[i]; if (blank[i] || v !== v || (clip && Math.abs(v) > clip * e)) { tmpA[i] = 0; tmpB[i] = 0; if (!blank[i]) clipped++; } else { const w = 1 / (e * e); tmpA[i] = v * w; tmpB[i] = w; } }
    const oa = A.subarray(j * P, j * P + P), ob = B.subarray(j * P, j * P + P);
    if (!R) { oa.set(tmpA); ob.set(tmpB); continue; }
    for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
      let a = 0, b = 0;
      for (let v = -R; v <= R; v++) { const Y = y + v; if (Y < 0 || Y >= ny) continue; for (let u = -R; u <= R; u++) { const X = x + u; if (X < 0 || X >= nx) continue; const w = ker[(v + R) * S + u + R], q = Y * nx + X; a += w * tmpA[q]; b += w * w * tmpB[q]; } }
      oa[y * nx + x] = a; ob[y * nx + x] = b;
    }
  }
  return { A, B, t: tt, n: N, nx, ny, t0: ref, frames, noise: sig, typicalNoise: typical, sky, rel, dropped: { quality: cube.n - keep.length, spike: n - N }, clipped, residual: d, residualFrames: keep, blank, ms: Date.now() - started };
}

/** Whole-pixel shifts for a straight path: vx, vy in pixels per day. */
export function shifts(c, vx, vy, dx = new Int16Array(c.n), dy = new Int16Array(c.n)) {
  for (let f = 0; f < c.n; f++) { dx[f] = Math.round(vx * c.t[f]); dy[f] = Math.round(vy * c.t[f]); }
  return [dx, dy];
}

/**
 * Add the exposures up along one path. dx, dy say where an object that sits at (x, y) at the reference time is in each exposure: (x + dx, y + dy).
 * Fills sumA and sumB (each nx*ny), indexed by position at the reference time.
 */
export function stack(c, dx, dy, sumA, sumB) {
  const { A, B, nx, ny, n } = c, P = nx * ny; sumA.fill(0); sumB.fill(0);
  for (let f = 0; f < n; f++) {
    const sx = dx[f], sy = dy[f], x0 = sx < 0 ? -sx : 0, x1 = sx > 0 ? nx - sx : nx, y0 = sy < 0 ? -sy : 0, y1 = sy > 0 ? ny - sy : ny, base = f * P;
    for (let y = y0; y < y1; y++) { let o = y * nx + x0, i = base + (y + sy) * nx + x0 + sx; for (const end = y * nx + x1; o < end; o++, i++) { sumA[o] += A[i]; sumB[o] += B[i]; } }
  }
}
/** The same with part-pixel shifts (four-pixel interpolation): about four times slower, used to refine a candidate. sx, sy are real numbers. */
export function stackFine(c, sx, sy, sumA, sumB) {
  const { A, B, nx, ny, n } = c, P = nx * ny; sumA.fill(0); sumB.fill(0);
  for (let f = 0; f < n; f++) {
    const ix = Math.floor(sx[f]), iy = Math.floor(sy[f]), fx = sx[f] - ix, fy = sy[f] - iy, w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy, base = f * P;
    const x0 = Math.max(0, -ix), x1 = Math.min(nx, nx - ix - 1), y0 = Math.max(0, -iy), y1 = Math.min(ny, ny - iy - 1);
    for (let y = y0; y < y1; y++) { let o = y * nx + x0, i = base + (y + iy) * nx + x0 + ix; for (const end = y * nx + x1; o < end; o++, i++) { sumA[o] += w00 * A[i] + w10 * A[i + 1] + w01 * A[i + nx] + w11 * A[i + nx + 1]; sumB[o] += w00 * B[i] + w10 * B[i + 1] + w01 * B[i + nx] + w11 * B[i + nx + 1]; } }
  }
}

/** Signal-to-noise map from the two sums. Pixels covered by less than `cover` of the best-covered pixel's weight are left at zero. Returns the map's own robust scatter, which is 1 when the noise model is right. */
export function snrMap(sumA, sumB, out, scratch, cover = 0.5, normalise = true) {
  let top = 0; const P = sumA.length; for (let i = 0; i < P; i++) if (sumB[i] > top) top = sumB[i];
  let m = 0; const floor = cover * top;
  for (let i = 0; i < P; i++) { if (sumB[i] > floor) { out[i] = sumA[i] / Math.sqrt(sumB[i]); scratch[m++] = out[i]; } else out[i] = 0; }
  const [mid, sd] = spread(scratch, m);
  if (normalise && sd > 0) for (let i = 0; i < P; i++) if (sumB[i] > floor) out[i] = (out[i] - mid) / sd;
  return { mid, sd, covered: m };
}

/** Trial velocities on a hexagonal grid, in pixels per day. speed range in arcsec per hour; step in pixels per day; optional direction (degrees, in pixel axes) and half-width. */
export function velocityGrid({ min = 0, max = 6, step, towards = null, within = 180 }) {
  const k = 24 / ARCSEC_PER_PX, lo = min * k, hi = max * k, out = [], rows = Math.ceil(hi / (step * Math.sqrt(3) / 2));
  for (let j = -rows; j <= rows; j++) for (let i = -Math.ceil(hi / step) - 1; i <= Math.ceil(hi / step) + 1; i++) {
    const vx = (i + (j & 1 ? 0.5 : 0)) * step, vy = j * step * Math.sqrt(3) / 2, v = Math.hypot(vx, vy);
    if (v < lo - 1e-9 || v > hi + 1e-9) continue;
    if (towards !== null && v > 0) { const a = Math.atan2(vy, vx) * 180 / Math.PI, off = Math.abs(((a - towards + 540) % 360) - 180); if (off > within) continue; }
    out.push([vx, vy]);
  }
  return out;
}

/**
 * Try every velocity; remember, for each pixel, the best signal-to-noise seen and which velocity gave it.
 * Returns { best, which, ms, perPath }.
 */
export function search(c, velocities, { cover = 0.5, onProgress = null } = {}) {
  const P = c.nx * c.ny, sumA = new Float32Array(P), sumB = new Float32Array(P), snr = new Float32Array(P), scratch = new Float32Array(P), best = new Float32Array(P).fill(-Infinity), which = new Int32Array(P).fill(-1), dx = new Int16Array(c.n), dy = new Int16Array(c.n), started = Date.now();
  for (let v = 0; v < velocities.length; v++) {
    shifts(c, velocities[v][0], velocities[v][1], dx, dy); stack(c, dx, dy, sumA, sumB); snrMap(sumA, sumB, snr, scratch, cover);
    for (let i = 0; i < P; i++) if (snr[i] > best[i]) { best[i] = snr[i]; which[i] = v; }
    if (onProgress && v % 500 === 0) onProgress(v, velocities.length);
  }
  const ms = Date.now() - started;
  return { best, which, ms, perPath: ms / velocities.length };
}

/** Local peaks of the best-S/N map, strongest first, at least `apart` pixels from a stronger one. */
export function peaks(found, velocities, nx, ny, { limit = 5, apart = 4, max = 20 } = {}) {
  const { best, which } = found, list = [];
  for (let y = 1; y < ny - 1; y++) for (let x = 1; x < nx - 1; x++) { const i = y * nx + x, v = best[i]; if (v < limit) continue; if (v >= best[i - 1] && v >= best[i + 1] && v >= best[i - nx] && v >= best[i + nx]) list.push({ x, y, snr: v, vx: velocities[which[i]][0], vy: velocities[which[i]][1] }); }
  list.sort((a, b) => b.snr - a.snr); const out = [];
  for (const p of list) { if (out.length >= max) break; if (!out.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < apart)) out.push(p); }
  return out;
}

/** Stack one straight path with part-pixel shifts and report the peak near (x, y): refined position, S/N, flux and TESS magnitude. */
export function measure(c, vx, vy, x, y, reach = 2) {
  const P = c.nx * c.ny, sumA = new Float32Array(P), sumB = new Float32Array(P), snr = new Float32Array(P), scratch = new Float32Array(P);
  const sx = Float64Array.from(c.t, (t) => vx * t), sy = Float64Array.from(c.t, (t) => vy * t);
  stackFine(c, sx, sy, sumA, sumB); const norm = snrMap(sumA, sumB, snr, scratch);
  let bx = Math.round(x), by = Math.round(y), top = -Infinity;
  for (let j = -reach; j <= reach; j++) for (let i = -reach; i <= reach; i++) { const X = Math.round(x) + i, Y = Math.round(y) + j; if (X < 0 || Y < 0 || X >= c.nx || Y >= c.ny) continue; if (snr[Y * c.nx + X] > top) { top = snr[Y * c.nx + X]; bx = X; by = Y; } }
  const i = by * c.nx + bx, flux = sumB[i] > 0 ? sumA[i] / sumB[i] : NaN;
  // Centroid on the 3x3 around the peak, for a position finer than a pixel.
  let sw = 0, cx = 0, cy = 0; for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) { const X = bx + u, Y = by + v; if (X < 0 || Y < 0 || X >= c.nx || Y >= c.ny) continue; const w = Math.max(0, snr[Y * c.nx + X]); sw += w; cx += w * X; cy += w * Y; }
  return { x: sw ? cx / sw : bx, y: sw ? cy / sw : by, snr: top, flux, mag: flux > 0 ? ZEROPOINT - 2.5 * Math.log10(flux) : NaN, mapScatter: norm.sd, map: snr };
}

/** Add neighbouring exposures of a cleaned cube together, b at a time, without shifting. Safe while the object moves under half a pixel in b exposures. */
export function binCube(c, b, cadence) {
  if (b <= 1) return c;
  // Half a cadence of slack when grouping: barycentric times are not quite evenly spaced.
  const P = c.nx * c.ny, group = []; let start = -Infinity;
  for (let f = 0; f < c.n; f++) { if (c.t[f] - start >= (b - 0.5) * cadence)  { group.push([]); start = c.t[f]; } group.at(-1).push(f); }
  const n = group.length, A = new Float32Array(n * P), B = new Float32Array(n * P), t = new Float64Array(n);
  for (let j = 0; j < n; j++) { const oa = A.subarray(j * P, j * P + P), ob = B.subarray(j * P, j * P + P); let s = 0; for (const f of group[j]) { const a = c.A.subarray(f * P, f * P + P), q = c.B.subarray(f * P, f * P + P); for (let i = 0; i < P; i++) { oa[i] += a[i]; ob[i] += q[i]; } s += c.t[f]; } t[j] = s / group[j].length; }
  return { ...c, A, B, t, n, binned: b };
}

/**
 * Which way a distant body seems to slide, in pixel axes (degrees from +x towards +y): nearly all of its motion is the Earth's own, seen backwards.
 * jd: Julian Date of the middle of the observation. toPix from projector() in cube.js. Also gives the place's ecliptic longitude and latitude.
 */
export function drift(toPix, ra, dec, jd) {
  const D = Math.PI / 180, e = 23.4392911 * D, a = ra * D, d = dec * D, ce = Math.cos(e), se = Math.sin(e);
  const x = Math.cos(d) * Math.cos(a), y = Math.cos(d) * Math.sin(a), z = Math.sin(d), u = [x, y * ce + z * se, z * ce - y * se];   // the place as a direction, in ecliptic axes
  const n = jd - 2451545, g = (357.528 + 0.9856003 * n) * D, L = (280.46 + 0.9856474 * n + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g) + 180) * D, v = [-Math.sin(L), Math.cos(L), 0];   // the Earth moves at right angles to its place seen from the Sun
  const along = v[0] * u[0] + v[1] * u[1] + v[2] * u[2], step = u.map((q, i) => q - 1e-4 * (v[i] - along * q)), back = ([p, q, r]) => { const Y = q * ce - r * se, Z = q * se + r * ce; return [((Math.atan2(Y, p) / D) + 360) % 360, Math.asin(Z / Math.hypot(p, Y, Z)) / D]; };
  const p0 = toPix(...back(u)), p1 = toPix(...back(step));
  return { angle: Math.atan2(p1[1] - p0[1], p1[0] - p0[0]) / D, lon: ((Math.atan2(u[1], u[0]) / D) + 360) % 360, lat: Math.asin(u[2]) / D };
}

/**
 * The whole blind search. Slow trial motions use exposures added together in time first (binCube), so the work is roughly
 * proportional to speed. cadence: days between exposures. smear: how far (pixels) an object may move within one added-up group.
 * Returns { best, vx, vy, ms, work }: for every pixel the highest S/N over all velocities and the velocity that gave it.
 */
export function searchTiered(c, velocities, cadence, { smear = 0.5, cover = 0.5, maxBin = 48 } = {}) {
  const P = c.nx * c.ny, best = new Float32Array(P).fill(-Infinity), vx = new Float32Array(P), vy = new Float32Array(P), tiers = new Map(), started = Date.now(); let work = 0;
  for (const v of velocities) { const b = Math.max(1, Math.min(maxBin, Math.floor(smear / (Math.hypot(v[0], v[1]) * cadence + 1e-9)))); (tiers.get(b) || tiers.set(b, []).get(b)).push(v); }
  for (const [b, list] of tiers) {
    const cb = binCube(c, b, cadence), r = search(cb, list, { cover }); work += list.length * cb.n;
    for (let i = 0; i < P; i++) if (r.best[i] > best[i]) { best[i] = r.best[i]; vx[i] = list[r.which[i]][0]; vy[i] = list[r.which[i]][1]; }
  }
  return { best, vx, vy, ms: Date.now() - started, work, tiers: tiers.size };
}

// ---------- Judging what was found ----------

/** Only some of the exposures: keep(t) says which, t in days from the reference time. */
export function part(c, keep) {
  const P = c.nx * c.ny, idx = []; for (let f = 0; f < c.n; f++) if (keep(c.t[f])) idx.push(f);
  const A = new Float32Array(idx.length * P), B = new Float32Array(idx.length * P); idx.forEach((f, j) => { A.set(c.A.subarray(f * P, f * P + P), j * P); B.set(c.B.subarray(f * P, f * P + P), j * P); });
  return { ...c, A, B, t: Float64Array.from(idx, (f) => c.t[f]), n: idx.length };
}
/** Signal over noise along one path, in equal slices of time: an object shines in all of them, a one-off flash in one. */
export function slices(c, p, count = 8, scatter = 1) {
  const from = c.t[0], step = (c.t[c.n - 1] - from) / count || 1, a = new Float64Array(count), b = new Float64Array(count), { nx, ny } = c, P = nx * ny;
  for (let f = 0; f < c.n; f++) {
    const x = p.x + p.vx * c.t[f], y = p.y + p.vy * c.t[f], ix = Math.floor(x), iy = Math.floor(y), k = Math.min(count - 1, Math.floor((c.t[f] - from) / step)); if (ix < 0 || iy < 0 || ix >= nx - 1 || iy >= ny - 1) continue;
    const fx = x - ix, fy = y - iy, i = f * P + iy * nx + ix; for (const [w, o] of [[(1 - fx) * (1 - fy), 0], [fx * (1 - fy), 1], [(1 - fx) * fy, nx], [fx * fy, nx + 1]]) { a[k] += w * c.A[i + o]; b[k] += w * c.B[i + o]; }
  }
  return Array.from(a, (v, k) => ({ t: from + (k + 0.5) * step, snr: b[k] > 0 ? v / Math.sqrt(b[k]) / scatter : null, flux: b[k] > 0 ? v / b[k] : null, err: b[k] > 0 ? scatter / Math.sqrt(b[k]) : null }));
}
/** How the signal fades when the assumed speed is wrong, along the direction of motion: [speed offset in arcsec per hour, S/N]. */
export function focus(c, p, scale = ARCSEC_PER_PX, reach = 0.3, steps = 6) {
  const v = Math.hypot(p.vx, p.vy) || 1, ux = p.vx / v, uy = p.vy / v, k = scale / 24;
  return Array.from({ length: 2 * steps + 1 }, (_, i) => { const d = ((i - steps) / steps) * reach; return [d * k, measure(c, p.vx + ux * d, p.vy + uy * d, p.x, p.y, 1).snr]; });
}
/** Pixels within two of a star brighter than mag, from the summed 3 x 3 pixels of the average image. */
export function glare(mean, nx, ny, mag) {
  const out = new Uint8Array(nx * ny), top = 10 ** (-0.4 * (mag - ZEROPOINT));
  for (let y = 1; y < ny - 1; y++) for (let x = 1; x < nx - 1; x++) { let s = 0; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) s += mean[(y + b) * nx + x + a]; if (!(s > top)) continue; for (let v = -2; v <= 2; v++) for (let u = -2; u <= 2; u++) if (x + u >= 0 && y + v >= 0 && x + u < nx && y + v < ny) out[(y + v) * nx + x + u] = 1; }
  return out;
}
/**
 * The signal from only those images in which the object was clear of bright stars, and the share of the trust they carry. Nearly every path crosses
 * a star at some time, so crossing one proves nothing; what matters is whether the light is still there when the star is not.
 */
export function clearOf(c, p, glared, scatter = 1) {
  const { nx, ny } = c, P = nx * ny; let a = 0, b = 0, all = 0;
  for (let f = 0; f < c.n; f++) {
    const x = p.x + p.vx * c.t[f], y = p.y + p.vy * c.t[f], ix = Math.floor(x), iy = Math.floor(y); if (ix < 0 || iy < 0 || ix >= nx - 1 || iy >= ny - 1) continue;
    const fx = x - ix, fy = y - iy, i = f * P + iy * nx + ix, hit = glared[Math.round(y) * nx + Math.round(x)]; for (const [w, o] of [[(1 - fx) * (1 - fy), 0], [fx * (1 - fy), 1], [(1 - fx) * fy, nx], [fx * fy, nx + 1]]) { all += w * c.B[i + o]; if (!hit) { a += w * c.A[i + o]; b += w * c.B[i + o]; } }
  }
  return { snr: b > 0 ? a / Math.sqrt(b) / scatter : 0, share: all > 0 ? b / all : 0 };
}
/** In how many of the images, as a share, the object is bright enough to be seen by itself. */
export function plainlySeen(c, p, clip = 5) {
  const { nx, ny } = c, P = nx * ny, at = new Map(c.residualFrames.map((f, i) => [f, i])); let hit = 0, all = 0;
  for (let f = 0; f < c.n; f++) { const x = Math.round(p.x + p.vx * c.t[f]), y = Math.round(p.y + p.vy * c.t[f]); if (x < 0 || y < 0 || x >= nx || y >= ny) continue; all++; const i = y * nx + x; if (c.residual[at.get(c.frames[f]) * P + i] > clip * c.noise[f] * c.rel[i]) hit++; }
  return all ? hit / all : 0;
}
/** Sharpen a peak: speeds around it at a quarter of the grid step, with part-pixel shifts. */
export function refine(c, p, step) {
  let best = null;
  for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) { const vx = p.vx + (i * step) / 4, vy = p.vy + (j * step) / 4, m = measure(c, vx, vy, p.x, p.y); if (!best || m.snr > best.snr) best = { ...m, vx, vy }; }
  return best;
}

/** Blot out everything within r pixels of one object's track, so that a second search is not misled by paths that cross it. */
export function without(c, p, r = 3.5) {
  const { nx, ny } = c, P = nx * ny, A = Float32Array.from(c.A), B = Float32Array.from(c.B), k = Math.ceil(r);
  for (let f = 0; f < c.n; f++) { const x = p.x + p.vx * c.t[f], y = p.y + p.vy * c.t[f]; for (let v = -k; v <= k; v++) for (let u = -k; u <= k; u++) { const X = Math.round(x) + u, Y = Math.round(y) + v; if (X < 0 || Y < 0 || X >= nx || Y >= ny || Math.hypot(X - x, Y - y) > r) continue; A[f * P + Y * nx + X] = 0; B[f * P + Y * nx + X] = 0; } }
  return { ...c, A, B };
}
/** Signal in the first and second half of the time, and the share of the trust (weight) each half carries; an object can drift out of the patch. */
export function halves(list) {
  const k = list.length >> 1, sum = (a) => { let w = 0, s = 0; for (const q of a) if (q.err > 0) { w += 1 / q.err ** 2; s += q.flux / q.err ** 2; } return { w, snr: w ? s / Math.sqrt(w) : 0 }; }, a = sum(list.slice(0, k)), b = sum(list.slice(k)), t = a.w + b.w || 1;
  return [a, b].map((q) => ({ snr: q.snr, share: q.w / t }));
}

// strong, look: times the noise. faded: any part of the time should give its fair share of the signal; under this fraction of it, something else is going on.
export const RULES = { strong: 12, look: 8, faded: 0.57, slow: 0.4, star: 14 };
/**
 * What to call a peak. Each reason says why it may not be real. s: { snr, halves (see above), speed (arcsec per hour), clear (see clearOf) }.
 *   'strong'  stands clear of everything star residuals have produced in tests      'possible'  needs a second look in other data
 *   'doubtful' something about it points to a star, a flash or another object's track
 */
export function grade(s) {
  const why = [], [a, b] = s.halves, fair = (q) => q.snr >= RULES.faded * s.snr * Math.sqrt(q.share);
  if (Math.min(a.share, b.share) < 0.12) why.push('It was inside this patch for only half of the time or less, so there is no telling whether it shone throughout. Search a larger patch around it.');
  else if (!s.halves.every(fair)) why.push('Almost all of its light comes from one half of the observation. A real object shines in both.');
  if (s.speed < RULES.slow) why.push('It hardly moves. At this speed, left-over starlight looks the same.');
  if (s.clear && s.clear.share < 0.2) why.push(`Bright stars lie under almost all of its path, and their light is never removed perfectly.`);
  else if (s.clear && !fair(s.clear)) why.push('Its light fades when it is clear of the bright stars on its path. That points to left-over starlight.');
  return { grade: s.snr < RULES.look ? 'none' : why.length ? 'doubtful' : s.snr >= RULES.strong ? 'strong' : 'possible', why };
}

/**
 * Distance at which a body on a circular orbit, seen opposite the Sun, drifts at this speed (arcsec per hour): the Earth's own motion
 * causes nearly all of it. In astronomical units; rough, because TESS also looks well away from that point.
 */
export function distance(speed) {
  // Earth moves at 1, the body at 1/sqrt(r); the gap r - 1 turns the difference into an angle. 147.8 arcsec/h is one radian per year/2π.
  const rate = (r) => (147.84 * (1 - 1 / Math.sqrt(r))) / (r - 1); if (!(speed > 0) || speed > rate(1.2)) return null;
  let lo = 1.2, hi = 5000; if (speed < rate(hi)) return null; for (let i = 0; i < 60; i++) { const m = Math.sqrt(lo * hi); if (rate(m) > speed) lo = m; else hi = m; } return lo;
}
