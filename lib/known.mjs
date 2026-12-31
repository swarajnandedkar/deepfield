// "Is this already known?": catalogued objects, variable stars, transients and solar system bodies at a position and time,
// plus the public brightness measurements of a spot and the survey alerts around one.
// Endpoints defined here are picked up by lib/api.mjs. See the note above `raw` there for the three kinds.
import { inflateRaw } from 'node:zlib';
import { promisify } from 'node:util';
import { get, tap, race, cached, num, clean, separation, mjdToIso, UpstreamError, BadRequest, inRange } from './util.mjs';
import { tapRows, csv } from './parse.mjs';
import { simbad as askMirrors, SIMBAD_PAGE } from './simbad.mjs';

const K = Math.PI / 180, HOUR = 3600e3;
const simbad = (q) => askMirrors(q, { gap: 700 });   // one mirror or the other is often slow, so do not wait long before asking the second
const FASTEST = 10.5;            // arcseconds a year: Barnard's Star, the fastest in the sky, moves 10.39
const arcsec = (ra1, dec1, ra2, dec2) => +(separation(ra1, dec1, ra2, dec2) * 3600).toFixed(2);
const f6 = (x) => (+x).toFixed(6);
const round = (v, d) => (num(v) === null ? null : +num(v).toFixed(d));
const day = (mjd) => mjdToIso(mjd)?.slice(0, 10) || null;

// ---------- Plumbing for the few services that need more than a plain GET ----------

const gates = new Map();
/** At most n of these at a time. JPL's one-at-a-time rule is kept by get() itself. */
async function gate(name, n, fn) {
  const g = gates.get(name) || gates.set(name, { active: 0, queue: [] }).get(name);
  if (g.active >= n) await new Promise((r) => g.queue.push(r));
  g.active++;
  try { return await fn(); } finally { g.active--; g.queue.shift()?.(); }
}
const AGENT = 'deepfield/1.0 (archive browser)';
/** For a POST body or a binary file, which get() does not do. */
const send = (url, { timeout = 12000, body, agent = AGENT, bytes = false } = {}) => { const { host } = new URL(url); return gate(host, 2, async () => {
  let r;
  try { r = await fetch(url, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), signal: AbortSignal.timeout(timeout), headers: { 'user-agent': agent, ...(body ? { 'content-type': 'application/json' } : {}) } }); }
  catch (e) { throw new UpstreamError(host, e.name === 'TimeoutError' ? `no answer within ${Math.round(timeout / 1000)} s` : 'could not connect'); }
  if (!r.ok) { await r.body?.cancel(); throw new UpstreamError(host, `answered with HTTP ${r.status}`); }
  if (bytes) return Buffer.from(await r.arrayBuffer());
  try { return await r.json(); } catch { throw new UpstreamError(host, 'sent an unreadable answer'); }
}); };
/** One more try, for services whose failures are brief. */
const again = (fn, wait = 600) => fn().catch(async (e) => { if (!/HTTP 5\d\d/.test(e.message)) throw e; await new Promise((r) => { setTimeout(r, wait); }); return fn(); });

// ---------- Time and motion ----------

