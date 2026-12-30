// "Is this already known?" for a position on the sky, and when given, a time.
import { api } from './dom.js';

/**
 * pos: { ra, dec } in degrees; opts: { radius: arcseconds (default 5), at: ISO time of the observation, signal }.
 * Resolves with { objects, stars, variables, transients, movers, checked, failed }; each list holds
 * { name, type, sep (arcseconds), source, url? } nearest first. `checked` and `failed` name the services asked.
 */
export const check = (pos, { radius = 5, at, signal } = {}) => api('known', { ra: pos.ra.toFixed(6), dec: pos.dec.toFixed(6), r: radius, at }, signal);

/** One plain sentence for a result: { known: boolean, text }. */
export function verdict(r) {
  const first = r.movers?.[0] || r.transients?.[0] || r.variables?.[0] || r.objects?.[0] || r.stars?.[0];
  if (first) return { known: true, text: `${first.name}${first.type ? `, ${first.type}` : ''}` };
  return { known: false, text: r.failed?.length ? `Nothing found, but ${r.failed.join(', ')} did not answer` : 'Nothing catalogued here' };
}
