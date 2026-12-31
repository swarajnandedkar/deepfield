// One call from downloaded files to vetted signals: prepare, search, then go back and measure each signal properly.
import { prepare } from './lightcurve.js';
import { search, measure, refine, vet, aliases } from './bls.js';
import { centroidShift } from './centroid.js';

// What may be called what. Calibrated on 49 searches with nothing to find (strongest SDE 7.4, none reached 8).
export const LIMITS = { sde: 8, snr: 8, transits: 3, look: 6 };

/**
 * files: ArrayBuffers of light curves of ONE star from ONE unbroken run of sectors. star: { rho, radius, tmag } from the TESS Input Catalog.
 * Returns { lc, signals, runs }. Each signal has been re-measured after the trend was recomputed with its own transits left out
 * (so the trend cannot eat into them), carries a centroid test where the files allow one, and a grade:
 *   'signal'  clears every limit and no check objects
 *   'flagged' clears the limits but a check points at an impostor
 *   'weak'    stands out a little; not something to report
 *   'none'    indistinguishable from noise
 */
export async function hunt(files, { star = {}, method = 'biweight', window = 0.75, binTo = 10 / 1440, pmin = 0.5, pmax, oversample = 2, uniform = true, most = 4, engine, limit, progress } = {}) {
  const rho = star.rho || 1, opts = { method, window, binTo }, first = prepare(files, opts), cadence = first.sectors[0].cadence;
  const res = await search(first, { pmin, pmax, oversample, uniform, rho, rstar: star.radius || null, most, sdeStop: LIMITS.look, dumps: first.dumps, floor: Math.max(cadence, 0.5 / 24), ...(engine ? { engine } : {}), ...(limit ? { limit } : {}), progress });
  const real = res.signals.filter((s) => !s.harmonicOf && s.sde >= LIMITS.look), exclude = real.map((s) => ({ period: s.period, epoch: s.epoch, duration: s.duration }));
  const lc = exclude.length ? prepare(files, { ...opts, exclude }) : first, N = [lc.native.time, lc.native.flux, new Float64Array(lc.native.time.length).fill(1)];
  const signals = res.signals.map((s) => {
    if (!real.includes(s)) return { ...s, grade: s.harmonicOf ? 'leftover' : 'none' };
    // Other signals' transits would spoil this one's baseline and its hunt for a second dip, so they are cut out first.
    const others = exclude.filter((e) => e.period !== s.period), keep = []; for (let i = 0; i < N[0].length; i++) if (others.every((e) => { const x = (N[0][i] - e.epoch) / e.period; return Math.abs(x - Math.round(x)) * e.period > e.duration; })) keep.push(i);
    const M = N.map((a) => Float64Array.from(keep, (i) => a[i])), box = refine(...M, s.period, s.duration), m = measure(...M, box, { dumps: lc.dumps, rstar: star.radius || null }), al = aliases(...M, m);
    const flags = vet(m, al, { rstar: star.radius || null, rho: star.rho || null }), centroid = star.tmag !== undefined && star.tmag < 6.8 ? [] : centroidShift(files, m, { window }).filter((c) => c.usable);
    // Saturated stars (brighter than about magnitude 6.8) bleed along columns and their centroids mean nothing.
    const off = centroid.filter((c) => c.sigma >= 5 && c.arcsec >= 10 && c.arcsec < 150);
    if (off.length) flags.push({ id: 'offtarget', bad: true, text: `The star’s image shifts during the dips (sector ${off.map((c) => c.sector).join(', ')}), as if the light were lost about ${Math.round(off[0].arcsec)} arcseconds away. The dip probably belongs to a neighbouring star.` });
    const strong = s.sde >= LIMITS.sde && m.snr >= LIMITS.snr && m.transits >= LIMITS.transits;
    return { ...s, ...m, sde: s.sde, sdeRobust: s.sdeRobust, firstDepth: s.depth, aliases: al, flags, centroid, grade: !strong ? 'weak' : flags.some((f) => f.bad) ? 'flagged' : 'signal' };
  });
  return { lc, signals, runs: res.runs, span: res.span };
}
