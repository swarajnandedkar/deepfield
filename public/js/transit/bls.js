// Box Least Squares (Kovacs, Zucker and Mazeh 2002): for every trial period, fold the light curve and find the box-shaped dip
// that explains most of its scatter. Plus the checks that separate a planet candidate from the usual impostors.
// Browser-safe: typed arrays and Math only, no dependencies.
import { median, scatter } from './lightcurve.js';

// Time a planet on a circular orbit takes to cross the middle of a Sun-like star, for a 1-day period, in days.
// It grows as period^(1/3) and shrinks as density^(1/3): 1.8 h at 1 day, 3.9 h at 10 days, 13 h at a year.
const TSUN = 0.0758;
export const crossing = (period, rho = 1) => TSUN * Math.cbrt(period / rho);

/**
 * Trial periods, longest first. A period that is off by one step slides the last transit against the first by
 * (shortest trial duration / oversample), so no real signal falls between two trials.
 * uniform: equal steps in frequency (simple, and wasteful at short periods). Otherwise equal steps in frequency^(1/3)
 * (Ofir 2014), which keeps that slide constant and needs 4 to 30 times fewer trials.
 */
export function periodGrid(span, { pmin = 0.5, pmax = span / 2, oversample = 2, rho = 1, shortest = 0.25, uniform = true } = {}) {
  const fmin = 1 / pmax, fmax = 1 / pmin, A = (shortest * TSUN * Math.cbrt(1 / rho)) / (oversample * span);   // step in frequency = A f^(2/3)
  if (uniform) { const df = A * fmin ** (2 / 3), n = Math.ceil((fmax - fmin) / df) + 1; return Float64Array.from({ length: n }, (_, k) => 1 / (fmin + k * df)); }
  const a = Math.cbrt(fmin), b = Math.cbrt(fmax), n = Math.ceil((3 * (b - a)) / A) + 1;
  return Float64Array.from({ length: n }, (_, k) => 1 / (a + (k * A) / 3) ** 3);
}

/** How many trials the uniform grid would need. */
periodGrid.count = (span, { pmin = 0.5, pmax = span / 2, oversample = 2, rho = 1, shortest = 0.25 } = {}) => ((1 / pmin - 1 / pmax) * oversample * span) / (shortest * TSUN * Math.cbrt(1 / rho) * (1 / pmax) ** (2 / 3));

/**
 * time in days (sorted), flux about 1, weight per point. For each period: power (the signal residue), and the best box's
 * depth, duration (days) and mid-transit time. Trial durations run from shortest to longest times the crossing time at that period,
 * and never below floor days: a box one or two points wide fits single bad points, and is where most false alarms come from.
 * Give floor the cadence for 30-minute data, half an hour for anything finer.
 */
