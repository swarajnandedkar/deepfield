// One adapter per archive. Each turns an agency's own service into the same record shape:
// { id, archive, mission, instrument, band, target, ra, dec, start, exposure, filter, preview, product, page, region, count, note }
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { get, tap, box, cached, race, mjdToIso, num, clean, https, separation, outline } from './util.mjs';
import { votable, tapRows, csv } from './parse.mjs';

const ESASKY = 'https://sky.esa.int/esasky-tap/tap/sync';
const HEASARC = 'https://heasarc.gsfc.nasa.gov/xamin/vo/tap/sync';
const MAST = 'https://mast.stsci.edu/vo-tap/api/v0.1/caom/sync';
const ESO = 'https://archive.eso.org/tap_obs/sync';
const CADC = 'https://ws.cadc-ccda.hia-iha.nrc-cnrc.gc.ca/argus/sync';
const LIMIT = 150;

const iso = (v) => { const s = clean(v); return s && /^\d{4}-\d\d-\d\d/.test(s) ? s.replace(' ', 'T').slice(0, 19) : null; };
const region = outline;

// ---------- ESASky: ESA's gateway to its own missions and the joint ones with NASA, CSA and JAXA ----------

const esasky = (tables) => ({
  async observe({ ra, dec, r }) {
    const parts = await Promise.allSettled(tables.map(async (t) => {
      const where = `1=intersects(fov, circle('ICRS',${ra.toFixed(6)},${dec.toFixed(6)},${r}))`;
      const q = `select top ${t.top || LIMIT} ${t.cols} from observations.${t.table} where ${where}`;
      return tapRows(await get(tap(ESASKY, q), { timeout: 24000 })).map((x) => t.map(x));
    }));
    const ok = parts.filter((p) => p.status === 'fulfilled');
    if (!ok.length) throw parts[0].reason;
    return ok.flatMap((p) => p.value);
  },
  async latest({ offset }) {
    const t = tables.find((x) => x.time) || tables[0];
    if (!t.time) return tapRows(await get(tap(ESASKY, `select top ${offset + 60} ${t.cols} from observations.${t.table}`), { timeout: 24000 })).slice(offset).map((x) => t.map(x));
    // Archives list each detector or exposure as its own row, so read ahead and let the caller group.
    const q = `select top ${offset + (t.latestTop || 60)} ${t.cols} from observations.${t.table} where ${t.time} is not null order by ${t.time} desc`;
    return tapRows(await get(tap(ESASKY, q), { timeout: 24000 })).slice(offset).map((x) => t.map(x));
  },
});

const std = 'observation_id,target_name,ra_deg,dec_deg,instrument,start_time,duration,postcard_url,product_url,stc_s';
const stdMap = (band, extra = () => ({})) => (x) => ({
  id: String(x.observation_id), target: clean(x.target_name || x.target), instrument: clean(x.instrument || x.instrument_name),
  ra: num(x.ra_deg), dec: num(x.dec_deg), start: iso(x.start_time || x.start_utc), exposure: num(x.duration ?? x.exposure_duration),
  filter: clean(x.filter), band, preview: https(x.postcard_url), product: https(x.product_url), region: region(x.stc_s), ...extra(x),
});

const jwst = (band) => stdMap(band, (x) => ({
  page: `https://mast.stsci.edu/search/ui/#/jwst/results?program_id=${encodeURIComponent(x.proposal_id || '')}`,
  // jw{program}{observation}{visit}: one pointing appears once per detector and exposure.
  group: `${String(x.observation_id).slice(0, 13)}|${x.instrument}|${x.filter}`,
  note: x.proposal_pi ? `Programme ${x.proposal_id}, led by ${x.proposal_pi}` : null,
  release: iso(x.data_release),
}));
const jwstCols = `${std},filter,proposal_id,proposal_pi,data_release`;
const hst = (band) => stdMap(band, (x) => ({
  page: `https://hst.esac.esa.int/ehst/#/pages/search;observation=${encodeURIComponent(x.observation_id)}`,
}));
const hstCols = 'observation_id,target_name,ra_deg,dec_deg,instrument_name,filter,start_time,exposure_duration,postcard_url,product_url,stc_s';

