// Turns the numbers of a planet search into plain statements, and prepares its charts. Pure functions, tested offline.
import { share } from './bls.js';

export const GRADE = {
  signal: ['Repeating dip', 'It repeats, stands clear of the noise and passes every check made here.'],
  flagged: ['Repeating dip, probably not a planet', 'It repeats and stands clear of the noise, but at least one check points to something else.'],
  weak: ['Faint hint', 'It stands out a little. Noise does this often, so it is not something to report.'],
  none: ['Nothing convincing', 'The strongest pattern found looks no different from noise.'],
  leftover: ['Left over from another dip', 'Its period is tied to a stronger signal on this star.'],
};

// 0.3 percent: one sector pins a period to about 0.02 percent, while real neighbours such as L 98-59 c and d differ by 1 percent from 2 to 1.
const RATIO = [[1, 'the same period'], [2, 'twice its period'], [0.5, 'half its period'], [3, 'three times its period'], [1 / 3, 'a third of its period']];
/** Which catalogued signals share this period? items: from /api/tesssignals. Strongest statement first. */
export function match(sig, items = []) {
  const rank = { planet: 0, toi: 1, binary: 2, variable: 3, ctoi: 4, tce: 5, note: 6 };
  return items.filter((x) => x.period > 0 && !(x.kind === 'planet' && !x.transits)).map((x) => { const r = RATIO.find(([k]) => Math.abs(sig.period / (x.period * k) - 1) < 0.003); return r && { ...x, relation: r[1], same: r[0] === 1 }; }).filter(Boolean)
    .sort((a, b) => rank[a.kind] - rank[b.kind] || b.same - a.same);
}

/** Neighbours bright enough to cause the whole dip by themselves if they were eclipsed completely. */
export const suspects = (depth, tmag, neighbours = []) => neighbours.filter((s) => s.sep < 63 && s.tmag < tmag + 2.5 * Math.log10((1 - depth) / depth));

/** What the companion would be like, if the dip is a planet crossing this star. */
export function world(sig, star) {
  const aR = star.rho ? 4.21 * sig.period ** (2 / 3) * Math.cbrt(star.rho) : null;   // orbit size in star radii, from Kepler's third law
  return { radius: sig.radius || null, temp: aR && star.teff ? Math.round(star.teff * Math.sqrt(1 / (2 * aR))) : null, orbit: aR && star.radius ? (aR * star.radius) / 215.03 : null };
}
export const size = (r) => (r < 1.6 ? 'about the size of the Earth' : r < 4 ? 'between the Earth and Neptune in size' : r < 7 ? 'about the size of Neptune' : r < 22 ? 'about the size of Jupiter' : 'far larger than Jupiter');

/** Every check made, passed or not: { ok: true | false | null, text }. null means it could not be made or proves nothing. */
export function checks(sig, star = {}) {
  const has = (id) => sig.flags.find((f) => f.id === id), out = [], add = (ids, text) => { const f = ids.map(has).find(Boolean); out.push(f ? { ok: f.bad ? false : null, text: f.text } : { ok: true, text }); };
  add(['single', 'two'], `${sig.transits} separate dips were seen.`);
  if (sig.transits > 1) add(['oddeven'], 'Every other dip has the same depth, as it should for one planet.');
  add(['secondary', 'secondary-small'], 'There is no second dip elsewhere in the orbit, so the companion does not shine by itself.');
  add(['deep', 'big'], star.radius ? `The depth fits something ${size(sig.radius)}.` : 'The dip is no deeper than a planet could make. The size of this star is not known, so the size of the companion is not either.');
  add(['oneevent'], 'No single dip carries the signal alone.');
  add(['dumps'], 'The dips do not line up with the spacecraft’s thruster firings.');
  const f = has('offtarget'), used = sig.centroid || [];
  out.push(f ? { ok: false, text: f.text } : used.length ? { ok: used.some((c) => c.err > 0 && c.arcsecErr < 15) ? true : null, text: used.some((c) => c.arcsecErr < 15) ? 'The star’s image stays put during the dips, so the light is lost close to this star.' : 'The dips are too shallow to tell whether this star or a neighbour is being eclipsed.' }
    : { ok: null, text: star.tmag < 6.8 ? 'This star is too bright to test whether the dips come from a neighbour.' : 'These files do not record where the light came from, so a neighbour cannot be ruled out here. The mission’s own files can.' });
  for (const id of ['orbit', 'shorter']) if (has(id)) out.push({ ok: null, text: has(id).text });
  return out;
}

