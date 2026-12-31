// Offline copies: the non-optical sky maps that can be saved in the browser, what saving them costs, and which of them cover a place.
// The browser fetches the tiles itself, straight from each archive (they all allow it); nothing large passes through this server.
import { get, cached, inRange } from './util.mjs';

/**
 * kind: radio, submm (microwave and millimetre), infrared, uv, xray or gamma. min and order: the map's first and finest tile order.
 * sky: the share of the sky it covers. gal: tiles laid out in galactic coordinates. files and kb: the whole-sky overview (one preview file and
 * every tile at orders 0 and 1). tiles: the usual size of one picture tile in kB at each order, from min on.
 * Measured on 31 December 2026 from file headers, at the places listed in public/js/surveys.js.
 */
const M = (kind, id, min, order, sky, gal, files, kb, tiles) => ({ id, kind, min, order, sky, frame: gal ? 'galactic' : 'equatorial', over: [files, kb * 1000], mean: tiles.map((x) => x * 1000) });
export const SAVEABLE = [
//TABLE
];
// The registry has no outline of this map's coverage, so it can never say whether a place is on it.
const NO_OUTLINE = new Set(['ESDC/P/XMM/EPIC-RGB']);

/** Which of the maps have data within r degrees of a position: true, false, or null when the registry cannot tell. */
const cover = (ra, dec, r) => cached(`cover:${ra.toFixed(3)}:${dec.toFixed(3)}:${r}`, 7 * 864e5, async () => {
  const q = new URLSearchParams({ get: 'id', fmt: 'json', RA: ra, DEC: dec, SR: r, ID: SAVEABLE.map((m) => m.id).join(',') });
  const found = new Set(await get(`https://alasky.cds.unistra.fr/MocServer/query?${q}`, { timeout: 12000 }));
  return { here: Object.fromEntries(SAVEABLE.map((m) => [m.id, found.has(m.id) || (NO_OUTLINE.has(m.id) ? null : false)])) };
});

/** JSON endpoints: name -> async (searchParams) => [body, maxAgeSeconds, status?]. Throw BadRequest (lib/util.mjs) for bad input. */
export const routes = {
  async offlinemaps() { return [SAVEABLE, 3600]; },
  async offlinecover(p) { return [await cover(inRange(p.get('ra'), 0, 360, 'ra'), inRange(p.get('dec'), -90, 90, 'dec'), inRange(p.get('r') ?? 0.5, 0.01, 10, 'r')), 86400]; },
};
/** Binary endpoints: name -> async (searchParams, request) => Response. */
export const raw = {};
/** Health checks for the Sources page: id -> async () => anything; throw if the service is down. */
export const checks = {};
