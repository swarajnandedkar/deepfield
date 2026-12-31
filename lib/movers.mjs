// Moving-object hunt: which TESS sectors saw a place, and a patch of their images cut out for the browser to search.
// The images themselves (hundreds of megabytes) go straight from the archive's public storage to the browser, never through here.
import { get, cached, UpstreamError, BadRequest, inRange } from './util.mjs';

const TESSCUT = 'https://mast.stsci.edu/tesscut/api/v0.1';
const STAGED = /^https:\/\/stpubdata\.s3(?:\.us-east-1)?\.amazonaws\.com\/tess\/public\/staged_cutouts\/[\w.+/-]{5,200}\.zip$/;

/** How often each part of the mission took a picture, and about how many pictures a sector holds. [last sector, minutes, pictures] */
const ERAS = [[26, 30, 1240], [55, 10, 3700], [Infinity, 200 / 60, 11000]];
export const era = (sector) => { const [, minutes, pictures] = ERAS.find(([last]) => sector <= last); return { minutes, pictures }; };
/** Size of the download in bytes: each exposure is one table row of five images. */
export const bytesFor = (sector, nx, ny) => Math.round(28900 + era(sector).pictures * (66 + 20 * nx * ny));
/** Roughly when a sector was observed. Sectors follow each other every 27.3 days on average from 25 July 2018. */
const about = (sector) => new Date(Date.UTC(2018, 6, 25) + (sector - 1) * 27.3 * 864e5).toISOString().slice(0, 7);

const sectors = (ra, dec) => cached(`tesscut:${ra.toFixed(3)}:${dec.toFixed(3)}`, 864e5, async () => {
  const d = await get(`${TESSCUT}/sector?ra=${ra}&dec=${dec}`, { timeout: 20000 });
  // Numbers above 1000 are short special pointings, not ordinary four-week sectors.
  return (d.results || []).map((s) => Number(s.sector)).filter((s) => s > 0 && s < 1000).sort((a, b) => a - b).map((sector) => ({ sector, ...era(sector), about: about(sector) }));
});
/** Ask the archive to cut a patch. It answers with the address of a file that is kept for about a day. */
const stage = (ra, dec, sector, nx, ny) => cached(`tessstage:${ra.toFixed(4)}:${dec.toFixed(4)}:${sector}:${nx}x${ny}`, 10 * 3600e3, async () => {
  const d = await get(`${TESSCUT}/astrocut?${new URLSearchParams({ ra, dec, x: nx, y: ny, units: 'px', sector })}`, { timeout: 90000, as: 'location' });
  if (d.location) { if (!STAGED.test(d.location)) throw new UpstreamError('mast.stsci.edu', 'sent an address this app does not expect'); return { url: d.location }; }
  if (/Missing sector|"results":\s*\[\]/.test(d.body || '')) return { url: null };
  throw new UpstreamError('mast.stsci.edu', 'sent no images');
});

/** JSON endpoints: name -> async (searchParams) => [body, maxAgeSeconds, status?]. */
export const routes = {
  async skysectors(p) { return [await sectors(inRange(p.get('ra'), 0, 360, 'ra'), inRange(p.get('dec'), -90, 90, 'dec')), 86400]; },
  async skycut(p) {
    const ra = inRange(p.get('ra'), 0, 360, 'ra'), dec = inRange(p.get('dec'), -90, 90, 'dec'), sector = Math.round(inRange(p.get('sector'), 1, 999, 'sector')), nx = Math.round(inRange(p.get('nx'), 20, 99, 'nx')), ny = Math.round(inRange(p.get('ny'), 20, 99, 'ny'));
    if (bytesFor(sector, nx, ny) > 1.1e9) throw new BadRequest('This patch is too large for that sector');
    const d = await stage(ra, dec, sector, nx, ny);
    return d.url ? [{ ...d, bytes: bytesFor(sector, nx, ny), ...era(sector) }, 0] : [{ error: 'That sector did not see this place' }, 0, 404];
  },
};
/** Binary endpoints: name -> async (searchParams, request) => Response. */
export const raw = {};
/** Health checks for the Sources page: id -> async () => anything; throw if the service is down. */
export const checks = { tesscut: () => get(`${TESSCUT}/sector?ra=97&dec=-65.6`, { timeout: 9000 }) };
