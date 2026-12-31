// One call from downloaded files to vetted signals: prepare, search, then go back and measure each signal properly.
import { prepare } from './lightcurve.js';
import { search, measure, refine, vet, aliases } from './bls.js';
import { centroidShift, sourceOf } from './centroid.js';

// What may be called what. Calibrated on 49 searches with nothing to find (strongest score 7.4, none reached 8). A dip that stands out of the
// noise 15 times over needs no help from the score, which stays low when a signal is so strong that it fills the whole spectrum.
export const LIMITS = { sde: 8, snr: 8, transits: 3, look: 6, plain: 15 };
const strong = (sde, m) => m.transits >= LIMITS.transits && m.snr >= LIMITS.snr && (sde >= LIMITS.sde || (sde >= LIMITS.look && m.snr >= LIMITS.plain));

/**
 * A search for repeating dips folds a single one onto empty stretches of the light curve and counts those too. When only one or two of the places
 * hold a clear dip, say so: keep those, with their own depth, and for two the time between them.
 */
export function countSeen(m) {
  if (!(m.events?.length > 1) || m.events.length > 12 || !(m.snr >= LIMITS.plain)) return m;
  const most = Math.max(...m.events.map((e) => e.depth)), seen = m.events.filter((e) => e.depth > 0.3 * most && e.depth > 4 * e.err); if (!seen.length || seen.length >= Math.min(3, m.events.length)) return m;
  let w = 0, d = 0; for (const e of seen) { w += 1 / e.err ** 2; d += e.depth / e.err ** 2; } const depth = d / w;
  return { ...m, depth, snr: depth * Math.sqrt(w), radius: m.radius ? m.radius * Math.sqrt(depth / m.depth) : null, transits: seen.length, events: seen, epoch: seen[0].time, period: seen.length === 2 ? seen[1].time - seen[0].time : m.period };
}

/**
 * files: ArrayBuffers of light curves of ONE star from ONE unbroken run of sectors. star: { rho, radius, tmag, teff, neighbours } from the TESS Input Catalog.
 * Returns { lc, signals, runs }. Each signal has been re-measured after the trend was recomputed with the transits left out
 * (so the trend cannot eat into them), carries a centroid test where the files allow one, and a grade:
 *   'signal'   clears every limit and no check objects
 *   'flagged'  clears the limits but a check points at an impostor
 *   'few'      a clear dip, but seen only once or twice, so it has no certain period
 *   'weak'     stands out a little; not something to report
 *   'leftover' tied to a stronger signal
 *   'none'     indistinguishable from noise
 */
export async function hunt(files, { star = {}, method = 'biweight', window = 0.75, binTo = 10 / 1440, pmin = 0.5, pmax, oversample = 2, uniform = true, most = 4, engine, limit, progress } = {}) {
  const rho = star.rho || 1, opts = { method, window, binTo }, first = prepare(files, opts), cadence = first.sectors[0].cadence, rstar = star.radius || null;
  const res = await search(first, { pmin, pmax, oversample, uniform, rho, star, most, sdeStop: LIMITS.look, dumps: first.dumps, floor: Math.max(cadence, 0.5 / 24), ...(engine ? { engine } : {}), ...(limit ? { limit } : {}), progress });
  const sound = (s) => s.transits > 0 && Number.isFinite(s.depth) && s.depth > 0 && s.depth <= 1 && Number.isFinite(s.snr), found = res.signals.filter(sound);
  // Only signals that stand on their own may be cut out while the others are measured. Noise cut out as if it were a signal can take a real planet with it.
  const box = (s) => ({ period: s.period, epoch: s.epoch, duration: s.duration }), solid = found.filter((s) => !s.harmonicOf && strong(s.sde, s) && (2 * s.duration) / s.period < 0.15);
  const lc = solid.length ? prepare(files, { ...opts, exclude: solid.map(box) }) : first, N = [lc.native.time, lc.native.flux, new Float64Array(lc.native.time.length).fill(1)];
  const signals = found.map((s) => {
    if (s.harmonicOf || s.sde < LIMITS.look) return { ...s, grade: s.harmonicOf ? 'leftover' : 'none' };
    const others = solid.filter((e) => e !== s), keep = []; for (let i = 0; i < N[0].length; i++) if (others.every((e) => { const x = (N[0][i] - e.epoch) / e.period; return Math.abs(x - Math.round(x)) * e.period > e.duration; })) keep.push(i);
    const M = N.map((a) => Float64Array.from(keep, (i) => a[i])); let m = measure(...M, refine(...M, s.period, s.duration), { dumps: lc.dumps, rstar }), al = aliases(...M, m);
    // The second look should sharpen the first, not contradict it. When it does, something was cut away that belonged to the dip.
    if (!sound(m) || m.depth < 0.6 * s.depth || m.transits < 0.7 * s.transits) { m = s; al = s.aliases; }
    m = countSeen(m); if (m.transits < LIMITS.transits) al = [];
    const flags = vet(m, al, star), sure = strong(s.sde, m), few = !sure && m.transits < LIMITS.transits && m.snr >= LIMITS.plain;
    // Saturated stars (brighter than about magnitude 6.8) bleed along columns and their centroids mean nothing.
    const centroid = star.tmag !== undefined && star.tmag !== null && star.tmag < 6.8 ? [] : centroidShift(files, m, { window }).filter((c) => c.usable), source = sourceOf(centroid, star);
    if (source.state === 'away') flags.push({ id: 'offtarget', bad: true, text: `The star’s image shifts during the dips in ${source.sectors.length === 1 ? `sector ${source.sectors[0]}` : `all ${source.sectors.length} sectors`}, as if the light were lost about ${Math.round(source.arcsec)} arcseconds away. The dip probably belongs to a neighbouring star.` });
    return { ...s, ...m, sde: s.sde, sdeRobust: s.sdeRobust, firstDepth: s.depth, aliases: al, flags, centroid, source, grade: few ? 'few' : !sure ? 'weak' : flags.some((f) => f.bad) ? 'flagged' : 'signal' };
  });
  // The spectrum of the first pass goes with whatever leads the list.
  if (signals.length && !signals[0].spectrum && res.signals[0]?.spectrum) signals[0].spectrum = res.signals[0].spectrum;
  return { lc, signals, runs: res.runs, span: res.span };
}
