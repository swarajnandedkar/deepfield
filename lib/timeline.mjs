// The same patch of sky at different times: finds dated images and relays them for the browser to align.
import { gunzipSync } from 'node:zlib';
import { get, tap, cached, num, mjdToIso, UpstreamError } from './util.mjs';
import { csv, unescapeHtml } from './parse.mjs';
import { crop, remoteCrop, writeFits, fillCores } from './fitscut.mjs';
import { parseFits, resample } from '../public/js/wcs.js';

const year = (iso) => { const t = Date.parse(`${iso.slice(0, 10)}T00:00:00Z`), y = new Date(t).getUTCFullYear(); return +(y + (t - Date.UTC(y, 0, 1)) / (Date.UTC(y + 1, 0, 1) - Date.UTC(y, 0, 1))).toFixed(3); };
const single = (date, x) => ({ ...x, date: date.slice(0, 10), from: year(date), to: year(date) });

// Families hold images taken in similar light, so that a difference between two of them means something.
export const FAMILIES = {
  red: ['Red light', 'optical'], blue: ['Blue-green light', 'optical'], nir: ['Near infrared (0.8 µm)', 'infrared'], mir: ['Infrared (3 µm)', 'infrared'],
  mir46: ['Infrared (4.6 µm)', 'infrared'], plate: ['Harvard plates, blue', 'optical'],
  r3000: ['Radio, 3 GHz', 'radio'], r1400: ['Radio, 1.4 GHz', 'radio'], r850: ['Radio, 850 MHz', 'radio'], r150: ['Radio, 150 MHz', 'radio'], other: ['Single-era surveys', 'infrared'],
};

// Photographic plates, scanned by STScI. Each has one exposure date, read from its header.
const PLATES = { poss1_red: ['red', 'Palomar Sky Survey I', 'Red plate'], poss1_blue: ['blue', 'Palomar Sky Survey I', 'Blue plate'], poss2ukstu_red: ['red', 'Second-epoch plates', 'Red plate'], poss2ukstu_blue: ['blue', 'Second-epoch plates', 'Blue plate'], poss2ukstu_ir: ['nir', 'Second-epoch plates', 'Infrared plate'], quickv: ['red', 'Guide Star survey', 'Yellow plate'] };
const plateUrl = (v, ra, dec, w) => `https://archive.stsci.edu/cgi-bin/dss_search?${new URLSearchParams({ v, r: ra, d: dec, e: 'J2000', h: w, w, f: 'fits', c: 'none', fov: 'NONE', v3: '' })}`;