export const yearOf = (iso) => { const t = Date.parse(iso), y = new Date(t).getUTCFullYear(), a = Date.UTC(y, 0, 1); return y + (t - a) / (Date.UTC(y + 1, 0, 1) - a); };
/** "2023-06-01" or "2023-06-01T07:34[:01[.5]][Z]", in universal time. */
export function moment(v) {
  if (!v) return null;
  const m = String(v).trim().match(/^(\d{4})-(\d\d)-(\d\d)(?:[T ](\d\d):(\d\d)(?::(\d\d(?:\.\d+)?))?)?Z?$/), t = m && Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4] || '12'}:${m[5] || '00'}:${m[6] ? m[6].slice(0, 6) : '00'}Z`);
  // Date.parse rolls "31 February" over into March, so read the day back.
  if (!m || !Number.isFinite(t) || new Date(t).getUTCDate() !== +m[3]) throw new BadRequest('at must look like 2023-06-01 or 2023-06-01T07:34, in universal time');
  if (+m[1] < 1850 || +m[1] > 2100) throw new BadRequest('at must be between 1850 and 2100');
  return { iso: new Date(t).toISOString(), year: yearOf(new Date(t).toISOString()), hasTime: Boolean(m[4]) };
}
/** Where a star with this motion (milliarcseconds a year) is at another date. Straight-line motion: good to a fraction of an arcsecond over a century. */
export function propagate(ra, dec, pmra, pmdec, fromYear, toYear) {
  if (num(pmra) === null || num(pmdec) === null) return [ra, dec];
  const dt = toYear - fromYear;
  return [(ra + (pmra * dt) / 3.6e6 / Math.cos(dec * K) + 360) % 360, dec + (pmdec * dt) / 3.6e6];
}
/**
 * How close a catalogued star comes to the asked position. ask: { ra, dec, from, to }: from and to are years, the same one for a dated image.
 * Without a date they span 2000 to now, and the closest approach on that path counts, because a position copied from a catalogue and one
 * measured last night can differ by minutes of arc for a nearby star. Returns { sep, ra, dec, year, was }: was is the distance at the catalogue date.
 */
export function closest(ask, x, epoch) {
  const pmra = num(x.pmra), pmdec = num(x.pmdec), was = arcsec(ask.ra, ask.dec, x.ra, x.dec), at = (y) => propagate(x.ra, x.dec, pmra, pmdec, epoch, y);
  let year = ask.to;
  if (ask.to > ask.from && pmra !== null && pmdec !== null) {
    const c = Math.cos(ask.dec * K), flat = ([a, d]) => [(((a - ask.ra + 540) % 360) - 180) * c, d - ask.dec], [x0, y0] = flat(at(ask.from)), [x1, y1] = flat(at(ask.to)), dx = x1 - x0, dy = y1 - y0, l = dx * dx + dy * dy;
    year = ask.from + (l ? Math.max(0, Math.min(1, -(x0 * dx + y0 * dy) / l)) : 0) * (ask.to - ask.from);
  }
  const [ra, dec] = at(year);
  return { sep: arcsec(ask.ra, ask.dec, ra, dec), ra: +ra.toFixed(6), dec: +dec.toFixed(6), year: +year.toFixed(1), was };
}
/** How far out a star could have come from, in degrees, and the years it had to get here. */
export function reach(ask, epoch) {
  const years = Math.max(Math.abs(ask.from - epoch), Math.abs(ask.to - epoch)), near = (1.5 * ask.r) / 3600;
  return { near, years, wide: near + (FASTEST * years) / 3600 };
}
/**
 * ADQL that keeps only stars whose own motion could have carried them into the circle since the catalogue date. Asking the service to do this
 * leaves a handful of rows even in the Milky Way, so nothing has to be cut off by a row limit.
 */
export function couldArrive(ask, z, [ra, dec, pm]) {
  const c = Math.max(0.01, Math.cos(ask.dec * K)).toFixed(6), far = `(${z.near.toFixed(6)}+${pm}*${(z.years / 3.6e6).toExponential(6)})`, d = `abs(${ra}-(${f6(ask.ra)}))`;   // brackets: two minus signs in a row start a comment
  return `abs(${dec}-(${f6(ask.dec)}))<${far}${Math.abs(ask.dec) > 88 ? '' : ` and (${d}*${c}<${far}*1.05 or (360-${d})*${c}<${far}*1.05)`}`;
}
const cone = (ra, dec, a, d, deg) => `contains(point('ICRS',${a},${d}),circle('ICRS',${f6(ra)},${f6(dec)},${f6(deg)}))=1`;

// ---------- 1. SIMBAD: anything with a name (positions are for the year 2000) ----------

const VARIABLE = new Set(['V*', 'Pu*', 'RR*', 'Ce*', 'cC*', 'dS*', 'gD*', 'bC*', 'WV*', 'RV*', 'SX*', 'Mi*', 'LP*', 'Ir*', 'Er*', 'Ro*', 'BY*', 'RS*', 'El*', 'EB*', 'CV*', 'Or*', 'TT*', 'Ae*', 'a2*', 'HXB', 'LXB', 'XB*', 'Sy*', 'RC*', 'Ev*']);
const words = (s) => clean(s)?.replace(/SuperNova/g, 'supernova').replace(/^([A-Z])(?=[a-z]+( |$))/, (c) => c.toLowerCase()).replace(/ (Stars?|Nova|Variable|Binary|Galaxy|Galaxies|Nucleus|Candidate|Planet|Region|Cluster|Remnant|Nebula|Source|Group|Pair|Burst|Event|Cloud)\b/g, (m) => m.toLowerCase()).replace(/^infra-Red/i, 'infrared') || null;
/** Sort SIMBAD's few hundred type codes into what matters here. path is its family tree, for example "G > AGN > QSO". */
export function simbadKind(otype, path, about) {
  const code = String(otype || ''), p = ` ${path || code} `, maybe = /\?$/.test(code) || /candidate/i.test(about || ''), bare = code.replace(/\?$/, '').replace(/\*?$/, (m) => m);
  if (/^Pl/.test(code) || / Pl /.test(p)) return 'planet';
  if (/^(rB|gB|GWE)$/.test(bare)) return 'burst';                   // seen for seconds in radio or gamma rays, and often placed only roughly
  if (/ PN /.test(p)) return 'nebula';                              // SIMBAD files planetary nebulae under stars
  if (/^SN(\*|$)/.test(bare)) return maybe ? 'possible supernova' : 'supernova';
  if (/^No(\*|$)/.test(bare)) return maybe ? 'possible nova' : 'nova';
  if (/ QSO /.test(p)) return maybe ? 'possible quasar' : 'quasar';
  if (/ AGN /.test(p)) return maybe ? 'possible active galaxy' : 'active galaxy';
  if (/^ G /.test(p)) return 'galaxy';
  if (VARIABLE.has(code)) return 'variable star';
  if (maybe && (VARIABLE.has(`${bare}*`) || VARIABLE.has(bare))) return 'possible variable star';
  if (/^ \* /.test(p)) return 'star';
  if (/GlC|OpC|Cl\*/.test(p)) return 'star cluster';
  return 'other';
}
/** A position of exactly 0, 0 is how a catalogue says that it has none. */
const nowhere = (ra, dec) => +ra === 0 && +dec === 0;
/** "SNIIpec" as SIMBAD files a supernova's spectrum, in the form the Transient Name Server uses: "SN II pec". */
const snType = (s) => { const m = clean(s)?.match(/^SN ?(II[-LPbn]*|Ib\/c|I[abcn]*)(.*)$/); return m ? `SN ${m[1]}${m[2] ? ` ${m[2].replace(/^[-\s]+/, '')}` : ''}` : null; };
const page = (name) => `${SIMBAD_PAGE}/sim-id?Ident=${encodeURIComponent(name)}`;
const GREEK = { alf: 'Alpha', bet: 'Beta', gam: 'Gamma', del: 'Delta', eps: 'Epsilon', zet: 'Zeta', eta: 'Eta', tet: 'Theta', iot: 'Iota', kap: 'Kappa', lam: 'Lambda', 'mu.': 'Mu', 'nu.': 'Nu', ksi: 'Xi', omi: 'Omicron', 'pi.': 'Pi', rho: 'Rho', sig: 'Sigma', tau: 'Tau', ups: 'Upsilon', phi: 'Phi', khi: 'Chi', psi: 'Psi', ome: 'Omega' };
/** SIMBAD's main names carry a kind of prefix and clip Greek letters to three: "* alf CMa" is Alpha CMa. */
export const tidyName = (s) => String(s).replace(/^(NAME|V\*|\*\*?) +/, '').replace(/\s+/g, ' ').trim().replace(/^([a-z]{2,3}\.?)(?=\d* [A-Z][A-Za-z]{2}\b)/, (m) => GREEK[m] || m);

async function askSimbad(ask) {
  const z = reach(ask, 2000), cols = 'main_id,ra,dec,basic.otype,description,path,pmra,pmdec,plx_value,rvz_redshift,sp_type,V,G,nbref', from = 'basic left join otypedef on basic.otype=otypedef.otype left join allfluxes on oid=oidref', TOP = 120;
  const [near, fast] = await Promise.all([
    simbad(`select top ${TOP} ${cols},distance(point('ICRS',ra,dec),point('ICRS',${f6(ask.ra)},${f6(ask.dec)})) as away from ${from} where ${cone(ask.ra, ask.dec, 'ra', 'dec', z.near)} order by away`),
    z.wide > z.near + 1e-5 ? simbad(`select top 400 ${cols} from ${from} where ${cone(ask.ra, ask.dec, 'ra', 'dec', z.wide)} and pmra is not null and ${couldArrive(ask, z, ['ra', 'dec', 'sqrt(pmra*pmra+pmdec*pmdec)'])}`) : [],
  ]);
  return { ...readSimbad([...near, ...fast], ask), note: near.length >= TOP ? `Crowded: only the ${TOP} nearest entries were read.` : fast.length >= 400 ? 'Crowded: some fast-moving stars further out were not read.' : null };
}
export function readSimbad(rows, ask) {
  const seen = new Set(), items = [], gone = [];
  for (const x of rows) {
    if (seen.has(x.main_id) || num(x.ra) === null || nowhere(x.ra, x.dec)) continue; seen.add(x.main_id);
    const kind = simbadKind(x.otype, x.path, x.description), at = closest(ask, x, 2000), pm = num(x.pmra) === null ? null : +Math.hypot(x.pmra, x.pmdec).toFixed(1);
    if (kind === 'planet') continue;                                // planets sit on their star; naming one of them for the star would mislead
    const it = { name: tidyName(x.main_id), kind, type: (/super/.test(kind) && snType(x.sp_type)) || words(x.description), ...at, pm, vmag: num(x.V), gmag: round(x.G, 2), redshift: num(x.rvz_redshift), papers: num(x.nbref), source: 'SIMBAD', url: page(x.main_id) };
    if (at.sep <= ask.r) items.push(it); else if (at.was <= ask.r) gone.push({ ...it, epoch: 2000 });
  }
  return { items, gone };
}

// ---------- 2. Gaia DR3: stars to about magnitude 21, with their motion (positions are for 2016.0) ----------

const GAIA_CLASS = { RR: 'RR Lyrae star', ECL: 'eclipsing binary', LPV: 'long-period variable', SOLAR_LIKE: 'star with spots', S: 'short-timescale variable', 'DSCT|GDOR|SXPHE': 'delta Scuti kind', AGN: 'active galaxy', CEP: 'Cepheid', CV: 'cataclysmic variable', WD: 'variable white dwarf', RS: 'RS CVn star', YSO: 'young star', 'BE|GCAS': 'Be star', BCEP: 'beta Cephei star', SPB: 'slowly pulsating B star', SYST: 'symbiotic star', RCB: 'R CrB star', ELL: 'ellipsoidal variable', EP: 'planet transit candidate', MICROLENSING: 'microlensing event', GALAXY: 'galaxy' };
const yes = (v) => v === true || v === 1 || v === '1' || v === 'true';
const MAST_GAIA = 'https://mast.stsci.edu/vo-tap/api/v0.1/gaiadr3/sync', ESASKY = 'https://sky.esa.int/esasky-tap/tap/sync';
async function askGaia(ask) {
  const z = reach(ask, 2016), cols = 'g.source_id,g.ra,g.dec,g.pmra,g.pmdec,g.parallax,g.parallax_error,g.phot_g_mean_mag,g.bp_rp,g.phot_variable_flag,g.in_qso_candidates,g.in_galaxy_candidates', TOP = 500;
  const near = `1=${cone(ask.ra, ask.dec, 'g.ra', 'g.dec', z.near).slice(0, -2)}`, fast = `1=${cone(ask.ra, ask.dec, 'g.ra', 'g.dec', z.wide).slice(0, -2)} and ${couldArrive(ask, z, ['g.ra', 'g.dec', 'g.pm'])}`, moving = z.wide > z.near + 1e-5;
  const both = async (one) => { const [a, b] = await Promise.all([one(near, true), moving ? one(fast, false) : []]); return { rows: [...a, ...b], cut: a.length >= TOP || b.length >= TOP }; };
  // MAST refuses to sort by distance, so it sends up to 500 rows and the sorting happens here. ESASky is the understudy: it has the variability flag but not the class.
  const got = await race([
    () => both(async (where) => tapRows(await get(tap(MAST_GAIA, `select top ${TOP} ${cols},v.best_class_name from dbo.gaia_source g left join dbo.vari_classifier_result v on g.source_id=v.source_id where ${where}`), { timeout: 8000 }))),
    () => both(async (where, sort) => tapRows(await get(tap(ESASKY, `select top ${TOP} ${cols}${sort ? `,distance(point('ICRS',g.ra,g.dec),point('ICRS',${f6(ask.ra)},${f6(ask.dec)})) as away` : ''} from catalogues.t_gaia_source_dr3_fdw g where ${where}${sort ? ' order by away' : ''}`), { timeout: 8000 }))),
  ], 2500);
  return { ...readGaia(got.rows, ask), note: got.cut ? `Crowded: only ${TOP} stars were read.` : null };
}
export function readGaia(rows, ask) {
  const seen = new Set(), items = [], gone = [];
  for (const x of rows) {
    const id = String(x.source_id); if (seen.has(id)) continue; seen.add(id);
    const at = closest(ask, x, 2016), g = round(x.phot_g_mean_mag, 2), plx = num(x.parallax), err = num(x.parallax_error), varies = clean(x.phot_variable_flag) === 'VARIABLE', cls = clean(x.best_class_name), agn = cls === 'AGN' || yes(x.in_qso_candidates);
    const kind = agn ? (cls === 'AGN' ? 'active galaxy' : 'possible quasar') : yes(x.in_galaxy_candidates) || cls === 'GALAXY' ? 'possible galaxy' : varies ? 'variable star' : 'star';
    const it = { name: `Gaia DR3 ${id}`, id, kind, type: varies && !agn ? `variable star${GAIA_CLASS[cls] ? ` (${GAIA_CLASS[cls]})` : ''}` : kind, ...at, gmag: g, colour: round(x.bp_rp, 2), pm: num(x.pmra) === null ? null : +Math.hypot(x.pmra, x.pmdec).toFixed(1), pmra: round(x.pmra, 3), pmdec: round(x.pmdec, 3), distancePc: plx > 0 && err > 0 && plx / err > 5 ? +(1000 / plx).toPrecision(4) : null, source: 'Gaia DR3', url: `https://vizier.cfa.harvard.edu/viz-bin/VizieR-S?Gaia%20DR3%20${id}` };
    if (at.sep <= ask.r) items.push(it); else if (at.was <= ask.r) gone.push({ ...it, epoch: 2016 });
  }
  return { items, gone };
}

