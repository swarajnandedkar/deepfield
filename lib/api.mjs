// The API. handle(Request) -> Response, shared by the local server and the Netlify function.
import { get, tap, cached, race, num, clean, UpstreamError, BadRequest, inRange, text } from './util.mjs';
import { csv, stripTags } from './parse.mjs';
import { simbad } from './simbad.mjs';
import { ARCHIVES, observe, latest, astrosat } from './archives.mjs';
import { positions, dsn } from './missions.mjs';
import { RADIO, SERVICES, radio, sed, facts, papers, supernovae, lightcurve, waves, tgss, runAdql, tables, columnsOf } from './workbench.mjs';
import { FAMILIES, epochs, nights, image, checks as timelineChecks } from './timeline.mjs';
import * as known from './known.mjs';
import * as planets from './planets.mjs';
import * as movers from './movers.mjs';
import * as offline from './offline.mjs';
import { GALLERIES, OPUS_MISSIONS, opus, opusFacets, mars } from './images.mjs';

/** "10.68 41.27", "10.68, +41.27", "00:42:44 +41:16:09" or "00 42 44.3 +41 16 09" */
export function parseCoords(q) {
  const dec = q.match(/^\s*(\d{1,3}(?:\.\d+)?)°?[\s,]+([+-]?\d{1,2}(?:\.\d+)?)°?\s*$/);
  if (dec) { const ra = +dec[1], d = +dec[2]; return ra < 360 && Math.abs(d) <= 90 ? { ra, dec: d } : null; }
  const s = q.match(/^\s*(\d{1,2})[h:\s]+(\d{1,2})[m:\s]+(\d{1,2}(?:\.\d+)?)s?[\s,]+([+-])?(\d{1,2})[d°:\s]+(\d{1,2})['′m:\s]+(\d{1,2}(?:\.\d+)?)["″s]?\s*$/);
  if (!s) return null;
  const ra = (+s[1] + s[2] / 60 + s[3] / 3600) * 15, d = (s[4] === '-' ? -1 : 1) * (+s[5] + s[6] / 60 + s[7] / 3600);
  return ra < 360 && Math.abs(d) <= 90 ? { ra, dec: d } : null;
}

async function resolve(q) {
  const at = parseCoords(q);
  if (at) return { name: `${at.ra.toFixed(4)}, ${at.dec >= 0 ? '+' : ''}${at.dec.toFixed(4)}`, ...at, type: 'Position' };
  return cached(`resolve:${q.toLowerCase()}`, 7 * 864e5, async () => {
    let absent = false;
    try {
      return await race([
        // NASA's resolver at STScI consults SIMBAD and NED, and keeps its own cache.
        async () => {
          const d = await get(`https://mastresolver.stsci.edu/Santa-war/query?name=${encodeURIComponent(q)}&outputFormat=json`, { timeout: 7000 });
          const x = d.resolvedCoordinate?.[0];
          if (!x) { absent = true; throw new Error('not found'); }
          return { name: tidy(x.canonicalName), ra: x.ra, dec: x.decl, type: kind(x.objectType), size: num(x.majorAxis), by: x.resolver };
        },
        async () => {
          const d = await get(`https://ned.ipac.caltech.edu/srs/ObjectLookup?name=${encodeURIComponent(q)}`, { timeout: 6000 }), p = d.Preferred?.Position;
          if (!p) { absent = true; throw new Error('not in NED'); }
          return { name: d.Preferred.Name.replace(/^MESSIER 0*/i, 'M ').replace(/ 0+(?=\d)/g, ' '), ra: p.RA, dec: p.Dec, type: kind(d.Preferred.ObjType?.Value), by: 'NED' };
        },
        async () => {
          const [x] = await simbad(`select top 1 main_id,ra,dec,description from basic join ident on oidref=oid left join otypedef on basic.otype=otypedef.otype where id='${q.replace(/'/g, "''")}'`, { timeout: 4500 });
          if (!x || x.ra === null) throw new Error('not in SIMBAD');
          return { name: tidy(x.main_id), ra: x.ra, dec: x.dec, type: clean(x.description), by: 'SIMBAD' };
        },
      ], 1500);
    } catch (e) {
      if (absent || !(e instanceof UpstreamError)) return null;
      throw e;
    }
  });
}
// Object types arrive as terse codes that differ by service.
const KIND = {
  G: 'Galaxy', Galaxy: 'Galaxy', GPair: 'Galaxy pair', GGroup: 'Galaxy group', GClstr: 'Galaxy cluster', ClG: 'Galaxy cluster', ClusterG: 'Galaxy cluster', QSO: 'Quasar', AGN: 'Active galaxy', Seyfert2: 'Seyfert galaxy', Seyfert1: 'Seyfert galaxy', BLLac: 'Blazar',
  SNR: 'Supernova remnant', SNRemnant: 'Supernova remnant', SN: 'Supernova', Supernova: 'Supernova', PN: 'Planetary nebula', PlanetaryNeb: 'Planetary nebula', HII: 'HII region', HIIReg: 'HII region', Neb: 'Nebula', RfN: 'Reflection nebula', RefNeb: 'Reflection nebula', DarkNeb: 'Dark nebula',
  '*Cl': 'Star cluster', 'Cluster*': 'Star cluster', OpenCluster: 'Open cluster', GlobCluster: 'Globular cluster', '*': 'Star', Star: 'Star', 'Low-Mass*': 'Low-mass star', Pulsar: 'Pulsar', X: 'X-ray source', XrayS: 'X-ray source', RadioS: 'Radio source', Radio: 'Radio source', BlackHole: 'Black hole',
};
const kind = (t) => { const s = clean(t); return s && (KIND[s] || (/^[A-Z][a-z]{3,}/.test(s) ? s.replace(/\*$/, ' star').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^(.)(.*)$/, (m, f, r) => f + r.toLowerCase()) : null)); };
const tidy = (s) => String(s).replace(/^NAME /, '').replace(/\s+/g, ' ').trim();

// SIMBAD knows what kind of thing an object is, so NED only steps in when it is slow or down.
const identify = (ra, dec, r) => race([
  async () => {
    const near = (n) => simbad(`select top 1000 main_id,ra,dec,description,nbref from basic left join otypedef on basic.otype=otypedef.otype where contains(point('ICRS',ra,dec),circle('ICRS',${ra},${dec},${r}))=1 and nbref>=${n}`);
    let found = await near(30);                       // the well-studied objects first: a crowded cone holds thousands
    if (found.length < 8) found = await near(1);
    return found.sort((a, b) => b.nbref - a.nbref).slice(0, 8).map((x) => ({ name: tidy(x.main_id), ra: x.ra, dec: x.dec, type: clean(x.description) }));
  },
  async () => {
    const q = `select top 8 prefname,ra,dec,prefphytype,n_crosref from NEDTAP.objdir where contains(point('J2000',ra,dec),circle('J2000',${ra},${dec},${r}))=1 order by n_crosref desc`;
    return csv(await get(tap('https://ned.ipac.caltech.edu/tap/sync', q, { FORMAT: 'csv' }), { timeout: 12000, as: 'text' })).map((x) => ({ name: x.prefname.replace(/^MESSIER 0*/i, 'M '), ra: Number(x.ra), dec: Number(x.dec), type: kind(x.prefphytype) }));
  },
], 5000);

const AGENCY = [
  [/JAXA|AKARI|SUZAKU|MAXI|XRISM|HITOMI|ASCA|IRTS|Kaguya|HSC|SUBARU|jvo/i, 'JAXA / NAOJ'],
  [/XMM|HERSCHEL|INTEGRAL|EUCLID|PLANCK|GAIA|EXOSAT|\bISO\b|HIPPARCOS|erosita|ROSAT|CHEOPS/i, 'ESA and partners'],
  [/JWST|HST|HUBBLE|WISE|SPITZER|GALEX|FERMI|CHANDRA|cxc|SWIFT|NUSTAR|TESS|2MASS|SPHEREX|RXTE|COBE|WMAP|IRAS|heasarc|EGRET|MSX/i, 'NASA and partners'],
  [/VISTA|VST|\bESO\b|VVV|VHS|VIKING|VMC|UltraVISTA|KiDS|APEX|ATLASGAL|DENIS|ALMA/i, 'ESO'],
];
const regime = (x) => {
  const s = `${x.obs_regime || ''} ${x.client_category || ''}`;
  return [['Gamma', 'gamma'], ['X-ray', 'xray'], ['UV', 'uv'], ['Optical', 'optical'], ['Infrared', 'infrared'], ['Millimeter', 'submm'], ['Radio', 'radio'], ['HI', 'radio'], ['Gas-lines', 'optical']].find(([k]) => new RegExp(k, 'i').test(s))?.[1]
    || [[/XRISM|MAXI|SUZAKU|ASCA|HITOMI|XMM|erosita|ROSAT|SWIFT|CHANDRA|cxc/i, 'xray'], [/JWST|WISE|SPITZER|AKARI|HERSCHEL|IRTS|2MASS|SPHEREX/i, 'infrared'], [/GALEX/i, 'uv'], [/HST|SDSS|DSS|DES\b|TESS/i, 'optical'], [/VLASS|LOTSS|RACS|NVSS/i, 'radio']].find(([re]) => re.test(x.ID))?.[1] || null;
};
const surveys = () => cached('surveys', 864e5, async () => {
  const f = 'ID,obs_title,obs_collection,obs_regime,client_category,hips_service_url,em_min,em_max,moc_sky_fraction,hips_order,obs_description,prov_progenitor,obs_copyright,hips_body';
  const d = await get(`https://alasky.cds.unistra.fr/MocServer/query?expr=${encodeURIComponent('dataproduct_type=image&&hips_service_url=*')}&get=record&fmt=json&fields=${f}`, { timeout: 25000 });
  const first = (v) => clean([].concat(v ?? '')[0]);
  return d.filter((x) => !x.hips_body && !/Planet|Solar system/i.test(x.client_category || '') && /^https/.test(first(x.hips_service_url) || '')).map((x) => ({
    id: x.ID, url: first(x.hips_service_url), title: first(x.obs_title) || x.ID, band: regime(x), agency: AGENCY.find(([re]) => re.test(`${x.ID} ${x.obs_collection || ''}`))?.[1] || 'Other observatories',
    sky: num(first(x.moc_sky_fraction)), order: num(first(x.hips_order)), min: num(first(x.em_min)), max: num(first(x.em_max)),
    about: (first(x.obs_description) || '').slice(0, 260), credit: first(x.obs_copyright) || first(x.prov_progenitor),
  }));
});

const exoplanets = () => cached('exo', 864e5, async () => {
  const cols = 'pl_name,hostname,discoverymethod,disc_year,disc_facility,pl_orbper,pl_rade,pl_bmasse,pl_eqt,sy_dist,ra,dec';
  const d = await get(`https://exoplanetarchive.ipac.caltech.edu/TAP/sync?format=json&query=${encodeURIComponent(`select ${cols} from pscomppars`)}`, { timeout: 25000 });
  const r = (v, n) => (v === null ? null : Number(Number(v).toPrecision(n)));
  // Compact rows: the full table is 2 MB as objects.
  return { columns: ['name', 'host', 'method', 'year', 'facility', 'period', 'radius', 'mass', 'temp', 'dist', 'ra', 'dec'], rows: d.map((x) => [x.pl_name, x.hostname, x.discoverymethod, x.disc_year, x.disc_facility, r(x.pl_orbper, 5), r(x.pl_rade, 3), r(x.pl_bmasse, 4), r(x.pl_eqt, 4), r(x.sy_dist, 5), r(x.ra, 8), r(x.dec, 7)]) };
});

// Cheap, real queries that show whether each service is answering.
const CHECKS = {
  esasky: () => get('https://sky.esa.int/esasky-tap/tap/sync?REQUEST=doQuery&LANG=ADQL&FORMAT=json&QUERY=select+top+1+observation_id+from+observations.mv_suzaku_data_fdw', { timeout: 9000 }),
  mast: () => get(tap('https://mast.stsci.edu/vo-tap/api/v0.1/caom/sync', 'select top 1 table_name from tap_schema.tables'), { timeout: 9000 }),
  heasarc: () => get(tap('https://heasarc.gsfc.nasa.gov/xamin/vo/tap/sync', "select table_name from tap_schema.tables where table_name='numaster'", { FORMAT: null }), { timeout: 9000, as: 'text' }),
  eso: () => get(tap('https://archive.eso.org/tap_obs/sync', 'select top 1 dp_id from ivoa.ObsCore'), { timeout: 9000 }),
  cadc: () => get(tap('https://ws.cadc-ccda.hia-iha.nrc-cnrc.gc.ca/argus/sync', 'select top 1 table_name from tap_schema.tables', { FORMAT: 'csv' }), { timeout: 9000, as: 'text' }),
  astrosat: () => astrosat(),
  tgss: () => tgss(),
  casda: () => get(tap('https://casda.csiro.au/casda_vo_tools/tap/sync', 'select top 1 id from AS110.racs_mid_sources_v01', { FORMAT: 'csv' }), { timeout: 9000, as: 'text' }),
  astron: () => get(tap('https://vo.astron.nl/tap/sync', 'select top 1 source_name from lotss_dr3.main_sources'), { timeout: 9000 }),
  vlass: async () => { if (!/hips_|obs_/.test(await get('https://vlass-dl.nrao.edu/vlass/HiPS/MedianStack/Quicklook/properties', { timeout: 9000, as: 'text' }))) throw new Error('offline for maintenance'); },
  ned: () => get('https://ned.ipac.caltech.edu/srs/ObjectLookup?name=M31', { timeout: 9000 }),
  arxiv: () => get('https://export.arxiv.org/api/query?search_query=all:quasar&max_results=1', { timeout: 9000, as: 'text' }),
  alerce: () => get('https://api.alerce.online/ztf/v1/objects/ZTF20aaelulu', { timeout: 9000 }),
  gracedb: () => get('https://gracedb.ligo.org/api/superevents/?query=S231123cg&format=json', { timeout: 9000 }),
  isro: () => get('https://www.isro.gov.in/AstroSat.html', { timeout: 9000, as: 'text' }),
  horizons: () => get('https://ssd.jpl.nasa.gov/api/horizons_lookup.api?sstr=voyager&group=sct', { timeout: 9000 }),
  dsn: () => get('https://eyes.nasa.gov/dsn/data/dsn.xml', { timeout: 9000, as: 'text' }),
  opus: () => get('https://opus.pds-rings.seti.org/opus/api/meta/mults/mission.json', { timeout: 9000 }),
  hips: () => get('https://alasky.cds.unistra.fr/DSS/DSSColor/properties', { timeout: 9000, as: 'text' }),
  darts: () => get('https://data.darts.isas.jaxa.jp/pub/HiPS/', { timeout: 9000, as: 'text' }),
  simbad: () => simbad("select top 1 main_id from basic where main_id='M  31'"),
  names: () => get('https://mastresolver.stsci.edu/Santa-war/query?name=M31&outputFormat=json', { timeout: 9000 }),
  exoplanets: () => get('https://exoplanetarchive.ipac.caltech.edu/TAP/sync?format=json&query=select+top+1+pl_name+from+pscomppars', { timeout: 9000 }),
  nasa: () => get('https://images-api.nasa.gov/search?q=webb&page_size=1', { timeout: 9000 }),
};

const service = (p) => { const id = p.get('service'); if (!Object.hasOwn(SERVICES, id || '')) throw new BadRequest('unknown service'); return id; };

const routes = {
  async archives() { return [ARCHIVES.map(({ id, name, agency, partners, via }) => ({ id, name, agency, partners, via })), 3600]; },
  async resolve(p) {
    const q = (p.get('q') || '').trim().slice(0, 100);
    if (!q) throw new BadRequest('q is required');
    const hit = await resolve(q);
    return hit ? [hit, 86400] : [{ error: `Could not find “${q}”. Check the spelling, or enter coordinates` }, 0, 404];
  },
  async identify(p) { return [await identify(inRange(p.get('ra'), 0, 360, 'ra'), inRange(p.get('dec'), -90, 90, 'dec'), inRange(p.get('r') ?? 0.02, 0, 2, 'r')), 86400]; },
  async observe(p) {
    const d = await observe(p.get('archive'), { ra: inRange(p.get('ra'), 0, 360, 'ra'), dec: inRange(p.get('dec'), -90, 90, 'dec'), r: inRange(p.get('r') ?? 0.05, 0.001, 1, 'r') });
    if (!d) throw new BadRequest('unknown archive');
    return [d, 1800];
  },
  async latest(p) {
    const d = await latest(p.get('archive'), Math.round(inRange(p.get('offset') ?? 0, 0, 5000, 'offset')));
    if (!d) throw new BadRequest('unknown archive');
    return [d, 1800];
  },
  async coverage() { return [(await astrosat()).fields.map((f) => [f.ra, f.dec, Math.max(0.05, f.r)]), 86400]; },
  async surveys() { return [(await surveys()).map(({ url, ...x }) => x), 86400]; },
  // Is this map's own tile server up? Some answer "200 OK" with an offline page, so read the file.
  async mapstatus(p) {
    const id = p.get('id'), m = (await surveys()).find((x) => x.id === id);
    if (!m) throw new BadRequest('unknown map');
    return [await cached(`map:${id}`, 10 * 60e3, async () => {
      try { const t = await get(`${m.url.replace(/\/$/, '')}/properties`, { as: 'text', timeout: 9000 }); return { ok: /^\s*(creator_did|obs_\w+|hips_\w+|publisher_did)\s*=/m.test(t), title: m.title }; } catch { return { ok: false, title: m.title }; }
    }), 600];
  },
  async missions() { return [await positions(), 900]; },
  async dsn() { return [await dsn(), 5]; },
  async images(p) {
    const g = GALLERIES[p.get('source')];
    if (!g) throw new BadRequest('unknown source');
    return [await g.search({ q: (p.get('q') || '').trim().slice(0, 100), page: Math.round(inRange(p.get('page') ?? 1, 1, 200, 'page')), set: p.get('set') }), 3600];
  },
  async caption(p) {
    const g = GALLERIES[p.get('source')];
    if (!g?.detail) throw new BadRequest('unknown source');
    return [(await g.detail(p.get('id') || '')) || {}, 86400];
  },
  async frames(p) {
    const mission = p.get('mission');
    if (mission === 'Perseverance' || mission === 'Curiosity') return [await mars({ rover: mission, page: Math.round(inRange(p.get('page') ?? 1, 1, 5000, 'page')) }), 600];
    if (!OPUS_MISSIONS.includes(mission)) throw new BadRequest('unknown mission');
    const page = Math.round(inRange(p.get('page') ?? 1, 1, 40000, 'page'));
    const date = (k) => { const v = p.get(k); if (v && !/^\d{4}-\d\d-\d\d$/.test(v)) throw new BadRequest(`${k} must look like 1989-08-25`); return v; };
    return [await opus({ mission, planet: p.get('planet'), target: p.get('target'), instrument: p.get('instrument'), from: date('from'), to: date('to'), start: (page - 1) * 48 + 1 }), 86400];
  },
  async facets(p) {
    if (!OPUS_MISSIONS.includes(p.get('mission'))) throw new BadRequest('unknown mission');
    return [await opusFacets({ mission: p.get('mission'), planet: p.get('planet') }), 86400];
  },
  async exoplanets() { return [await exoplanets(), 86400]; },
  async radio(p) {
    const id = p.get('survey');
    if (!id) return [RADIO.map(({ ask, ...x }) => x), 86400];
    const d = await radio(id, inRange(p.get('ra'), 0, 360, 'ra'), inRange(p.get('dec'), -90, 90, 'dec'), inRange(p.get('r') ?? 0.05, 0.001, 1, 'r'));
    if (!d) throw new BadRequest('unknown survey');
    return [d, 21600];
  },
  async sed(p) { return [await sed(text(p, 'name')), 86400]; },
  async facts(p) { return [await facts(text(p, 'name')), 86400]; },
  async papers(p) { return [await papers(p.getAll('name').map((n) => n.trim().slice(0, 80)).filter(Boolean).slice(0, 4), p.get('sort')), 3600]; },
  async alerts(p) {
    if (p.get('kind') === 'sn') return [await supernovae(), 900];
    if (p.get('kind') === 'gw') return [await waves(), 900];
    throw new BadRequest('unknown kind of alert');
  },
  async lightcurve(p) {
    if (!/^ZTF\d\d[a-z]{5,9}$/.test(p.get('id') || '')) throw new BadRequest('id must look like ZTF20aaelulu');
    return [await lightcurve(p.get('id')), 900];
  },
  async families() { return [FAMILIES, 86400]; },
  async epochs(p) {
    const ra = inRange(p.get('ra'), 0, 360, 'ra'), dec = inRange(p.get('dec'), -90, 90, 'dec'), y = p.get('year'), d = y ? await nights(p.get('source'), ra, dec, Math.round(inRange(y, 1949, 2100, 'year'))) : await epochs(p.get('source'), ra, dec, inRange(p.get('fov') ?? 0.2, 0.003, 1, 'fov'));
    if (!d) throw new BadRequest('unknown source');
    return [d, 21600];
  },
  async services() { return [Object.entries(SERVICES).map(([id, { name, holds }]) => ({ id, name, holds })), 86400]; },
  async tables(p) { return [await tables(service(p)), 86400]; },
  async columns(p) { return [await columnsOf(service(p), text(p, 'table')), 86400]; },
  async query(p) {
    const q = (p.get('q') || '').trim().replace(/;\s*$/, '');
    if (q.length > 6000) throw new BadRequest('That query is too long');
    if (!/^(\s*--[^\n]*\n)*\s*(select|with)\b/i.test(q)) throw new BadRequest('A query must start with SELECT');
    try { return [await runAdql(service(p), q), 600]; } catch (e) { if (e.refused) return [{ error: e.message }, 0, 422]; throw e; }
  },
  async status(p) {
    const c = CHECKS[p.get('id')];
    if (!c) throw new BadRequest('unknown service');
    const t = Date.now();
    try { await c(); return [{ ok: true, ms: Date.now() - t }, 0]; } catch (e) { return [{ ok: false, ms: Date.now() - t, why: e.message }, 0]; }
  },
};

// Feature modules bring their own endpoints. `routes` answer JSON as [body, maxAge, status?]; `raw` answer with a Response
// (for images and other binary data); `checks` feed the Sources page. Each handler receives the URL's search parameters.
const raw = {
  async epochimage(p) {
    const r = await image(p.get('id') || '', inRange(p.get('ra'), 0, 360, 'ra'), inRange(p.get('dec'), -90, 90, 'dec'), inRange(p.get('fov'), 0.003, 1, 'fov'), Number(p.get('scale')) || 0);
    if (!r) throw new BadRequest('unknown image');
    return new Response(r.body, { headers: { 'content-type': /jpe?g/.test(r.type) ? 'image/jpeg' : 'application/fits', 'cache-control': 'public, max-age=604800', ...(r.wcs ? { 'x-wcs': JSON.stringify(r.wcs) } : {}), ...(r.size ? { 'x-size': String(r.size) } : {}) } });
  },
};
Object.assign(CHECKS, timelineChecks);
for (const f of [known, planets, movers, offline]) { Object.assign(routes, f.routes); Object.assign(raw, f.raw); Object.assign(CHECKS, f.checks); }

export async function handle(request) {
  const url = new URL(request.url);
  const name = url.pathname.replace(/^\/api\//, '').replace(/\/$/, '');
  const send = (body, status, maxAge) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': maxAge ? `public, max-age=${maxAge}` : 'no-store' } });
  if (request.method !== 'GET') return send({ error: 'Only GET is supported' }, 405, 0);
  const fail = (e) => {
    if (e instanceof BadRequest) return send({ error: e.message }, 400, 0);
    if (!(e instanceof UpstreamError)) console.error(name, e);
    return send({ error: e instanceof UpstreamError ? `${e.host} ${e.message}` : stripTags(e.message || 'Something went wrong').slice(0, 200) }, 502, 0);
  };
  if (Object.hasOwn(raw, name)) { try { return await raw[name](url.searchParams, request); } catch (e) { return fail(e); } }
  if (!Object.hasOwn(routes, name)) return send({ error: 'No such endpoint' }, 404, 0);
  try {
    const [body, maxAge, status = 200] = await routes[name](url.searchParams);
    return send(body, status, maxAge);
  } catch (e) { return fail(e);
  }
}