// ---------- NASA HEASARC: high-energy missions ----------

const heasarc = ({ table, cols, map }) => {
  const run = async (q) => votable(await get(tap(HEASARC, q, { FORMAT: null }), { timeout: 24000, as: 'text' })).map(map);
  return {
    observe: ({ ra, dec, r }) => run(`select top ${LIMIT} ${cols} from ${table} where ${box('ra', 'dec', ra, dec, Math.max(r, 0.15))}`),
    latest: async ({ offset, now }) => {
      const col = table === 'swiftmastr' ? 'start_time' : '"time"';
      // The whole table is large: find its newest entry, then read a widening window behind it.
      const [{ m } = {}] = await cached(`max:${table}`, 6 * 3600e3, async () => votable(await get(tap(HEASARC, `select max(${col}) as m from ${table} where ${col} < ${(now / 86400000 + 40587).toFixed(2)}`, { FORMAT: null }), { timeout: 20000, as: 'text' })));
      const to = (m || now / 86400000 + 40587) + 0.01 - offset * 0.2;
      let rows = [];
      for (const days of [6, 60, 1000]) {
        rows = await run(`select top 400 ${cols} from ${table} where ${col} between ${(to - days).toFixed(2)} and ${to.toFixed(2)}`);
        if (rows.length >= 20) break;
      }
      return rows.sort((a, b) => String(b.start).localeCompare(String(a.start))).slice(0, 60);
    },
  };
};
const ftp = 'https://heasarc.gsfc.nasa.gov/FTP';
const ym = (s) => (s ? s.slice(0, 7).replace('-', '_') : null);

// ---------- ISRO AstroSat: published UVIT catalogues, bundled in data/ (see scripts/build-astrosat.mjs) ----------

const SETS = {
  dr1: { name: 'UVIT DR1', page: 'https://ui.adsabs.harvard.edu/abs/2024ApJS..275...34P/abstract', cite: 'Piridi et al. 2024' },
  m31: { name: 'UVIT survey of M31', page: 'https://ui.adsabs.harvard.edu/abs/2020ApJS..247...47L/abstract', cite: 'Leahy et al. 2020' },
};
let snapshot = null;
export const astrosat = () => (snapshot ||= (async () => {
  // Beside this file when run from the repo; under the working directory once Netlify has bundled the function.
  const load = (f) => readFile(new URL(`../data/${f}`, import.meta.url)).catch(() => readFile(path.join(process.cwd(), 'data', f)));
  const [meta, bin] = await Promise.all([load('astrosat.json'), load('astrosat.bin.gz')]);
  return { ...JSON.parse(meta), buf: gunzipSync(bin) };
})().catch((e) => { snapshot = null; throw e; }));

const uvit = {
  async observe({ ra, dec, r }) {
    const { buf, fields, filters } = await astrosat(), found = [];
    for (const f of fields) {
      if (separation(ra, dec, f.ra, f.dec) > f.r * 1.05 + r + 0.01) continue;
      for (let i = f.start; i < f.start + f.n; i++) {
        const o = i * 16, y = buf.readInt32LE(o + 4) / 1e5;
        if (Math.abs(y - dec) > r) continue;
        const x = buf.readInt32LE(o) / 1e5, sep = separation(ra, dec, x, y);
        if (sep > r) continue;
        const mag = buf.readInt16LE(o + 12), set = SETS[f.set], n = buf.readUInt32LE(o + 8), type = buf[o + 15];
        found.push({ sep, row: {
          id: `${f.id}_${n}`, target: f.set === 'm31' ? `Ultraviolet source ${n} in M 31` : `Ultraviolet source ${f.id}_${n}`, instrument: 'UVIT', filter: filters[buf[o + 14]] || null, ra: x, dec: y, band: 'uv', kind: 'source',
          mag: mag === -32768 ? null : mag / 1000, note: [['Probable galaxy.', 'Probable star.', ''][type], `From ${set.name} (${set.cite}).`].filter(Boolean).join(' '), page: set.page,
        } });
      }
    }
    return found.sort((a, b) => a.sep - b.sep).slice(0, 400).map((x) => x.row);
  },
  // Every sky field in the catalogues; ISRO publishes no open observation log to give dates.
  async latest({ offset }) {
    const { fields } = await astrosat();
    return [...fields].sort((a, b) => b.n - a.n).slice(offset, offset + 60).map((f) => ({
      id: f.id, target: f.set === 'm31' ? 'Andromeda Galaxy survey' : `AstroSat field ${f.id}`, instrument: 'UVIT', filter: f.filters.join(', ') || null, ra: f.ra, dec: f.dec, band: 'uv', kind: 'field', rows: f.n,
      region: [{ circle: [f.ra, f.dec, Math.max(0.05, f.r)] }], page: SETS[f.set].page, note: `From ${SETS[f.set].name} (${SETS[f.set].cite}).`,
    }));
  },
};

