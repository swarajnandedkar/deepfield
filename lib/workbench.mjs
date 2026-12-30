// The professional tools: radio sources, spectral energy distributions, papers, alerts and catalogue queries.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { get, tap, cached, num, clean, separation, mjdToIso, box } from './util.mjs';
import { votable, tapRows, csv, stripTags, unescapeHtml } from './parse.mjs';

const load = (f) => readFile(new URL(`../data/${f}`, import.meta.url)).catch(() => readFile(path.join(process.cwd(), 'data', f)));

// ---------- Radio sources ----------

let tgssBuf = null;
export const tgss = () => (tgssBuf ||= load('tgss.bin.gz').then((b) => {
  const buf = gunzipSync(b), n = buf.length / 12, starts = new Array(182).fill(n);
  // Rows are sorted into one-degree strips, then by RA; note where each strip begins.
  for (let i = n - 1; i >= 0; i--) starts[Math.floor(buf.readInt32LE(i * 12 + 4) / 1e5) + 90] = i;
  for (let s = 180; s >= 0; s--) if (starts[s] === n && starts[s + 1] !== undefined) starts[s] = starts[s + 1];
  return { buf, n, starts };
}).catch((e) => { tgssBuf = null; throw e; }));

async function tgssNear(ra, dec, r) {
  const { buf, starts } = await tgss(), hits = [], k = Math.PI / 180;
  // A circle that takes in the pole spans every right ascension.
  const w = Math.abs(dec) + r >= 90 ? 180 : (Math.asin(Math.min(1, Math.sin(r * k) / Math.cos(dec * k))) / k) * 1.001;
  const ranges = w >= 180 ? [[0, 360]] : ra - w < 0 ? [[0, ra + w], [ra - w + 360, 360]] : ra + w > 360 ? [[ra - w, 360], [0, ra + w - 360]] : [[ra - w, ra + w]];
  for (let s = Math.max(0, Math.floor(dec - r) + 90); s <= Math.min(180, Math.floor(dec + r) + 90); s++) for (const [lo, hi] of ranges) {
    let a = starts[s], b = starts[s + 1] ?? starts[s];
    const end = b;
    while (a < b) { const m = (a + b) >> 1; if (buf.readInt32LE(m * 12) < lo * 1e5) a = m + 1; else b = m; }
    for (let i = a; i < end && buf.readInt32LE(i * 12) <= hi * 1e5; i++) {
      const x = buf.readInt32LE(i * 12) / 1e5, y = buf.readInt32LE(i * 12 + 4) / 1e5, sep = separation(ra, dec, x, y);
      if (sep <= r) hits.push({ ra: x, dec: y, flux: +buf.readFloatLE(i * 12 + 8).toPrecision(4), sep });
    }
  }
  return hits;
}
const CASDA = 'https://casda.csiro.au/casda_vo_tools/tap/sync', ASTRON = 'https://vo.astron.nl/tap/sync', HEASARC = 'https://heasarc.gsfc.nasa.gov/xamin/vo/tap/sync';
const cone = (ra, dec, r, a = 'ra', d = 'dec') => `1=contains(point('ICRS',${a},${d}),circle('ICRS',${ra},${dec},${r}))`;
const pick = (rows, f) => rows.map((x) => ({ ra: num(x.ra), dec: num(x.dec), flux: num(x[f]), err: num(x.err) }));

