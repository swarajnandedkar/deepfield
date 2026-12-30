// Finds what differs between two aligned images of the same sky: things that appeared, vanished, moved, or changed brightness.
const median = (a) => { if (!a.length) return NaN; const s = Float64Array.from(a).sort(), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/** Rescale to "sigmas above the background", so plates, CCDs and radio maps can share one scale. */
export function normalise(a) {
  const s = []; for (let i = 0; i < a.length; i += 3) if (a[i] === a[i]) s.push(a[i]); if (s.length < 200) return null;
  s.sort((x, y) => x - y); const q = (f) => s[Math.min(s.length - 1, Math.floor(f * s.length))], mid = q(0.5), noise = (mid - q(0.16)) || (q(0.84) - mid) || Math.abs(mid) * 1e-3 || 1, out = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = (a[i] - mid) / noise;
  return { z: out, top: Math.max(12, (q(0.998) - mid) / noise), filled: s.length / Math.ceil(a.length / 3), mid, noise };
}
export function blur(a, N, r = 1.2) {
  const R = Math.ceil(r * 2.5), k = Array.from({ length: 2 * R + 1 }, (_, i) => Math.exp(-((i - R) ** 2) / (2 * r * r))), pass = (src, dx, dy) => { const out = new Float32Array(N * N); for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { let s = 0, w = 0; for (let i = -R; i <= R; i++) { const u = x + i * dx, v = y + i * dy; if (u < 0 || v < 0 || u >= N || v >= N) continue; const q = src[v * N + u]; if (q === q) { s += q * k[i + R]; w += k[i + R]; } } out[y * N + x] = w > 0 && src[y * N + x] === src[y * N + x] ? s / w : NaN; } return out; };
  return pass(pass(a, 1, 0), 0, 1);
}
/** Point-like sources: local peaks, with a centroid, a background-subtracted flux and a signal-to-noise ratio. */
export function sources(z, N, { limit = 6, max = 500, radius = 3.5 } = {}) {
  const b = blur(z, N), sample = []; for (let i = 0; i < b.length; i += 7) if (b[i] === b[i]) sample.push(b[i]); const m = median(sample), sd = 1.4826 * median(sample.map((v) => Math.abs(v - m))) || 1, found = [], E = 8, I = Math.ceil(radius) + 4;
  for (let y = E; y < N - E; y++) for (let x = E; x < N - E; x++) {
    const i = y * N + x, v = b[i]; if (!(v > m + limit * sd)) continue;
    let peak = true; for (let j = -3; j <= 3 && peak; j++) for (let k = -3; k <= 3; k++) { const w = b[i + j * N + k]; if (w !== w || w > v || (w === v && (j < 0 || (j === 0 && k < 0)))) { peak = false; break; } } if (!peak) continue;
    const ring = []; for (let j = -I; j <= I; j++) for (let k = -I; k <= I; k++) { const r = Math.hypot(j, k); if (r > radius + 2 && r <= I && y + j >= 0 && y + j < N && x + k >= 0 && x + k < N) { const w = z[i + j * N + k]; if (w === w) ring.push(w); } }
    const bg = median(ring); let f = 0, n = 0, sx = 0, sy = 0, sw = 0; for (let j = -4; j <= 4; j++) for (let k = -4; k <= 4; k++) if (Math.hypot(j, k) <= radius) { const w = z[i + j * N + k] - bg; if (w !== w) continue; f += w; n++; if (w > 0 && Math.hypot(j, k) <= 2.5) { sx += w * k; sy += w * j; sw += w; } }
    if (f > 0 && sw > 0) found.push({ x: x + sx / sw, y: y + sy / sw, flux: f, snr: f / Math.sqrt(n) / Math.max(1, sd * 2), peak: v - m });
  }
  found.sort((p, q) => q.flux - p.flux);
  // Around very bright stars, plates and CCDs show spikes and halos; ignore faint "sources" there.
  const keep = []; for (const s of found) { if (keep.length >= max) break; if (!keep.some((k) => k.flux > s.flux * 40 && Math.hypot(k.x - s.x, k.y - s.y) < 10 + 4 * Math.log10(k.flux / s.flux))) keep.push(s); }
  return keep;
}
const nearest = (s, list, r) => { let best = null, d = r; for (const t of list) { const q = Math.hypot(t.x - s.x, t.y - s.y); if (q < d) { d = q; best = t; } } return best; };

/** The small leftover offset between two images, from the sources they share. Null when too few agree. */
export function offset(A, B, reach = 5) {
  const top = A.slice(0, 150), bins = new Map(); for (const a of top) for (const b of B) { const dx = b.x - a.x, dy = b.y - a.y; if (Math.abs(dx) <= reach && Math.abs(dy) <= reach) { const k = `${Math.round(dx)},${Math.round(dy)}`; bins.set(k, (bins.get(k) || 0) + 1); } }
  let best = null, n = 0; for (const [k] of bins) { const [x, y] = k.split(',').map(Number); let c = 0; for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) c += bins.get(`${x + i},${y + j}`) || 0; if (c > n) { n = c; best = [x, y]; } }
  if (!best || n < 5) return null;
  const dx = [], dy = []; for (const a of top) { const b = nearest({ x: a.x + best[0], y: a.y + best[1] }, B, 1.8); if (b) { dx.push(b.x - a.x); dy.push(b.y - a.y); } }
  return dx.length >= 5 ? { dx: median(dx), dy: median(dy), n: dx.length, scatter: 1.4826 * median(dx.map((v) => Math.abs(v - median(dx)))) } : null;
}
// How much light sits at a point, compared with a source measured the same way elsewhere. NaN where the image has a hole.
function lightAt(z, N, x, y, radius = 3.5) {
  const X = Math.round(x), Y = Math.round(y), ring = [], I = Math.ceil(radius) + 4; let f = 0, n = 0, holes = 0;
  if (X < I || Y < I || X >= N - I || Y >= N - I) return NaN;
  for (let j = -I; j <= I; j++) for (let k = -I; k <= I; k++) { const r = Math.hypot(j, k), v = z[(Y + j) * N + X + k]; if (r <= radius) { if (v !== v) holes++; else { f += v; n++; } } else if (r > radius + 2 && r <= I && v === v) ring.push(v); }
  // Some surveys fill their gaps with one constant value in place of blanks; that is a hole too.
  let lo = Infinity, hi = -Infinity; for (const v of ring) { if (v < lo) lo = v; if (v > hi) hi = v; }
  return holes > 3 || ring.length < 20 || hi === lo ? NaN : f - median(ring) * n;
}
/**
 * a and b are aligned grids in sigmas (see normalise), a the earlier. linear: both record true brightness; plates and stretched pictures do not.
 * Returns candidates, strongest first. None is a discovery until someone has looked at it.
 */