// ---------- 3. AAVSO's index of variable stars (positions are for the year 2000) ----------

export function readVsx(list, ask) {
  const items = [];
  for (const x of list) {
    const s = { ra: num(x.RA2000), dec: num(x.Declination2000), pmra: num(x.ProperMotionRA), pmdec: num(x.ProperMotionDec) }; if (s.ra === null) continue;
    const at = closest(ask, s, 2000), t = clean(x.VariabilityType) || '', cat = clean(x.Category) || '';
    if (at.sep > ask.r) continue;
    // "Non-Variable" means somebody checked and found it constant. The index also holds some quasars and supernovae.
    const kind = /^Non/i.test(cat) ? 'star' : /^(AGN|QSO|BLLAC|BL ?LAC|BLAZAR)/i.test(t) ? 'active galaxy' : /^SN/.test(t) ? 'supernova' : /^Suspected/i.test(cat) ? 'possible variable star' : 'variable star';
    items.push({ name: x.Name, kind, type: /^Non/i.test(cat) ? 'star, checked and found constant' : kind === 'supernova' ? t : `${kind}${t ? `, class ${t}` : ''}`, code: t || null, category: cat || null, ...at, max: clean(x.MaxMag), min: clean(x.MinMag), period: num(x.Period), constant: /^Non/i.test(cat) || undefined, pm: s.pmra === null ? null : +Math.hypot(s.pmra, s.pmdec).toFixed(1), source: 'AAVSO VSX', url: `https://vsx.aavso.org/index.php?view=detail.top&oid=${encodeURIComponent(x.OID)}` });
  }
  return { items };
}
async function askVsx(ask) {
  const wide = Math.min(0.4, reach(ask, 2000).wide), d = await get(`https://vsx.aavso.org/index.php?${new URLSearchParams({ view: 'api.list', ra: f6(ask.ra), dec: f6(ask.dec), radius: f6(wide), format: 'json' })}`, { timeout: 8000 }), list = d?.VSXObjects?.VSXObject;
  if (d?.VSXObjects === undefined) throw new UpstreamError('vsx.aavso.org', 'sent an unreadable answer');
  return readVsx(Array.isArray(list) ? list : list ? [list] : [], ask);
}

// ---------- 4. NED: anything catalogued outside the Milky Way ----------

const NED_KIND = { G: 'galaxy', QSO: 'quasar', GClstr: 'galaxy cluster', GGroup: 'galaxy group', GPair: 'galaxy pair', GTrpl: 'galaxy group', SN: 'supernova', '*': 'star', '!*': 'star', '*Cl': 'star cluster', Nova: 'nova', 'V*': 'variable star' };
const NED_TYPE = { RadioS: 'radio source', XrayS: 'X-ray source', IrS: 'infrared source', UvS: 'ultraviolet source', VisS: 'visible-light source', GammaS: 'gamma-ray source', HII: 'glowing gas cloud', PofG: 'part of a galaxy', Neb: 'nebula', PN: 'planetary nebula', SNR: 'supernova remnant', MCld: 'gas cloud', Other: 'uncertain' };
/** NED has no type of its own for a reported transient, but the name gives it away. */
const nedKind = ({ prefphytype: t, prefname }) => (!NED_KIND[t] && /^AT ?\d{4}/.test(prefname) ? { kind: 'transient', type: null } : { kind: NED_KIND[t] || 'other', type: NED_KIND[t] || NED_TYPE[t] || 'catalogued source' });
async function askNed(ask) {
  const q = `select top 80 prefname,ra,dec,prefphytype,z,n_crosref from NEDTAP.objdir where contains(point('J2000',ra,dec),circle('J2000',${f6(ask.ra)},${f6(ask.dec)},${f6(ask.r / 3600)}))=1 order by n_crosref desc`;
  return readNed(await get(tap('https://ned.ipac.caltech.edu/tap/sync', q, { FORMAT: 'csv' }), { timeout: 8000, as: 'text' }), ask);
}
export function readNed(text, ask) {
  const items = csv(text).filter((x) => !nowhere(x.ra, x.dec)).map((x) => ({ name: x.prefname.replace(/^MESSIER 0*/i, 'M ').replace(/ 0+(?=\d)/g, ' '), ...nedKind(x), ra: +x.ra, dec: +x.dec, sep: arcsec(ask.ra, ask.dec, +x.ra, +x.dec), redshift: num(x.z), papers: num(x.n_crosref), source: 'NED', url: `https://ned.ipac.caltech.edu/byname?objname=${encodeURIComponent(x.prefname)}` })).filter((x) => x.sep <= ask.r);
  return { items, note: items.length >= 80 ? 'Crowded: only the 80 most-referenced entries were read.' : null };
}

// ---------- 5. Transients: brokers of the Zwicky and Rubin alerts, and lists of named supernovae ----------