// Frequencies in MHz, fluxes in mJy, beam in arcseconds. dec = the declinations each survey covers.
export const RADIO = [
  { id: 'lotss', name: 'LoTSS DR3', scope: 'LOFAR', where: 'Netherlands', mhz: 144, beam: 6, dec: [0, 90], ask: async (ra, dec, r) => pick(tapRows(await get(tap(ASTRON, `select top 300 ra, "dec", total_flux, e_total_flux as err from lotss_dr3.main_sources where ${cone(ra, dec, r, 'ra', '"dec"')}`), { timeout: 18000 })), 'total_flux') },
  { id: 'tgss', name: 'TGSS', scope: 'GMRT', where: 'India', mhz: 150, beam: 25, dec: [-53, 90], ask: tgssNear },
  { id: 'racslow', name: 'RACS low', scope: 'ASKAP', where: 'Australia', mhz: 887.5, beam: 25, dec: [-80, 30], ask: async (ra, dec, r) => pick(csv(await get(tap(CASDA, `select top 300 ra, dec, total_flux_source as f, e_total_flux_source as err from AS110.racs_dr1_sources_galacticcut_v2021_08_v01 where ${cone(ra, dec, r)}`, { FORMAT: 'csv' }), { timeout: 18000, as: 'text' })), 'f') },
  { id: 'racsmid', name: 'RACS mid', scope: 'ASKAP', where: 'Australia', mhz: 1367.5, beam: 10, dec: [-90, 49], ask: async (ra, dec, r) => pick(csv(await get(tap(CASDA, `select top 300 ra, dec, total_flux as f, e_total_flux as err from AS110.racs_mid_sources_v01 where ${cone(ra, dec, r)}`, { FORMAT: 'csv' }), { timeout: 18000, as: 'text' })), 'f') },
  { id: 'nvss', name: 'NVSS', scope: 'VLA', where: 'United States', mhz: 1400, beam: 45, dec: [-40, 90], ask: async (ra, dec, r) => pick(votable(await get(tap(HEASARC, `select top 300 ra, dec, flux_20_cm, flux_20_cm_error as err from nvss where ${box('ra', 'dec', ra, dec, r)}`, { FORMAT: null }), { timeout: 22000, as: 'text' })), 'flux_20_cm') },
  { id: 'sumss', name: 'SUMSS', scope: 'Molonglo', where: 'Australia', mhz: 843, beam: 45, dec: [-90, -30], ask: async (ra, dec, r) => pick(votable(await get(tap(HEASARC, `select top 300 ra, dec, int_flux_36_cm, int_flux_36_cm_error as err from sumss where ${box('ra', 'dec', ra, dec, r)}`, { FORMAT: null }), { timeout: 22000, as: 'text' })), 'int_flux_36_cm') },
];
export async function radio(id, ra, dec, r) {
  const s = RADIO.find((x) => x.id === id);
  if (!s) return null;
  const { ask, ...info } = s;
  if (dec < s.dec[0] - r || dec > s.dec[1] + r) return { ...info, outside: true, sources: [] };
  return cached(`radio:${id}:${ra.toFixed(4)}:${dec.toFixed(4)}:${r}`, 6 * 3600e3, async () => ({
    ...info, sources: (await ask(ra, dec, r)).filter((x) => x.flux > 0).map((x) => ({ ...x, sep: separation(ra, dec, x.ra, x.dec) })).filter((x) => x.sep <= r).sort((a, b) => a.sep - b.sep).slice(0, 400),
  }));
}

// ---------- Object dossier ----------

/** NED photometry as [frequency in Hz, flux in Jy, band, reference]. */
export function parseSed(xml) {
  const cells = (tr) => [...tr.matchAll(/<TD[^>]*>([\s\S]*?)<\/TD>/g)].map(([, c]) => unescapeHtml(c.replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, '$1')).trim());
  const table = [...xml.matchAll(/<TABLE\b[\s\S]*?<\/TABLE>/g)].map((m) => m[0]).find((t) => /DataSpectralValue/.test(t));
  if (!table) return [];
  const names = [...table.matchAll(/<FIELD\b[^>]*\bname="([^"]*)"/g)].map((m) => m[1]), at = (n) => names.indexOf(n);
  const [f, s, u, b, c, e] = ['DataSpectralValue', 'DataFluxValue', 'DataFluxUnit', 'DataSpectralPassBand', 'DataRefcode', 'DataFluxStatErr'].map(at);
  return [...table.matchAll(/<TR>([\s\S]*?)<\/TR>/g)].map(([, tr]) => cells(tr)).filter((r) => Number(r[f]) > 0 && Number(r[s]) > 0 && r[u] === 'Jy' && !/^</.test(r[e] || ''))
    .map((r) => [Number(r[f]), Number(r[s]), r[b], r[c]]);
}
export const sed = (name) => cached(`sed:${name.toLowerCase()}`, 7 * 864e5, async () => {
  const pts = parseSed(await get(`https://vo.ned.ipac.caltech.edu/services/accessSED?REQUEST=getData&TARGETNAME=${encodeURIComponent(name)}`, { as: 'text', timeout: 24000 })).sort((a, b) => a[0] - b[0]);
  // Famous objects have thousands of points; keep an even sample so the shape survives.
  const step = Math.max(1, pts.length / 700);
  return { total: pts.length, points: pts.length > 700 ? Array.from({ length: 700 }, (_, i) => pts[Math.floor(i * step)]) : pts };
});