export function bls(time, flux, weight, periods, { rho = 1, shortest = 0.25, longest = 2, ratio = 1.15, sub = 3, qmax = 0.2, floor = 0.5 / 24 } = {}) {
  const n = time.length, t0 = time[0], tt = new Float64Array(n), wy = new Float64Array(n), ww = new Float64Array(n), m = periods.length;
  let sw = 0, swy = 0; for (let i = 0; i < n; i++) { sw += weight[i]; swy += weight[i] * flux[i]; }
  const mean = swy / sw; for (let i = 0; i < n; i++) { tt[i] = time[i] - t0; ww[i] = weight[i] / sw; wy[i] = ww[i] * (flux[i] - mean); }
  const power = new Float32Array(m), depth = new Float32Array(m), duration = new Float32Array(m), mid = new Float64Array(m);
  let top = 0; for (let j = 0; j < m; j++) if (periods[j] > top) top = periods[j];
  const size = 2 * Math.ceil((sub * top) / Math.max(shortest * crossing(top, rho), floor)) + 64, S = new Float64Array(size), R = new Float64Array(size), CS = new Float64Array(size + 1), CR = new Float64Array(size + 1);
  for (let j = 0; j < m; j++) {
    const P = periods[j], f = 1 / P, tc = crossing(P, rho), dlo = Math.max(shortest * tc, floor), dhi = Math.max(dlo, Math.min(longest * tc, qmax * P));
    // "sub" phase bins across the shortest box, so its edges are never more than a third of its width off.
    const nb = Math.max(8, Math.ceil((sub * P) / dlo)), klo = Math.max(1, Math.round((dlo / P) * nb)), kmax = Math.max(klo, Math.min(nb >> 1, Math.ceil((dhi / P) * nb)));
    S.fill(0, 0, nb); R.fill(0, 0, nb);
    for (let i = 0; i < n; i++) { let ph = tt[i] * f; ph -= Math.floor(ph); let b = (ph * nb) | 0; if (b >= nb) b = nb - 1; S[b] += wy[i]; R[b] += ww[i]; }
    for (let b = 0, e = nb + kmax; b < e; b++) { const q = b < nb ? b : b - nb; CS[b + 1] = CS[b] + S[q]; CR[b + 1] = CR[b] + R[q]; }
    let best = 0, bi = 0, bk = klo;
    for (let k = klo; k <= kmax; k = Math.max(k + 1, Math.round(k * ratio))) {
      const rmin = (0.5 * k) / nb;   // a box holding under half its fair share of the data sits mostly in a gap
      // Wide boxes need not start at every bin: a start every "sub"-th of the box width places them just as well.
      for (let i = 0, step = Math.max(1, Math.floor(k / sub)); i < nb; i += step) {
        const s = CS[i + k] - CS[i]; if (s >= 0) continue;   // dips only
        const r = CR[i + k] - CR[i]; if (r < rmin) continue;
        const v = (s * s) / (r * (1 - r)); if (v > best) { best = v; bi = i; bk = k; }
      }
    }
    if (best > 0) { const s = CS[bi + bk] - CS[bi], r = CR[bi + bk] - CR[bi]; power[j] = Math.sqrt(best); depth[j] = -s / (r * (1 - r)); duration[j] = (bk / nb) * P; mid[j] = t0 + ((bi + bk / 2) / nb) * P; }
  }
  return { periods, power, depth, duration, mid };
}

/**
 * How far the tallest peak stands above the rest of the spectrum, in standard deviations ("signal detection efficiency").
 * The spectrum's own slow rise towards long periods is taken out first. The baseline is the median in blocks 8 percent wide
 * in period: a real peak is under 1 percent wide, so it cannot lift its own baseline (blocks of a fixed number of trials can,
 * and then a strong signal loses to its own multiples).
 */
export function detection(periods, power) {
  const m = power.length, order = periods[0] > periods[m - 1] ? 1 : -1, edges = [0];   // periods run one way; walk them in blocks
  for (let j = 1; j < m; j++) { const from = edges[edges.length - 1]; if (j - from >= 30 && Math.abs(Math.log(periods[j] / periods[from])) >= 0.08) edges.push(j); }
  if (m - edges[edges.length - 1] < 30 && edges.length > 1) edges.pop();
  edges.push(m);
  const mids = [], meds = []; for (let b = 0; b + 1 < edges.length; b++) { mids.push((edges[b] + edges[b + 1] - 1) / 2); meds.push(median(power.subarray(edges[b], edges[b + 1]))); }
  const flat = new Float32Array(m), blocks = mids.length; let k = 0;
  for (let j = 0; j < m; j++) { if (blocks < 2) { flat[j] = power[j] - meds[0]; continue; } while (k < blocks - 2 && mids[k + 1] < j) k++; const u = Math.min(1, Math.max(0, (j - mids[k]) / (mids[k + 1] - mids[k]))); flat[j] = power[j] - (meds[k] + (meds[k + 1] - meds[k]) * u); }
  let sum = 0, sq = 0, best = 0; for (let j = 0; j < m; j++) { sum += flat[j]; sq += flat[j] * flat[j]; if (flat[j] > flat[best]) best = j; }
  const mu = sum / m, sd = Math.sqrt(Math.max(0, sq / m - mu * mu)), mid = median(flat), mad = scatter(flat, mid);
  // sde: the classic (peak - mean) / standard deviation. A very strong signal fills the spectrum with its own multiples and
  // so caps its own sde near 10 to 20; sdeRobust uses the median and the outlier-proof scatter and keeps growing.
  return { best, order, sde: sd > 0 ? (flat[best] - mu) / sd : 0, sdeRobust: mad > 0 ? (flat[best] - mid) / mad : 0, flat };
}

