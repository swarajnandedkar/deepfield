// TESS light curves, from the FITS file to a flat series ready for a transit search. Browser-safe: typed arrays only.
import { table, column } from './fitstable.js';

// Cadences the mission itself says are unusable: attitude tweak, safe mode, coarse and Earth pointing, argabrightening,
// momentum dump, manual exclude, impulsive outlier, bad calibration. The same set lightkurve calls "default".
export const SPOC_MASK = 1 | 2 | 4 | 8 | 16 | 32 | 128 | 512 | 16384;
const ANY = -1;   // community files: any flag at all (QLP sets bit 12 or bit 30 on its own low-quality cadences)

// One line per file layout, most trusted first. mag: the column is a magnitude; ppm: parts per million about zero.
const LAYOUTS = [
  { project: 'SPOC', time: 'TIME', flux: 'PDCSAP_FLUX', err: 'PDCSAP_FLUX_ERR', quality: 'QUALITY', mask: SPOC_MASK },
  { project: 'QLP', time: 'TIME', flux: 'KSPSAP_FLUX', err: 'KSPSAP_FLUX_ERR', quality: 'QUALITY', mask: ANY },
  { project: 'QLP', time: 'TIME', flux: 'DET_FLUX', err: 'DET_FLUX_ERR', quality: 'QUALITY', mask: ANY },
  { project: 'TGLC', time: 'time', flux: 'cal_aper_flux', quality: 'TESS_flags', quality2: 'TGLC_flags', mask: ANY },
  { project: 'GSFC-ELEANOR-LITE', time: 'TIME', flux: 'CORR_FLUX', err: 'FLUX_ERR', quality: 'QUALITY', mask: ANY },
  { project: 'TASOC', time: 'TIME', flux: 'FLUX_CORR', err: 'FLUX_CORR_ERR', quality: 'QUALITY', mask: SPOC_MASK, ppm: true },
  { project: 'TARS', time: 'TIME', flux: 'FLUX' },
  { project: 'DIAMANTE', time: 'BTJD', flux: 'LC1_AP1', quality: 'FLAG_AP1', mask: ANY },
  { project: 'CDIPS', time: 'TMID_BJD', flux: 'PCA2', mag: true },
  { project: 'T16', time: 'TMID_BJD', flux: 'TFA2', mag: true },
];