// Merged surveys: every pixel was observed somewhere inside the years given. [map, family, telescope, filter, from, to, dec range, resolution in arcsec]
const MERGED = {
  sdss_r: ['CDS/P/SDSS9/r', 'red', 'Sloan Digital Sky Survey', 'r', 1998, 2009, [-12, 85], 1.3], sdss_g: ['CDS/P/SDSS9/g', 'blue', 'Sloan Digital Sky Survey', 'g', 1998, 2009, [-12, 85], 1.4], sdss_i: ['CDS/P/SDSS9/i', 'nir', 'Sloan Digital Sky Survey', 'i', 1998, 2009, [-12, 85], 1.2],
  ps1_r: ['CDS/P/PanSTARRS/DR1/r', 'red', 'Pan-STARRS stack', 'r', 2009, 2014, [-30, 90], 1.2], ps1_g: ['CDS/P/PanSTARRS/DR1/g', 'blue', 'Pan-STARRS stack', 'g', 2009, 2014, [-30, 90], 1.3], ps1_i: ['CDS/P/PanSTARRS/DR1/i', 'nir', 'Pan-STARRS stack', 'i', 2009, 2014, [-30, 90], 1.1],
  des_r: ['CDS/P/DES-DR2/r', 'red', 'Dark Energy Survey', 'r', 2013, 2019, [-68, 6], 0.95], des_g: ['CDS/P/DES-DR2/g', 'blue', 'Dark Energy Survey', 'g', 2013, 2019, [-68, 6], 1.1], des_i: ['CDS/P/DES-DR2/i', 'nir', 'Dark Energy Survey', 'i', 2013, 2019, [-68, 6], 0.9],
  // The same blue maps again, beside the Harvard plates, so that 1890 can be compared with today.
  dss_b: ['CDS/P/DSS2/blue', 'plate', 'Digitized Sky Survey', 'Blue plates', 1975, 1999, [-90, 90], 2.5], ps1_gg: ['CDS/P/PanSTARRS/DR1/g', 'plate', 'Pan-STARRS stack', 'g', 2009, 2014, [-30, 90], 1.3],
  mass_j: ['CDS/P/2MASS/J', 'nir', '2MASS', 'J', 1997, 2001, [-90, 90], 2.8], galex: ['CDS/P/GALEXGR6_7/NUV', 'other', 'GALEX', 'Near ultraviolet', 2003, 2013, [-90, 90], 5],
  wise: ['CDS/P/allWISE/W1', 'mir', 'WISE', '3.4 µm', 2010, 2011, [-90, 90], 6], spherex: ['CDS/P/SPHEREx/QR2/D4', 'mir', 'SPHEREx', '2.4 to 3.8 µm', 2025, 2026, [-90, 90], 7],
  nvss: ['CDS/P/NVSS', 'r1400', 'VLA (NVSS)', '1.4 GHz', 1993, 1997, [-40, 90], 45], racsmid: ['CSIRO/P/RACS/mid/I', 'r1400', 'ASKAP (RACS mid)', '1.37 GHz', 2020, 2022, [-90, 49], 11],
  sumss: ['CDS/P/SUMSS', 'r850', 'Molonglo (SUMSS)', '843 MHz', 1997, 2007, [-90, -30], 45], racslow: ['CSIRO/P/RACS/low/I', 'r850', 'ASKAP (RACS low)', '888 MHz', 2019, 2020, [-90, 41], 25],
  tgss: ['astron.nl/P/tgssadr', 'r150', 'GMRT (TGSS)', '150 MHz', 2010, 2012, [-53, 90], 25], lotss: ['astron.nl/P/lotss_dr3_high', 'r150', 'LOFAR (LoTSS)', '144 MHz', 2014, 2024, [0, 90], 6],
};
const FILTER = { zg: ['blue', 'g'], zr: ['red', 'r'], zi: ['nir', 'i'], g: ['blue', 'g'], r: ['red', 'r'], i: ['nir', 'i'], R: ['red', 'R'] };
const cards = (buf) => { const t = Buffer.from(buf).toString('latin1'), o = {}; for (let i = 0; i + 80 <= t.length; i += 80) { const c = t.slice(i, i + 80); if (c[8] === '=') { const v = c.slice(10).trim(); o[c.slice(0, 8).trim()] ??= v[0] === "'" ? v.slice(1).split("'")[0].trim() : v.split('/')[0].trim(); } } return o; };