// ---------- NASA MAST, ESO, CADC ----------

const mastFile = (u) => (!u ? null : u.startsWith('mast:') ? `https://mast.stsci.edu/api/v0.1/Download/file?uri=${encodeURIComponent(u)}` : https(u));
const MASTBAND = { XRAY: 'xray', EUV: 'uv', UV: 'uv', OPTICAL: 'optical', INFRARED: 'infrared', RADIO: 'radio', MILLIMETER: 'submm' };
const mastCols = 'obs_collection,obs_id,dataproduct_type,instrument_name,target_name,s_ra,s_dec,t_min,t_exptime,wavelength_region,filters,jpegurl,dataurl,s_region,proposal_id';
const mastMap = (x) => ({
  id: x.obs_id, mission: { HLSP: 'Community product', PS1: 'Pan-STARRS', SWIFT: 'Swift', KEPLER: 'Kepler' }[x.obs_collection] || x.obs_collection,
  target: /^\d+$/.test(x.target_name || '') && x.obs_collection === 'TESS' ? `TIC ${x.target_name}` : clean(x.target_name), instrument: clean(x.instrument_name), ra: num(x.s_ra), dec: num(x.s_dec),
  start: mjdToIso(x.t_min), exposure: num(x.t_exptime), filter: clean(x.filters), kind: x.dataproduct_type,
  band: MASTBAND[String(x.wavelength_region).split(/[;,/ ]/)[0].toUpperCase()] || 'optical',
  preview: mastFile(x.jpegurl), product: mastFile(x.dataurl), region: region(x.s_region),
  page: 'https://mast.stsci.edu/portal/Mashup/Clients/Mast/Portal.html',
});
const mast = {
  async observe({ ra, dec, r }) {
    // Webb and Hubble come through their own adapters; TESS full-frame images would drown everything else.
    const q = `select top 400 ${mastCols} from dbo.allpointing where ${box('s_ra', 's_dec', ra, dec, r)} and obs_collection not in ('JWST','HST','HLA','SPITZER_SHA') and not (obs_collection='HLSP' and dataproduct_type='timeseries')`;
    return tapRows(await get(tap(MAST, q), { timeout: 24000 })).map(mastMap);
  },
  async latest({ offset, now }) {
    // TESS ids start tess{year}{day of year}. Sorting the whole table by date stalls.
    const d = new Date(now), y = d.getUTCFullYear(), block = Math.floor((now - Date.UTC(y, 0, 1)) / 864e5 / 100);
    const prefixes = [...Array.from({ length: block + 1 }, (_, i) => `${y}${block - i}`), `${y - 1}3`, `${y - 1}2`];
    const run = async (where) => tapRows(await get(tap(MAST, `select top ${offset + 300} ${mastCols} from dbo.allpointing where ${where}`), { timeout: 24000 })).slice(offset).map(mastMap);
    const to = now / 86400000 + 40587;
    // MAST's speed swings widely between these two forms, so take whichever answers first.
    const rows = await race([
      async () => { for (const p of prefixes) { const r = await run(`obs_id like 'tess${p}%'`); if (r.length) return r; } return []; },
      async () => { const r = await run(`obs_collection='TESS' and dataproduct_type='timeseries' and t_min between ${(to - 120).toFixed(2)} and ${to.toFixed(2)}`); if (!r.length) throw new Error('nothing in the last 120 days'); return r; },
    ], 1500);
    return rows.sort((a, b) => String(b.start).localeCompare(String(a.start))).slice(0, 60);
  },
};