export const median = (a) => { if (!a.length) return NaN; const s = Float64Array.from(a).sort(), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
/** Scatter that ignores outliers: 1.4826 times the median distance from the median. */
export const scatter = (a, mid = median(a)) => { const d = new Float64Array(a.length); for (let i = 0; i < a.length; i++) d[i] = Math.abs(a[i] - mid); return 1.4826 * median(d); };

/**
 * One file to { time, flux, err, meta }. time is BJD - 2457000 (TESS days), flux is divided by its median so 1 means normal brightness.
 * Cadences that are flagged or not finite are dropped here, and counted in meta.
 */
export function read(buf, { mask, column: wanted } = {}) {
  const { primary, hdu } = table(buf), has = (n) => hdu?.columns.some((c) => c.name === n && c.repeat === 1);
  // wanted: another brightness column of the same file, e.g. 'SAP_FLUX' for the raw sum before the mission removed its systematics.
  const found = hdu && LAYOUTS.find((l) => has(l.time) && has(l.flux)), L = found && wanted && has(wanted) ? { ...found, flux: wanted, err: has(`${wanted}_ERR`) ? `${wanted}_ERR` : null } : found;
  if (!L) throw new Error('no light curve this reader knows in the file');
  const h = { ...primary, ...hdu.header }, T = column(buf, hdu, L.time), F = column(buf, hdu, L.flux), E = L.err && has(L.err) ? column(buf, hdu, L.err) : null;
  const Q = L.quality && has(L.quality) ? column(buf, hdu, L.quality) : null, Q2 = L.quality2 && has(L.quality2) ? column(buf, hdu, L.quality2) : null, bits = mask ?? L.mask ?? 0;
  const n = T.length, keep = [], dumps = []; let flagged = 0, blank = 0;
  for (let i = 0; i < n; i++) {
    const f = F[i];
    // Bit 32 marks a momentum dump: thrusters fire, the pointing jumps, and a false dip often follows. Remember when.
    if (Q && (Q[i] & 32) && T[i] === T[i] && (!dumps.length || T[i] - dumps[dumps.length - 1] > 0.1)) dumps.push(T[i] > 2400000 ? T[i] - 2457000 : T[i]);
    if (!(T[i] === T[i]) || !(f === f) || !Number.isFinite(f)) { blank++; continue; }
    if ((Q && (Q[i] & bits)) || (Q2 && (Q2[i] & bits))) { flagged++; continue; }
    keep.push(i);
  }
  const time = new Float64Array(keep.length), flux = new Float64Array(keep.length), err = E ? new Float64Array(keep.length) : null;
  keep.forEach((i, k) => { time[k] = T[i] > 2400000 ? T[i] - 2457000 : T[i]; flux[k] = L.mag ? 10 ** (-0.4 * F[i]) : L.ppm ? 1 + F[i] * 1e-6 : F[i]; if (err) err[k] = L.mag ? 0 : L.ppm ? E[i] * 1e-6 : E[i]; });
  const mid = median(flux);
  if (!(mid > 0)) throw new Error('light curve has no usable brightness');
  for (let k = 0; k < flux.length; k++) { flux[k] /= mid; if (err) err[k] /= mid; }
  const step = []; for (let k = 1; k < time.length; k++) step.push(time[k] - time[k - 1]);
  return { time, flux, err, dumps, meta: { project: L.project, column: L.flux, tic: h.TICID ?? null, sector: h.SECTOR ?? null, camera: h.CAMERA ?? null, ccd: h.CCD ?? null, tmag: h.TESSMAG ?? null, teff: h.TEFF ?? null, radius: h.RADIUS ?? null, crowd: h.CROWDSAP ?? null, cadence: median(step), rows: n, flagged, blank, kept: keep.length } };
}

/** Average into bins of a fixed width in days. Empty bins are left out, so gaps stay gaps. weight is the number of points averaged. */
export function bin(time, flux, width) {
  const t = [], f = [], w = []; let i = 0;
  while (i < time.length) {
    const edge = time[i] + width; let st = 0, sf = 0, n = 0;
    while (i < time.length && time[i] < edge) { st += time[i]; sf += flux[i]; n++; i++; }
    t.push(st / n); f.push(sf / n); w.push(n);
  }
  return { time: Float64Array.from(t), flux: Float64Array.from(f), weight: Float64Array.from(w) };
}

/** Index ranges [from, to) of unbroken observing, split wherever more than gap days are missing. */
export function segments(time, gap = 0.5) {
  const out = []; let from = 0;
  for (let i = 1; i <= time.length; i++) if (i === time.length || time[i] - time[i - 1] > gap) { out.push([from, i]); from = i; }
  return out;
}

// Tukey's biweight: a weighted mean that gives points far from the middle no say at all. A transit, being a minority of
// low points inside the window, is ignored instead of dragging the trend down as it does with a mean or a short median.
function biweight(x, n, c = 5) {
  const s = x.subarray(0, n).slice().sort(), mid = n % 2 ? s[n >> 1] : (s[(n >> 1) - 1] + s[n >> 1]) / 2;
  for (let i = 0; i < n; i++) s[i] = Math.abs(x[i] - mid);
  s.sort(); const mad = n % 2 ? s[n >> 1] : (s[(n >> 1) - 1] + s[n >> 1]) / 2;
  if (!(mad > 0)) return mid;
  let loc = mid;
  for (let it = 0; it < 10; it++) {
    let a = 0, b = 0;
    for (let i = 0; i < n; i++) { const u = (x[i] - loc) / (c * mad); if (u > -1 && u < 1) { const w = (1 - u * u) ** 2; a += w * x[i]; b += w; } }
    if (!(b > 0)) break;
    const next = a / b, moved = Math.abs(next - loc); loc = next;
    if (moved < 1e-6 * mad) break;
  }
  return loc;
}
function plainMedian(x, n) { const s = x.subarray(0, n).slice().sort(); return n % 2 ? s[n >> 1] : (s[(n >> 1) - 1] + s[n >> 1]) / 2; }

/**
 * The slow wander of the star and the spacecraft, as a sliding window "window" days wide. method: 'biweight' or 'median'.
 * The window never reaches across a gap. Rule of thumb: three times the longest transit you hope to keep.
 * skip: a Uint8Array marking points to leave out of the estimate (known transits); they still get a trend value from their neighbours.
 */
export function trend(time, flux, { method = 'biweight', window = 0.75, gap = 0.5, skip = null } = {}) {
  const out = new Float64Array(time.length), half = window / 2, scratch = new Float64Array(time.length), middle = method === 'median' ? plainMedian : biweight;
  for (const [from, to] of segments(time, gap)) {
    let lo = from, hi = from;
    for (let i = from; i < to; i++) {
      while (time[lo] < time[i] - half) lo++;
      while (hi < to && time[hi] <= time[i] + half) hi++;
      let n = 0; for (let k = lo; k < hi; k++) if (!skip || !skip[k]) scratch[n++] = flux[k];
      out[i] = n >= 3 ? middle(scratch, n) : NaN;
    }
    // Where a window held nothing usable (a masked transit longer than the window, or a lone point), carry the nearest value across.
    for (let i = from, last = NaN; i < to; i++) { if (out[i] === out[i]) last = out[i]; else if (last === last) out[i] = last; }
    for (let i = to - 1, last = NaN; i >= from; i--) { if (out[i] === out[i]) last = out[i]; else out[i] = last === last ? last : flux[i];
    }
  }
  return out;
}

// Value of a coarse series at finer times, by straight lines between neighbours; flat beyond the ends.
function interpolate(ct, cv, time) {
  const out = new Float64Array(time.length); let j = 0;
  for (let i = 0; i < time.length; i++) {
    while (j < ct.length - 2 && ct[j + 1] < time[i]) j++;
    const a = ct[j], b = ct[j + 1];
    out[i] = b === undefined || time[i] <= a ? cv[j] : time[i] >= b ? cv[j + 1] : cv[j] + ((cv[j + 1] - cv[j]) * (time[i] - a)) / (b - a);
  }
  return out;
}

/**
 * Files in, flat series out. For each sector: drop bad cadences, remove the trend, cut upward spikes (flares, cosmic rays; dips are
 * kept, they are what we are looking for), average to binTo days if the cadence is finer, and remove the trend again on clean data.
 * exclude: [{ period, epoch, duration }] of signals already found; their transits are kept out of the trend, so the trend cannot
 * eat into them. Search first without, then prepare again with the candidate excluded before quoting its depth.
 * Returns { time, flux, weight, trend, native, sectors }: flux is 1 out of transit; native keeps every clean point at full cadence.
 */
export function prepare(files, { method = 'biweight', window = 0.75, gap = 0.5, upper = 4, binTo = 10 / 1440, edge = 0, mask, column, tamper, exclude = [] } = {}) {
  // tamper: a test hook that may alter each sector's raw flux (to plant a fake transit) before anything else happens.
  const parts = files.map((b) => { const p = read(b, { mask, column }); tamper?.(p); return p; }).sort((a, b) => a.time[0] - b.time[0]), T = [], F = [], W = [], R = [], NT = [], NF = [], sectors = [], dumps = parts.flatMap((p) => p.dumps);
  const inTransit = (t) => { const m = new Uint8Array(t.length); for (const e of exclude) for (let i = 0; i < t.length; i++) { const x = (t[i] - e.epoch) / e.period; if (Math.abs(x - Math.round(x)) * e.period <= 0.75 * e.duration) m[i] = 1; } return exclude.length ? m : null; };
  for (const p of parts) {
    const coarse = p.meta.cadence < binTo * 0.9, first = coarse ? bin(p.time, p.flux, binTo) : { time: p.time, flux: p.flux, weight: new Float64Array(p.time.length).fill(1) };
    const rough = interpolate(first.time, trend(first.time, first.flux, { method, window, gap, skip: inTransit(first.time) }), p.time), resid = new Float64Array(p.time.length);
    for (let i = 0; i < resid.length; i++) resid[i] = p.flux[i] / rough[i] - 1;
    const sd = scatter(resid), ok = []; for (let i = 0; i < resid.length; i++) if (resid[i] <= upper * sd) ok.push(i);
    const t = Float64Array.from(ok, (i) => p.time[i]), f = Float64Array.from(ok, (i) => p.flux[i]), b = coarse ? bin(t, f, binTo) : { time: t, flux: f, weight: new Float64Array(t.length).fill(1) };
    const tr = trend(b.time, b.flux, { method, window, gap, skip: inTransit(b.time) }), fine = interpolate(b.time, tr, t);
    // Optionally drop the first and last "edge" days of each stretch, where the window is one-sided and ramps are common.
    // Pulsating giants in small apertures can drop close to zero light; dividing by that would turn noise into a dip of many times the star.
    const keep = Uint8Array.from(tr, (v) => (v > 0.2 ? 1 : 0)); if (edge > 0) for (const [from, to] of segments(b.time, gap)) for (let i = from; i < to; i++) if (b.time[i] - b.time[from] < edge || b.time[to - 1] - b.time[i] < edge) keep[i] = 0;
    for (let i = 0; i < b.time.length; i++) if (keep[i]) { T.push(b.time[i]); F.push(b.flux[i] / tr[i]); W.push(b.weight[i]); R.push(tr[i]); }
    for (let i = 0; i < t.length; i++) if (fine[i] > 0.2) { NT.push(t[i]); NF.push(f[i] / fine[i]); }
    sectors.push({ ...p.meta, spikes: p.time.length - ok.length, binned: b.time.length, scatter: sd });
  }
  return { time: Float64Array.from(T), flux: Float64Array.from(F), weight: Float64Array.from(W), trend: Float64Array.from(R), native: { time: Float64Array.from(NT), flux: Float64Array.from(NF) }, sectors, dumps };
}
