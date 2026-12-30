// Packs published catalogues downloaded from NASA HEASARC:
//   public/data/objects.json   labelled objects for the sky (Messier, NGC/IC, pulsars, supernova remnants, globulars, Abell clusters)
//   data/tgss.bin.gz           GMRT 150 MHz all-sky sources (TGSS ADR1): int32 ra*1e5, int32 dec*1e5, float32 mJy, sorted into 1-degree strips
// Usage: node scripts/build-catalogues.mjs <dir with messier.json ngc.json pulsar.json snr.json glob.json abell.json tgss/*.json>
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import path from 'node:path';

const dir = process.argv[2], read = (f) => JSON.parse(readFileSync(path.join(dir, f), 'utf8'));
const r5 = (x) => +Number(x).toFixed(5), num = (v) => (v === null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v)), nice = (s) => String(s || '').replace(/\s+/g, ' ').trim();
// HEASARC's own type codes. M 24, M 40 and M 73 have none: a star cloud, a double star and a small group.
const MESSIER = { OC: 'open', GB: 'glob', S: 'gal', E: 'gal', 'E?': 'gal', IR: 'gal', DI: 'neb', PL: 'pn', '': 'open' };
const NGC = { Gx: 'gal', Gb: 'glob', OC: 'open', Nb: 'neb', Pl: 'pn', 'C+N': 'neb' };
const out = [], near = [];
const add = (name, type, ra, dec, rank, info, alt) => out.push([nice(name), type, r5(ra), r5(dec), +rank.toFixed(1), info || '', nice(alt)]);

const messierNgc = new Set();
for (const m of read('messier.json')) {
  const t = m.name === 'M 1' ? 'snr' : MESSIER[m.object_type.trim()];
  if (!t) throw new Error(`unknown Messier type ${m.object_type}`);
  add(m.name, t, m.ra, m.dec, (num(m.vmag) ?? 9) - 10, `magnitude ${(num(m.vmag) ?? 0).toFixed(1)}, ${m.dimension}′ across`, m.alt_name);
  for (const a of String(m.alt_name).match(/(NGC|IC)\s*\d+/g) || []) messierNgc.add(a.replace(/\s+/g, ' '));
}
for (const o of read('ngc.json')) {
  const name = nice(o.name), type = NGC[String(o.source_type).trim()];
  if (!type || messierNgc.has(name)) continue;
  add(name, type, o.ra, o.dec, num(o.app_mag) ?? 15.5, [num(o.app_mag) && `magnitude ${num(o.app_mag)}`, num(o.ang_diameter) && `${num(o.ang_diameter)}′ across`].filter(Boolean).join(', '));
}
const have = new Set(out.map((o) => o[0]));
for (const g of read('glob.json')) if (!have.has(nice(g.name)) && !messierNgc.has(nice(g.name))) add(g.name, 'glob', g.ra, g.dec, num(g.vmag) ?? 12, num(g.helio_distance) && `${num(g.helio_distance)} kpc away`, g.alt_name);
for (const p of read('pulsar.json')) {
  const per = num(p.period), d = num(p.distance);
  add(p.name.replace(/^PSR /, 'PSR '), 'psr', p.ra, p.dec, d ? 8 + Math.log2(d + 0.1) : 13, [per && (per < 1 ? `${(per * 1000).toPrecision(4)} ms period` : `${per.toPrecision(4)} s period`), num(p.dm) && `DM ${num(p.dm)}`, d && `${d} kpc away`, /gmrt/i.test(p.discovery_survey || '') && 'found with GMRT'].filter(Boolean).join(', '), p.alt_name);
}
for (const s of read('snr.json')) add(s.name, 'snr', s.ra, s.dec, 9 - Math.log10(Math.max(1, num(s.flux_1_ghz) || 1)), [num(s.flux_1_ghz) && `${(num(s.flux_1_ghz) / 1000).toPrecision(3)} Jy at 1 GHz`, num(s.spectral_index) !== null && `spectral index −${num(s.spectral_index)}`, num(s.major_diameter) && `${num(s.major_diameter)}′ across`].filter(Boolean).join(', '), s.alt_names);
for (const a of read('abell.json')) add(a.name.replace(/^ABELL ?0*/i, 'Abell '), 'clu', a.ra, a.dec, 13 - (num(a.rich) || 0), num(a.redshift) > 0 ? `redshift ${num(a.redshift)}` : '');
out.sort((a, b) => a[4] - b[4]);
writeFileSync('public/data/objects.json', `[\n${out.map((o) => JSON.stringify(o)).join(',\n')}\n]\n`);

const rows = [];
for (const f of readdirSync(path.join(dir, 'tgss'))) for (const r of read(`tgss/${f}`)) rows.push([Math.round(r.ra * 1e5), Math.round(r.dec * 1e5), r.f]);
const strip = (d) => Math.floor(d / 1e5) + 90;
rows.sort((a, b) => strip(a[1]) - strip(b[1]) || a[0] - b[0]);
const buf = Buffer.alloc(rows.length * 12);
rows.forEach(([ra, dec, f], i) => { buf.writeInt32LE(ra, i * 12); buf.writeInt32LE(dec, i * 12 + 4); buf.writeFloatLE(f, i * 12 + 8); });
writeFileSync('data/tgss.bin.gz', gzipSync(buf, { level: 9 }));
const n = {}; for (const o of out) n[o[1]] = (n[o[1]] || 0) + 1;
console.log({ objects: out.length, ...n, tgss: rows.length });