const emBand = (m) => { const v = num(m); return v === null ? null : v < 1e-11 ? 'gamma' : v < 1e-8 ? 'xray' : v < 3.8e-7 ? 'uv' : v < 7.6e-7 ? 'optical' : v < 2e-4 ? 'infrared' : v < 3e-3 ? 'submm' : 'radio'; };
const midBand = (a, b) => emBand(num(a) !== null && num(b) !== null ? (num(a) + num(b)) / 2 : a ?? b);

const eso = {
  cols: 'dp_id,obs_id,target_name,s_ra,s_dec,instrument_name,facility_name,t_min,t_exptime,em_min,em_max,filter,dataproduct_type,s_region,preview_html,proposal_id',
  map: (x) => ({
    id: x.dp_id, target: clean(x.target_name), mission: clean(x.facility_name)?.replace(/^ESO-/, ''), instrument: clean(x.instrument_name),
    ra: num(x.s_ra), dec: num(x.s_dec), start: mjdToIso(x.t_min), exposure: num(x.t_exptime), filter: clean(x.filter), kind: clean(x.dataproduct_type),
    band: midBand(x.em_min, x.em_max), page: https(x.preview_html), product: `https://dataportal.eso.org/dataPortal/file/${encodeURIComponent(x.dp_id)}`,
    region: region(x.s_region), note: x.proposal_id ? `Programme ${x.proposal_id}` : null,
  }),
  async observe({ ra, dec, r }) {
    const q = `select top ${LIMIT} ${this.cols} from ivoa.ObsCore where intersects(s_region,circle('ICRS',${ra.toFixed(6)},${dec.toFixed(6)},${r}))=1`;
    return tapRows(await get(tap(ESO, q), { timeout: 26000 })).map(this.map);
  },
  async latest({ offset, now }) {
    const to = now / 86400000 + 40587 - offset;
    const q = `select top 300 ${this.cols} from ivoa.ObsCore where t_min between ${(to - 60).toFixed(2)} and ${to.toFixed(2)}`;
    return tapRows(await get(tap(ESO, q), { timeout: 26000 })).map(this.map).sort((a, b) => String(b.start).localeCompare(String(a.start))).slice(0, 60);
  },
};

const cadc = {
  cols: 'obs_id,obs_collection,instrument_name,target_name,s_ra,s_dec,t_min,t_exptime,em_min,em_max,obs_publisher_did,dataproduct_type,s_region',
  map: (x) => ({
    id: x.obs_id, mission: x.obs_collection, target: clean(x.target_name), instrument: clean(x.instrument_name), ra: num(x.s_ra), dec: num(x.s_dec),
    start: mjdToIso(x.t_min), exposure: num(x.t_exptime), band: midBand(x.em_min, x.em_max), kind: clean(x.dataproduct_type), region: region(x.s_region),
    page: `https://www.cadc-ccda.hia-iha.nrc-cnrc.gc.ca/caom2ui/view?ID=${encodeURIComponent(x.obs_publisher_did)}`,
  }),
  // CADC also mirrors Webb, Hubble and TESS; ask only for the telescopes Canada holds the archive for.
  own: "obs_collection in ('CFHT','GEMINI','JCMT','NEOSSAT','DAO','CFHTMEGAPIPE','CFHTTERAPIX','CFHTWIRWOLF','FUSE','MOST','UKIRT','BLAST','CGPS','VGPS','VLASS','CHANDRA')",
  async observe({ ra, dec, r }) {
    const q = `select top ${LIMIT} ${this.cols} from ivoa.ObsCore where intersects(s_region,circle('ICRS',${ra.toFixed(6)},${dec.toFixed(6)},${r}))=1 and ${this.own}`;
    return csv(await get(tap(CADC, q, { FORMAT: 'csv' }), { timeout: 26000, as: 'text' })).map(this.map);
  },
  async latest({ offset, now }) {
    const to = now / 86400000 + 40587 - offset * 0.5;
    const q = `select top 400 ${this.cols} from ivoa.ObsCore where t_min between ${(to - 20).toFixed(2)} and ${to.toFixed(2)} and obs_collection in ('CFHT','GEMINI','JCMT')`;
    return csv(await get(tap(CADC, q, { FORMAT: 'csv' }), { timeout: 26000, as: 'text' })).map(this.map)
      .sort((a, b) => String(b.start).localeCompare(String(a.start))).slice(0, 60);
  },
};