/** Sharpen a peak: nearby periods on a finer grid, box edges to a sixteenth of the duration. */
export function refine(time, flux, weight, P0, dur0, { steps = 40 } = {}) {
  const span = time[time.length - 1] - time[0], n = time.length, t0 = time[0]; let sw = 0, swy = 0;
  for (let i = 0; i < n; i++) { sw += weight[i]; swy += weight[i] * flux[i]; } const mean = swy / sw;
  // One step slides the last transit against the first by a sixteenth of its duration.
  const dP = (P0 * dur0) / (span * 16); let best = { v: 0, period: P0, duration: dur0, mid: t0, depth: 0 };
  for (let a = -steps; a <= steps; a++) {
    const P = P0 + a * dP; if (!(P > 0)) continue;
    const nb = Math.max(16, Math.ceil((16 * P) / dur0)), S = new Float64Array(nb), R = new Float64Array(nb);
    for (let i = 0; i < n; i++) { let ph = (time[i] - t0) / P; ph -= Math.floor(ph); const b = Math.min(nb - 1, (ph * nb) | 0); S[b] += (weight[i] / sw) * (flux[i] - mean); R[b] += weight[i] / sw; }
    const klo = Math.max(2, Math.round((0.6 * dur0 * nb) / P)), khi = Math.min(nb >> 1, Math.round((1.7 * dur0 * nb) / P)), CS = new Float64Array(nb + khi + 1), CR = new Float64Array(nb + khi + 1);
    for (let b = 0; b < nb + khi; b++) { CS[b + 1] = CS[b] + S[b % nb]; CR[b + 1] = CR[b] + R[b % nb]; }
    for (let k = klo; k <= khi; k++) for (let i = 0; i < nb; i++) {
      const s = CS[i + k] - CS[i]; if (s >= 0) continue; const r = CR[i + k] - CR[i]; if (r < (0.5 * k) / nb) continue;
      const v = (s * s) / (r * (1 - r)); if (v > best.v) best = { v, period: P, duration: (k / nb) * P, mid: t0 + ((i + k / 2) / nb) * P, depth: -s / (r * (1 - r)) };
    }
  }
  best.mid -= Math.floor((best.mid - t0) / best.period) * best.period;   // the first transit at or after the first data point
  return best;
}

const wrap = (t, T0, P) => { const x = (t - T0) / P, e = Math.round(x); return [(x - e) * P, e]; };   // [days from the nearest mid-transit, its number]

/**
 * Is it a dip or a wave? Fold everything on the period and fit two shapes: a box, and a smooth sine. Returns how many times worse the box does:
 * well under 1 for a planet, whose star is level except for the dip, and over 1 for a star that swells and shrinks or turns its spots into view.
 */
export function wavy(time, flux, weight, { P, T0, half }) {
  const nb = 48, S = new Float64Array(nb), W = new Float64Array(nb); for (let i = 0; i < time.length; i++) { let ph = (time[i] - T0) / P; ph -= Math.floor(ph); const b = Math.min(nb - 1, (ph * nb) | 0); S[b] += weight[i] * flux[i]; W[b] += weight[i]; }
  let sw = 0, sy = 0; for (let b = 0; b < nb; b++) { sw += W[b]; sy += S[b]; } const mean = sy / sw, y = Array.from(S, (v, b) => (W[b] ? v / W[b] - mean : 0));
  // Box: the share of each bin that lies inside the dip. Sine and cosine: least squares, each against the mean.
  const box = y.map((_, b) => { let n = 0; for (let k = 0; k < 8; k++) { const ph = (b + (k + 0.5) / 8) / nb; if (Math.min(ph, 1 - ph) * P <= half) n++; } return n / 8; }), left = (shapes) => {
    let r = y.slice(); for (const f of shapes) { let m = 0; for (let b = 0; b < nb; b++) m += W[b] * f[b]; m /= sw; let a = 0, c = 0; for (let b = 0; b < nb; b++) { const q = f[b] - m; a += W[b] * q * r[b]; c += W[b] * q * q; } const k = c > 0 ? a / c : 0; r = r.map((v, b) => v - k * (f[b] - m)); } let e = 0; for (let b = 0; b < nb; b++) e += W[b] * r[b] ** 2; return e;
  };
  const turn = (f) => Array.from({ length: nb }, (_, b) => f((2 * Math.PI * (b + 0.5)) / nb)), sine = left([turn(Math.cos), turn(Math.sin)]); return sine > 0 ? left([box]) / sine : 1;
}
/**
 * Everything worth knowing about one signal. Depths are fractions of the star's light; snr uses the scatter of averages as long
 * as the transit itself, so slow noise that survives detrending counts against the signal.
 */