const busy = new Map();
async function bytes(url, opts = {}) {
  // At most four downloads from one archive at a time.
  const host = new URL(url).host, q = busy.get(host) || busy.set(host, { n: 0, wait: [] }).get(host);
  if (q.n >= 4) await new Promise((ok) => q.wait.push(ok));
  q.n++;
  try { return await bytesNow(url, host, opts); } finally { q.n--; q.wait.shift()?.(); }
}
async function bytesNow(url, host, { timeout = 25000, range, tries = 1, body }) {
  for (let i = 1; ; i++) {
    let r;
    try { r = await fetch(url, { signal: AbortSignal.timeout(timeout), ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}), headers: { 'user-agent': 'deepfield/1.0 (archive browser)', ...(range ? { range: `bytes=${range[0]}-${range[1]}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) } }); } catch { throw new UpstreamError(host, `gave no image within ${Math.round(timeout / 1000)} s`); }
    // A server that ignores the range would send the whole file, which can be gigabytes.
    if (range && r.status === 200) { await r.body?.cancel(); throw new UpstreamError(host, 'no longer sends parts of a file'); }
    if (r.ok) return { type: r.headers.get('content-type') || '', body: await r.arrayBuffer() };
    await r.body?.cancel();
    if (![502, 503, 504].includes(r.status) || i >= tries) throw new UpstreamError(host, `answered with HTTP ${r.status}`);
    await new Promise((ok) => { setTimeout(ok, 700 * i); });   // IRSA sheds load with brief 503s
  }
}
const part = (url, opts) => async (from, to) => Buffer.from((await bytes(url, { tries: 3, ...opts, range: [from, to] })).body);
const isFits = (b) => Buffer.from(b, 0, 6).toString('latin1') === 'SIMPLE';

// ---------- Which images exist here ----------

// The plate archive is slow on some days. Each plate's date is remembered on its own, and a plate that did not answer
// is asked for again next time rather than being taken for "no plate here".
const plates = async (ra, dec) => {
  const got = await Promise.allSettled(Object.entries(PLATES).map(([v, [family, telescope, filter]]) => cached(`plate:${v}:${ra.toFixed(4)}:${dec.toFixed(4)}`, 6 * 3600e3, async () => {
    const { body } = await bytes(plateUrl(v, ra, dec, 1), { timeout: 14000, tries: 2 });
    if (!isFits(body)) return null;
    const h = cards(body.slice(0, 14400)), d = h['DATE-OBS']?.match(/^\d{4}-\d\d-\d\d/)?.[0];
    return d ? single(d, { id: `dss:${v}`, family, plate: true, telescope: /POSSI-/.test(h.SURVEY) ? 'Palomar Sky Survey I' : /POSSII/.test(h.SURVEY) ? 'Palomar Sky Survey II' : /SERC|AAO|S-|SES|ER/.test(h.SURVEY) ? 'UK Schmidt, Australia' : telescope, filter, res: 2.5, agency: 'STScI' }) : null;
  })));
  const failed = got.filter((g) => g.status === 'rejected');
  if (failed.length === got.length) throw failed[0].reason;
  return Object.assign(got.map((g) => g.value).filter(Boolean), { partial: failed.length > 0 });
};

const merged = (dec) => Object.entries(MERGED).filter(([, m]) => dec >= m[6][0] && dec <= m[6][1]).map(([k, [, family, telescope, filter, from, to, , res]]) => ({ id: `hips:${k}`, family, telescope, filter, from, to, date: null, res, merged: true, ...(k.startsWith('ps1_') ? { asinh: true } : {}), ...(k.startsWith('dss_') ? { plate: true } : {}) }));

const ztfPath = (r) => { const f = r.filefracday; return `${f.slice(0, 4)}/${f.slice(4, 8)}/${f.slice(8)}/ztf_${f}_${String(r.field).padStart(6, '0')}_${r.filtercode}_c${String(r.ccdid).padStart(2, '0')}_o_q${r.qid}_sciimg.fits`; };
const ztfAll = (ra, dec) => cached(`ztf:${ra.toFixed(3)}:${dec.toFixed(3)}`, 6 * 3600e3, async () => {
  const u = `https://irsa.ipac.caltech.edu/ibe/search/ztf/products/sci?POS=${ra},${dec}&ct=csv&COLUMNS=field,ccdid,qid,filtercode,filefracday,obsdate,seeing,maglimit,infobits`;
  return csv(await get(u, { as: 'text', timeout: 20000 })).filter((r) => r.obsdate && r.infobits === '0' && num(r.seeing) > 0).map((r) => single(r.obsdate, { id: `ztf:${ztfPath(r)}`, family: FILTER[r.filtercode]?.[0], telescope: 'Zwicky Transient Facility', filter: FILTER[r.filtercode]?.[1], res: num(r.seeing), depth: num(r.maglimit), agency: 'Caltech/IPAC' }));
});
const ptfAll = async (ra, dec) => csv(await get(`https://irsa.ipac.caltech.edu/ibe/search/ptf/images/level1?POS=${ra},${dec}&ct=csv`, { as: 'text', timeout: 20000 })).filter((r) => r.obsdate && r.infobits === '0' && FILTER[r.filter]).map((r) => single(r.obsdate, { id: `ptf:${r.pfilename}`, family: FILTER[r.filter][0], telescope: 'Palomar Transient Factory', filter: FILTER[r.filter][1], res: num(r.seeing), agency: 'Caltech/IPAC' }));
const ps1All = async (ra, dec) => (dec < -30 ? [] : (await get(`https://ps1images.stsci.edu/cgi-bin/ps1filenames.py?ra=${ra}&dec=${dec}&type=warp&filters=gri`, { as: 'text', timeout: 20000 })).trim().split('\n').slice(1).map((l) => l.split(/\s+/)).filter((c) => c[9] === '0' || c[9] === undefined).map((c) => single(mjdToIso(c[5]), { id: `ps1:${c[7]}`, family: FILTER[c[4]][0], telescope: 'Pan-STARRS', filter: c[4], res: 1.2, agency: 'STScI' })));
const skymapperAll = async (ra, dec) => {
  if (dec > 10) return [];
  const u = `https://api.skymapper.nci.org.au/public/siap/dr4/query?POS=${ra},${dec}&SIZE=0.05&BAND=g,r,i&FORMAT=image/fits&INTERSECT=covers&RESPONSEFORMAT=CSV`;
  return csv(await get(u, { as: 'text', timeout: 20000 })).filter((r) => r.image_type === undefined || r.image_type !== 'short').map((r) => single(mjdToIso(r.mjd_obs), { id: `skym:${r.unique_image_id}`, family: FILTER[r.band]?.[0], telescope: 'SkyMapper', filter: r.band, res: 2.6, depth: num(r.exptime), agency: 'ANU' }));
};
/** Hubble images from the Hubble Legacy Archive, whose listing carries each image's exact geometry. */
export function parseHla(xml, ra, dec) {
  const names = [...xml.matchAll(/<FIELD\b[^>]*\bname="([^"]*)"/gi)].map((m) => m[1]), at = Object.fromEntries(names.map((n, i) => [n, i]));
  return [...xml.matchAll(/<TR>([\s\S]*?)<\/TR>/g)].map(([, r]) => [...r.matchAll(/<TD>([\s\S]*?)<\/TD>/g)].map((m) => unescapeHtml(m[1].replace(/^<!\[CDATA\[|\]\]>$/g, '')).trim())).map((c) => {
    const v = (n) => c[at[n]], start = v('StartTime'), filter = v('Spectral_Elt'), nums = (n) => String(v(n) || '').split(/\s+/).map(Number);
    if (!/^(199|20)/.test(start || '') || /detection|total|;|\//i.test(filter || 'detection') || !/^hst_[\w-]+$/.test(v('Dataset') || '')) return null;
    const cd = nums('cd_matrix'), crpix = nums('crpix'), crval = nums('crval'), naxis = nums('naxis'), wcs = { cd, crpix, crval, naxis };
    if (cd.length !== 4 || [...cd, ...crpix, ...crval].some((x) => !Number.isFinite(x))) return null;
    // Keep only images whose frame actually contains the position, with a margin.
    const k = Math.PI / 180, dx = (((ra - crval[0] + 540) % 360) - 180) * Math.cos(dec * k), dy = dec - crval[1], det = cd[0] * cd[3] - cd[1] * cd[2], x = crpix[0] + (cd[3] * dx - cd[1] * dy) / det, y = crpix[1] + (-cd[2] * dx + cd[0] * dy) / det, m = 60;
    if (!(x > m && y > m && x < naxis[0] - m && y < naxis[1] - m)) return null;
    return single(start, { id: `hla:${v('Dataset')}`, family: `hst-${filter.toLowerCase()}`, telescope: 'Hubble', filter: `${v('Detector')} ${filter}`, res: 0.1, depth: num(v('ExpTime')), agency: 'NASA, ESA', wcs });
  }).filter(Boolean);
}
const hubbleAll = async (ra, dec) => parseHla(await get(`https://hla.stsci.edu/cgi-bin/hlaSIAP.cgi?pos=${ra},${dec}&size=0.005&imagetype=best&inst=ACS,WFC3,WFPC2&format=image/fits`, { as: 'text', timeout: 24000 }), ra, dec);

// Hubble, every public visit up to last year: one north-up mosaic per visit and filter. The Canadian archive keeps the list.
const CADC = 'https://ws.cadc-ccda.hia-iha.nrc-cnrc.gc.ca';
const caom = (cols, where, ra, dec) => get(tap(`${CADC}/argus/sync`, `select ${cols} from caom2.Observation o join caom2.Plane p on o.obsID=p.obsID join caom2.Artifact a on a.planeID=p.planeID where ${where} and CONTAINS(POINT('ICRS',${ra},${dec}),p.position_bounds)=1`, { FORMAT: 'csv' }), { as: 'text', timeout: 35000 }).then(csv);
export function parseHst(rows) {
  return rows.map((r) => {
    const file = String(r.uri || '').replace(/^mast:HST\/product\//, ''), filter = r.energy_bandpassName, date = mjdToIso(r.time_bounds_lower);
    if (!ID.hst.test(file) || !date || /detection|;|\//i.test(filter || 'detection')) return null;
    return single(date, { id: `hst:${file}`, family: `hst-${filter.toLowerCase()}`, telescope: 'Hubble', filter: `${r.instrument_name} ${filter}`, res: /ir/i.test(r.instrument_name) ? 0.18 : 0.1, depth: num(r.time_exposure), agency: 'NASA, ESA' });
  }).filter(Boolean);
}
const hstAll = async (ra, dec) => parseHst(await caom('o.instrument_name,p.energy_bandpassName,p.time_bounds_lower,p.time_exposure,a.uri', "o.collection='HST' and p.dataProductType='image' and p.calibrationLevel=3 and a.productType='science'", ra, dec));
// The VLA Sky Survey looks at the northern three quarters of the sky again every 32 months: the only radio survey with separate dates.
export function parseVlass(rows) {
  return rows.map((r) => { const date = mjdToIso(r.time_bounds_lower), m = ID.vla.test(r.uri || '') && r.uri.match(/VLASS(\d)/); return m && date ? single(date, { id: `vla:${r.uri}`, family: 'r3000', telescope: 'VLA Sky Survey', filter: `3 GHz, pass ${m[1]}`, res: 2.5, agency: 'NRAO, CADC' }) : null; }).filter(Boolean);
}
const vlassAll = async (ra, dec) => (dec < -40 ? [] : parseVlass(await caom('p.time_bounds_lower,a.uri', "o.collection='VLASS' and p.dataProductType='image' and p.calibrationLevel>=2 and a.productType='science'", ra, dec)));

// WISE and its second life as NEOWISE: the whole sky in infrared twice a year, 2010 to 2024. One exposure lasts eight seconds and is peppered
// with cosmic-ray hits, but each visit passes a place about a dozen times within a day or two. A visit is served as the middle value of its exposures.
const WISE = { a: ['allsky/4band_p1bm_frm', 'WISE'], p: ['postcryo/2band_p1bm_frm', 'WISE'], n: ['neowiser/p1bm_frm', 'NEOWISE'] };
export function wiseVisits(rows, set, ra, dec) {
  const out = [], far = (r) => Math.hypot((((num(r.crval1) - ra + 540) % 360) - 180) * Math.cos((dec * Math.PI) / 180), num(r.crval2) - dec);
  for (const band of ['1', '2']) {
    const visits = []; for (const r of rows.filter((x) => x.band === band && num(x.qual_frame) > 0 && /^\d{5}[a-z]$/.test(x.scan_id) && num(x.mjd_obs)).sort((a, b) => a.mjd_obs - b.mjd_obs)) { const v = visits.at(-1); if (v && r.mjd_obs - v.at(-1).mjd_obs < 10) v.push(r); else visits.push([r]); }
    for (const v of visits) {
      if (v.length < 4) continue;
      const best = [...v].sort((a, b) => far(a) - far(b)).slice(0, 9), ids = best.map((r) => `${set}${r.scan_id}${String(r.frame_num).padStart(3, '0')}`).join('.');
      out.push(single(mjdToIso(v[v.length >> 1].mjd_obs), { id: `wise:w${band}.${ids}`, family: band === '1' ? 'mir' : 'mir46', telescope: WISE[set][1], filter: band === '1' ? '3.4 µm' : '4.6 µm', res: 6.5, depth: best.length * 7.7, agency: 'NASA, IPAC' }));
    }
  }
  return out;
}
const wiseAll = async (ra, dec) => (await Promise.all(Object.entries(WISE).map(async ([k, [set]]) => wiseVisits(csv(await get(`https://irsa.ipac.caltech.edu/ibe/search/wise/${set}?POS=${ra},${dec}&ct=csv`, { as: 'text', timeout: 35000 })), k, ra, dec)))).flat();
async function wiseImage(ref, ra, dec, wide) {
  const [band, ...frames] = ref.split('.'), N = 420;
  const got = (await Promise.allSettled(frames.map(async (f) => {
    const scan = f.slice(1, 7), name = f.slice(1), url = `https://irsa.ipac.caltech.edu/ibe/data/wise/${WISE[f[0]][0]}/${scan.slice(4)}/${scan}/${f.slice(7)}/${name}-${band}-int-1b.fits?center=${ra},${dec}&size=${(wide * 3600).toFixed(0)}arcsec&gzip=false`;
    const g = resample(parseFits((await bytes(url, { tries: 5 })).body), ra, dec, wide, N), seen = Float32Array.from(g).filter((v) => v === v).sort(); if (seen.length < 0.1 * g.length) throw new Error('hardly any of the field'); return g.map((v) => v - seen[seen.length >> 1]);
  }))).filter((x) => x.status === 'fulfilled').map((x) => x.value);
  if (got.length < 3) throw new UpstreamError('irsa.ipac.caltech.edu', 'sent too few exposures of this visit');
  const out = new Float32Array(N * N), here = [];
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { here.length = 0; for (const g of got) { const v = g[y * N + x]; if (v === v) here.push(v); } here.sort((a, b) => a - b); const k = here.length; out[(N - 1 - y) * N + x] = k < 3 ? NaN : k % 2 ? here[k >> 1] : (here[k / 2 - 1] + here[k / 2]) / 2; }   // FITS counts rows from the south
  const step = ((2 * Math.tan((wide * Math.PI) / 360)) / N) * (180 / Math.PI);
  return writeFits({ w: N, h: N, pixels: fillCores(out, N, N), extra: { CTYPE1: 'RA---TAN', CTYPE2: 'DEC--TAN', CRVAL1: ra, CRVAL2: dec, CRPIX1: (N + 1) / 2, CRPIX2: (N + 1) / 2, CD1_1: -step, CD1_2: 0, CD2_1: 0, CD2_2: step, NCOMBINE: got.length } });
}

// Single exposures of the cameras behind the Legacy Surveys: DECam in the south, Bok and Mayall in the north.
const CAMERA = { decam: ['Blanco DECam', 'ls-dr10', -90, 35], '90prime': ['Bok 90Prime', 'ls-dr9-north', 32, 90], mosaic: ['Mayall Mosaic-3', 'ls-dr9-north', 32, 90] }, COLOUR = { g: 'blue', r: 'red', i: 'nir', z: 'nir', y: 'nir' };
export const parseLegacy = (html, layer) => [...html.matchAll(/>(decam|90prime|mosaic) ([a-zA-Z]) (\d+) ([A-Za-z0-9]+)<\/a>, ([\d.]+) sec[\s\S]*?observed (\d{4}-\d\d-\d\d) @/g)].filter((m) => COLOUR[m[2].toLowerCase()]).map(([, cam, band, exposure, ccd, seconds, date]) => single(date, { id: `ls:${layer}/${cam}-${exposure}-${ccd}`, family: COLOUR[band.toLowerCase()], telescope: CAMERA[cam][0], filter: band, res: 1.1, depth: num(seconds), agency: 'NOIRLab' }));
const legacyAll = async (ra, dec) => (await Promise.all([...new Set(Object.values(CAMERA).filter((c) => dec >= c[2] && dec <= c[3]).map((c) => c[1]))].map(async (layer) => parseLegacy(await get(`https://www.legacysurvey.org/viewer/exposures/?ra=${ra}&dec=${dec}&layer=${layer}&size=10`, { as: 'text', timeout: 35000 }), layer)))).flat();

// Harvard's glass plates, 1885 to 1992: a century of dates before any digital camera.
const DASCH = 'https://api.starglass.cfa.harvard.edu/public/dasch/dr7';
export function parsePlates(lines) {
  const head = lines[0].split(',');
  // Only plates that were scanned, matched to the sky and calibrated, and not right at the plate's edge.
  return lines.slice(1).map((l) => { const c = l.split(','); return Object.fromEntries(head.map((k, i) => [k, c[i]])); }).filter((r) => r.wcssource === 'imwcs' && +r.solnum >= 0 && +r.mosnum >= 0 && num(r.limMagApass) && +r.edgedist > 1 && /^\d{4}-/.test(r.expdate))
    .map((r) => single(r.expdate, { id: `dasch:${r.series}${String(r.platenum).padStart(5, '0')}:${r.solnum}`, family: 'plate', plate: true, telescope: 'Harvard plate', filter: `Blue plate, ${r.series.toUpperCase()} series`, res: 5, depth: num(r.limMagApass), agency: 'Harvard College Observatory' }));
}
const daschAll = async (ra, dec) => parsePlates(JSON.parse(Buffer.from((await bytes(`${DASCH}/queryexps`, { body: { ra_deg: ra, dec_deg: dec }, timeout: 38000 })).body).toString('utf8')));

/**
 * The newer list reaches last year and gives true pixels, but only for fields up to 2.5 arcminutes; the older Legacy Archive
 * can also show wider ones, as pictures. Either will do when the other is down.
 */
async function hubbleBoth(ra, dec) {
  const [a, b] = await Promise.allSettled([hstAll(ra, dec), hubbleAll(ra, dec)]);
  if (a.status === 'rejected' && b.status === 'rejected') throw a.reason;
  return [...(a.value || []), ...(b.value || [])];
}

/** One image per calendar year and family: the sharpest, or for Hubble and the glass plates the deepest. */
export function thin(list) {
  const best = new Map();
  for (const x of list) { if (!x.family) continue; const k = `${x.telescope}|${x.family}|${Math.floor(x.from)}`, y = best.get(k), better = !y || (x.telescope === 'Hubble' || x.family === 'plate' ? x.depth > y.depth : (x.res - y.res || (y.depth || 0) - (x.depth || 0)) < 0); best.set(k, { ...(better ? x : y), of: (y?.of || 0) + 1 }); }
  return [...best.values()];
}
const SOURCES = { plates: [plates, 'Photographic plates'], ps1: [ps1All, 'Pan-STARRS'], ptf: [ptfAll, 'Palomar Transient Factory'], ztf: [ztfAll, 'Zwicky Transient Facility'], skymapper: [skymapperAll, 'SkyMapper'], hubble: [hubbleBoth, 'Hubble'],
  legacy: [legacyAll, 'DECam, Bok and Mayall'], wise: [wiseAll, 'WISE and NEOWISE'], vlass: [vlassAll, 'the VLA Sky Survey'], harvard: [daschAll, 'Harvard plates'] };

export const epochs = (source, ra, dec, fov) => {
  if (source === 'merged') return { items: merged(dec) };
  const s = Object.hasOwn(SOURCES, source) && SOURCES[source];
  if (!s) return null;
  if (source === 'hubble' && fov > 0.1) return { items: [], name: s[1], small: true };
  if (source === 'plates') return plates(ra, dec).then((x) => ({ items: thin(x), name: s[1], partial: x.partial }));
  const narrow = source === 'hubble' && fov * 60 <= 2.5;   // the two Hubble lists overlap, so show the one that suits the width
  return cached(`epochs:${source}:${ra.toFixed(4)}:${dec.toFixed(4)}:${narrow}`, 6 * 3600e3, async () => { const all = await s[0](ra, dec), pick = source === 'hubble' ? all.filter((x) => x.id.startsWith('hst:') === narrow) : all; return { items: thin(pick.length ? pick : all), name: s[1] }; });
};
/** Every image one survey took in one year, for following something that changes fast. */
export async function nights(source, ra, dec, y) {
  if (!Object.hasOwn(SOURCES, source) || source === 'plates') return null;
  const seen = new Set();
  return { items: (await SOURCES[source][0](ra, dec)).filter((x) => Math.floor(x.from) === y && x.family).sort((a, b) => a.from - b.from || (a.res - b.res)).filter((x) => { const k = `${x.date}|${x.family}`; return !seen.has(k) && seen.add(k); }).slice(0, 200) };
}

// ---------- Fetching one of them ----------

const ID = {
  dss: /^(poss1_red|poss1_blue|poss2ukstu_red|poss2ukstu_blue|poss2ukstu_ir|quickv)$/, hips: /^[a-z0-9_]{3,12}$/, ztf: /^\d{4}\/\d{4}\/\d{6}\/ztf_\d{14}_\d{6}_z[gri]_c\d\d_o_q[1-4]_sciimg\.fits$/,
  ptf: /^proc\/\d{4}\/\d\d\/\d\d\/f\d+\/c\d+\/p\d+\/v\d+\/PTF_\w+\.fits$/, ps1: /^\/rings\.v3\.skycell\/\d{4}\/\d{3}\/rings\.v3\.skycell\.\d{4}\.\d{3}\.wrp\.[grizy]\.\d{5}_\d{5}\.fits$/, skym: /^\d{14}-\d{1,2}$/, hla: /^hst_[\w-]{5,80}$/,
  hst: /^hst_\d{4,5}_[0-9a-z]{2}_(acs|wfc3|wfpc2)_[a-z0-9]+_[a-z0-9-]+_[a-z0-9]{6}_dr[cz]\.fits$/, vla: /^nrao:VLASS\/VLASS\d\.\d\.ql\.T\d\dt\d\d\.J\d{6}[+-]\d{6}\.10\.2048\.v\d\.I\.iter1\.image\.pbcor\.tt0\.subim\.fits$/,
  wise: /^w[12](\.[apn]\d{5}[a-z]\d{3}){3,9}$/, ls: /^ls-dr(10|9-north)\/(decam|90prime|mosaic)-\d{4,9}-[A-Za-z0-9]{2,5}$/, dasch: /^[a-z]{1,3}\d{5}:\d{1,2}$/,
};
const PRODUCT = 'https://mast.stsci.edu/api/v0.1/Download/file?uri=';
const FITSCUT = { ps1: 'https://ps1images.stsci.edu/cgi-bin/fitscut.cgi', hla: 'https://hla.stsci.edu/cgi-bin/fitscut.cgi' };

/** fov in degrees. Returns { body, type, wcs? }: FITS carries its own geometry, pictures need it alongside. */
export async function image(id, ra, dec, fov, scale = 0) {
  const cut = id.indexOf(':'), kind = id.slice(0, cut), ref = id.slice(cut + 1);
  if (!Object.hasOwn(ID, kind) || !ID[kind].test(ref)) return null;
  const arcmin = fov * 60, wide = fov * 1.15;   // a margin, so that aligning never runs off the edge
  if (kind === 'dss') return bytes(plateUrl(ref, ra, dec, Math.min(60, arcmin * 1.15).toFixed(2)));
  if (kind === 'hips') {
    if (!Object.hasOwn(MERGED, ref)) return null;
    return bytes(`https://alasky.cds.unistra.fr/hips-image-services/hips2fits?${new URLSearchParams({ hips: MERGED[ref][0], width: 480, height: 480, fov: wide, projection: 'TAN', coordsys: 'icrs', ra, dec, format: 'fits' })}`);
  }
  if (kind === 'ztf' || kind === 'ptf') return bytes(`https://irsa.ipac.caltech.edu/ibe/data/${kind === 'ztf' ? 'ztf/products/sci' : 'ptf/images/level1'}/${ref}?center=${ra},${dec}&size=${(wide * 3600).toFixed(0)}arcsec&gzip=false`, { tries: 4 });
  if (kind === 'skym') return bytes(`https://api.skymapper.nci.org.au/public/siap/dr4/get_image?image=${ref}&format=fits&pos=${ra},${dec}&size=${Math.min(0.17, wide).toFixed(4)},${Math.min(0.17, wide).toFixed(4)}`, { timeout: 28000 });
  const cutout = (body) => ({ type: 'image/fits', body });
  if (kind === 'hst') return cutout(await remoteCrop(part(`${PRODUCT}mast:HST/product/${ref}`), ra, dec, wide, { maxBytes: 100e6 }));
  if (kind === 'wise') return cutout(await wiseImage(ref, ra, dec, wide));
  if (kind === 'vla') return cutout(crop(Buffer.from((await bytes(`${CADC}/caom2ops/sync?${new URLSearchParams({ ID: ref, CIRCLE: `${ra} ${dec} ${Math.min(0.25, wide * 0.71).toFixed(5)}` })}`, { timeout: 38000 })).body), ra, dec, wide));
  if (kind === 'ls') return cutout(crop(Buffer.from((await bytes(`https://www.legacysurvey.org/viewer/image-data/${ref}`, { timeout: 45000 })).body), ra, dec, wide, { cosmic: true }));
  if (kind === 'dasch') {   // always a field of 20 arcminutes, sent as compressed text
    const [plate, solution] = ref.split(':'), text = JSON.parse(Buffer.from((await bytes(`${DASCH}/cutout`, { body: { plate_id: plate, solution_number: +solution, center_ra_deg: ra, center_dec_deg: dec }, timeout: 40000 })).body).toString('utf8'));
    if (typeof text !== 'string') throw new UpstreamError('api.starglass.cfa.harvard.edu', 'sent no image');
    return cutout(gunzipSync(Buffer.from(text, 'base64')));
  }
  // Read only the rows needed from the full file. Fields too wide for that fall back to the cutout server's picture.
  try { return cutout(await remoteCrop(part(kind === 'ps1' ? `https://ps1images.stsci.edu${ref}` : `${PRODUCT}mast:HLA/url/cgi-bin/getdata.cgi?dataset=${ref}_drz.fits`), ra, dec, wide, { first: kind === 'ps1' ? 57600 : 115200, maxBytes: 64e6 })); } catch { /* the picture is better than nothing */ }
  // STScI's cutout server: a picture, plus geometry from the original's header.
  let px, wcs = null;
  if (kind === 'ps1') px = Math.min(6000, Math.round((wide * 3600) / 0.25));
  else px = null;
  const at = (format, size) => `${FITSCUT[kind]}?${new URLSearchParams({ red: ref, ...(kind === 'ps1' ? { ra, dec } : { RA: ra, DEC: dec }), size, ...(size > 700 ? { output_size: 600 } : {}), format })}`;
  if (kind === 'hla') px = Math.max(80, Math.min(6000, Math.round((wide * 3600) / (scale >= 0.01 && scale <= 1 ? scale : /wfpc2/.test(ref) ? 0.1 : 0.05))));
  if (kind === 'ps1') {
    const h = cards((await bytes(`https://ps1images.stsci.edu${ref}`, { range: [0, 34559] })).body), n = (k) => Number(h[k]);
    wcs = { crval: [n('CRVAL1'), n('CRVAL2')], crpix: [n('CRPIX1'), n('CRPIX2')], cd: [n('PC001001') * n('CDELT1'), n('PC001002') * n('CDELT1'), n('PC002001') * n('CDELT2'), n('PC002002') * n('CDELT2')], naxis: [n('ZNAXIS1'), n('ZNAXIS2')] };
  }
  const pic = await bytes(at('jpg', px));
  if (!/jpe?g/.test(pic.type)) throw new UpstreamError(new URL(FITSCUT[kind]).host, 'sent no image');
  return { ...pic, wcs, size: px };
}

/** Health checks for the Sources page. */
export const checks = {
  harvard: () => bytes(`${DASCH}/cutout`, { body: { plate_id: 'b55600', solution_number: 0, center_ra_deg: 83.6331, center_dec_deg: 22.0145 }, timeout: 20000 }),
  legacy: () => get('https://www.legacysurvey.org/viewer/exposures/?ra=52&dec=-28&layer=ls-dr10&size=1', { as: 'text', timeout: 15000 }),
  irsa: () => get('https://irsa.ipac.caltech.edu/ibe/search/wise/allsky/4band_p1bm_frm?POS=150,2&ct=csv', { as: 'text', timeout: 15000 }),
  plates: () => bytes(plateUrl('quickv', 83.6, 22, 1), { timeout: 15000 }),
};
