// SIMBAD, the reference catalogue of objects outside the solar system.
// The home service in Strasbourg has been offline since December 2026, so this asks the mirrors.
import { get, tap, race } from './util.mjs';
import { tapRows } from './parse.mjs';

const MIRRORS = ['https://simbad.cfa.harvard.edu/simbad', 'https://simbad.idia.ac.za/simbad'];
/** Pages a person can open. */
export const SIMBAD_PAGE = MIRRORS[1];

/**
 * Run an ADQL query on whichever mirror answers first. Keep queries cheap: the mirrors carry everybody's traffic,
 * and "order by nbref" over a cone ties one up for minutes. Sort in JavaScript instead.
 */
export const simbad = (query, { timeout = 9000, gap = 1500 } = {}) => race(MIRRORS.map((m) => async () => tapRows(await get(
  tap(`${m}/sim-tap/sync`, null, { QUERY: null, REQUEST: null, LANG: null, FORMAT: null, request: 'doQuery', lang: 'adql', format: 'json', query }), { timeout },
))), gap);