export function compare(a, b, N, { linear = true, reach = 60, strong = 12, step = 0.8, match = 2.6 } = {}) {
  const A = sources(a, N), B = sources(b, N), pairs = [], usedB = new Set(), loneA = [], loneB = [];
  for (const s of A) { const t = nearest(s, B.filter((q) => !usedB.has(q)), match); if (t) { usedB.add(t); pairs.push([s, t]); } else loneA.push(s); }
  for (const t of B) if (!usedB.has(t)) loneB.push(t);
  if (pairs.length < 3) return { pairs: pairs.length, found: [A.length, B.length], items: [], thin: true };
  const good = pairs.filter(([s, t]) => s.snr > strong && t.snr > strong), use = good.length >= 5 ? good : pairs, zero = median(use.map(([s, t]) => Math.log10(t.flux / s.flux))), scatter = 1.4826 * median(use.map(([s, t]) => Math.abs(Math.log10(t.flux / s.flux) - zero))), k = 10 ** zero, items = [];
  // Faintest thing each image shows reliably, on its own scale.
  const floor = (list) => { const f = list.filter((s) => s.snr > 6).map((s) => s.flux).sort((p, q) => p - q); return f.length ? f[Math.floor(f.length * 0.1)] : Infinity; }, seenA = floor(A), seenB = floor(B);
  // "Missing" means: bright enough that the other image must have shown it, and nothing like enough light at that spot.
  const missing = (s, other, expected, limit) => { if (!(s.snr > strong && expected > limit * 3)) return false; const f = lightAt(other, N, s.x, s.y); return f === f && f < expected * 0.25; };
  const gone = loneA.filter((s) => missing(s, b, s.flux * k, seenB)), fresh = loneB.filter((t) => missing(t, a, t.flux / k, seenA)), taken = new Set(), dm = (s, t) => Math.abs(Math.log10(t.flux / s.flux) - zero), move = (s, t) => { taken.add(s); taken.add(t); items.push({ kind: 'moved', from: { x: s.x, y: s.y }, x: t.x, y: t.y, px: Math.hypot(s.x - t.x, s.y - t.y), snr: Math.min(s.snr, t.snr) }); };
  for (const s of gone) { let best = null, cost = Infinity; for (const t of fresh) { if (taken.has(t)) continue; const d = Math.hypot(s.x - t.x, s.y - t.y), m = dm(s, t), c = d * (1 + 3 * m); if (d < reach && m < 0.25 + 1.5 * scatter && c < cost) { cost = c; best = t; } } if (best) move(s, best); }
  // A nearby star can cross the whole field in decades. Pair far-apart ones only when both are among the brightest here.
  const topA = new Set(A.slice(0, 12)), topB = new Set(B.slice(0, 12));
  for (const s of gone) { if (taken.has(s) || !topA.has(s)) continue; const t = fresh.find((q) => !taken.has(q) && topB.has(q) && (linear ? dm(s, q) < 1.3 : true)); if (t) move(s, t); }
  // Plates burn out on bright stars and misjudge their brightness, so accept one leftover pair on position alone.
  if (!linear) { const p = gone.filter((s) => !taken.has(s)), q = fresh.filter((t) => !taken.has(t)); if (p.length === 1 && q.length === 1 && topB.has(q[0])) move(p[0], q[0]); }
  for (const s of gone) if (!taken.has(s)) items.push({ kind: 'gone', x: s.x, y: s.y, snr: s.snr });
  for (const t of fresh) if (!taken.has(t)) items.push({ kind: 'new', x: t.x, y: t.y, snr: t.snr });
  // Brightness changes are judged against stars of similar brightness, because detectors saturate and bright stars then all read low together.
  if (linear && good.length >= 10) {
    const g = good.map(([s, t]) => ({ s, t, l: Math.log10(s.flux), r: Math.log10(t.flux / s.flux) })).sort((p, q) => p.l - q.l);
    g.forEach((p, i) => { const from = Math.max(0, Math.min(g.length - 9, i - 4)), near = g.slice(from, from + 9).filter((q) => q !== p).map((q) => q.r), m = median(near), sd = Math.max(scatter, 1.4826 * median(near.map((v) => Math.abs(v - m)))), mag = -2.5 * (p.r - m);
      if (Math.abs(mag) > Math.max(step, 5 * 2.5 * sd) && p.s.flux * k > seenB * 3 && p.t.flux / k > seenA * 3) items.push({ kind: mag < 0 ? 'brighter' : 'fainter', x: p.t.x, y: p.t.y, mag: Math.abs(mag), snr: Math.min(p.s.snr, p.t.snr) }); });
  }
  return { pairs: pairs.length, found: [A.length, B.length], zero, scatter, items: items.sort((p, q) => q.snr - p.snr) };
}
/** Later minus earlier, after putting both on one brightness scale. Positive where the later image is brighter. */
export function difference(a, b, N, zero = 0) {
  const k = 10 ** (zero || 0), out = new Float32Array(N * N); for (let i = 0; i < out.length; i++) out[i] = b[i] / k - a[i];
  const d = blur(out, N, 0.9), s = []; for (let i = 0; i < d.length; i += 5) if (d[i] === d[i]) s.push(Math.abs(d[i])); const sd = 1.4826 * median(s) || 1; for (let i = 0; i < d.length; i++) d[i] /= sd; return d;
}
/** Blur the sharper of two images to the other's resolution; widths are in grid pixels. */
export const soften = (z, N, from, to) => (to > from * 1.15 && to > 1.2 ? blur(z, N, Math.min(6, Math.sqrt(to * to - from * from) / 2.355)) : z);