export function measure(time, flux, weight, { period: P, mid: T0, duration: dur }, { dumps = [], rstar = null } = {}) {
  const n = time.length, half = dur / 2, events = new Map(); let wi = 0, si = 0, wo = 0, so = 0, wsec = 0, ssec = 0;
  const outT = [], outF = [], outW = [];
  for (let i = 0; i < n; i++) {
    const [dt, e] = wrap(time[i], T0, P), w = weight[i];
    if (Math.abs(dt) <= half) { wi += w; si += w * flux[i]; const ev = events.get(e) || events.set(e, { n: e, time: T0 + e * P, w: 0, s: 0 }).get(e); ev.w += w; ev.s += w * flux[i]; continue; }
    if (Math.abs(Math.abs(dt) - P / 2) <= half) { wsec += w; ssec += w * flux[i]; continue; }   // the window half an orbit later
    if (Math.abs(dt) <= dur) continue;   // leave the shoulders out of the baseline: ingress and egress are not flat
    wo += w; so += w * flux[i]; outT.push(time[i]); outF.push(flux[i]); outW.push(w);
  }
  const base = so / wo, depth = base - si / wi, point = scatter(outF, median(outF));
  // Scatter of out-of-transit averages one duration long, and the weight such an average normally carries.
  const means = [], loads = []; { let from = 0; while (from < outT.length) { let to = from, s = 0, w = 0; while (to < outT.length && outT[to] < outT[from] + dur) { s += outW[to] * outF[to]; w += outW[to]; to++; } means.push(s / w); loads.push(w); from = to; } }
  const full = median(loads), solid = means.filter((_, i) => loads[i] >= 0.6 * full), slow = solid.length >= 10 ? scatter(solid, median(solid)) : point / Math.sqrt(Math.max(1, full / (median(outW) || 1)));
  const err = (w) => (w > 0 ? slow / Math.sqrt(w / full) : Infinity);   // error of a depth resting on weight w of in-transit data
  const list = [...events.values()].filter((e) => e.w >= 0.5 * full).sort((a, b) => a.n - b.n).map((e) => ({ n: e.n, time: e.time, depth: base - e.s / e.w, err: err(e.w), nearDump: dumps.some((d) => Math.abs(d - e.time) < Math.max(0.25, dur)) }));
  const part = (keep) => { let w = 0, s = 0; for (const e of events.values()) if (keep(e.n)) { w += e.w; s += e.s; } return { depth: w > 0 ? base - s / w : NaN, err: err(w) }; };
  const odd = part((k) => Math.abs(k) % 2 === 1), even = part((k) => Math.abs(k) % 2 === 0), snr = depth / err(wi);
  // Secondary eclipse: the dip half an orbit later, then the deepest dip anywhere else between phases 0.2 and 0.8 (eccentric binaries).
  const secondary = { depth: wsec > 0 ? base - ssec / wsec : NaN, err: err(wsec) }; secondary.sigma = secondary.depth / secondary.err;
  let scan = { phase: 0.5, depth: NaN, sigma: 0 };
  { const nb = Math.max(20, Math.ceil((4 * P) / dur)), S = new Float64Array(nb), W = new Float64Array(nb); for (let i = 0; i < n; i++) { let ph = (time[i] - T0) / P; ph -= Math.floor(ph); const b = Math.min(nb - 1, (ph * nb) | 0); S[b] += weight[i] * flux[i]; W[b] += weight[i]; }
    for (let i = Math.ceil(0.2 * nb); i + 4 <= Math.floor(0.8 * nb); i++) { let s = 0, w = 0; for (let k = 0; k < 4; k++) { s += S[i + k]; w += W[i + k]; } if (w < 0.5 * wi) continue; const d = base - s / w, sg = d / err(w); if (sg > scan.sigma) scan = { phase: (i + 2) / nb, depth: d, sigma: sg }; } }
  // A transit sampled by only a few points is caught at different places on its way in and out each time, so each depth jitters by
  // about half of (cadence / duration); odd and even averages inherit that. Without this floor a perfectly good planet in 30-minute
  // data (WASP-18 b) shows a "5.8 sigma" odd-even difference of 4 percent.
  const wave = wavy(time, flux, weight, { P, T0, half });
  const steps = []; for (let i = 1; i < Math.min(n, 2000); i++) steps.push(time[i] - time[i - 1]);
  const jitter = Math.max(0.005, (0.5 * median(steps)) / dur / Math.sqrt(Math.max(1, list.length / 2)));
  const shares = list.map((e) => Math.max(0, e.depth)), total = shares.reduce((a, b) => a + b, 0);
  return {
    period: P, epoch: T0, duration: dur, depth, snr, snrWhite: depth / (point * Math.sqrt(median(outW) / wi + median(outW) / wo)), transits: list.length, events: list,
    oddEven: { odd: odd.depth, even: even.depth, sigma: Math.abs(odd.depth - even.depth) / Math.hypot(odd.err, even.err, Math.SQRT2 * jitter * Math.abs(depth)) }, secondary, scan,
    biggestShare: total > 0 && list.length ? Math.max(...shares) / total : 1, nearDumps: list.filter((e) => e.nearDump).length, wave, scatter: { point, slow },
    radius: rstar ? 109.2 * rstar * Math.sqrt(Math.max(0, depth)) : null,   // Earth radii, if the dip is a planet crossing this star alone
  };
}

