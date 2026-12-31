// Offline copies: the non-optical sky maps that can be saved in the browser, what saving them costs, and which of them cover a place.
// The browser fetches the tiles itself, straight from each archive (they all allow it); nothing large passes through this server.
import { get, cached, inRange } from './util.mjs';

/**
 * kind: radio, submm (microwave and millimetre), infrared, uv, xray or gamma. min and order: the map's first and finest tile order.
 * sky: the share of the sky it covers. gal: tiles laid out in galactic coordinates. files and kb: the whole-sky overview (one preview file and
 * every tile down to order `low`, which is 1 unless given). tiles: the usual size of one picture tile in kB at each order, from min on.
 * Measured on 31 December 2026 from file headers, at the places listed in public/js/surveys.js.
 */
const M = (kind, id, min, order, sky, gal, files, kb, tiles, low = 1) => ({ id, kind, min, order, low, sky, frame: gal ? 'galactic' : 'equatorial', over: [files, kb * 1000], mean: tiles.map((x) => x * 1000) });
export const SAVEABLE = [
  M('radio', 'astron.nl/P/lolss_dr1', 0, 8, 0.0168, false, 7, 149, [10, 18, 32, 74, 100, 107, 96, 67, 46]),
  M('radio', 'CDS/P/VLSSr', 0, 5, 0.858, false, 56, 14372, [183, 220, 257, 281, 280, 246]),
  M('radio', 'astron.nl/P/lotss_dr3_high', 0, 9, 0.464, false, 48, 4553, [64, 86, 86, 77, 111, 124, 151, 146, 110, 71]),
  M('radio', 'astron.nl/P/tgssadr', 0, 7, 0.898, false, 61, 13337, [163, 183, 222, 249, 255, 245, 209, 164]),
  M('radio', 'CDS/P/WENSS', 0, 5, 0.268, false, 29, 3958, [73, 128, 189, 238, 216, 168]),
  M('radio', 'CDS/P/Haslam408/v2', 0, 3, 1, true, 1021, 12503, [26, 19, 19, 17], 3),
  M('radio', 'CDS/P/SUMSS', 0, 6, 0.251, false, 29, 2586, [49, 82, 130, 131, 156, 117, 126]),
  M('radio', 'CSIRO/P/RACS/low/I', 0, 8, 0.839, false, 61, 4799, [53, 62, 82, 118, 141, 160, 138, 125, 100]),
  M('radio', 'CSIRO/P/RACS/mid/I', 0, 8, 0.881, false, 61, 14801, [177, 200, 241, 291, 318, 331, 311, 279, 236]),
  M('radio', 'CDS/P/NVSS', 0, 5, 0.824, false, 57, 6938, [79, 102, 128, 140, 137, 103]),
  M('radio', 'CDS/P/HI4PI/NHI', 0, 3, 1, true, 1021, 3968, [8, 6, 6, 5], 3),
  M('radio', 'NRAO/P/VLASS-Quicklook-MedianStack', 0, 9, 0.82, false, 0, 0, []),
  M('submm', 'CDS/P/PLANCK/R3/LFI30', 0, 3, 1, true, 1021, 5712, [6, 5, 6, 6], 3),
  M('submm', 'CDS/P/CO-Dame-2022', 0, 3, 1, true, 1021, 449, [1, 1, 1, 1], 3),
  M('submm', 'CDS/P/ACT-PLANCK/DR4DR6/f150', 0, 4, 1, false, 61, 6811, [103, 88, 90, 90, 87]),
  // cap: the archive offers one order more, but its tiles there are twice the size the map says, and the viewer paints them black.
  { ...M('submm', 'CDS/P/PLANCK/R3/HFI/color', 0, 2, 1, true, 253, 11237, [28, 25, 23], 2), cap: 2 },
  M('infrared', 'CDS/P/2MASS/color', 0, 9, 1, false, 61, 4523, [54, 64, 74, 77, 75, 72, 68, 62, 54, 43]),
  M('infrared', 'CDS/P/SPHEREx/QR2/color', 0, 7, 1, false, 61, 37282, [546, 514, 521, 492, 469, 424, 370, 289]),
  M('infrared', 'CDS/P/JWST/EPO', 0, 14, 0.0000101, false, 52, 73, [1, 1, 1, 1, 2, 3, 9, 27, 85, 188, 371, 485, 512, 491, 386]),
  M('infrared', 'CDS/P/allWISE/color', 0, 8, 1, false, 61, 3001, [37, 38, 60, 73, 89, 102, 92, 60, 39]),
  M('infrared', 'CDS/P/AKARI/FIS/Color', 0, 5, 1, false, 61, 24407, [330, 324, 375, 360, 326, 232]),
  M('infrared', 'ESAVO/P/Herschel/color', 0, 8, 0.452, false, 61, 2334, [38, 30, 51, 62, 80, 122, 104, 85, 52]),
  M('uv', 'CDS/P/GALEXGR6_7/color', 0, 9, 0.79, false, 61, 27722, [410, 373, 300, 286, 316, 346, 400, 455, 459, 416]),
  M('xray', 'JAXA/P/MAXI/GSC/Image', 3, 3, 1, false, 769, 17219, [11], 3),
  M('xray', 'cxc.harvard.edu/P/cda/hips/allsky/rgb', 0, 11, 0.0219, false, 1, 87, [0, 0, 0, 7, 11, 23, 41, 79, 109, 174, 227, 255]),
  M('xray', 'ESDC/P/XMM/EPIC-RGB', 0, 7, 0.132, false, 61, 1240, [23, 15, 13, 15, 20, 42, 69, 100]),
  M('gamma', 'CDS/P/Fermi/color', 0, 3, 1, false, 61, 11410, [158, 156, 120, 87]),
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
  // Part of the app rather than live data. Kept for a minute only, so that it never lags behind an updated page.
  async offlinemaps() { return [SAVEABLE, 60]; },
  async offlinecover(p) { return [await cover(inRange(p.get('ra'), 0, 360, 'ra'), inRange(p.get('dec'), -90, 90, 'dec'), inRange(p.get('r') ?? 0.5, 0.01, 10, 'r')), 86400]; },
};
/** Binary endpoints: name -> async (searchParams, request) => Response. */
export const raw = {};
/** Health checks for the Sources page: id -> async () => anything; throw if the service is down. */
export const checks = {};
