// Planet hunt: from a star to its TESS light curves, and what is already known to eclipse there.
// The search itself runs in the browser (public/js/transit).
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { get, tap, cached, box, separation, num, UpstreamError, BadRequest, inRange } from './util.mjs';

const CAOM = 'https://mast.stsci.edu/vo-tap/api/v0.1/caom/sync';
const EXO = 'https://exoplanetarchive.ipac.caltech.edu/TAP/sync';
const DV = 'https://exo.mast.stsci.edu/api/v0.1/dvdata/tess';
const rows = (d) => { const names = (d.info || []).map((m) => m.name); return (d.data || []).map((r) => Object.fromEntries(r.map((v, i) => [names[i], v]))); };
const exo = (q) => get(`${EXO}?format=json&query=${encodeURIComponent(q)}`, { timeout: 20000 });
const ticId = (v) => { const s = String(v ?? '').trim(); if (!/^\d{1,11}$/.test(s)) throw new BadRequest('tic must be a TESS Input Catalog number'); return Number(s); };

// ---------- The star ----------

// TESS pixels are 21 arcseconds wide. Everything within three of them can leak into the star's light, and a much brighter star from twice as far.
const NEAR = 63, REACH = 0.035;
const cone = (ra, dec) => cached(`tic:${ra.toFixed(4)}:${dec.toFixed(4)}`, 864e5, async () => {
  const request = { service: 'Mast.Catalogs.Tic.Cone', params: { ra, dec, radius: REACH }, format: 'json', pagesize: 900, page: 1, removenullcolumns: true };
  const d = await get(`https://mast.stsci.edu/api/v0/invoke?request=${encodeURIComponent(JSON.stringify(request))}`, { timeout: 20000 });
  if (!Array.isArray(d.data)) throw new UpstreamError('mast.stsci.edu', 'sent no star list');
  return d.data.map((s) => ({ tic: Number(s.ID), ra: s.ra, dec: s.dec, tmag: num(s.Tmag), sep: num(s.dstArcSec), teff: num(s.Teff), radius: num(s.rad), mass: num(s.mass), rho: num(s.rho), giant: s.lumclass === 'GIANT' })).sort((a, b) => a.sep - b.sep);
});
/** The star meant by a position: the brightest within 10 arcsec, because fast stars have drifted from their catalogue place. */
export function pick(list, tic) {
  if (tic) return list.find((s) => s.tic === tic) || null;
  const close = list.filter((s) => s.sep < 10), from = close.length ? close : list.slice(0, 1);
  return from.length ? from.reduce((a, b) => ((b.tmag ?? 99) < (a.tmag ?? 99) ? b : a)) : null;
}
async function star(ra, dec, tic) {
  const near = await cone(ra, dec), s = pick(near, tic);
  if (!s) return null;
  return { ...s, neighbours: near.filter((x) => x !== s && x.tmag !== null).map(({ tic: id, tmag, ra: a, dec: d }) => ({ tic: id, tmag, sep: +(separation(s.ra, s.dec, a, d) * 3600).toFixed(1) })).filter((x) => x.sep < NEAR || x.tmag < s.tmag - 2).sort((a, b) => a.sep - b.sep) };
}

// ---------- Its light curves ----------

// The projects whose files the reader handles well, most trusted first.
export const PROJECTS = {
  SPOC: ['TESS mission, 2-minute', 'NASA'], 'TESS-SPOC': ['TESS mission, from full images', 'NASA'], QLP: ['MIT Quick-Look Pipeline', 'MIT'],
  TGLC: ['TESS-Gaia Light Curve', 'Academia Sinica'], 'GSFC-ELEANOR-LITE': ['Goddard eleanor', 'NASA Goddard'],
};
const RANK = Object.keys(PROJECTS), LIST = `(${RANK.map((p) => `'${p}'`).join(',')})`;
// Only light curves: the same listing carries vetting files of up to 74 MB, and 20-second files eight times the size for no gain here.
const FILE = /^mast:(?:TESS\/product\/tess\d{13}-s\d{4}-\d{16}-\d{4}-[a-z]_lc\.fits|HLSP\/(?:tess-spoc|qlp|tglc|gsfc-eleanor-lite)\/[\w./-]{10,220}lc\.fits)$/;
export const goodFile = (uri) => FILE.test(uri || '') && !uri.includes('..');