const RATIOS = [[1, 2], [2, 1], [1, 3], [3, 1], [2, 3], [3, 2], [1, 4], [4, 1]];
/** Is period a simple fraction or multiple of other? Returns e.g. "1/2" or null. tol: allowed mismatch as a fraction. */
export function harmonic(period, other, tol = 0.005) { for (const [a, b] of RATIOS) if (Math.abs((period * b) / (other * a) - 1) < tol) return `${a}/${b}`; return null; }

/**
 * Compare the signal at half, a third, twice and three times its period. A real transit seen at half its period keeps under
 * half its depth; if the depth survives, the shorter period is the true one. Depth alternating between odd and even transits
 * means an eclipsing binary at twice the period.
 */
export function aliases(time, flux, weight, sig) {
  const out = [];
  for (const [label, k] of [['half', 0.5], ['third', 1 / 3], ['double', 2], ['triple', 3]]) {
    const P = sig.period * k; if (P < 0.2 || P > (time[time.length - 1] - time[0])) continue;
    const r = refine(time, flux, weight, P, sig.duration, { steps: 12 }); if (!(r.v > 0)) continue;
    const m = measure(time, flux, weight, r); out.push({ label, period: r.period, depth: m.depth, snr: m.snr, transits: m.transits, oddEvenSigma: m.oddEven.sigma });
  }
  return out;
}

/** A fraction of the star's light in words: "0.17%", or "277 parts per million" when that would be mostly zeros. */
export const share = (x) => (Math.abs(x) >= 0.001 ? `${+(x * 100).toPrecision(3)}%` : `${Math.round(x * 1e6)} parts per million`);

// Light a surface of this temperature gives off around 0.8 micrometres, where TESS sees, on a scale that only matters as a ratio (Planck's law).
const glow = (T) => 1 / (Math.exp(14388 / (0.8 * T)) - 1);
/**
 * The deepest second dip a planet could cause when it passes behind its star, as a fraction of the first dip. It can reflect at most 1/(a/R)^2 of the
 * starlight, like a perfect mirror, and glows at most as hot as its day side can get. a/R = 4.21 period^(2/3) density^(1/3) by Kepler's third law.
 */
export function brightest(period, { rho, teff = 5800 }) { const aR = Math.max(1.2, 4.21 * period ** (2 / 3) * Math.cbrt(rho)); return 1 / aR ** 2 + glow(teff * Math.sqrt(1 / aR) * 0.904) / glow(teff); }