/** The headline for one signal. */
export function headline(sig, known = []) {
  const d = `A dip repeats every ${sig.period.toFixed(sig.period < 10 ? 4 : 3)} days, ${share(sig.depth)} deep, seen ${sig.transits} ${sig.transits === 1 ? 'time' : 'times'}.`, k = known[0];
  if (sig.grade === 'none') return 'That is not proof that nothing is there: a small planet, or one that was not crossing during these weeks, would be missed.';
  if (sig.grade === 'weak') return `${d} It is too faint to trust. Try other sectors of the same star before giving it any weight.`;
  if (k) return `${d} It is already catalogued: ${k.name}, ${k.status}${k.same ? '' : ` (this is ${k.relation})`}.`;
  if (sig.grade === 'flagged') return `${d} At least one check says this is not a planet of this star.`;
  return `${d} Nothing here rules out a planet. That is not the same as being one: most signals like this turn out to be eclipsing binaries, often a fainter star sharing the same 21-arcsecond pixel.`;
}

// ---------- Charts ----------

/** Average (x, y) points, sorted by x, into bins of a fixed width; gives [x, mean, error of the mean]. */
export function average(points, width) {
  const out = []; let i = 0;
  while (i < points.length) {
    const edge = points[i][0] + width; let n = 0, sx = 0, sy = 0, sq = 0;
    for (; i < points.length && points[i][0] < edge; i++) { const [x, y] = points[i]; n++; sx += x; sy += y; sq += y * y; }
    out.push([sx / n, sy / n, n > 2 ? Math.sqrt(Math.max(0, sq / n - (sy / n) ** 2) / (n - 1)) : 0]);
  }
  return out;
}
/** Brightness around the middle of the dip, every orbit laid on top of the others: hours from mid-dip, percent. */
export function fold(time, flux, { period, epoch, duration }, reach = 3) {
  const pts = [], w = Math.min(period / 2, reach * duration);
  for (let i = 0; i < time.length; i++) { const x = (time[i] - epoch) / period, d = (x - Math.round(x)) * period; if (Math.abs(d) <= w) pts.push([d * 24, (flux[i] - 1) * 100]); }
  return pts.sort((a, b) => a[0] - b[0]);
}
/** The search spectrum squeezed to a drawable number of points, keeping every peak. */
export function peaks(periods, power, want = 900) {
  const m = periods.length, step = Math.max(1, Math.ceil(m / want)), out = [];
  for (let a = 0; a < m; a += step) { let b = a; for (let i = a; i < Math.min(m, a + step); i++) if (power[i] > power[b]) b = i; out.push([periods[b], power[b]]); }
  return out.sort((a, b) => a[0] - b[0]);
}

/** Sectors observed one after another, with no more than a few days between them. Longer gaps make the search far slower. */
export function runs(items, gap = 4) {
  const out = [], by = new Map();
  for (const x of [...items].sort((a, b) => a.start - b.start)) { const k = x.project, list = by.get(k) || by.set(k, []).get(k), last = list.at(-1); if (last && x.sector === last.at(-1).sector) { if (x.cadence < last.at(-1).cadence) last[last.length - 1] = x; continue; } if (last && x.start - last.at(-1).end < gap) last.push(x); else list.push([x]); }
  for (const [project, list] of by) for (const files of list) out.push({ project, files, days: files.at(-1).end - files[0].start });
  return out;
}