export const lightCurves = (tic) => cached(`tesslc:${tic}`, 6 * 3600e3, async () => {
  const q = `select provenance_name,sequence_number,t_min,t_max,t_exptime,dataurl from dbo.allpointing where target_name='${tic}' and dataproduct_type='timeseries' and project='TESS' and provenance_name in ${LIST}`;
  return rows(await get(tap(CAOM, q), { timeout: 25000 })).filter((r) => goodFile(r.dataurl)).map((r) => ({ project: r.provenance_name, sector: r.sequence_number, cadence: num(r.t_exptime), start: num(r.t_min), end: num(r.t_max), uri: r.dataurl }))
    .sort((a, b) => RANK.indexOf(a.project) - RANK.indexOf(b.project) || a.sector - b.sector);
});

/** The stars of a small patch that have light curves, with a brightness from Gaia. */
const patch = (ra, dec, r) => cached(`tesspatch:${ra.toFixed(3)}:${dec.toFixed(3)}:${r}`, 6 * 3600e3, async () => {
  const [lc, gaia, toi] = await Promise.allSettled([
    get(tap(CAOM, `select target_name,provenance_name,sequence_number,s_ra,s_dec from dbo.allpointing where ${box('s_ra', 's_dec', ra, dec, r)} and dataproduct_type='timeseries' and project='TESS' and provenance_name in ('SPOC','TESS-SPOC','QLP')`), { timeout: 45000 }),
    get(tap('https://mast.stsci.edu/vo-tap/api/v0.1/gaiadr3/sync', `select top 4000 ra,dec,phot_g_mean_mag,bp_rp,parallax from dbo.gaia_source where contains(point('ICRS',ra,dec),circle('ICRS',${ra},${dec},${(r * 1.05).toFixed(4)}))=1 and phot_g_mean_mag<14.5`), { timeout: 20000 }),
    exo(`select toi,tid,tfopwg_disp from toi where ${box('ra', 'dec', ra, dec, r)}`),
  ]);
  if (lc.status === 'rejected') throw lc.reason;
  const stars = new Map(), flagged = new Map((toi.value || []).map((t) => [Number(t.tid), t.tfopwg_disp]));
  for (const x of rows(lc.value)) {
    const s = stars.get(x.target_name) || stars.set(x.target_name, { tic: Number(x.target_name), ra: x.s_ra, dec: x.s_dec, sectors: new Set(), fast: false }).get(x.target_name);
    s.sectors.add(x.sequence_number); if (x.provenance_name === 'SPOC') s.fast = true;
  }
  const g = rows(gaia.value || {});
  const list = [...stars.values()].filter((s) => s.tic && separation(ra, dec, s.ra, s.dec) <= r).map((s) => {
    // Gaia gives brightness, colour and distance; together they tell a dwarf from a giant, around which a planet's dip is lost.
    let m = null, d = 6 / 3600; for (const x of g) { if (Math.abs(x.dec - s.dec) > d) continue; const q = separation(s.ra, s.dec, x.ra, x.dec); if (q < d) { d = q; m = x; } }
    const abs = m && m.parallax > 0.1 ? m.phot_g_mean_mag + 5 * Math.log10(m.parallax / 100) : null;
    return { tic: s.tic, ra: +s.ra.toFixed(5), dec: +s.dec.toFixed(5), mag: m ? +m.phot_g_mean_mag.toFixed(2) : null, giant: abs === null ? null : abs < 3.2 && m.bp_rp > 0.9, sectors: s.sectors.size, fast: s.fast, toi: flagged.get(s.tic) || null };
  }).sort((a, b) => (a.mag ?? 99) - (b.mag ?? 99));
  return { stars: list.slice(0, 400), of: list.length, unchecked: [gaia.status === 'rejected' && 'Gaia (brightness and size)', toi.status === 'rejected' && 'the NASA candidate list'].filter(Boolean) };
});

// ---------- What is already known there ----------