/** Plain-language flags for one measured signal: { id, bad, text }. bad means the check points at something other than a planet. star: { radius, rho, teff } where known. */
export function vet(m, al = [], { radius: rstar = null, rho = null, teff = null } = {}) {
  const flags = [];
  if (m.transits < 2) flags.push({ id: 'single', bad: false, text: 'Only one dip was seen, so there is no period yet.' });
  else if (m.transits < 3) flags.push({ id: 'two', bad: false, text: 'Only two dips were seen. The period is the time between them, or a fraction of it if some fell into gaps. A third would settle it.' });
  // With one or two dips there is nothing to compare, and "elsewhere in the orbit" has no meaning.
  if (m.transits >= 3) {
    if (m.oddEven.sigma > 3) flags.push({ id: 'oddeven', bad: m.oddEven.sigma > 4 && Math.abs(m.oddEven.odd - m.oddEven.even) > 0.05 * m.depth, text: `Every other dip has a different depth (${share(m.oddEven.odd)} and ${share(m.oddEven.even)}). Two stars eclipsing each other, with twice this period, look like that.` });
    // The dip half an orbit later is looked for in one place, so 4 sigma is rare by chance. The scan tries a hundred places and needs more.
    const sec = m.scan.sigma > 6 && m.scan.sigma > m.secondary.sigma ? m.scan : m.secondary.sigma > 4 ? { ...m.secondary, phase: 0.5 } : null;
    if (sec && sec.depth > 0) {
      const ratio = sec.depth / m.depth, most = rho ? brightest(m.period, { rho, teff: teff || 5800 }) : null, tooBright = most ? sec.depth - 2 * (sec.depth / sec.sigma) > 1.5 * most * m.depth : ratio > 0.15 || sec.depth > 2e-3, where = Math.abs(sec.phase - 0.5) < 0.03 ? 'half an orbit later' : `${Math.round(sec.phase * 100)}% of an orbit later`;
      flags.push(tooBright
        ? { id: 'secondary', bad: true, text: `There is a second dip of ${share(sec.depth)} ${where}${most ? `. A planet there could give ${share(most * m.depth)} at most, by reflecting light and glowing` : ''}. The companion probably shines by itself, so it is probably a star.` }
        : { id: 'secondary-small', bad: false, text: `There is a faint second dip of ${share(sec.depth)} ${where}. It could be the glowing day side of a hot giant planet, or a faint companion star.` });
    }
  }
  if (rstar) {
    if (m.radius > 25) flags.push({ id: 'big', bad: true, text: `Whatever crosses this star is ${m.radius.toFixed(0)} times as wide as the Earth. The most swollen planets known reach about 23, so this is probably a small star.` });
    else if (m.radius > 20) flags.push({ id: 'swollen', bad: false, text: `Whatever crosses this star is ${m.radius.toFixed(0)} times as wide as the Earth. A few very hot, swollen planets are that large, and so are the smallest stars.` });
  } else if (m.depth > 0.04) flags.push({ id: 'deep', bad: true, text: `The dip is ${share(m.depth)} deep. On a star like the Sun no planet blocks that much, and the size of this star is not known.` });
  // Confirmed planets scored 0.01 to 0.32 here, pulsating and flaring stars 0.66 to 0.98. Noise pushes everything towards 1, so faint dips need more to be judged.
  if (m.transits >= 3 && m.wave > (m.snr > 11 ? 0.5 : 0.8)) flags.push({ id: 'wave', bad: true, text: 'Laid over each other, the orbits do not show a sharp dip in a level line: the brightness goes up and down the rest of the time too. Stars that pulsate, flare or are covered in spots do that.' });
  if (m.transits >= 3 && m.biggestShare > 0.6) flags.push({ id: 'oneevent', bad: true, text: `One single dip makes up ${(m.biggestShare * 100).toFixed(0)}% of the signal, so it may not repeat at all. Look at each dip on its own.` });
  // Dumps come every 2.5 to 5 days, so one dip in five lands near one by chance; half of them doing so is no accident.
  if (m.nearDumps && m.nearDumps >= m.transits / 2) flags.push({ id: 'dumps', bad: m.nearDumps >= 2 || m.transits === 1, text: `${m.nearDumps} of the ${m.transits} dips happen when the spacecraft fired its thrusters, which shakes the picture and can fake a dip.` });
  for (const [lo, hi, what] of [[13.2, 14.2, 'the 13.7 days TESS takes to circle the Earth'], [6.6, 7.1, 'half of the 13.7 days TESS takes to circle the Earth'], [0.98, 1.02, 'one day, the rhythm of light scattered from the Earth']]) if (m.period > lo && m.period < hi) flags.push({ id: 'orbit', bad: false, text: `The period is close to ${what}. Check that the dips are not at the start or end of a stretch of data.` });
  for (const a of al.filter((x) => x.label === 'half' || x.label === 'third')) if (a.depth > 0.75 * m.depth && a.snr > m.snr) flags.push({ id: 'shorter', bad: false, text: `The dips are as deep when folded at ${a.period.toFixed(4)} days, which is then the likelier period.` });
  return flags;
}

/**
 * The whole search: find the strongest signal, measure it, cut its transits out, and look again.
 * lc: { time, flux, weight } from prepare(). Stops after "most" signals or when a peak falls below sdeStop.
 * engine: bls, or a drop-in for it that shares the periods out between workers (see worker.js).
 */