// ---------- Registry ----------

export const ARCHIVES = [
  { id: 'jwst', name: 'James Webb', agency: 'NASA', partners: 'ESA, CSA', via: 'ESASky', ...esasky([
    { table: 'mv_v_v_esasky_jwst_images_fdw_fdw', cols: jwstCols, map: jwst('infrared'), time: 'start_time', top: 500, latestTop: 300 },
    { table: 'mv_v_v_esasky_jwst_images_miri_fdw_fdw', cols: jwstCols, map: jwst('infrared'), top: 300 },
  ]) },
  { id: 'hst', name: 'Hubble', agency: 'NASA', partners: 'ESA', via: 'ESASky', ...esasky([
    { table: 'mv_v_v_hst_mmi_observation_optical_fdw_fdw', cols: hstCols, map: hst('optical'), time: 'start_time' },
    { table: 'mv_v_v_hst_mmi_observation_infrared_fdw_fdw', cols: hstCols, map: hst('infrared') },
    { table: 'mv_v_v_hst_mmi_observation_uv_fdw_fdw', cols: hstCols, map: hst('uv') },
  ]) },
  { id: 'chandra', name: 'Chandra', agency: 'NASA', via: 'ESASky', ...esasky([{
    table: 'mv_chandra_obs_photo_fdw', cols: 'obs_id,target_name,s_ra,s_dec,instrument_name,t_min,t_exptime,postcard_url,access_url,stc_s', time: 't_min',
    map: (x) => ({
      id: String(x.obs_id), target: clean(x.target_name), instrument: clean(x.instrument_name), ra: num(x.s_ra), dec: num(x.s_dec), start: mjdToIso(x.t_min),
      exposure: num(x.t_exptime), band: 'xray', preview: https(x.postcard_url), product: https(x.access_url), region: region(x.stc_s),
      page: `https://cda.harvard.edu/chaser/startViewer.do?menuItem=details&obsid=${encodeURIComponent(parseInt(String(x.obs_id).replace(/\D*/, ''), 10) || '')}`,
    }),
  }]) },
  { id: 'spitzer', name: 'Spitzer', agency: 'NASA', via: 'ESASky', ...esasky([{
    table: 'mv_spitzer_irac_fdw', cols: 'obs_id,ra_deg,dec_deg,instrument,start_time,duration,postcard_url,product_url,stc_s', time: 'start_time',
    map: (x) => ({ ...stdMap('infrared')(x), id: String(x.obs_id) }),
  }]) },
  { id: 'nustar', name: 'NuSTAR', agency: 'NASA', via: 'HEASARC', ...heasarc({
    table: 'numaster', cols: 'name,ra,dec,"time",obsid,exposure_a,subject_category',
    map: (x) => ({
      id: x.obsid, target: x.name, instrument: 'FPMA + FPMB', ra: x.ra, dec: x.dec, start: mjdToIso(x.time), exposure: x.exposure_a, band: 'xray', note: x.subject_category || null,
      product: x.obsid ? `${ftp}/nustar/data/obs/${x.obsid.slice(1, 3)}/${x.obsid[0]}/${x.obsid}/` : null,
    }),
  }) },
  { id: 'swift', name: 'Swift', agency: 'NASA', via: 'HEASARC', ...heasarc({
    table: 'swiftmastr', cols: 'name,ra,dec,start_time,obsid,xrt_exposure',
    map: (x) => { const s = mjdToIso(x.start_time); return {
      id: x.obsid, target: x.name, instrument: 'XRT + UVOT + BAT', ra: x.ra, dec: x.dec, start: s, exposure: x.xrt_exposure, band: 'xray',
      product: s ? `${ftp}/swift/data/obs/${ym(s)}/${x.obsid}/` : null,
    }; },
  }) },
  { id: 'nicer', name: 'NICER', agency: 'NASA', via: 'HEASARC', ...heasarc({
    table: 'nicermastr', cols: 'name,ra,dec,"time",obsid,exposure',
    map: (x) => { const s = mjdToIso(x.time); return {
      id: x.obsid, target: x.name, instrument: 'XTI', ra: x.ra, dec: x.dec, start: s, exposure: x.exposure, band: 'xray',
      product: s ? `${ftp}/nicer/data/obs/${ym(s)}/${x.obsid}/` : null,
    }; },
  }) },
  { id: 'mast', name: 'TESS, GALEX, Kepler and more', agency: 'NASA', via: 'MAST', ...mast },
  { id: 'astrosat', name: 'AstroSat', agency: 'ISRO', via: 'published UVIT catalogues', ...uvit },
  { id: 'euclid', name: 'Euclid', agency: 'ESA', via: 'ESASky', ...esasky([['vis', 'optical'], ['nisp', 'infrared']].map(([k, band]) => ({
    table: `mv_euclid_mosaic_product_${k}`, cols: 'tile_index,file_name,ra,dec,instrument_name,filter_name,stc_s',
    map: (x) => ({ id: String(x.file_name || x.tile_index), target: `Survey tile ${x.tile_index}`, instrument: clean(x.instrument_name), filter: clean(x.filter_name), ra: num(x.ra), dec: num(x.dec), band, region: region(x.stc_s), page: 'https://eas.esac.esa.int/sas/' }),
  }))) },
  { id: 'xmm', name: 'XMM-Newton', agency: 'ESA', via: 'ESASky', ...esasky([
    { table: 'mv_v_v_xsa_esasky_photo_fdw_fdw', cols: std, map: stdMap('xray', (x) => ({ page: `https://nxsa.esac.esa.int/nxsa-web/#obsid=${encodeURIComponent(x.observation_id)}` })), time: 'start_time' },
    { table: 'mv_v_esasky_xmm_om_uv_fdw', cols: 'observation_id,target,ra_deg,dec_deg,instrument,filter,start_utc,duration,postcard_url,product_url,stc_s', map: stdMap('uv'), top: 60 },
  ]) },
  { id: 'herschel', name: 'Herschel', agency: 'ESA', via: 'ESASky', ...esasky([{ table: 'mv_v_v_hsa_esasky_photo_fdw_fdw', cols: `${std},filter`, map: stdMap('infrared'), time: 'start_time' }]) },
  { id: 'iso', name: 'ISO', agency: 'ESA', via: 'ESASky', ...esasky([{ table: 'mv_ida_data_fdw', cols: 'observation_id,ra_deg,dec_deg,instrument,postcard_url,product_url,stc_s', map: stdMap('infrared') }]) },
  { id: 'xrism', name: 'XRISM', agency: 'JAXA', partners: 'NASA, ESA', via: 'HEASARC', ...heasarc({
    table: 'xrismmastr', cols: 'name,ra,dec,"time",obsid,exposure,subject_category',
    map: (x) => ({
      id: x.obsid, target: x.name, instrument: 'Resolve + Xtend', ra: x.ra, dec: x.dec, start: mjdToIso(x.time), exposure: x.exposure, band: 'xray', note: x.subject_category || null,
      product: x.obsid ? `${ftp}/xrism/data/obs/${x.obsid[0]}/${x.obsid}/` : null,
    }),
  }) },
  { id: 'suzaku', name: 'Suzaku', agency: 'JAXA', partners: 'NASA', via: 'ESASky', ...esasky([{ table: 'mv_suzaku_data_fdw', cols: 'observation_id,target,ra_deg,dec_deg,instrument,postcard_url,product_url,stc_s', map: stdMap('xray') }]) },
  { id: 'akari', name: 'AKARI', agency: 'JAXA', via: 'ESASky', ...esasky([{
    table: 'mv_akari_irc_fdw', cols: 'obs_id,target_name,ra_deg,dec_deg,instrument,postcard_url,product_url,archive_url,stc_s',
    // The package links in this table are dead at the source, so send people to the archive page instead.
    map: (x) => ({ ...stdMap('infrared')(x), id: String(x.obs_id), product: null, page: https(x.archive_url) }),
  }]) },
  { id: 'eso', name: 'VLT, VISTA and La Silla', agency: 'ESO', via: 'ESO Science Archive', observe: (p) => eso.observe(p), latest: (p) => eso.latest(p) },
  { id: 'alma', name: 'ALMA', agency: 'ESO', partners: 'NRAO, NAOJ', via: 'ESASky', ...esasky([{
    table: 'mv_v_v_alma_obs_fdw', top: 400, latestTop: 300, cols: 'obs_id,observation_id,target_name,s_ra,s_dec,t_min,t_exptime,band_list,scientific_category,access_url,stc_s', time: 't_min',
    map: (x) => ({
      id: String(x.observation_id || x.obs_id), target: clean(x.target_name), instrument: x.band_list ? `Band ${clean(x.band_list)}` : 'ALMA', ra: num(x.s_ra), dec: num(x.s_dec),
      group: `${String(x.observation_id || x.obs_id).split('.')[0]}|${x.target_name}`,
      start: mjdToIso(x.t_min), exposure: num(x.t_exptime), band: 'submm', note: clean(x.scientific_category), page: https(x.access_url), region: region(x.stc_s),
    }),
  }]) },
  { id: 'cadc', name: 'Gemini, CFHT and JCMT', agency: 'CSA / NRC', via: 'CADC', observe: (p) => cadc.observe(p), latest: (p) => cadc.latest(p) },
];