let ebs = null;
/** Eclipsing binaries found by the TESS mission's working group in sectors 1 to 26. Bundled: the file never changes. */
const binaries = async () => (ebs ||= JSON.parse(gunzipSync(await readFile(new URL('../data/tess-ebs.json.gz', import.meta.url)))));
export async function binary(tic) {
  const d = await binaries(), out = []; let lo = 0, hi = d.tic.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (d.tic[m] < tic) lo = m + 1; else hi = m; }
  for (; d.tic[lo] === tic; lo++) if (d.period[lo] > 0) out.push({ kind: 'binary', name: 'TESS Eclipsing Binary Catalogue', period: d.period[lo], epoch: d.epoch[lo] });
  return out;
}
const DISPOSITION = { CP: 'confirmed planet', KP: 'planet known before TESS', PC: 'planet candidate, not confirmed', APC: 'ambiguous candidate', FP: 'false positive', FA: 'false alarm' };
const SOURCES = {
  toi: ['the NASA list of TESS candidates', async ({ tic }) => (await exo(`select toi,tfopwg_disp,pl_orbper,pl_trandep,pl_trandurh,pl_rade from toi where tid=${tic} order by toi`)).map((x) => ({ kind: 'toi', name: `TOI-${x.toi}`, status: DISPOSITION[x.tfopwg_disp] || 'candidate', code: x.tfopwg_disp, period: num(x.pl_orbper), ppm: num(x.pl_trandep), hours: num(x.pl_trandurh), radius: num(x.pl_rade) }))],
  planets: ['the NASA Exoplanet Archive', async ({ tic }) => (await exo(`select pl_name,pl_orbper,pl_rade,disc_year,disc_facility,tran_flag from pscomppars where tic_id='TIC ${tic}' order by pl_orbper`)).map((x) => ({ kind: 'planet', name: x.pl_name, status: 'confirmed planet', period: num(x.pl_orbper), radius: num(x.pl_rade), year: x.disc_year, facility: x.disc_facility, transits: x.tran_flag === 1 }))],
  tces: ['the mission’s own search', async ({ tic }) => {
    // One entry per signal number, from the search that covered the most sectors.
    const best = new Map();
    for (const id of (await get(`${DV}/${tic}/tces/`, { timeout: 15000 })).TCE || []) { const [span, k] = id.split(':'), [a, b] = span.split('-').map((x) => +x.slice(1)), old = best.get(k); if (/^TCE_\d+$/.test(k) && /^s\d{4}-s\d{4}$/.test(span) && (!old || b - a > old.len || (b - a === old.len && b > old.b))) best.set(k, { span, k, len: b - a, b }); }
    return Promise.all([...best.values()].slice(0, 8).map(async ({ span, k }) => { const x = (await get(`${DV}/${tic}/info/?tce=${k}&sector=${span}`, { timeout: 15000 }))['DV Data Header'] || {}; return { kind: 'tce', name: `Mission signal ${k.replace('TCE_', '')}`, status: 'flagged by the mission’s search; not every such signal is a planet', period: num(x.TPERIOD), ppm: num(x.TDEPTH), hours: num(x.TDUR), snr: num(x.TSNR) }; }));
  }],
  community: ['ExoFOP, the follow-up observers’ notes', async ({ tic }) => {
    // Observers write down here why a signal was thrown out, and list candidates of their own.
    const d = await get(`https://exofop.ipac.caltech.edu/tess/target.php?id=${tic}&json`, { timeout: 18000 }), per = new Map((d.planet_parameters || []).filter((x) => x.name && num(x.per)).map((x) => [x.name, num(x.per)])), short = (v) => (v ? String(v).slice(0, 240) : null);
    return [
      ...(d.tois || []).filter((x) => x.notes).map((x) => ({ kind: 'note', name: x.toi, status: `follow-up note: ${short(x.notes)}`, period: per.get(x.ctoi) ?? null })),
      ...(d.ctois || []).map((x) => ({ kind: 'ctoi', name: x.ctoi, status: 'candidate reported by an observer', note: short(x.cnotes), period: per.get(x.ctoi) ?? null })),
    ];
  }],
  vsx: ['the AAVSO variable star index', async ({ ra, dec }) => (((await get(`https://vsx.aavso.org/index.php?view=api.list&ra=${ra}&dec=${dec}&radius=0.0175&format=json`, { timeout: 12000 })).VSXObjects?.VSXObject) || []).map((x) => ({ kind: 'variable', name: x.Name, status: `variable star, type ${x.VariabilityType || 'unknown'}`, type: x.VariabilityType || '', category: x.Category, period: num(x.Period), sep: +(separation(ra, dec, num(x.RA2000), num(x.Declination2000)) * 3600).toFixed(1) }))],
  binaries: ['the TESS Eclipsing Binary Catalogue', async ({ tic }) => (await binary(tic)).map((x) => ({ ...x, status: 'eclipsing binary star' }))],
};
const signals = (tic, ra, dec) => cached(`tesssig:${tic}:${ra.toFixed(3)}:${dec.toFixed(3)}`, 3600e3, async () => {
  const keys = Object.keys(SOURCES), got = await Promise.allSettled(keys.map((k) => SOURCES[k][1]({ tic, ra, dec })));
  const out = { items: got.flatMap((g) => g.value || []), checked: keys.filter((k, i) => got[i].status === 'fulfilled').map((k) => SOURCES[k][0]), failed: keys.filter((k, i) => got[i].status === 'rejected').map((k) => SOURCES[k][0]) };
  if (out.failed.length) throw Object.assign(new Error('partly checked'), { partial: out });   // do not remember an incomplete answer
  return out;
}).catch((e) => { if (e.partial) return e.partial; throw e; });