export async function search(lc, { pmin = 0.5, pmax, oversample = 2, rho = 1, uniform = true, most = 4, sdeStop = 7, dumps = [], star = {}, floor = 0.5 / 24, pad = 1.5, limit = 400000, progress, engine = bls } = {}) {
  let { time, flux, weight } = lc; const span = time[time.length - 1] - time[0], top = pmax || Math.min(60, span / 2), found = [], runs = [];
  // Trials grow with the square of the time spanned (uniform) or linearly (cube-root). The thresholds were set on uniform grids, so those are used while they are affordable.
  const even = periodGrid.count(span, { pmin, pmax: top, oversample, rho }) <= 120000, periods = periodGrid(span, { pmin, pmax: top, oversample, rho, uniform: uniform && even });
  if (periods.length > limit) throw new Error('These sectors span too long a time to search in one go. Choose fewer sectors, or a shorter longest period');
  // The search runs on the binned series; every measurement after it uses the full-cadence one, where transit edges are sharp.
  let fine = lc.native ? { time: lc.native.time, flux: lc.native.flux, weight: lc.native.weight || new Float64Array(lc.native.time.length).fill(1) } : { time, flux, weight };
  const cut = (x, keep) => ({ time: Float64Array.from(keep, (i) => x.time[i]), flux: Float64Array.from(keep, (i) => x.flux[i]), weight: Float64Array.from(keep, (i) => x.weight[i]) });
  for (let k = 0; k < most; k++) {
    const t0 = performance.now(), spec = await engine(time, flux, weight, periods, { rho, floor }), det = detection(periods, spec.power), ms = performance.now() - t0, j = det.best;
    runs.push({ ms, points: time.length, periods: periods.length });
    if (!(spec.power[j] > 0)) break;
    const F = [fine.time, fine.flux, fine.weight];
    let box = refine(...F, periods[j], spec.duration[j]), m = measure(...F, box, { dumps, rstar: star.radius || null }), folded = 1;
    // Safety net: if the dips are just as deep when folded at a half, third ... sixth of the period, that shorter period is the real one.
    for (let d = 6; d >= 2; d--) { if (m.period / d < 0.2) continue; const r = refine(...F, m.period / d, m.duration, { steps: 12 }); if (!(r.v > 0)) continue; const x = measure(...F, r, { dumps, rstar: star.radius || null }); if (x.depth > 0.75 * m.depth && x.snr > m.snr) { box = refine(...F, r.period, r.duration); m = measure(...F, box, { dumps, rstar: star.radius || null }); folded = d; break; } }
    const al = aliases(...F, m);
    const sig = { ...m, sde: det.sde, sdeRobust: det.sdeRobust, folded, grid: { period: periods[j], depth: spec.depth[j], duration: spec.duration[j] }, aliases: al, flags: vet(m, al, star), harmonicOf: null, spectrum: k === 0 ? { periods, power: spec.power } : undefined };
    for (const f of found) { const h = harmonic(sig.period, f.period) || (Math.abs(sig.period / f.period - 1) < 0.005 ? '1/1' : null); if (h) { sig.harmonicOf = { period: f.period, ratio: h }; sig.flags.unshift({ id: 'leftover', bad: true, text: `Not a new signal: its period is a simple fraction or multiple (${h}) of the ${f.period.toFixed(4)}-day signal already found, so this is what was left of that one.` }); break; } }
    found.push(sig); progress?.(sig);
    if (det.sde < sdeStop) break;
    // Cut out the transits just found (pad durations each side of the middle) and search what is left.
    // A clear second dip (a binary's other eclipse, a hot planet's day side) goes too, or it comes back as the next "planet".
    const sec = m.secondary.sigma > 4 ? 0.5 : m.scan.sigma > 4 ? m.scan.phase : null;
    const clear = (x) => { const keep = []; for (let i = 0; i < x.time.length; i++) if (Math.abs(wrap(x.time[i], m.epoch, m.period)[0]) > pad * m.duration && (sec === null || Math.abs(wrap(x.time[i], m.epoch + sec * m.period, m.period)[0]) > pad * m.duration)) keep.push(i); return cut(x, keep); };
    ({ time, flux, weight } = clear({ time, flux, weight })); fine = clear(fine);
  }
  return { signals: found, runs, span };
}
