// Packs published AstroSat/UVIT catalogues (VizieR asu-tsv downloads) into data/astrosat.bin.gz + data/astrosat.json.
// Usage: node scripts/build-astrosat.mjs <dir with s*.tsv for UVIT DR1 and extra/m31_2020.tsv>
import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import path from 'node:path';
import { vizier } from '../lib/parse.mjs';

const dir = process.argv[2];
const fields = new Map(), filters = [], rows = [], seen = new Set();
const at = (list, v) => { const i = list.indexOf(v); return i >= 0 ? i : list.push(v) - 1; };
const put = (fieldKey, set, source, filter, ra, dec, mag, type) => {
  if (!Number.isFinite(ra) || !Number.isFinite(dec)) return;
  const f = fields.get(fieldKey) || fields.set(fieldKey, { id: fieldKey, set, n: 0, x: 0, y: 0, z: 0, filters: new Set() }).get(fieldKey);
  const k = Math.PI / 180;
  f.n++; f.x += Math.cos(dec * k) * Math.cos(ra * k); f.y += Math.cos(dec * k) * Math.sin(ra * k); f.z += Math.sin(dec * k);
  if (filter) f.filters.add(filter);
  rows.push([fieldKey, source, at(filters, filter || ''), ra, dec, mag, type]);
};

for (const name of readdirSync(dir).filter((f) => /^s\d+\.tsv$/.test(f))) for (const r of vizier(readFileSync(path.join(dir, name), 'utf8'))) {
  const key = `${r.UID}|${r.Filter}`;
  if (seen.has(key)) continue;          // slices share their boundary
  seen.add(key);
  const cut = r.UID.lastIndexOf('_');
  put(r.UID.slice(0, cut), 'dr1', Number(r.UID.slice(cut + 1)) || 0, r.Filter, Number(r.RAJ2000), Number(r.DEJ2000), r.AUTOmag === '' ? null : Number(r.AUTOmag), r['NS/G'] === '1' ? 1 : r['NS/G'] === '0' ? 0 : 2);
}
const dr1 = rows.length;
const m31 = path.join(dir, 'extra/m31_2020.tsv');
if (existsSync(m31)) {
  const t = vizier(readFileSync(m31, 'utf8'));
  t.forEach((r, i) => put('M31', 'm31', i + 1, r.Filter, Number(r._RAJ2000), Number(r._DEJ2000), r.ABmag === '' ? null : Number(r.ABmag), 2));
}

const list = [...fields.values()].sort((a, b) => a.id.localeCompare(b.id)), index = new Map(list.map((f, i) => [f.id, i]));
rows.sort((a, b) => index.get(a[0]) - index.get(b[0]));
const buf = Buffer.alloc(rows.length * 16);
rows.forEach(([, source, filter, ra, dec, mag, type], i) => {
  const o = i * 16;
  buf.writeInt32LE(Math.round(ra * 1e5), o); buf.writeInt32LE(Math.round(dec * 1e5), o + 4); buf.writeUInt32LE(source, o + 8);
  buf.writeInt16LE(mag === null || !Number.isFinite(mag) ? -32768 : Math.round(mag * 1000), o + 12); buf.writeUInt8(filter, o + 14); buf.writeUInt8(type, o + 15);
});
let start = 0;
const meta = { made: new Date().toISOString().slice(0, 10), filters, fields: list.map((f) => {
  const ra = ((Math.atan2(f.y, f.x) * 180) / Math.PI + 360) % 360, dec = (Math.atan2(f.z, Math.hypot(f.x, f.y)) * 180) / Math.PI;
  const mine = rows.slice(start, start + f.n), cd = Math.cos((dec * Math.PI) / 180);
  const r = Math.max(...mine.map((x) => Math.hypot((((x[3] - ra + 540) % 360) - 180) * cd, x[4] - dec)));
  const out = { id: f.id, set: f.set, start, n: f.n, ra: +ra.toFixed(5), dec: +dec.toFixed(5), r: +r.toFixed(4), filters: [...f.filters] };
  start += f.n; return out;
}) };
writeFileSync('data/astrosat.bin.gz', gzipSync(buf, { level: 9 }));
writeFileSync('data/astrosat.json', JSON.stringify(meta));
console.log({ dr1, total: rows.length, fields: list.length, filters: filters.length });