/** Candidates nobody has confirmed or ruled out yet: real targets with a dip that is known to be there. */
const waiting = () => cached('tesspc', 864e5, async () => {
  const r = (v, k) => (num(v) === null ? null : Number(Number(v).toPrecision(k)));
  const d = await exo("select toi,tid,ra,dec,tfopwg_disp,pl_orbper,pl_trandep,pl_rade,st_tmag,toi_created from toi where tfopwg_disp in ('PC','APC')");   // the archive refuses queries with a "<" in them
  return { columns: ['toi', 'tic', 'ra', 'dec', 'status', 'period', 'ppm', 'radius', 'tmag', 'since'], rows: d.filter((x) => x.pl_orbper > 0 && x.pl_orbper < 40 && x.pl_trandep > 0).map((x) => [x.toi, Number(x.tid), r(x.ra, 8), r(x.dec, 7), x.tfopwg_disp, r(x.pl_orbper, 6), r(x.pl_trandep, 3), r(x.pl_rade, 3), r(x.st_tmag, 4), String(x.toi_created || '').slice(0, 10)]) };
});

const at = (p) => [inRange(p.get('ra'), 0, 360, 'ra'), inRange(p.get('dec'), -90, 90, 'dec')];
/** JSON endpoints: name -> async (searchParams) => [body, maxAgeSeconds, status?]. */
export const routes = {
  async tessstar(p) { const s = await star(...at(p), p.get('tic') ? ticId(p.get('tic')) : null); return s ? [s, 86400] : [{ error: 'The TESS Input Catalog has no star at this position' }, 0, 404]; },
  async tesscurves(p) { return [{ projects: PROJECTS, items: await lightCurves(ticId(p.get('tic'))) }, 21600]; },
  async tesspatch(p) { return [await patch(...at(p), inRange(p.get('r') ?? 0.2, 0.05, 0.5, 'r')), 21600]; },
  async tesssignals(p) { const d = await signals(ticId(p.get('tic')), ...at(p)); return [d, d.failed.length ? 0 : 3600]; },
  async tesscandidates() { return [await waiting(), 86400]; },
};

/** Binary endpoints: name -> async (searchParams, request) => Response. */
export const raw = {
  /** One light-curve file, passed on unchanged: the archive does not let web pages of other sites read it directly. */
  async tessfile(p) {
    const uri = p.get('uri') || '';
    if (!goodFile(uri)) throw new BadRequest('unknown light curve');
    const body = await get(`https://mast.stsci.edu/api/v0.1/Download/file?uri=${encodeURIComponent(uri)}`, { timeout: 40000, as: 'bytes' });
    return new Response(body, { headers: { 'content-type': 'application/fits', 'cache-control': 'public, max-age=2592000, immutable' } });
  },
};
/** Health checks for the Sources page: id -> async () => anything; throw if the service is down. */
export const checks = {
  tesslc: () => get(tap(CAOM, "select top 1 dataurl from dbo.allpointing where target_name='150428135' and provenance_name='SPOC'"), { timeout: 9000 }),
  exofop: () => get('https://exofop.ipac.caltech.edu/tess/target.php?id=150428135&json', { timeout: 9000 }),
};