export async function facts(name) {
  const d = await get(`https://ned.ipac.caltech.edu/srs/ObjectLookup?name=${encodeURIComponent(name)}`, { timeout: 9000 });
  return { ned: d.Preferred?.Name || null, z: num(d.Preferred?.Redshift?.Value), zref: d.Preferred?.Redshift?.RefCode || null };
}

export function parseAtom(xml) {
  const tag = (s, t) => { const m = s.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`)); return m ? stripTags(m[1]) : null; };
  return [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map(([, e]) => ({
    title: tag(e, 'title'), date: tag(e, 'published')?.slice(0, 10), url: tag(e, 'id')?.replace(/^http:/, 'https:').replace(/v\d+$/, ''), authors: [...e.matchAll(/<name>([^<]+)/g)].map((m) => unescapeHtml(m[1])), text: tag(e, 'summary'),
  }));
}
export const papers = (names, sort) => cached(`papers:${names.join('|')}:${sort}`, 12 * 3600e3, async () => {
  const q = names.map((n) => `abs:"${n.replace(/["\\]/g, '')}"`).join(' OR ');
  const u = new URL('https://export.arxiv.org/api/query');
  u.search = new URLSearchParams({ search_query: `(${q}) AND cat:astro-ph*`, max_results: '12', sortBy: sort === 'relevance' ? 'relevance' : 'submittedDate', sortOrder: 'descending' });
  const xml = await get(u.href, { as: 'text', timeout: 14000 });
  return { total: Number(xml.match(/totalResults[^>]*>(\d+)/)?.[1]) || 0, items: parseAtom(xml) };
});

// ---------- Alerts ----------

export const supernovae = () => cached('alerts:sn', 15 * 60e3, async () => {
  // At least three detections in the last three weeks: one-off flags are mostly noise.
  const now = Math.floor(Date.now() / 864e5) + 40587;
  const d = await get(`https://api.alerce.online/ztf/v1/objects/?classifier=stamp_classifier&class=SN&ndet=3&ndet=200&firstmjd=${now - 21}&firstmjd=${now + 1}&page_size=60`, { timeout: 20000 });   // sorting on their side is slow, so it happens below
  return (d.items || []).filter((x) => x.class === 'SN').map((x) => ({ id: x.oid, ra: x.meanra, dec: x.meandec, first: mjdToIso(x.firstmjd), last: mjdToIso(x.lastmjd), n: x.ndet, p: x.probability, page: `https://alerce.online/object/${encodeURIComponent(x.oid)}` })).sort((a, b) => b.last.localeCompare(a.last));
});
export const lightcurve = (oid) => cached(`lc:${oid}`, 15 * 60e3, async () => {
  const d = await get(`https://api.alerce.online/ztf/v1/objects/${encodeURIComponent(oid)}/lightcurve`, { timeout: 15000 });
  return (d.detections || []).filter((x) => x.fid === 1 || x.fid === 2).map((x) => [x.mjd, x.fid === 1 ? 'g' : 'r', +x.magpsf.toFixed(3), +x.sigmapsf.toFixed(3)]).sort((a, b) => a[0] - b[0]);
});
export const waves = () => cached('alerts:gw', 15 * 60e3, async () => {
  // "Significant" is LIGO's own alert threshold; mock events, issued hourly for testing, are left out.
  const d = await get(`https://gracedb.ligo.org/api/superevents/?query=${encodeURIComponent('Production label: SIGNIF_LOCKED')}&format=json&count=100`, { timeout: 18000 });
  return (d.superevents || []).filter((x) => x.category === 'Production').map((x) => ({ id: x.superevent_id, name: x.gw_id, when: x.created?.slice(0, 19).replace(' ', 'T'), far: x.far, retracted: (x.labels || []).includes('ADVNO'), page: `https://gracedb.ligo.org/superevents/${encodeURIComponent(x.superevent_id)}/view/` }));
});

// ---------- Catalogue queries (ADQL over the Virtual Observatory's TAP protocol) ----------