/** Collapse rows that are the same pointing seen by several detectors. */
export function group(rows) {
  const out = new Map();
  for (const r of rows) {
    const k = r.group || `${r.id}|${r.filter || ''}`;
    const seen = out.get(k);
    if (seen) { seen.count++; if (!seen.preview && r.preview) seen.preview = r.preview; } else out.set(k, { ...r, count: 1 });
  }
  return [...out.values()].map(({ group: _g, ...r }) => r);
}

const byDate = (a, b) => String(b.start || '').localeCompare(String(a.start || ''));

export async function observe(id, p) {
  const a = ARCHIVES.find((x) => x.id === id);
  if (!a) return null;
  const key = `obs:${id}:${p.ra.toFixed(4)}:${p.dec.toFixed(4)}:${p.r}`;
  return cached(key, 30 * 60e3, async () => {
    const rows = group(await a.observe(p)).map((r) => ({
      archive: id, agency: a.agency, mission: a.name, ...r,
      sep: r.ra !== null && r.dec !== null ? separation(p.ra, p.dec, r.ra, r.dec) : null,
    }));
    if (id !== 'astrosat') rows.sort(byDate);
    return { archive: id, rows, capped: rows.length >= LIMIT };
  });
}

export async function latest(id, offset, now = Date.now()) {
  const a = ARCHIVES.find((x) => x.id === id);
  if (!a) return null;
  return cached(`latest:${id}:${offset}`, 60 * 60e3, async () => {
    const got = await a.latest({ offset, now });
    const rows = group(got).map((r) => ({ archive: id, agency: a.agency, mission: a.name, ...r }));
    return { archive: id, rows: id === 'astrosat' ? rows : rows.sort(byDate), read: got.length, dated: rows.some((r) => r.start) };
  });
}