/**
 * The whole comparison. a, b: { img, res, linear } with res the sharpness in arcseconds; place: { ra, dec, fov, N }; lay: resample from wcs.js.
 * Returns both images on one grid, lined up and equally sharp for the comparison, plus the candidates.
 */
export function study(a, b, { ra, dec, fov, N }, lay) {
  const scale = (fov * 3600) / N, wa = Math.max(1, a.res / scale), wb = Math.max(1, b.res / scale), A = normalise(lay(a.img, ra, dec, fov, N)); let B = normalise(lay(b.img, ra, dec, fov, N));
  if (!A || !B) return { A, B, empty: !A ? 'a' : 'b' };
  const o = offset(sources(A.z, N), sources(B.z, N)); if (o) B = normalise(lay(b.img, ra, dec, fov, N, [-o.dx, -o.dy])) || B;
  const x = normalise(soften(A.z, N, wa, wb))?.z || A.z, y = normalise(soften(B.z, N, wb, wa))?.z || B.z, linear = a.linear && b.linear,
    // Surveys stacked from many nights carry stacking flaws, so only flag what is unmistakable in them.
    result = compare(x, y, N, { linear, strong: a.merged || b.merged ? 40 : 12 });
  return { A, B, shift: o && { arcsec: Math.hypot(o.dx, o.dy) * scale, from: o.n }, linear, ...result, diff: difference(x, y, N, result.zero) };
}
