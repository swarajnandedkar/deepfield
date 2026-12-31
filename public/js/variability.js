// Does a star vary, by how much, and does it repeat? Pure functions, also run as a module worker because the period search is heavy.
// A series is { source, band, points: [[day, magnitude, error or null]] } with days as Modified Julian Dates.
const median = (a) => { if (!a.length) return NaN; const s = Float64Array.from(a).sort(), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
/** The value below which a share f of the list lies. */
export const quantile = (a, f) => { const s = Float64Array.from(a).sort(), x = f * (s.length - 1), i = Math.floor(x); return s.length ? s[i] + (s[Math.min(s.length - 1, i + 1)] - s[i]) * (x - i) : NaN; };
/** Middle value and scatter that a few wild measurements cannot spoil: the median and 1.48 times the median distance from it. */
export function robust(values) { const mid = median(values); return { mid, sd: 1.4826 * median(values.map((v) => Math.abs(v - mid))) }; }

// ---------- Can this survey measure a star this bright? ----------

// Roughly where each camera burns out, in magnitudes. Beyond it the numbers are wrong, usually by a lot, and still look tidy.
const BURNS = { ZTF: { g: 13, r: 13, i: 13 }, 'Pan-STARRS': { g: 14, r: 14, i: 14, z: 13.5, y: 13 } };
/** { limit, all, points }: all is true when the star itself is too bright for the survey; points counts single measurements past the limit. gmag: Gaia's magnitude, when known. */
export function tooBright(s, gmag = null) {
  const limit = Object.entries(BURNS).find(([k]) => s.source.startsWith(k))?.[1][s.band]; if (!limit) return { limit: null, all: false, points: 0 };
  const m = s.points.map((p) => p[1]); return { limit, all: median(m) < limit || (gmag !== null && gmag !== undefined && gmag < limit - 0.5), points: m.filter((v) => v < limit).length };
}

// ---------- Usual range ----------

/**
 * The range a star usually keeps to in one filter: where all but the extreme 2% at either end of its measurements lie, widened by three times
 * the usual measuring error. Null with fewer than `least` measurements. A star that varies on its own gets a wide range, a steady one a narrow one.
 */
export function usualRange(points, least = 12) {
  const p = points.filter((x) => Number.isFinite(x[1])); if (p.length < least) return null;
  const m = p.map((x) => x[1]), e = p.map((x) => x[2]).filter((v) => v > 0), err = Math.max(0.015, e.length ? median(e) : 0.03), lo = quantile(m, 0.02), hi = quantile(m, 0.98);
  return { bright: lo - 3 * err, faint: hi + 3 * err, mid: median(m), n: p.length, err, from: Math.min(...p.map((x) => x[0])), to: Math.max(...p.map((x) => x[0])) };
}
/**
 * Compare the newest measurement of each filter with the range set by earlier ones. since: the day of the last check, if there was one.
 * Returns one line per filter: { source, band, newest, range, state, nights, start } with state 'brighter', 'fainter', 'usual', or 'few' when too few came before.
 * nights is how many of the last three separate nights are outside on the same side, because a single wild value is usually a bad measurement;
 * start is the first night of the present spell outside, so that one long outburst is told once and not every day.
 */
export function newestAgainstUsual(series, since = Infinity) {
  return series.map((s) => {
    const p = s.points.filter((x) => Number.isFinite(x[1])).sort((a, b) => a[0] - b[0]), newest = p.at(-1); if (!newest) return null;
    // The range comes from before the last check and at least two months before the newest night. Otherwise a slow outburst would widen the very range it is judged by.
    const nights = []; for (let i = p.length - 1; i >= 0; i--) { const d = Math.floor(p[i][0]); if (nights.at(-1)?.d !== d) nights.push({ d, m: p[i][1] }); }
    const cut = Math.min(since, newest[0] - 60), range = usualRange(p.filter((x) => x[0] < cut)) || usualRange(p.filter((x) => Math.floor(x[0]) < (nights[2] || nights.at(-1)).d)), err = newest[2] || range?.err || 0;
    if (!range) return { source: s.source, band: s.band, newest, range: null, state: 'few', nights: 0, start: null };
    const state = newest[1] + err < range.bright ? 'brighter' : newest[1] - err > range.faint ? 'fainter' : 'usual', out = (q) => (state === 'brighter' ? q.m < range.bright : q.m > range.faint);
    let start = nights[0].d; if (state !== 'usual') for (let i = 1; i < nights.length && (out(nights[i]) || (nights[i + 1] && out(nights[i + 1]))); i++) if (out(nights[i])) start = nights[i].d;
    return { source: s.source, band: s.band, newest, range, state, nights: state === 'usual' ? 0 : nights.slice(0, 3).filter(out).length, start: state === 'usual' ? null : start };
  }).filter(Boolean);
}
/** Does the brightness move more than the measuring errors explain? { varies, spread, err, ratio }: spread covers the middle 90% of the measurements. */
export function changes(points) {
  const m = points.map((p) => p[1]), e = points.map((p) => p[2]).filter((v) => v > 0), err = Math.max(0.012, e.length ? median(e) : 0.05), spread = quantile(m, 0.95) - quantile(m, 0.05), full = quantile(m, 0.99) - quantile(m, 0.01);
  // Errors alone spread the middle 90% over 3.3 times the typical error. The second test catches stars that dip only now and then.
  return { varies: points.length >= 10 && (spread > 6 * err || full > 12 * err), spread, full, err, ratio: spread / (3.29 * err) };
}

// ---------- Looking for a period ----------

/** Drop measurements absurdly far from the rest, and take each filter's middle away so that filters can be searched together. */
function level(series) {
  const out = []; series.forEach((s, band) => { const { mid, sd } = robust(s.points.map((p) => p[1])), cut = Math.max(0.5, 8 * sd); for (const [t, m] of s.points) if (Math.abs(m - mid) < cut) out.push([t, m - mid, band]); });
  return out.sort((a, b) => a[0] - b[0]);
}
/** Solve A x = b for a small symmetric system. Null when it has no single answer. */
function solve(A, b) {
  const n = b.length; for (let i = 0; i < n; i++) { let p = i; for (let r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r; if (Math.abs(A[p][i]) < 1e-10) return null; [A[i], A[p]] = [A[p], A[i]]; [b[i], b[p]] = [b[p], b[i]]; for (let r = i + 1; r < n; r++) { const f = A[r][i] / A[i][i]; for (let c = i; c < n; c++) A[r][c] -= f * A[i][c]; b[r] -= f * b[i]; } }
  const x = new Array(n); for (let i = n - 1; i >= 0; i--) { let s = b[i]; for (let c = i + 1; c < n; c++) s -= A[i][c] * x[c]; x[i] = s / A[i][i]; } return x;
}
/** Fit a repeating curve of k waves (the period, its half, its third...) plus one level per filter. Returns { rss, x }. */
function fit(pts, f, k, bands) {
  const n = bands + 2 * k, A = Array.from({ length: n }, () => new Float64Array(n)), b = new Float64Array(n), v = new Float64Array(n); let yy = 0;
  for (const [t, m, band] of pts) { v.fill(0, 0, bands); v[band] = 1; const w = 2 * Math.PI * ((t * f) % 1); for (let j = 0; j < k; j++) { v[bands + 2 * j] = Math.cos(w * (j + 1)); v[bands + 2 * j + 1] = Math.sin(w * (j + 1)); } for (let i = 0; i < n; i++) { if (!v[i]) continue; b[i] += v[i] * m; for (let c = i; c < n; c++) A[i][c] += v[i] * v[c]; } yy += m * m; }
  for (let i = 0; i < n; i++) for (let c = 0; c < i; c++) A[i][c] = A[c][i]; const B = Array.from(b), x = solve(A.map((r) => Array.from(r)), [...B]); if (!x) return { rss: Infinity, x: null };
  return { rss: Math.max(0, yy - x.reduce((s, q, i) => s + q * B[i], 0)), x };
}
/**
 * How well the curve predicts measurements it has not seen: the points are cut into stretches of time, and each stretch is predicted from the others.
 * A true period scores nearly as well as the fit itself. Slow, irregular flickering, such as a quasar's, can be fitted by some period but not predicted.
 */
function predicts(pts, f, k, bands) {
  const parts = Math.min(6, Math.floor(pts.length / 8)); let miss = 0, plain = 0; if (parts < 2) return 0;
  for (let q = 0; q < parts; q++) {
    const a = Math.floor((q * pts.length) / parts), b = Math.floor(((q + 1) * pts.length) / parts), rest = [...pts.slice(0, a), ...pts.slice(b)], { x } = fit(rest, f, k, bands), sum = new Float64Array(bands), n = new Float64Array(bands); if (!x) return 0;
    for (const [, m, band] of rest) { sum[band] += m; n[band]++; }
    for (const [t, m, band] of pts.slice(a, b)) { if (!n[band]) continue; let v = x[band]; const w = 2 * Math.PI * ((t * f) % 1); for (let j = 0; j < k; j++) v += x[bands + 2 * j] * Math.cos(w * (j + 1)) + x[bands + 2 * j + 1] * Math.sin(w * (j + 1)); miss += (m - v) ** 2; plain += (m - sum[band] / n[band]) ** 2; }
  }
  return plain > 0 ? Math.max(0, 1 - miss / plain) : 0;
}
/**
 * Roughly how often a star that changes at random would look this periodic somewhere among all the periods tried. Measurements taken close together
 * compared with the period say the same thing twice, so each cluster of them counts once.
 */
function luck(pts, period, r2, k, trials) { let n = 0, from = -Infinity; for (const [t] of pts) if (t - from > 0.15 * period) { n++; from = t; } return Math.min(1, Math.exp(Math.log(trials) + (Math.max(0, n - 2 * k - 1) / 2) * Math.log(Math.max(1e-9, 1 - r2)))); }
/** The busiest stretch of at most `span` days: over a century a star's period drifts and the turns no longer line up. */
export function busiest(pts, span) { let best = [0, 0], a = 0; for (let b = 0; b < pts.length; b++) { while (pts[b][0] - pts[a][0] > span) a++; if (b - a > best[1] - best[0]) best = [a, b]; } return pts.slice(best[0], best[1] + 1); }
const SIDEREAL = 1.0027379;   // turns of the Earth against the stars in one day
/** Is this the rhythm of observing: nights by the Sun or by the stars, or a half, a third or a quarter of one, the Moon, the seasons? A slow drift, seen once a night, looks like a period of almost exactly a day. */
export const rhythm = (f, T) => { const slip = Math.max(0.004, 3 / T); return [1, 2, 3, 4].some((k) => f > k - slip && f < k * SIDEREAL + slip) || [29.53, 365.25].some((d) => Math.abs(1 / f / d - 1) < Math.max(0.003, d / T)); };
/**
 * The period that best explains a star's changes. series: one or more filters of the same star. Returns null for fewer than 20 usable points, otherwise
 * { period, digits, amplitude, r2, held, chance, n, days, cycles, convincing, why, epoch }: amplitude is the height of the fitted curve in magnitudes, r2 the share of
 * the changes it explains, held the share it predicts in measurements kept aside, chance roughly how often pure noise would do as well, why the reason when it is
 * not convincing, epoch the day of a brightest moment, rivals other periods that fit nearly as well because they differ by whole turns a day: [{ period, r2 }].
 * First a sine wave is tried at every period from `shortest` days up (a Lomb-Scargle periodogram); then the best few, with their halves and doubles, are
 * refined with a curve that can have a sharp rise or two dips.
 */
export function findPeriod(series, { shortest = 0.05, maxPoints = 500 } = {}) {
  const all = busiest(level(series), 5000), bands = series.length; if (all.length < 20) return null;
  const t0 = all[0][0], pts = all.map(([t, m, b]) => [t - t0, m, b]), T = pts.at(-1)[0]; if (!(T > 0.5)) return null;
  // An even sample is enough to find the period; every point is used to refine it.
  const few = pts.length > maxPoints ? Array.from({ length: maxPoints }, (_, i) => pts[Math.floor((i * pts.length) / maxPoints)]) : pts, N = few.length, y = Float64Array.from(few, (p) => p[1]); let yy = 0; for (const v of y) yy += v * v; if (!(yy > 0)) return null;
  const step = 1 / (5 * T), f0 = Math.max(step, 2 / T), M = Math.min(700000, Math.floor((1 / shortest - f0) / step)), c = new Float64Array(N), s = new Float64Array(N), dc = new Float64Array(N), ds = new Float64Array(N), power = new Float32Array(M);
  for (let i = 0; i < N; i++) { dc[i] = Math.cos(2 * Math.PI * ((few[i][0] * step) % 1)); ds[i] = Math.sin(2 * Math.PI * ((few[i][0] * step) % 1)); }
  for (let k = 0; k < M; k++) {
    // Turn every point's angle by one step instead of taking a sine each time; start afresh now and then so that rounding does not build up.
    if (k % 2000 === 0) for (let i = 0; i < N; i++) { const w = 2 * Math.PI * ((few[i][0] * (f0 + k * step)) % 1); c[i] = Math.cos(w); s[i] = Math.sin(w); }
    let C = 0, S = 0, CC = 0, CS = 0; for (let i = 0; i < N; i++) { const a = c[i], b = s[i], v = y[i]; C += v * a; S += v * b; CC += a * a; CS += a * b; c[i] = a * dc[i] - b * ds[i]; s[i] = b * dc[i] + a * ds[i]; }
    const SS = N - CC, D = CC * SS - CS * CS; power[k] = D > 1e-9 ? (C * C * SS + S * S * CC - 2 * C * S * CS) / (D * yy) : 0;
  }
  // The strongest separate peaks.
  const peaks = []; for (let k = 1; k < M - 1; k++) if (power[k] >= power[k - 1] && power[k] > power[k + 1] && (peaks.length < 14 || power[k] > peaks.at(-1)[1])) { peaks.push([k, power[k]]); peaks.sort((p, q) => q[1] - p[1]); if (peaks.length > 14) peaks.pop(); }
  if (!peaks.length) return null;
  const waves = pts.length > 90 ? 5 : pts.length > 45 ? 3 : 2, fmax = 1 / shortest, tried = [], base = pts.reduce((q, p) => q + p[1] * p[1], 0);
  const refine = (f) => { let best = { rss: Infinity, f }; for (const [half, n] of [[0.6 / T, 13], [0.06 / T, 9], [0.008 / T, 7]]) { const mid = best.f; for (let i = 0; i < n; i++) { const g = mid + ((i / (n - 1)) * 2 - 1) * half; if (g <= 1.5 / T) continue; const r = fit(pts, g, waves, bands); if (r.rss < best.rss) best = { ...r, f: g }; } } return best; };
  const list = new Set(); for (const [k] of peaks) { const f = f0 + k * step; for (const g of [f, f / 2, 2 * f, f / 3]) if (g > 2 / T && g < fmax * 1.05) list.add(+g.toFixed(9)); }
  // Measurements made once a night fit a wrong period almost as well when it gains or loses one, two or three whole turns from one night to the next. So every
  // period that may win is tried against those partners too, by the Sun's day and by the stars' day, because a survey keeps partly to each.
  const beats = (f) => [1, 2, 3, SIDEREAL, 2 * SIDEREAL, 3 * SIDEREAL].flatMap((d) => [f + d, Math.abs(f - d)]).filter((g) => g > 2 / T && g < fmax * 1.05), add = (f) => { if (tried.some((t) => Math.abs(t.at - f) < 0.3 / T)) return; const q = { at: f, ...refine(f) }; tried.push(q); const k = overtone(q); if (k) { q.idle = true; if (k * q.f < fmax * 1.05) add(k * q.f); } };
  /** When one overtone does nearly all the work, the curve is just k copies of a shorter one: returns k, or 0. */
  const overtone = ({ x }) => { if (!x) return 0; const w = Array.from({ length: waves }, (_, j) => x[bands + 2 * j] ** 2 + x[bands + 2 * j + 1] ** 2), all = w.reduce((p, q) => p + q, 0), k = w.findIndex((v) => v > 0.85 * all); return k > 0 ? k + 1 : 0; };
  for (const f of list) add(f);
  const byFit = () => tried.filter((q) => !q.idle).sort((p, q) => p.rss - q.rss), slack = (rss) => rss * 1.12 + base * 0.002;
  /** A curve folded on twice the true period fits as well and looks like two copies side by side, so the longer one has to earn its place. */
  const shortestOf = (q) => { let best = q; for (const p of tried) { const k = p.f / q.f; if (p.f > best.f * 1.02 && Math.abs(k - Math.round(k)) < 0.004 && p.rss < slack(q.rss)) best = p; } return best; };
  if (!byFit().length) return null;
  for (const f of beats(byFit()[0].f)) add(f); let best = shortestOf(byFit()[0]); for (const f of beats(best.f)) add(f); best = shortestOf(byFit()[0]);
  if (!best.x) return null;
  // Partners that fit nearly as well cannot be ruled out from these measurements.
  const near = beats(best.f), alias = byFit().filter((q) => q !== best && q.rss < slack(best.rss) && near.some((g) => Math.abs(g - q.f) < 1.5 / T)).filter((q, i, l) => !l.slice(0, i).some((p) => Math.abs(p.f - q.f) < 0.01)).slice(0, 4);
  const { f, x } = best, period = 1 / f, r2 = 1 - best.rss / pts.reduce((q, p) => q + (p[1] - x[p[2]]) ** 2, 0), curve = (ph) => { let v = 0; for (let j = 0; j < waves; j++) v += x[bands + 2 * j] * Math.cos(2 * Math.PI * (j + 1) * ph) + x[bands + 2 * j + 1] * Math.sin(2 * Math.PI * (j + 1) * ph); return v; };
  let lo = Infinity, hi = -Infinity, at = 0; for (let i = 0; i < 400; i++) { const v = curve(i / 400); if (v < lo) { lo = v; at = i / 400; } if (v > hi) hi = v; }
  const filled = new Set(pts.map(([t]) => Math.floor(((t * f) % 1) * 10))).size, cycles = T / period, chance = luck(pts, period, r2, waves, M / 5);
  const held = predicts(pts, f, Math.min(waves, Math.max(1, Math.floor(pts.length / 20))), bands), beat = rhythm(f, T), why = chance > 1e-4 ? 'noise could look like this' : r2 < 0.45 ? 'it explains less than half of the changes' : held < 0.35 ? 'it cannot predict measurements that were kept aside, which is how irregular flickering behaves' : cycles < 4 ? 'the measurements cover fewer than four turns' : filled < 7 ? 'parts of the cycle were never measured' : beat ? 'it matches the rhythm of the observing nights, the Moon or the seasons' : null;
  const digits = Math.max(1, Math.min(7, Math.ceil(-Math.log10((period * period) / (T * 20)))));
  return { period, digits, amplitude: hi - lo, r2, held, chance, n: pts.length, days: T, cycles, convincing: !why, why, epoch: t0 + at * period, tried: tried.length, rivals: alias.map((q) => ({ period: 1 / q.f, r2: 1 - q.rss / pts.reduce((v, p) => v + (p[1] - q.x[p[2]]) ** 2, 0) })) };
}
/** Measurements folded on a period, over two turns so that the shape is easy to see: [[phase, magnitude, error, day]]. Phase 0 is the brightest moment. */
export const fold = (points, period, epoch) => points.flatMap(([t, m, e]) => { const p = (((t - epoch) / period) % 1 + 1) % 1; return [[p, m, e, t], [p + 1, m, e, t]]; });

// ---------- As a worker ----------

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) self.onmessage = ({ data }) => { try { self.postMessage({ id: data.id, result: findPeriod(data.series, data.options) }); } catch (e) { self.postMessage({ id: data.id, error: e.message }); } };
/** Run the search off the page's own thread. Aborting the signal stops it at once. */
export const findPeriodAway = (series, options, signal) => new Promise((ok, no) => {
  const w = new Worker('/js/variability.js', { type: 'module' }), end = (f, v) => { w.terminate(); signal?.removeEventListener('abort', stop); f(v); }, stop = () => end(no, new DOMException('stopped', 'AbortError'));
  if (signal?.aborted) return stop(); signal?.addEventListener('abort', stop);
  w.onmessage = ({ data }) => (data.error ? end(no, new Error(data.error)) : end(ok, data.result)); w.onerror = () => end(no, new Error('the search could not be started')); w.postMessage({ id: 1, series, options });
});
