// Calls the real archives. A failure here usually means a service is down, not that the code is wrong.
import test from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../lib/api.mjs';
import { ARCHIVES } from '../lib/archives.mjs';

const ask = async (path) => { const r = await handle(new Request(`http://x/api/${path}`)); const d = await r.json(); assert.equal(r.status, 200, d.error); return d; };
test('live services', { concurrency: true }, async (t) => {
  const run = [];
  for (const a of ARCHIVES) {
    run.push(t.test(`${a.id}: Hubble Ultra Deep Field`, async () => { const d = await ask(`observe?archive=${a.id}&ra=53.1625&dec=-27.7914&r=0.05`); for (const r of d.rows) { assert.ok(r.id && r.agency && r.mission); if (r.product) assert.match(r.product, /^https:/); } }));
    run.push(t.test(`${a.id}: recent`, async () => assert.ok((await ask(`latest?archive=${a.id}`)).rows.length > 0)));
  }
  run.push(t.test('positions', async () => { const d = await ask('missions'); const v = d.missions.find((m) => m.id === -31); assert.ok(Math.hypot(...v.r) > 172); assert.ok(d.missions.filter((m) => m.r).length >= 24); }));
  run.push(t.test('deep space network', async () => assert.ok((await ask('dsn')).dishes.length > 8)));
  for (const s of ['webb', 'hubble', 'eso', 'nasa', 'isro']) run.push(t.test(`gallery: ${s}`, async () => assert.ok((await ask(`images?source=${s}`)).items.length > 10)));
  for (const m of ['Voyager', 'Cassini', 'New Horizons', 'Galileo', 'Perseverance', 'Curiosity']) run.push(t.test(`frames: ${m}`, async () => assert.ok((await ask(`frames?mission=${encodeURIComponent(m)}`)).items.length > 10)));
  run.push(t.test('exoplanets', async () => assert.ok((await ask('exoplanets')).rows.length > 6000)));
  run.push(t.test('sky maps', async () => assert.ok((await ask('surveys')).length > 1000)));
  run.push(t.test('names', async () => assert.ok(Math.abs((await ask('resolve?q=M87')).ra - 187.7) < 0.1)));
  for (const s of ['lotss', 'racslow', 'racsmid', 'nvss']) run.push(t.test(`radio: ${s}`, async () => { const at = s === 'lotss' ? 'ra=161.75&dec=58.08' : 'ra=187.7059&dec=12.3911'; assert.ok((await ask(`radio?survey=${s}&${at}&r=0.1`)).sources.length > 0); }));
  run.push(t.test('photometry', async () => assert.ok((await ask('sed?name=3C%20273')).points.length > 200)));
  run.push(t.test('papers', async () => assert.ok((await ask('papers?name=Crab%20Nebula')).items.length > 5)));
  for (const k of ['sn', 'gw']) run.push(t.test(`alerts: ${k}`, async () => assert.ok((await ask(`alerts?kind=${k}`)).length > 5)));
  for (const s of (await ask('services'))) run.push(t.test(`tables: ${s.id}`, async () => assert.ok((await ask(`tables?service=${s.id}`)).length > 0)));
  await Promise.all(run);
});