const j = (d) => ({ rows: tapRows(d) });
export const SERVICES = {
  esasky: { name: 'ESASky', holds: 'Webb, Hubble, XMM, Herschel, Gaia DR3 and 90 more tables', url: 'https://sky.esa.int/esasky-tap/tap/sync' },
  casda: { name: 'CASDA (ASKAP)', holds: 'Australian radio surveys: RACS, EMU, WALLABY', url: CASDA, format: 'csv' },
  astron: { name: 'ASTRON (LOFAR)', holds: 'LoTSS, LoLSS, TGSS and Apertif radio data', url: ASTRON },
  heasarc: { name: 'NASA HEASARC', holds: 'Over 1,000 catalogues, including GMRT, VLA, pulsars and X-ray sources', url: HEASARC, format: null },
  ned: { name: 'NED', holds: 'Every catalogued extragalactic object', url: 'https://ned.ipac.caltech.edu/tap/sync', format: 'csv' },
  mast: { name: 'NASA MAST', holds: 'Observations from Webb, Hubble, TESS, Kepler, GALEX', url: 'https://mast.stsci.edu/vo-tap/api/v0.1/caom/sync' },
  eso: { name: 'ESO', holds: 'VLT, VISTA and La Silla observations', url: 'https://archive.eso.org/tap_obs/sync' },
  cadc: { name: 'CADC', holds: 'Gemini, CFHT, JCMT and mirrors', url: 'https://ws.cadc-ccda.hia-iha.nrc-cnrc.gc.ca/argus/sync', format: 'csv' },
  exoplanets: { name: 'NASA Exoplanet Archive', holds: 'Planets, hosts and discovery data', url: 'https://exoplanetarchive.ipac.caltech.edu/TAP/sync' },
};
const MAXROWS = 5000;
export async function runAdql(id, query, timeout = 25000) {
  const s = SERVICES[id];
  if (!s) return null;
  const format = s.format === undefined ? 'json' : s.format;
  const url = id === 'exoplanets' ? `${s.url}?${new URLSearchParams({ format: 'json', query })}` : tap(s.url, query, { FORMAT: format, MAXREC: String(MAXROWS) });
  const body = await get(url, { timeout, as: 'text', keepErrors: true });
  const refused = body.match(/<INFO[^>]*name="QUERY_STATUS"[^>]*value="ERROR"[^>]*>([\s\S]*?)<\/INFO>/i) || (/^\s*(<|ERROR)/i.test(body) && !/<TABLE|<STREAM/i.test(body) ? [null, stripTags(body)] : null);
  if (refused) throw Object.assign(new Error((stripTags(refused[1]) || 'The service refused this query').slice(0, 400)), { refused: true });
  let rows;
  try { rows = format === null ? votable(body) : format === 'csv' ? csv(body) : j(JSON.parse(body)).rows; } catch (e) { throw Object.assign(new Error(stripTags(body).slice(0, 300) || e.message), { refused: true }); }
  rows = rows.slice(0, MAXROWS);
  const columns = rows.length ? Object.keys(rows[0]).filter((c) => !c.startsWith('__')) : [];
  const n = (v) => (typeof v === 'string' && v !== '' && /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(v) && v.length < 17 ? Number(v) : v);
  return { columns, rows: rows.map((r) => columns.map((c) => (r[c] !== null && typeof r[c] === 'object' ? JSON.stringify(r[c]) : n(r[c])))), capped: rows.length >= MAXROWS };
}
export const tables = (id) => cached(`tables:${id}`, 864e5, async () => {
  const cols = id === 'ned' ? 'table_name' : 'table_name,description';
  const { rows } = await runAdql(id, `select ${cols} from tap_schema.tables`);
  return rows.map(([name, about]) => ({ name: clean(name)?.replace(/^"([\w.]+)"$/, '$1'), about: clean(about) })).filter((t) => t.name && !/tap_schema/i.test(t.name));
});
export const columnsOf = (id, table) => cached(`cols:${id}:${table}`, 864e5, async () => {
  const { rows } = await runAdql(id, `select column_name,unit,description from tap_schema.columns where table_name='${table.replace(/'/g, "''")}'`);
  return rows.map(([name, unit, about]) => ({ name, unit: clean(unit), about: clean(about) })).filter((c) => !String(c.name).startsWith('__') && !String(c.name).startsWith('"__'));
});