const alercePage = (id) => `https://alerce.online/object/${encodeURIComponent(id)}`;
async function askAlerce(ask) {
  const d = await get(`https://api.alerce.online/ztf/v1/objects/?${new URLSearchParams({ ra: f6(ask.ra), dec: f6(ask.dec), radius: Math.max(1, ask.r).toFixed(1), page_size: 30 })}`, { timeout: 8000 });
  if (!Array.isArray(d.items)) throw new UpstreamError('api.alerce.online', 'sent an unreadable answer');
  return { items: d.items.map((x) => ({ name: x.oid, kind: 'alert', type: `${x.ndet} survey ${x.ndet === 1 ? 'alert' : 'alerts'}`, ra: +x.meanra.toFixed(6), dec: +x.meandec.toFixed(6), sep: arcsec(ask.ra, ask.dec, x.meanra, x.meandec), detections: num(x.ndet), first: day(x.firstmjd), last: day(x.lastmjd), source: 'ALeRCE', url: alercePage(x.oid) })) };
}
/** "SN2023ixf" and "SN 2023ixf" are one object. */
export const snName = (s) => { const m = clean(s)?.match(/^(SN|AT|TDE) ?(\d{4}[A-Za-z]+)$/); return m ? `${m[1]} ${m[2]}` : null; };
const sexa = (s) => { const m = String(s).trim().match(/^([+-]?)(\d+)[ :](\d+)[ :'](\d+(?:\.\d*)?)/); return m ? (m[1] === '-' ? -1 : 1) * (+m[2] + m[3] / 60 + m[4] / 3600) : NaN; };
async function askBts(ask) {
  const h = (ask.r * 1.1) / 3600, w = Math.min(180, h / Math.max(0.02, Math.cos(ask.dec * K))), parts = ask.ra - w < 0 ? [[0, ask.ra + w], [ask.ra - w + 360, 360]] : ask.ra + w > 360 ? [[ask.ra - w, 360], [0, ask.ra + w - 360]] : [[ask.ra - w, ask.ra + w]];
  const got = await Promise.all(parts.map(([a, b]) => get(`https://sites.astro.caltech.edu/ztf/bts/explorer.php?${new URLSearchParams({ f: 's', subsample: 'trans', startra: f6(a), endra: f6(b), startdec: f6(Math.max(-90, ask.dec - h)), enddec: f6(Math.min(90, ask.dec + h)), format: 'csv' })}`, { timeout: 7000, as: 'text' })));
  return { items: got.flatMap((t) => readBts(t, ask)) };
}
export function readBts(text, ask) {
  if (!/ZTFID,/.test(text)) throw new UpstreamError('sites.astro.caltech.edu', 'sent an unreadable answer');
  return csv(`${text.trim()}\n`).map((x) => {
    const ra = sexa(x.RA) * 15, dec = sexa(x.Dec), sn = /^SN/.test(x.type || ''), t = num(x.peakt);
    return { name: snName(x.IAUID) || x.ZTFID, kind: sn ? 'supernova' : 'transient', type: x.type && x.type !== '-' ? x.type : null, ra: +ra.toFixed(6), dec: +dec.toFixed(6), sep: arcsec(ask.ra, ask.dec, ra, dec), alias: x.ZTFID, peakMag: round(x.peakmag, 2), peak: t ? day(t + 2458000 - 2400000.5) : null, redshift: num(x.redshift), source: 'ZTF Bright Transient Survey', url: alercePage(x.ZTFID) };
  }).filter((x) => x.sep <= ask.r);
}
// It answers two times in three within a second and otherwise takes up to ten, and ALeRCE tells the same story, so nobody waits long for it.
async function askAntares(ask, patience = 2500) {
  const es = JSON.stringify({ query: { bool: { filter: { sky_distance: { distance: `${f6(ask.r / 3600)} degree`, htm16: { center: `${f6(ask.ra)} ${f6(ask.dec)}` } } } } } }), stop = Date.now() + patience;
  const d = await get(`https://api.antares.noirlab.edu/v1/loci?${new URLSearchParams({ sort: '-properties.newest_alert_observation_time', 'elasticsearch_query[locus_listing]': es, 'page[limit]': 6 })}`, { timeout: patience });
  // A search it does not understand comes back as 10,000 unrelated objects instead of an error.
  if (!Array.isArray(d.data) || d.meta?.count >= 10000) throw new UpstreamError('api.antares.noirlab.edu', 'sent an unreadable answer');
  const near = d.data.map((x) => ({ x, sep: arcsec(ask.ra, ask.dec, x.attributes.ra, x.attributes.dec) })).filter((q) => q.sep <= ask.r).sort((a, b) => a.sep - b.sep), items = [];
  for (const [i, { x, sep }] of near.entries()) {
    const a = x.attributes, p = a.properties || {}, url = `https://antares.noirlab.edu/loci/${encodeURIComponent(x.id)}`, n = num(p.num_mag_values);
    items.push({ name: p.ztf_object_id || x.id, kind: 'alert', type: `${n} survey ${n === 1 ? 'alert' : 'alerts'}`, ra: +a.ra.toFixed(6), dec: +a.dec.toFixed(6), sep, detections: n, first: day(p.oldest_alert_observation_time), last: day(p.newest_alert_observation_time), source: 'ANTARES', url });
    const left = stop - Date.now(); if (i > 1 || left < 200 || !(a.catalogs || []).includes('tns_public_objects')) continue;
    // ANTARES also says which Transient Name Server entry it tied its alerts to.
    const m = await get(`https://api.antares.noirlab.edu/v1/loci/${encodeURIComponent(x.id)}/catalog-matches`, { timeout: left }).catch(() => null), t = m?.data?.find((c) => c.meta?.catalog_name === 'tns_public_objects' || /^tns_public/.test(c.id))?.attributes?.properties;
    if (t?.name) items.push({ name: `${t.name_prefix || 'AT'} ${t.name}`.trim(), kind: t.name_prefix === 'SN' ? 'supernova' : 'transient', type: clean(t.type), ra: +a.ra.toFixed(6), dec: +a.dec.toFixed(6), sep, discovered: clean(t.discoverydate)?.slice(0, 10) || null, discoveryMag: num(t.discoverymag), alias: p.ztf_object_id || null, source: 'ANTARES, from the Transient Name Server', url });
  }
  return { items };
}
async function askFink(ask) {
  const host = 'api.lsst.fink-portal.org', cols = 'r:diaObjectId,r:ra,r:dec,r:midpointMjdTai,f:xm_tns_fullname,f:xm_tns_type';
  const text = await get(`https://${host}/api/v1/conesearch?${new URLSearchParams({ ra: f6(ask.ra), dec: f6(ask.dec), radius: ask.r.toFixed(1), n: 100, columns: cols })}`, { timeout: 8000, as: 'text' });
  return { items: readFink(text, ask, host) };
}
export function readFink(text, ask, host = 'api.lsst.fink-portal.org') {
  let d; try { d = JSON.parse(text.replace(/("r:diaObjectId":\s*)(\d+)/g, '$1"$2"')); } catch { /* below */ }   // Rubin's object numbers are longer than JavaScript can hold exactly
  if (!Array.isArray(d)) throw new UpstreamError(host, 'sent an unreadable answer');
  const by = new Map(), named = [];
  for (const x of d) {
    const id = x['r:diaObjectId'], t = day(x['r:midpointMjdTai']), sep = arcsec(ask.ra, ask.dec, x['r:ra'], x['r:dec']), at = { ra: x['r:ra'], dec: x['r:dec'], sep, url: `https://lsst.fink-portal.org/${id}` }, o = by.get(id) || by.set(id, { name: `Rubin ${id}`, kind: 'alert', ...at, detections: 0, first: t, last: t, source: 'Fink' }).get(id), sn = snName(x['f:xm_tns_fullname']);
    o.detections++; if (t < o.first) o.first = t; if (t > o.last) o.last = t; o.type = `${o.detections} survey ${o.detections === 1 ? 'alert' : 'alerts'}`;
    if (sn && !named.some((q) => q.name === sn)) named.push({ name: sn, kind: /^SN/.test(sn) ? 'supernova' : 'transient', type: clean(x['f:xm_tns_type']), ...at, source: 'Fink, from the Transient Name Server' });
  }
  return [...by.values(), ...named];
}

// The Transient Name Server's own daily list. Its page asks every automated download to carry a marker that identifies a person, so this is used only
// when the owner of the installation has put theirs in TNS_MARKER, in the form given at https://www.wis-tns.org/content/tns-getting-started:
//   TNS_MARKER='tns_marker{"tns_id":0,"type":"guest","name":"FULL NAME"}'
export const tnsMarker = (v = process.env.TNS_MARKER) => { const s = clean(v); return s && s.length < 300 && /^tns_marker\{[^\r\n]*\}$/.test(s) ? s : null; };
const TNS_LIST = 'https://www.wis-tns.org/sites/default/files/tns_public_objects/tns_public_objects.csv.zip';
/** The first file inside a zip archive, read through the directory at its end. */
export async function unzipFirst(buf) {
  let e = buf.length - 22; while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  const cd = e < 0 ? -1 : buf.readUInt32LE(e + 16); if (cd < 0 || buf.readUInt32LE(cd) !== 0x02014b50) throw new Error('not a zip file');
  const method = buf.readUInt16LE(cd + 10), size = buf.readUInt32LE(cd + 20), at = buf.readUInt32LE(cd + 42), start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28), body = buf.subarray(start, start + size);
  return method === 0 ? body : promisify(inflateRaw)(body);
}
/** Its rows as compact arrays. Quoted fields may hold line breaks. Hands the event loop back every few thousand rows, so that other requests are not held up. */
export async function parseTns(text, breath = 4000) {
  const first = text.indexOf('\n'), made = text.slice(0, first).replace(/"/g, '').trim(), rows = []; let i = first + 1, head = null;
  while (i < text.length) {
    const row = []; let end = false;
    while (!end) {
      let v;
      if (text[i] === '"') { let j = i + 1; for (;;) { j = text.indexOf('"', j); if (j < 0) { j = text.length; break; } if (text[j + 1] !== '"') break; j += 2; } v = text.slice(i + 1, j); if (v.includes('""')) v = v.replace(/""/g, '"'); i = j + 1; } else { let j = i; while (j < text.length && text[j] !== ',' && text[j] !== '\n') j++; v = text.slice(i, j).replace(/\r$/, ''); i = j; }
      row.push(v); if (text[i] === '\r') i++; end = text[i] !== ','; i++;
    }
    if (!head) { head = Object.fromEntries(row.map((n, k) => [n, k])); continue; }
    if (row.length < 5) continue; const g = (n) => row[head[n]] || '';
    // Fast radio bursts are listed with positions good only to minutes of arc, so a match in position means nothing.
    if (g('name_prefix') !== 'FRB') rows.push([+(+g('declination')).toFixed(6), +(+g('ra')).toFixed(6), `${g('name_prefix')} ${g('name')}`.trim(), g('type'), g('redshift'), g('discoverydate').slice(0, 10), g('discoverymag'), g('internal_names')]);
    if (rows.length % breath === 0) await new Promise((r) => { setImmediate(r); });
  }
  return { made, rows: rows.sort((a, b) => a[0] - b[0]) };
}
export function tnsNear({ rows }, ask) {
  const d = ask.r / 3600, items = []; let a = 0, b = rows.length; while (a < b) { const m = (a + b) >> 1; if (rows[m][0] < ask.dec - d) a = m + 1; else b = m; }
  for (; a < rows.length && rows[a][0] <= ask.dec + d; a++) { const [dec, ra, name, type, z, found, mag, also] = rows[a], sep = arcsec(ask.ra, ask.dec, ra, dec); if (sep <= ask.r) items.push({ name, kind: /^SN/.test(name) ? 'supernova' : 'transient', type: type || null, ra, dec, sep, redshift: num(z), discovered: found || null, discoveryMag: num(mag), alias: also.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 4).join(', ') || null, source: 'Transient Name Server', url: `https://www.wis-tns.org/object/${encodeURIComponent(name.replace(/^\S+ /, ''))}` }); }
  return items;
}
const tnsList = (marker) => cached('tns:list', 20 * HOUR, async () => parseTns((await unzipFirst(await send(TNS_LIST, { agent: marker, timeout: 60000, bytes: true }))).toString('utf8')));
async function askTns(ask) {
  // The first download takes several seconds; a check that arrives meanwhile says so and moves on.
  const list = await Promise.race([tnsList(tnsMarker()), new Promise((_, no) => { setTimeout(() => no(new UpstreamError('www.wis-tns.org', 'is still sending today’s list, so ask again in a minute')), 6000); })]);
  return { items: tnsNear(list, ask), note: `Today’s list was made ${list.made} UT and covers 2016 onward.` };
}

// ---------- 6. Galaxies whose visible extent reaches the position ----------

// These are wider than the one-degree search below can see from their outskirts. Sizes and tilts from SIMBAD: [name, ra, dec, long axis, short axis in arcminutes, angle, redshift]
const WIDE = [['M 31', 10.6847, 41.2688, 199.5, 70.8, 35, -0.001], ['Large Magellanic Cloud', 80.8942, -69.7561, 322.8, 274.8, 170, 0.0009], ['Small Magellanic Cloud', 13.1583, -72.8003, 158.1, 93.1, 45, 0.0005], ['M 33', 23.4621, 30.6602, 60.3, 35.5, 22, -0.0006]];
/** How far out in a galaxy a place is, as a fraction of the way to its catalogued edge in that direction: below 1 is inside. */
export function depthIn(g, ra, dec) {
  const c = Math.cos(g.dec * K), x = (((ra - g.ra + 540) % 360) - 180) * c * 60, y = (dec - g.dec) * 60, far = separation(g.ra, g.dec, ra, dec) * 60, t = num(g.angle), a = g.size / 2, b = (num(g.short) || g.size) / 2;
  if (t === null) return far / a;
  const s = Math.sin(t * K), k = Math.cos(t * K); return Math.hypot((x * s + y * k) / a, (x * k - y * s) / b);
}
async function askGalaxies(ask) {
  const away = `distance(point('ICRS',ra,dec),point('ICRS',${f6(ask.ra)},${f6(ask.dec)}))`;
  const rows = await simbad(`select top 20 main_id,ra,dec,description,rvz_redshift,galdim_majaxis,galdim_minaxis,galdim_angle from basic left join otypedef on basic.otype=otypedef.otype where basic.otype='G..' and galdim_majaxis>0.15 and ${cone(ask.ra, ask.dec, 'ra', 'dec', 1)} and ${away}*60<0.75*galdim_majaxis`);
  return { items: readGalaxies(rows, ask) };
}
export function readGalaxies(rows, ask) {
  const list = [...WIDE.map(([name, ra, dec, size, short, angle, redshift]) => ({ name, ra, dec, size, short, angle, redshift, type: 'galaxy' })), ...rows.map((x) => ({ name: tidyName(x.main_id), ra: x.ra, dec: x.dec, size: +x.galdim_majaxis.toFixed(2), short: round(x.galdim_minaxis, 2), angle: num(x.galdim_angle), redshift: num(x.rvz_redshift), type: words(x.description) })).filter((g) => !(g.size > 30 && WIDE.some(([, ra, dec]) => separation(ra, dec, g.ra, g.dec) < 0.5)))], seen = new Set();   // SIMBAD has the wide ones too, under shorter names
  return list.filter((g) => !seen.has(g.name) && seen.add(g.name)).map((g) => ({ ...g, kind: 'galaxy', sep: arcsec(ask.ra, ask.dec, g.ra, g.dec), depth: +depthIn(g, ask.ra, ask.dec).toFixed(2), source: 'SIMBAD', url: page(g.name) })).filter((g) => g.depth <= 1.5).sort((a, b) => a.depth - b.depth);
}

// ---------- The check for things that stay put ----------

const ZTF_SOUTH = -30, FAR_SOUTH = 'The Zwicky camera in California does not look this far south';
const ztfOnly = (ask) => (ask.dec < ZTF_SOUTH ? FAR_SOUTH : null);
/** part: which answer it belongs to. The first holds what a verdict needs; the second can be slow and is added when it arrives. blind: why a service cannot see a place. */
const SERVICES = {
  simbad: { name: 'SIMBAD', covers: 'named objects of every kind', part: 'first', ttl: 6 * HOUR, ask: askSimbad },
  gaia: { name: 'Gaia DR3', covers: 'stars down to about magnitude 21, and how they move', part: 'first', ttl: 6 * HOUR, ask: askGaia },
  vsx: { name: 'AAVSO VSX', covers: 'known and suspected variable stars', part: 'first', ttl: 6 * HOUR, ask: askVsx },
  tns: { name: 'Transient Name Server', covers: 'every reported supernova and candidate since 2016', part: 'first', ttl: HOUR, ask: askTns, off: () => !tnsMarker() },
  ned: { name: 'NED', covers: 'galaxies, quasars and other objects outside the Milky Way', part: 'rest', ttl: 6 * HOUR, ask: askNed },
  galaxies: { name: 'SIMBAD galaxy sizes', covers: 'galaxies that reach this position', part: 'rest', ttl: 6 * HOUR, ask: askGalaxies },
  alerce: { name: 'ALeRCE', covers: 'things the Zwicky survey has seen change', part: 'rest', ttl: 10 * 60e3, ask: askAlerce, blind: ztfOnly },
  bts: { name: 'ZTF Bright Transient Survey', covers: 'bright supernovae seen by the Zwicky survey, with their names', part: 'rest', ttl: HOUR, ask: askBts, blind: ztfOnly },
  antares: { name: 'ANTARES', covers: 'things the Zwicky survey has seen change (a second service)', part: 'rest', ttl: 10 * 60e3, ask: (ask) => askAntares(ask), blind: ztfOnly },
  fink: { name: 'Fink', covers: 'things the Rubin Observatory has seen change since September 2025', part: 'rest', ttl: 10 * 60e3, ask: askFink, blind: (ask) => (ask.dec > 35 ? 'The Rubin Observatory in Chile does not look this far north' : null) },
};
const LIST = { supernova: 'transients', nova: 'transients', transient: 'transients', 'possible supernova': 'transients', 'possible nova': 'transients', 'variable star': 'variables', 'possible variable star': 'variables', star: 'stars', alert: 'alerts' };
/** Ask the fixed-object services. part: 'first', 'rest', or nothing for all of them. */
export async function known(ask, part = null) {
  const out = { objects: [], stars: [], variables: [], transients: [], alerts: [], galaxies: [], gone: [], services: [] }, asked = Object.entries(SERVICES).filter(([, s]) => (!part || s.part === part) && !s.off?.());
  await Promise.all(asked.map(async ([id, s]) => {
    const line = { id, name: s.name, covers: s.covers }, blind = s.blind?.(ask); out.services.push(line);
    if (blind) return Object.assign(line, { state: 'blind', why: blind });
    const t = Date.now();
    try {
      const { items, gone = [], note } = await cached(`known:${id}:${f6(ask.ra)}:${f6(ask.dec)}:${ask.r}:${ask.from.toFixed(3)}:${ask.to.toFixed(3)}`, s.ttl, () => s.ask(ask));
      for (const x of items) (id === 'galaxies' ? out.galaxies : out[LIST[x.kind] || 'objects']).push(x);
      out.gone.push(...gone); Object.assign(line, { state: 'ok', found: items.length, ms: Date.now() - t, ...(note ? { note } : {}) });
    } catch (e) { if (!(e instanceof UpstreamError)) console.error('known', id, e); Object.assign(line, { state: 'failed', ms: Date.now() - t, why: e instanceof UpstreamError ? e.message : 'sent an answer that could not be read' }); }
  }));
  const order = Object.keys(SERVICES); out.services.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  for (const k of ['objects', 'stars', 'variables', 'transients', 'alerts', 'gone']) out[k] = out[k].sort((a, b) => a.sep - b.sep).slice(0, 80);
  return out;
}

// ---------- Solar system bodies: IMCCE SkyBoT for everything, JPL alongside for the distant ones ----------

/** Observatory codes of the Minor Planet Center. A code decides where a near body appears; space telescopes also need their own position. */
export const OBSERVERS = {
  500: 'The centre of the Earth (not sure)', I41: 'Palomar: ZTF and PTF', F51: 'Pan-STARRS 1', F52: 'Pan-STARRS 2', W84: 'Cerro Tololo: Dark Energy Camera', T09: 'Subaru', T14: 'CFHT, Hawaii', 568: 'Maunakea', 645: 'Sloan, Apache Point', Q55: 'SkyMapper', 261: 'Palomar plates', 260: 'UK Schmidt plates', 262: 'ESO Schmidt plates, La Silla', 675: 'Palomar', 703: 'Catalina', G96: 'Mt Lemmon', T05: 'ATLAS Haleakala', T08: 'ATLAS Mauna Loa', M22: 'ATLAS South Africa', W68: 'ATLAS Chile', X05: 'Rubin', X11: 'VLT Survey Telescope', 309: 'Paranal',
  C57: 'TESS', C51: 'WISE', 250: 'Hubble', 274: 'Webb', 258: 'Gaia', 273: 'Euclid',
};
const CRAFT = { C57: -95, C51: -163, 250: -48, 274: -170, 258: -139479, 273: -680 };   // JPL Horizons numbers
const AU_KM = 149597870.7;
/** Shift a direction seen from the centre of the Earth to the one seen from a spacecraft. dist in astronomical units, r in km. */
export function parallax(ra, dec, dist, r) {
  const d = dist * AU_KM, x = d * Math.cos(dec * K) * Math.cos(ra * K) - r[0], y = d * Math.cos(dec * K) * Math.sin(ra * K) - r[1], z = d * Math.sin(dec * K) - r[2];
  return { ra: (Math.atan2(y, x) / K + 360) % 360, dec: Math.atan2(z, Math.hypot(x, y)) / K };
}
async function craftAt(id, jd) {
  const d = await get(`https://ssd.jpl.nasa.gov/api/horizons.api?${new URLSearchParams({ format: 'json', COMMAND: `'${id}'`, OBJ_DATA: 'NO', MAKE_EPHEM: 'YES', EPHEM_TYPE: 'VECTORS', CENTER: "'500@399'", TLIST: `'${jd.toFixed(6)}'`, VEC_TABLE: "'2'", REF_PLANE: "'FRAME'", CSV_FORMAT: 'YES', OUT_UNITS: "'KM-S'" })}`, { timeout: 9000 }), row = (d.result || '').split('$$SOE')[1]?.split('$$EOE')[0];
  if (!row) throw new UpstreamError('ssd.jpl.nasa.gov', 'has no position for this spacecraft at that time');
  return row.split(',').slice(2, 5).map(Number);
}
const body = (ask, x) => ({ ...x, ra: +x.ra.toFixed(6), dec: +x.dec.toFixed(6), sep: arcsec(ask.ra, ask.dec, x.ra, x.dec) });
export function readSkybot(text, ask) {
  if (!text.trim()) return [];                                    // an empty field is an empty answer
  let d; try { d = JSON.parse(text); } catch { throw new UpstreamError('ssp.imcce.fr', 'sent an unreadable answer'); }
  if (!Array.isArray(d)) throw new UpstreamError('ssp.imcce.fr', 'could not work out the positions this time');   // its errors arrive as HTTP 200
  return d.map((o) => {
    const n = num(o.Num), err = num(o['Err (arcsec)']), comet = /^Comet/.test(o.Class || ''), a = num(o['dRA (arcsec/h)']), b = num(o['dDEC (arcsec/h)']);
    return body(ask, { name: n ? `(${n}) ${o.Name}` : o.Name, number: n, type: comet ? 'comet' : BODY[String(o.Class || '').split('>')[0]] || 'asteroid', ra: sexa(o['RA (hms)']) * 15, dec: sexa(o['DEC (dms)']), mag: comet && !o['VMag (mag)'] ? null : num(o['VMag (mag)']), motion: a === null ? null : +Math.hypot(a, b).toFixed(2), motionRa: a, motionDec: b, distance: round(o['dg (ua)'], 3), error: err,
      // An unnumbered body with an error of 0 (meaning none was worked out) or above 5 arcseconds has been found degrees from where it was listed.
      loose: (!n && !comet && (!err || err > 5)) || err > 60, source: 'IMCCE SkyBoT', url: `https://ssd.jpl.nasa.gov/tools/sbdb_lookup.html#/?sstr=${encodeURIComponent(n || o.Name)}` });
  }).filter((x) => Number.isFinite(x.ra) && Number.isFinite(x.dec));
}
const BODY = { MB: 'main-belt asteroid', NEA: 'near-Earth asteroid', KBO: 'distant icy body', Centaur: 'centaur', Trojan: 'Jupiter trojan', Hungaria: 'inner asteroid', 'Mars-Crosser': 'Mars-crossing asteroid', IOC: 'distant icy body', Planet: 'planet', Satellite: 'moon' };
const skybot = (ask, jd, code, deg) => gate('skybot', 2, async () => {
  const once = async () => readSkybot(await get(`https://ssp.imcce.fr/webservices/skybot/api/conesearch.php?${new URLSearchParams({ '-ep': jd.toFixed(7), '-ra': f6(ask.ra), '-dec': f6(ask.dec), '-rd': deg.toFixed(5), '-mime': 'json', '-output': 'obs', '-observer': code, '-filter': '0', '-objFilter': '111', '-refsys': 'EQJ2000', '-from': 'deepfield' })}`, { timeout: 15000, as: 'text' }), ask), t = Date.now();
  // Its failures are often instant and gone a second later. A slow one is not asked twice.
  try { return await once(); } catch (e) { if (Date.now() - t > 3000) throw e; await new Promise((r) => { setTimeout(r, 1000); }); return once(); }
});
const colons = (deg, p) => { const v = Math.round(Math.abs(deg) * 3600 * 10 ** p) / 10 ** p, two = (n, w = 2) => String(n).padStart(w, '0'); return `${two(Math.floor(v / 3600))}-${two(Math.floor((v % 3600) / 60))}-${two((v % 60).toFixed(p), 3 + p)}`; };
/** JPL prints "136199 Eris (2003 UB313)", "277253 (2005 RX45)" and "(2016 QW134)". */
export function jplName(s) { const m = String(s).trim().match(/^(\d+)?\s*([^()]*?)\s*(?:\(([^)]+)\))?$/) || []; return { number: num(m[1]), name: m[1] ? `(${m[1]}) ${m[2] || m[3]}` : m[2] || m[3] || String(s).trim() }; }
export function readJpl(d, ask) {
  const f = d.fields_second || [], at = (re) => f.findIndex((h) => re.test(h)), [N, R, D, V, A, B] = [/^Object name/, /^Astrometric RA/, /^Astrometric Dec/, /^Visual magnitude/, /^RA rate/, /^Dec rate/].map(at);
  return (d.data_second_pass || []).map((r) => {
    const mag = parseFloat(r[V]), a = num(r[A]), b = num(r[B]), id = jplName(r[N]);
    // Rows without a magnitude (Eris, Makemake) come with both rates unsigned, so only the speed can be trusted there.
    return body(ask, { ...id, type: 'distant body', ra: sexa(r[R]) * 15, dec: sexa(String(r[D]).replace("'", ' ')), mag: Number.isFinite(mag) ? mag : null, motion: a === null ? null : +Math.hypot(a, b).toFixed(2), motionRa: Number.isFinite(mag) ? a : null, motionDec: Number.isFinite(mag) ? b : null, source: 'JPL', url: `https://ssd.jpl.nasa.gov/tools/sbdb_lookup.html#/?sstr=${encodeURIComponent(id.number || id.name)}` });
  }).filter((x) => Number.isFinite(x.ra) && Number.isFinite(x.dec));
}
// Trojans, centaurs and trans-Neptunian bodies only: JPL needs minutes to search everything. mag-required must be off, or it leaves out Eris and Makemake.
const jpl = async (ask, jd, code, deg) => readJpl(await get(`https://ssd-api.jpl.nasa.gov/sb_ident.api?${new URLSearchParams({ 'mpc-code': code, 'obs-time': jd.toFixed(6), 'fov-ra-center': colons(ask.ra / 15, 2), 'fov-dec-center': `${ask.dec < 0 ? 'M' : ''}${colons(ask.dec, 1)}`, 'fov-ra-hwidth': Math.min(180, deg / Math.max(0.01, Math.cos(Math.min(89.9, Math.abs(ask.dec) + deg) * K))).toFixed(5), 'fov-dec-hwidth': deg.toFixed(5), 'two-pass': 'true', 'suppress-first-pass': 'true', 'mag-required': 'false', 'req-elem': 'false', 'sb-class': 'TJN,CEN,TNO' })}`, { timeout: 8000 }), ask);
const same = (a, b) => (a.number && b.number ? a.number === b.number : a.name.toUpperCase() === b.name.toUpperCase());

/** For a night without a time of day: how close a body passes in the twelve hours either side of noon, and when. */
export function passing(ask, x, halfDay = 12) {
  if (x.motionRa === null || x.motionDec === null) return { ...x, hour: null };
  const px = (((x.ra - ask.ra + 540) % 360) - 180) * Math.cos(ask.dec * K) * 3600, py = (x.dec - ask.dec) * 3600, v2 = x.motionRa ** 2 + x.motionDec ** 2, t = v2 ? Math.max(-halfDay, Math.min(halfDay, -(px * x.motionRa + py * x.motionDec) / v2)) : 0;
  return { ...x, sep: +Math.hypot(px + x.motionRa * t, py + x.motionDec * t).toFixed(1), hour: +(12 + t).toFixed(1) };
}
/**
 * Known solar system bodies near a position at a time. ask: { ra, dec, r } with r the match radius in arcseconds; near: how far out to list them, in arcseconds.
 * With a date but no time of day, a body counts when its path that day comes that close.
 */
export async function bodies(ask, when, code = '500', near = 600) {
  const jd = Date.parse(when.iso) / 864e5 + 2440587.5, out = { at: when.iso, hasTime: when.hasTime, observer: OBSERVERS[code], movers: [], nearby: [], loose: 0, services: [], notes: [] }, craft = CRAFT[code], site = craft ? '500' : code;
  let from = null; if (craft) try { from = await craftAt(craft, jd); } catch (e) { out.notes.push(`The position of ${OBSERVERS[code]} was not available (${e.message}), so bodies are placed as seen from the Earth and can be minutes of arc off.`); }
  // Main-belt asteroids cover up to about a third of a degree in a day. A telescope in orbit sees them shifted; both widen the search.
  const list = Math.max(near, ask.r), pad = (when.hasTime ? 0 : 0.2) + (from ? Math.min(2, Math.hypot(...from) / AU_KM / 0.3 / K) : 0), deg = list / 3600 + pad, age = (Date.now() - Date.parse(when.iso)) / 864e5 / 365.25;
  const run = async (id, name, covers, fn) => { const t = Date.now(), line = { id, name, covers }; out.services.push(line); try { const v = await fn(); Object.assign(line, { state: 'ok', found: v.length, ms: Date.now() - t }); return v; } catch (e) { Object.assign(line, { state: 'failed', ms: Date.now() - t, why: e.message }); return null; } };
  const [all, far] = await Promise.all([
    run('skybot', 'IMCCE SkyBoT', 'asteroids and comets with known orbits', () => skybot(ask, jd, site, deg)),
    // JPL is quick only for the last eight years.
    age > -0.1 && age < 8 && !craft ? run('jpl', 'JPL', 'trojans, centaurs and bodies beyond Neptune', () => jpl(ask, jd, site, deg)) : null,
  ]);
  const found = [...(all || [])]; for (const x of far || []) { const had = found.find((y) => same(x, y)); if (had) had.also = x.source; else found.push(x); }
  let seen = found.map((x) => (from && x.distance ? body(ask, { ...x, ...parallax(x.ra, x.dec, x.distance, from) }) : x)); if (!when.hasTime) seen = seen.map((x) => passing(ask, x));
  seen = seen.filter((x) => x.sep <= list).sort((a, b) => a.sep - b.sep);
  out.movers = seen.filter((x) => !x.loose && x.sep <= ask.r); out.loose = seen.filter((x) => x.loose).length; out.total = seen.length; out.nearby = seen.slice(0, 200); out.within = list;
  return out;
}

// ---------- Brightness history ----------

const point = (t, m, e) => [+t.toFixed(5), +m.toFixed(4), Number.isFinite(e) && e > 0 && e < 5 ? +e.toFixed(4) : null];
const line = (source, band, pts, extra = {}) => { const p = pts.filter((x) => Number.isFinite(x[0]) && Number.isFinite(x[1])).sort((a, b) => a[0] - b[0]); return p.length ? { source, band, points: p.map((x) => point(...x)), ...extra } : null; };
const here = (s, epoch) => { const [ra, dec] = propagate(s.ra, s.dec, s.pmra, s.pmdec, s.epoch, epoch); return { ra, dec }; };
/** The SNAD copy groups measurements by field and detector. Keep the ones that belong to the star nearest the position, and join them by filter. */
export function readSnad(d, at, reachTo = 1.5) {
  const all = Object.values(d || {}).filter((o) => o?.meta?.coord && o.lc?.length).map((o) => ({ o, sep: arcsec(at.ra, at.dec, o.meta.coord.ra, o.meta.coord.dec) })).sort((a, b) => a.sep - b.sep), first = all[0]?.o.meta.coord, band = {};
  for (const { o } of all) if (arcsec(first.ra, first.dec, o.meta.coord.ra, o.meta.coord.dec) <= reachTo) (band[o.meta.filter.replace(/^z/, '')] ||= []).push(...o.lc.map((x) => [x.mjd, x.mag, x.magerr]));
  return Object.entries(band).map(([b, pts]) => line('ZTF data release', b, pts, { sep: all[0].sep })).filter(Boolean);
}
const HISTORY = {
  ztf: { name: 'ZTF data releases', by: 'measured by Caltech, served by the SNAD team', blind: (s) => (s.dec < ZTF_SOUTH ? FAR_SOUTH : null), ask: async (s) => { const at = here(s, 2020); return { series: readSnad(await get(`https://db.ztf.snad.space/api/v3/data/latest/circle/full/json?${new URLSearchParams({ ra: f6(at.ra), dec: f6(at.dec), radius_arcsec: '3' })}`, { timeout: 12000 }), at) }; } },
  ps1: { name: 'Pan-STARRS DR2', by: 'single exposures from 2009 to 2015', blind: (s) => (s.dec < -30.5 ? 'Pan-STARRS in Hawaii does not look this far south' : null), ask: async (s) => { const at = here(s, 2012); return { series: readPs1(await again(() => get(`https://catalogs.mast.stsci.edu/api/v0.1/panstarrs/dr2/detection.csv?${new URLSearchParams({ ra: f6(at.ra), dec: f6(at.dec), radius: f6(1.5 / 3600), columns: '[objID,obsTime,filterID,psfFlux,psfFluxErr,psfQfPerfect]' })}`, { timeout: 12000, as: 'text' }))) }; } },
  gaia: { name: 'Gaia DR3', by: 'published for stars Gaia itself found to vary, 2014 to 2017', ask: async (s) => {
    const at = here(s, 2016), rows = tapRows(await get(tap(MAST_GAIA, `select top 60 source_id,ra,dec,phot_g_mean_mag,has_epoch_photometry from dbo.gaia_source where 1=contains(point('ICRS',ra,dec),circle('ICRS',${f6(at.ra)},${f6(at.dec)},${f6(2 / 3600)}))`), { timeout: 9000 })).map((x) => ({ ...x, sep: arcsec(at.ra, at.dec, x.ra, x.dec) })).sort((a, b) => a.sep - b.sep)[0];
    if (!rows) return { series: [] };
    const star = { id: String(rows.source_id), gmag: round(rows.phot_g_mean_mag, 2), sep: rows.sep }, e = tapRows(await get(tap(MAST_GAIA, `select g_transit_time,g_transit_mag,g_transit_flux_over_error,variability_flag_g_reject from dbo.epoch_photometry where source_id=${star.id.replace(/\D/g, '')}`), { timeout: 9000 }))[0];
    return { star, series: e ? readGaiaEpochs(e) : [] };
  } },
  alerce: { name: 'ZTF alerts', by: 'from the ALeRCE service', blind: (s) => (s.dec < ZTF_SOUTH ? FAR_SOUTH : null), ask: async (s) => {
    const o = (await get(`https://api.alerce.online/ztf/v1/objects/?${new URLSearchParams({ ra: f6(s.ra), dec: f6(s.dec), radius: '3', page_size: 10 })}`, { timeout: 9000 })).items?.sort((a, b) => b.ndet - a.ndet)[0];
    return { series: o ? readAlerts(await get(`https://api.alerce.online/ztf/v1/objects/${encodeURIComponent(o.oid)}/lightcurve`, { timeout: 15000 }), o.oid) : [] };
  } },
  dasch: { name: 'Harvard plates', by: 'photographic plates from 1885 to 1992, measured by the DASCH project', ask: async (s) => {
    const base = 'https://api.starglass.cfa.harvard.edu/public/dasch/dr7', cat = await send(`${base}/querycat`, { body: { refcat: 'apass', ra_deg: s.ra, dec_deg: s.dec, radius_arcsec: 8 } }), h = (cat[0] || '').split(','), v = (c, n) => c[h.indexOf(n)];
    const near = cat.slice(1).map((l) => l.split(',')).map((c) => ({ c, sep: arcsec(s.ra, s.dec, +v(c, 'ra_deg'), +v(c, 'dec_deg')) })).sort((a, b) => a.sep - b.sep)[0];
    return { series: near ? readPlates(await send(`${base}/lightcurve`, { timeout: 20000, body: { refcat: 'apass', gsc_bin_index: +v(near.c, 'gsc_bin_index'), ref_number: +v(near.c, 'ref_number') } })) : [] };
  } },
};
export function readPs1(text) {
  const band = {}; for (const x of csv(`${text.trim()}\n`)) { const f = +x.psfFlux; if (f > 0 && !(num(x.psfQfPerfect) < 0.85)) (band['grizy'[+x.filterID - 1]] ||= []).push([+x.obsTime, -2.5 * Math.log10(f / 3631), (1.0857 * +x.psfFluxErr) / f]); }
  return Object.entries(band).map(([b, pts]) => line('Pan-STARRS', b, pts)).filter(Boolean);
}
export function readGaiaEpochs(e) {
  const arr = (s, f = Number) => String(s ?? '').replace(/[[\]()]/g, '').split(',').map((x) => f(x.trim())), t = arr(e.g_transit_time), m = arr(e.g_transit_mag), q = arr(e.g_transit_flux_over_error), bad = arr(e.variability_flag_g_reject, (x) => x === 'true');
  return [line('Gaia DR3', 'G', t.map((x, i) => [x + 55197, m[i], 1.0857 / q[i]]).filter((_, i) => !bad[i]))].filter(Boolean);   // Gaia counts days from 1 January 2010
}
export function readAlerts(d, id) {
  const band = {}, F = { 1: 'g', 2: 'r', 3: 'i' };
  // Without a counterpart in the reference image an alert is all the light there is; with one, only the corrected magnitude is the star's own.
  for (const x of d.detections || []) { const own = x.corrected && num(x.magpsf_corr) !== null; if (!own && !(x.isdiffpos === 1 || x.isdiffpos === 't')) continue; ((band[F[x.fid]] ||= { pts: [], own: 0 }).pts).push([x.mjd, own ? x.magpsf_corr : x.magpsf, own ? x.sigmapsf_corr : x.sigmapsf]); band[F[x.fid]].own += own ? 1 : 0; }
  const all = Object.values(band).flatMap((b) => b.pts.map((p) => p[0])), first = Math.min(...all), before = (d.non_detections || []).filter((x) => x.mjd < first && x.diffmaglim > 0).sort((a, b) => b.mjd - a.mjd)[0];
  return Object.entries(band).map(([b, { pts, own }]) => line('ZTF alerts', b, pts, { object: id, added: own < pts.length / 2, ...(before ? { unseen: { mjd: +before.mjd.toFixed(4), mag: +before.diffmaglim.toFixed(2), band: F[before.fid] } } : {}) })).filter(Boolean);
}
export function readPlates(lines) {
  const h = (lines[0] || '').split(','), at = (n) => h.indexOf(n), [T, M, E, L] = ['date_jd', 'magcal_magdep', 'magcal_local_rms', 'limiting_mag_local'].map(at), pts = [];
  // Keep measurements the plate could make well: brighter than its own limit, and where nearby stars agree.
  for (const l of lines.slice(1)) { const c = l.split(','), m = c[M] === '' ? NaN : +c[M], e = c[E] === '' ? NaN : +c[E]; if (m < 90 && e < 0.5 && !(+c[L] - 0.2 < m)) pts.push([+c[T] - 2400000.5, m, e]); }
  // A bright star has thousands; an even sample keeps the shape of the century.
  const step = Math.max(1, pts.length / 3000), s = line('Harvard plates', 'blue', pts.length > 3000 ? Array.from({ length: 3000 }, (_, i) => pts[Math.floor(i * step)]) : pts); return s ? [{ ...s, total: pts.length }] : [];
}
export async function history(id, star) {
  const s = HISTORY[id], blind = s.blind?.(star), base = { id, name: s.name, by: s.by };
  if (blind) return { ...base, state: 'blind', why: blind, series: [] };
  return { ...base, state: 'ok', ...(await cached(`hist:${id}:${f6(star.ra)}:${f6(star.dec)}:${star.pmra}:${star.pmdec}`, id === 'alerce' ? 10 * 60e3 : 6 * HOUR, () => s.ask(star))) };
}

// ---------- Survey alerts around a place, for the watch list ----------

const ALERCE = 'https://api.alerce.online/ztf/v1/objects/', ZTF_ID = /^ZTF\d\d[a-z]{7}$/;
const alercePageOf = async (u, timeout = 15000) => { const d = await get(`${ALERCE}?${u}`, { timeout }); if (!Array.isArray(d.items)) throw new UpstreamError('api.alerce.online', 'sent an unreadable answer'); return d; };
/**
 * Objects inside a circle that raised an alert after `since` and were first seen before `until` (Modified Julian Dates), the newest objects first.
 * also: identifiers to look up whenever their last alert was, for objects that the watch list has still to judge or to tell. What counts as new is
 * for the caller to say, because it knows how long it has been watching.
 */
export async function newAlerts(at, r, since, until, also = []) {
  const u = new URLSearchParams({ ra: f6(at.ra), dec: f6(at.dec), radius: r.toFixed(1), page_size: 200, order_by: 'firstmjd', order_mode: 'DESC' }); u.append('lastmjd', since.toFixed(4)); u.append('lastmjd', '99999');
  const [d, more] = await Promise.all([alercePageOf(u), also.length ? alercePageOf(new URLSearchParams([...also.map((id) => ['oid', id]), ['page_size', '200']])) : { items: [] }]);
  const items = [...new Map([...d.items, ...more.items].map((x) => [x.oid, x])).values()].filter((x) => x.firstmjd <= until).map((x) => ({ id: x.oid, ra: +x.meanra.toFixed(6), dec: +x.meandec.toFixed(6), sep: arcsec(at.ra, at.dec, x.meanra, x.meandec), first: mjdToIso(x.firstmjd), last: mjdToIso(x.lastmjd), detections: num(x.ndet), starlike: x.stellar ?? null, url: alercePage(x.oid) }));
  return { items: items.sort((a, b) => b.detections - a.detections), capped: Boolean(d.has_next) || d.items.length >= 200 };
}
// ALeRCE's classifiers, most telling first. The first needs a light curve; the others judge the first picture alone.
const JUDGES = ['lc_classifier_BHRF_forced_phot', 'stamp_classifier_2025_beta', 'lc_classifier', 'stamp_classifier'];
/** rows: [{ classifier, class, probability }], the best class of each classifier. The most telling one that is at least 15% sure decides. */
export function bestClass(rows) {
  for (const name of JUDGES) { const c = rows.filter((x) => x.classifier === name && x.class).sort((a, b) => b.probability - a.probability)[0]; if (c && c.probability >= 0.15) return { class: c.class, probability: +c.probability.toFixed(2), classifier: name }; }
  return null;
}
/** What ALeRCE's classifiers make of these objects, in one request for each classifier: { id: { class, probability, classifier } }. Objects without a class are left out. */
export async function alertClasses(ids) {
  const got = await Promise.allSettled(JUDGES.map((c) => alercePageOf(new URLSearchParams([...ids.map((id) => ['oid', id]), ['classifier', c], ['ranking', '1'], ['page_size', '300']]), 9000))), rows = {};
  if (got.every((g) => g.status === 'rejected')) throw got[0].reason;
  for (const g of got) for (const x of g.value?.items || []) (rows[x.oid] ||= []).push(x);
  return Object.fromEntries(Object.entries(rows).map(([id, l]) => [id, bestClass(l)]).filter(([, c]) => c));
}

// ---------- Endpoints ----------

const place = (p) => ({ ra: inRange(p.get('ra'), 0, 360, 'ra') % 360, dec: inRange(p.get('dec'), -90, 90, 'dec') });
const alertIds = (v, name) => { const l = [...new Set(String(v || '').split(','))].sort(); if (l.length > 60 || !l.every((x) => ZTF_ID.test(x))) throw new BadRequest(`${name} must be up to 60 ZTF object names`); return l; };
const settled = (list, ttl) => (list.some((s) => s.state === 'failed') ? 0 : ttl);   // an answer with gaps must not be kept
/** JSON endpoints: name -> async (searchParams) => [body, maxAgeSeconds, status?]. Throw BadRequest (lib/util.mjs) for bad input. */
export const routes = {
  /** What is catalogued at a place. r in arcseconds; at: the date of the image, if there is one; part: 'first' or 'rest' for half of the services. */
  async known(p) {
    const at = moment(p.get('at')), now = yearOf(new Date().toISOString()), ask = { ...place(p), r: inRange(p.get('r') ?? 5, 0.5, 120, 'r'), from: at?.year ?? 2000, to: at?.year ?? Math.floor(now * 10) / 10 }, part = p.get('part');
    if (part && !['first', 'rest'].includes(part)) throw new BadRequest('part must be first or rest');
    const d = await known(ask, part);
    return [{ ...d, tns: tnsMarker() ? 'asked' : 'off' }, settled(d.services, 900)];
  },
  /** Solar system bodies near a place at a time. observer: a Minor Planet Center code from the list in `observers`; near: how far out to list them, in arcseconds. */
  async bodies(p) {
    const at = moment(p.get('at')), code = p.get('observer') || '500'; if (!at) throw new BadRequest('at is required: asteroids move, so the date of the image matters');
    if (!Object.hasOwn(OBSERVERS, code)) throw new BadRequest('unknown observer');
    const ask = { ...place(p), r: inRange(p.get('r') ?? 5, 0.5, 120, 'r') }, near = inRange(p.get('near') ?? 600, 0, 7200, 'near'), day = at.iso.slice(0, 19);
    const d = await cached(`bodies:${f6(ask.ra)}:${f6(ask.dec)}:${ask.r}:${near}:${day}:${at.hasTime}:${code}`, 6 * HOUR, async () => { const v = await bodies(ask, at, code, near); if (v.services.some((s) => s.state === 'failed')) throw Object.assign(new Error('partial'), { partial: v }); return v; }).catch((e) => { if (e.partial) return e.partial; throw e; });
    return [d, settled(d.services, 21600)];
  },
  async observers() { return [Object.entries(OBSERVERS).map(([code, name]) => ({ code, name, space: Object.hasOwn(CRAFT, code) })), 86400]; },
  /** Public brightness measurements of the star at a place, from one service. pmra, pmdec (milliarcseconds a year) and epoch say how it moves. */
  async history(p) {
    const id = p.get('source'), opt = (k, lo, hi) => (p.get(k) ? inRange(p.get(k), lo, hi, k) : null); if (!Object.hasOwn(HISTORY, id || '')) throw new BadRequest('unknown source');
    return [await history(id, { ...place(p), pmra: opt('pmra', -12000, 12000), pmdec: opt('pmdec', -12000, 12000), epoch: opt('epoch', 1850, 2100) ?? 2016 }), id === 'alerce' ? 600 : 21600];
  },
  /** Alerts raised inside a circle between two dates. r in arcseconds, up to half a degree; also: up to 60 object identifiers to look up besides. */
  async newalerts(p) {
    const at = place(p), r = inRange(p.get('r'), 1, 1800, 'r'), a = moment(p.get('since')), b = p.get('until') ? moment(p.get('until')) : null, also = p.get('also') ? alertIds(p.get('also'), 'also') : []; if (!a) throw new BadRequest('since is required');
    if (at.dec < ZTF_SOUTH) return [{ items: [], blind: FAR_SOUTH }, 21600];
    const mjd = (m) => Date.parse(m.iso) / 864e5 + 40587, from = mjd(a), to = b ? mjd(b) : 99999;
    return [await cached(`alerts:${f6(at.ra)}:${f6(at.dec)}:${r}:${from.toFixed(2)}:${to.toFixed(2)}:${also}`, 15 * 60e3, () => newAlerts(at, r, from, to, also)), 600];
  },
  /** What ALeRCE's classifiers say about up to 60 of its objects. */
  async alertclass(p) { const ids = alertIds(p.get('ids'), 'ids'); return [await cached(`class:${ids}`, 15 * 60e3, () => alertClasses(ids)), 600]; },
};
/** Binary endpoints: name -> async (searchParams, request) => Response. */
export const raw = {};
/** Health checks for the Sources page: id -> async () => anything; throw if the service is down. */
const probe = { ra: 291.3663, dec: 42.7844, r: 3, from: 2000, to: 2026 };
export const checks = {
  gaia: () => get(tap(MAST_GAIA, 'select top 1 source_id from dbo.gaia_source'), { timeout: 9000 }),
  vsx: async () => { if (!(await askVsx(probe)).items.length) throw new Error('did not find RR Lyrae'); },   // a bad request also answers "nothing here", so ask for something that must be there
  skybot: () => get('https://ssp.imcce.fr/webservices/skybot/api/conesearch.php?-ep=2460000.5&-ra=200&-dec=80&-rd=0.02&-mime=json&-output=obs&-observer=500&-from=deepfield', { timeout: 9000, as: 'text' }),
  snad: () => get('https://db.ztf.snad.space/api/v3/data/latest/circle/full/json?ra=269.44756&dec=4.69609&radius_arcsec=1', { timeout: 9000 }),
  bts: () => askBts({ ra: 210.9107, dec: 54.3117, r: 5 }),
  antares: () => askAntares({ ra: 210.9107, dec: 54.3117, r: 5 }, 9000),
  fink: () => askFink({ ra: 135.4639, dec: -0.0065, r: 5 }),
  dasch: () => send('https://api.starglass.cfa.harvard.edu/public/dasch/dr7/querycat', { timeout: 9000, body: { refcat: 'apass', ra_deg: 291.3663, dec_deg: 42.7844, radius_arcsec: 5 } }),
};
