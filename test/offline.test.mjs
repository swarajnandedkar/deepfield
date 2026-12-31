import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import path from 'node:path';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { pixelAt, pixelCentre, discPixels, tilesFor, tilesUnder, tileIn, tileCount, tilePath } from '../public/js/healpix.js';
import { galactic } from '../public/js/astro.js';
import { estimate, needed, genuine, sharpness, MOST } from '../public/js/offline.js';
import { heldAt, bestAt } from '../public/js/offline-boot.js';
import { STOPS, RADIO_STOPS, layer, measured, useCopies } from '../public/js/surveys.js';
import { SAVEABLE } from '../lib/offline.mjs';
import { handle } from '../lib/api.mjs';

const at = (p) => new URL(p, import.meta.url), PUBLIC = at('../public/'), read = (p) => readFileSync(new URL(p.replace(/^\//, ''), PUBLIC), 'utf8');
const turn = (a, b) => ((a - b + 540) % 360) - 180;

// ---------- Which tiles cover a place ----------
test('tile arithmetic agrees with healpy', () => {
  const T = JSON.parse(readFileSync(at('./healpix-truth.json'), 'utf8')), { lon, lat } = T.points;
  for (const o in T.pix) lon.forEach((l, i) => assert.equal(pixelAt(+o, l, lat[i]), T.pix[o][i], `order ${o} at ${l}, ${lat[i]}`));
  for (const o in T.centres) for (const [p, l, b] of T.centres[o]) { const [x, y] = pixelCentre(+o, p); assert.ok(Math.abs(turn(x, l)) * Math.cos((b * Math.PI) / 180) < 1e-8 && Math.abs(y - b) < 1e-8); }
  lon.forEach((l, i) => { const [x, y] = galactic(l, lat[i]); assert.ok(Math.abs(turn(x, T.gal[0][i])) * Math.cos((y * Math.PI) / 180) < 1e-5 && Math.abs(y - T.gal[1][i]) < 1e-5); });
  let extra = 0;
  for (const d of T.discs) { const mine = new Set(discPixels(d.order, d.lon, d.lat, d.r)); for (const p of d.touched) assert.ok(mine.has(p), `order ${d.order} misses ${p}`); extra += mine.size - d.touched.length; }
  assert.ok(extra < 80, `${extra} tiles too many over ${T.discs.length} discs`);
});
test('going down one order at a time finds the same tiles', () => {
  for (const [ra, dec, frame] of [[201.365, -43.019, 'equatorial'], [0.01, 0, 'equatorial'], [83.6, 89.7, 'galactic']]) {
    const up = tilesFor(ra, dec, 0.7, 5, frame), full = tilesFor(ra, dec, 0.7, 6, frame);
    assert.deepEqual(tilesUnder(up, ra, dec, 0.7, 6, frame).sort((a, b) => a - b), full);
    assert.ok(full.every((p) => tileIn(p, ra, dec, 0.7, 6, frame))); assert.ok(tileCount(0.7, 6) >= full.length * 0.7 && tileCount(0.7, 6) <= full.length * 2);
  }
  assert.equal(tilesFor(0, 0, 180, 2).length, 192); assert.equal(tilePath(8, 692205, 'png'), 'Norder8/Dir690000/Npix692205.png');
});

// ---------- What a save costs, and what may be removed ----------
const MAP = { id: 'x', min: 0, order: 8, frame: 'equatorial', low: 1, sky: 1, over: [61, 15e6], mean: Array(9).fill(3e5) }, CEN = { name: 'Centaurus A', ra: 201.365, dec: -43.019, radius: 0.5 };
test('the estimate counts each tile once and stays within the limits', () => {
  const alone = estimate(MAP, { ...CEN }), both = estimate(MAP, { ...CEN, overview: true }), count = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => tilesFor(CEN.ra, CEN.dec, 0.5, from + i).length).reduce((a, b) => a + b, 0);
  assert.equal(alone.files, count(0, 8)); assert.equal(both.files, 61 + count(2, 8)); assert.equal(alone.depth, 8); assert.equal(alone.short, 0);
  assert.equal(estimate(MAP, { ...CEN, detail: 1 }).short, 1);
  const wide = estimate(MAP, { ...CEN, radius: 5 }); assert.ok(wide.files <= MOST.files && wide.bytes <= MOST.bytes && wide.short > 0);
  assert.equal(estimate({ ...MAP, order: 3, mean: Array(4).fill(1e5) }, { ra: 0, dec: 0, radius: 180 }).files, 1020);
  // Once it is saved there is nothing left to fetch.
  const has = { overview: { depth: 1 }, areas: [{ ...CEN, depth: 8, want: 8 }] }; assert.equal(estimate(MAP, { ...CEN, overview: true }, has).files, 0);
  assert.equal(sharpness(0), 'finest detail'); assert.equal(sharpness(3), '1/8 of the finest sharpness');
});
test('removing one place keeps the tiles another still needs', () => {
  const near = { ...CEN, ra: 201.8, want: 8, depth: 8 }, map = { min: 0, order: 8, frame: 'equatorial', overview: { depth: 1, want: 1 }, areas: [near] }, name = (o, p) => tilePath(o, p, 'png');
  for (let o = 0; o <= 8; o++) for (const p of tilesFor(near.ra, near.dec, near.radius, o)) assert.ok(needed(map, name(o, p)));
  const gone = tilesFor(CEN.ra, CEN.dec, 0.5, 8).filter((p) => !tilesFor(near.ra, near.dec, 0.5, 8).includes(p)); assert.ok(gone.length > 5 && gone.every((p) => !needed(map, name(8, p))));
  assert.ok(needed(map, 'Norder1/Dir0/Npix40.png') && needed(map, 'Norder3/Allsky.png') && needed(map, 'properties'));
  assert.ok(!needed({ ...map, overview: null }, 'Norder1/Dir0/Npix40.png') && !needed({ ...map, overview: null }, 'Norder3/Allsky.png'));
});
test('a web page is never stored as a picture', async () => {
  assert.equal(await genuine(new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1])]), 'png'), true);
  assert.equal(await genuine(new Blob(['<!DOCTYPE html>']), 'png'), false); assert.equal(await genuine(new Blob(['SIMPLE  =']), 'fits'), true);
});
test('says what is saved at a position', () => {
  const map = { overview: { depth: 1 }, areas: [{ ...CEN, depth: 8 }] };
  assert.equal(heldAt(map, 201.5, -43).level, 'area'); assert.equal(heldAt(map, 210, -43).level, 'overview'); assert.equal(heldAt({ overview: null, areas: map.areas }, 210, -43).level, null);
  assert.equal(bestAt({ a: { overview: { depth: 3 }, areas: [] }, b: map }, 201.365, -43.019).id, 'b'); assert.equal(bestAt({}, 0, 0), null);
});
test('every map outside visible light can be saved, and no visible-light one', () => {
  const ids = new Set(SAVEABLE.map((m) => m.id));
  for (const s of [...STOPS, ...RADIO_STOPS]) assert.equal(ids.has(s.id), s.band !== 'optical', `${s.id}: ${s.band === 'optical' ? 'too large to offer' : 'add it to SAVEABLE in lib/offline.mjs'}`);
  for (const m of SAVEABLE) if (m.mean.length) assert.ok(m.mean.length === m.order - m.min + 1 && m.over[1] > 0, m.id);
});
test('without a connection no map is asked for as measured values', () => {
  globalThis.location = { origin: 'http://localhost' };
  const A = { imageHiPS: () => 'fits' }, s = RADIO_STOPS.find((x) => x.fits);
  assert.equal(layer(A, s), 'fits'); assert.equal(measured(s), true);
  useCopies(true); assert.equal(layer(A, s), `http://localhost/_maps/${s.id}`); assert.equal(measured(s), false); useCopies(false); assert.equal(layer(A, STOPS[0]), STOPS[0].id);
  delete globalThis.location;
});
test('the API lists the maps and checks the position it is given', async () => {
  const ask = async (q) => { const r = await handle(new Request(`http://localhost/api/${q}`)); return [r.status, await r.json()]; };
  const [status, list] = await ask('offlinemaps'); assert.equal(status, 200); assert.equal(list.length, SAVEABLE.length);
  assert.equal((await ask('offlinecover?ra=400&dec=0'))[0], 400); assert.equal((await ask('offlinecover?ra=10&dec=0&r=99'))[0], 400);
});

// ---------- The service worker ----------
/** Runs public/sw.js with stand-ins for the browser's cache and network. Waiting times are divided by 50. */
function worker(net) {
  const stores = new Map(), on = {}, calls = [], waits = [], key = (r) => { const u = new URL(typeof r === 'string' ? r : r.url, 'http://localhost'); return u.pathname + u.search; };
  const cache = () => { const m = new Map(); return { m, match: async (r) => m.get(key(r))?.clone(), put: async (r, x) => { m.delete(key(r)); m.set(key(r), x); }, keys: async () => [...m.keys()].map((k) => ({ url: `http://localhost${k}` })), matchAll: async () => [...m.values()].map((x) => x.clone()), delete: async (r) => m.delete(key(r)) }; };
  const caches = { open: async (n) => stores.get(n) || stores.set(n, cache()).get(n), keys: async () => [...stores.keys()], delete: async (n) => stores.delete(n) };
  const w = { stores, caches, calls, net, navigator: { onLine: true } };
  const box = vm.createContext({ self: { addEventListener: (k, f) => { on[k] = f; }, skipWaiting: async () => {}, clients: { claim: async () => {} }, location: { origin: 'http://localhost' } }, caches, navigator: w.navigator, URL, Response, Headers, Blob, Uint8Array, console, clearTimeout, setTimeout: (f, ms, ...a) => setTimeout(f, ms / 50, ...a),
    fetch: async (r) => { const url = new URL(typeof r === 'string' ? r : r.url, 'http://localhost').href; calls.push(url); const x = await w.net(url); Object.defineProperty(x, 'type', { value: 'basic' }); return x; } });
  vm.runInContext(readFileSync(new URL('sw.js', PUBLIC), 'utf8'), box);
  const event = (more) => ({ waitUntil: (p) => waits.push(p), ...more });
  w.settle = async () => { while (waits.length) await waits.shift(); };
  w.files = vm.runInContext('FILES', box);
  w.install = async () => { on.install(event()); await w.settle(); on.activate(event()); await w.settle(); calls.length = 0; };
  w.list = async (m) => { (await caches.open('deepfield-maps-v1')).m.set('/_maps/manifest.json', Response.json(m)); on.message(event({ data: { type: 'changed' }, ports: [] })); await w.settle(); };
  /** The worker's answer, or null when it leaves the request to the browser. */
  w.ask = async (url, mode = 'cors', cache = 'default') => { let answer = null; on.fetch(event({ request: { method: 'GET', url: new URL(url, 'http://localhost').href, mode, cache }, respondWith: (p) => { answer = Promise.resolve(p).catch(() => 'failed'); } })); const t = Date.now(), r = await answer; w.took = Date.now() - t; await w.settle(); return r; };
  return w;
}
const FILES = worker(async () => new Response('')).files, dead = async () => { throw new TypeError('Failed to fetch'); };
const text = async (r) => (r === 'failed' ? r : r.text());

test('sw.js lists every file the app needs', () => {
  const need = new Map([['/', 'the page itself']]), queue = [];
  const want = (p, by) => { if (!need.has(p)) { need.set(p, by); queue.push(p); } };
  for (const [, u] of read('index.html').matchAll(/(?:href|src)="(\/[^"]+)"/g)) want(u, 'index.html');
  while (queue.length) {
    const p = queue.shift(); if (!/\.(js|css)$/.test(p) || p.startsWith('/vendor/')) continue;
    const code = read(p), near = (u) => new URL(u, `http://x${p}`).pathname;
    if (p.endsWith('.css')) { for (const [, u] of code.matchAll(/(?:url\(\s*|@import\s+)["']?([^"')\s]+)/g)) if (!/^(data:|https?:|#)/.test(u)) want(near(u), p); continue; }
    // import … from './x.js', import './x.js', import('./x.js'), export … from, new Worker('/js/x.js'), new URL('./x.js', import.meta.url)
    for (const [, u] of code.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\bnew\s+(?:Shared)?Worker\s*\(\s*|\bnew\s+URL\s*\(\s*)["'`](\.{0,2}\/[^"'`$\s]+)["'`]/g)) want(near(u), p);
    // Plain addresses of the app's own files, such as fetch('/data/objects.json').
    for (const [, u] of code.matchAll(/["'`](\/(?:js|css|data|vendor)\/[^"'`$\s?]+)["'`]/g)) want(u, p);
  }
  need.delete('/sw.js');
  const missing = [...need].filter(([p]) => !FILES.includes(p)); assert.deepEqual(missing, [], `add to FILES in public/sw.js: ${missing.map(([p, by]) => `'${p}' (used by ${by})`).join(', ')}`);
  // A module that only a computed address reaches would slip past the walk, so every script and style must be listed as well.
  const all = ['js', 'css'].flatMap((d) => readdirSync(new URL(`${d}/`, PUBLIC)).filter((f) => /\.(m?js|css)$/.test(f)).map((f) => `/${d}/${f}`)), forgotten = all.filter((p) => !FILES.includes(p));
  assert.deepEqual(forgotten, [], `add to FILES in public/sw.js: ${forgotten.join(', ')}`);
  // One listed file that does not exist would stop the worker from installing at all.
  for (const p of FILES) assert.ok(existsSync(new URL(p === '/' ? 'index.html' : p.slice(1), PUBLIC)), `${p} is listed in public/sw.js but does not exist`);
  assert.equal(new Set(FILES).size, FILES.length); assert.ok(path.extname(FILES.at(-1)));
});
test('app files come from the network first', async () => {
  let version = 'one'; const w = worker(async (u) => new Response(`${version} ${new URL(u).pathname}`)); await w.install();
  const shell = w.stores.get('deepfield-shell-v1'); assert.equal(shell.m.size, FILES.length);
  version = 'two'; assert.equal(await text(await w.ask('/js/sky.js')), 'two /js/sky.js');
  // One changed file means the app was updated, so the whole saved copy follows and never mixes two versions.
  for (const f of ['/', '/js/sky.js', '/js/timeline.js', '/app.css']) assert.equal(await (await shell.match(f)).text(), `two ${f}`);
  w.net = dead; assert.equal(await text(await w.ask('/', 'navigate')), 'two /'); assert.equal(await text(await w.ask('/js/timeline.js')), 'two /js/timeline.js');
  w.net = async () => new Response('three'); assert.equal(await text(await w.ask('/', 'navigate')), 'three');
  assert.equal(await w.ask('/robots.txt'), null, 'other addresses are left to the browser');
});
test('a slow network does not keep anyone waiting', async () => {
  const w = worker(async () => new Response('saved')); await w.install(); w.net = () => new Promise((ok) => { setTimeout(ok, 600, new Response('saved')); });
  assert.equal(await text(await w.ask('/', 'navigate')), 'saved'); assert.ok(w.took < 450, `answered after ${w.took} ms, before the network did`);
  w.calls.length = 0; assert.equal(await text(await w.ask('/js/sky.js')), 'saved'); assert.deepEqual(w.calls, [], 'the rest of that page load does not wait again');
});
test('"Work offline" opens no connection', async () => {
  const w = worker(async () => new Response('saved')); await w.install(); await w.list({ offline: true, maps: {} });
  assert.equal(await text(await w.ask('/', 'navigate')), 'saved'); const r = await w.ask('/api/observe?archive=hst'); assert.equal(r.status, 503); assert.match((await r.json()).error, /Work offline/);
  assert.equal((await w.ask('https://alasky.cds.unistra.fr/Fermi/Color/properties')).type, 'error'); assert.deepEqual(w.calls, []);
});
test('keeps good answers from the app’s own server, and nobody else’s', async () => {
  const say = (body, status, cache) => async () => new Response(body, { status, headers: { 'content-type': 'application/json', ...(cache ? { 'cache-control': cache } : {}) } }), w = worker(say('{}', 200)); await w.install(); const api = () => [...w.stores.get('deepfield-api-v1').m.keys()].filter((k) => !/archives|offlinemaps/.test(k));
  w.net = say('{"a":1}', 200, 'public, max-age=900'); await w.ask('/api/sed?name=M87'); assert.deepEqual(api(), ['/api/sed?name=M87']);
  w.net = say('{"error":"x"}', 502, 'no-store'); assert.equal((await w.ask('/api/sed?name=M31')).status, 502);
  w.net = say('{"ok":true}', 200, 'no-store'); await w.ask('/api/status?id=ned'); w.net = say('{}', 200, 'public, max-age=5'); await w.ask('/api/dsn'); assert.deepEqual(api(), ['/api/sed?name=M87'], 'failures and live answers are not kept');
  w.net = say('{}', 200); assert.equal(await w.ask('https://ned.ipac.caltech.edu/api/x'), null); assert.deepEqual(api(), ['/api/sed?name=M87']);
  w.net = dead; assert.equal(await text(await w.ask('/api/sed?name=M87')), '{"a":1}'); const r = await w.ask('/api/sed?name=M31'); assert.equal(r.status, 503); assert.match((await r.json()).error, /not loaded before/);
  // The server on someone's own computer answers, but says the archive behind it could not be reached.
  w.navigator.onLine = false; w.net = say('{"error":"could not connect"}', 502); assert.equal(await text(await w.ask('/api/sed?name=M87')), '{"a":1}');
});
test('the viewer’s start-up report never leaves', async () => {
  const w = worker(async () => new Response('x')); await w.install(); const log = 'https://alasky.unistra.fr/cgi/AladinLiteLogger/log.py?action=startup&pageUrl=http%3A%2F%2Flocalhost';
  assert.equal((await w.ask(log)).status, 204); await w.list({ offline: true, maps: {} }); assert.equal((await w.ask(log)).status, 204); assert.deepEqual(w.calls, []);
});
test('a saved map answers under every mirror’s address', async () => {
  const id = 'CSIRO/P/RACS/mid/I', bases = ['https://casda.csiro.au/hips/RACS/mid/I', 'https://alasky.cds.unistra.fr/CASDA/CSIRO_P_RACS_mid_I'], w = worker(async () => new Response('network')); await w.install();
  await w.list({ offline: false, maps: { [id]: { bases } } }); const saved = await w.caches.open(`deepfield-map-v1:${id}`);
  for (const [f, body] of [['Norder8/Dir690000/Npix692205.png', 'tile'], ['record.json', '[{}]'], ['properties', 'props']]) await saved.put(`/_maps/${id}/${f}`, new Response(body));
  const tile = 'Norder8/Dir690000/Npix692205.png', other = 'Norder8/Dir690000/Npix692206.png', record = `https://alasky.cds.unistra.fr/MocServer/query?get=record&fmt=json&ID=*${encodeURIComponent(id)}*`;
  for (const b of [...bases, `/_maps/${id}`]) assert.equal(await text(await w.ask(`${b}/${tile}`)), 'tile');
  assert.equal(await text(await w.ask(`${bases[0]}/${other}`)), 'network', 'tiles that are not saved still load while there is a connection');
  assert.equal(await w.ask('https://alasky.cds.unistra.fr/Fermi/Color/properties'), null, 'maps that are not saved are left to the browser');
  w.net = dead;
  assert.equal((await w.ask(`${bases[1]}/${other}`)).status, 404); assert.equal(await text(await w.ask(record)), '[{}]');
  // With a connection, a mirror that is down must look down, or the viewer would pick it as the quickest.
  assert.equal(await w.ask(`${bases[1]}/properties`), 'failed');
  await w.list({ offline: true, maps: { [id]: { bases } } }); assert.equal(await text(await w.ask(`${bases[1]}/properties`)), 'props');
  assert.equal((await w.ask('https://alasky.cds.unistra.fr/MocServer/query?get=record&fmt=json&ID=*CDS%2FP%2FNVSS*')).type, 'error', 'never an HTTP error with a JSON body');
});
test('a newer version of a saved map is fetched past the saved copy', async () => {
  const id = 'CDS/P/NVSS', base = 'https://alasky.cds.unistra.fr/NVSS/intensity', w = worker(async () => new Response('network')); await w.install(); await w.list({ offline: false, maps: { [id]: { bases: [base] } } });
  await (await w.caches.open(`deepfield-map-v1:${id}`)).put(`/_maps/${id}/Norder1/Dir0/Npix3.jpg`, new Response('old'));
  assert.equal(await text(await w.ask(`${base}/Norder1/Dir0/Npix3.jpg`)), 'old'); assert.equal(await w.ask(`${base}/Norder1/Dir0/Npix3.jpg`, 'cors', 'reload'), null);
});

// ---------- Saving ----------
/** A stand-in archive with one map: orders 0 to 4, PNG, data only north of the equator. */
function archive() {
  const w = worker(dead), base = 'https://maps.example/north', a = { ...w, base, release: '2025-01-01', down: false, bad: () => false, room: Infinity, asked: [] }, png = new Uint8Array(1000).fill(1); png.set([0x89, 0x50, 0x4e, 0x47]);
  const real = { caches: globalThis.caches, fetch: globalThis.fetch, navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator') };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { serviceWorker: { controller: null, getRegistration: async () => null } } });
  globalThis.caches = { ...w.caches, open: async (n) => { const c = await w.caches.open(n); return n.startsWith('deepfield-map-') ? { ...c, put: async (k, r) => { if (/Norder/.test(k) && a.room-- <= 0) throw Object.assign(new Error('full'), { name: 'QuotaExceededError' }); return c.put(k, r); } } : c; } };
  globalThis.fetch = async (u) => {
    a.asked.push(u); if (a.down) throw new TypeError('Failed to fetch');
    if (u.includes('MocServer')) return Response.json([{ ID: 'TEST/P/north', hips_service_url: base, hips_order: '4' }]);
    const f = u.slice(base.length + 1); if (f === 'properties') return new Response(`hips_order = 4\nhips_tile_format = png fits\nhips_frame = equatorial\nhips_release_date = ${a.release}\n`);
    if (a.bad(f)) return new Response('<html>closed</html>'); if (f === 'Moc.fits') return new Response('SIMPLE  = T'); if (f.includes('Allsky')) return new Response(png);
    const [, o, p] = f.match(/^Norder(\d)\/Dir0\/Npix(\d+)\.png$/); return pixelCentre(+o, +p)[1] > -20 / 2 ** o ? new Response(png) : new Response('', { status: 404 });
  };
  a.save = async (want, signal = new AbortController().signal) => { const { saveMap } = await import('../public/js/offline.js'); return saveMap('TEST/P/north', { overview: false, area: null, label: { name: 'North', kind: 'radio' }, ...want }, { signal, gate: async () => {}, progress() {} }); };
  a.list = async () => { const r = await (await w.caches.open('deepfield-maps-v1')).match('/_maps/manifest.json'); return (await r.json()).maps['TEST/P/north'] || null; };
  a.held = async () => (await (await w.caches.open('deepfield-map-v1:TEST/P/north')).keys()).length;
  a.end = () => { globalThis.caches = real.caches; globalThis.fetch = real.fetch; Object.defineProperty(globalThis, 'navigator', real.navigator); };
  return a;
}
const NORTH = { name: 'North', ra: 40, dec: 50, radius: 2 };
test('saves an overview and a place, and says how it went', async () => {
  const a = archive(); try {
    const r = await a.save({ overview: true, area: NORTH }); assert.equal(r.state, 'saved'); const m = await a.list();
    assert.equal(m.overview.partial, undefined); assert.equal(m.areas[0].depth, 4); assert.equal(m.areas[0].partial, undefined); assert.equal(m.files, await a.held()); assert.ok(m.bytes >= (m.files - 3) * 1000 && m.files > 25); assert.equal(m.bases[0], a.base);
    const again = await a.save({ overview: true, area: NORTH }); assert.equal(again.state, 'saved'); assert.equal(again.bytes, 0, 'nothing that is held is fetched twice');
    // Nothing south of the equator, so the overview stays and no place is listed.
    assert.equal((await a.save({ area: { ...NORTH, name: 'South', dec: -60 } })).state, 'none'); assert.equal((await a.list()).areas.length, 1);
    const { forget } = await import('../public/js/offline.js'); await forget('TEST/P/north', NORTH); assert.equal((await a.list()).areas.length, 0); await forget('TEST/P/north', 'overview'); assert.equal(await a.list(), null); assert.equal(await a.held(), 0);
  } finally { a.end(); }
});
test('a save that goes wrong keeps what it has and never costs an earlier one', async () => {
  const a = archive(); try {
    a.down = true; await assert.rejects(a.save({ area: NORTH }), (e) => e.state === 'silent'); a.down = false;
    a.bad = (f) => /Norder4/.test(f); let r = await a.save({ area: NORTH }); assert.equal(r.state, 'part'); let m = await a.list(); assert.equal(m.areas[0].partial, true); assert.equal(m.areas[0].depth, 3);
    a.bad = () => false; r = await a.save({ area: NORTH }); assert.equal(r.state, 'saved'); m = await a.list(); assert.equal(m.areas.length, 1); assert.equal(m.areas[0].partial, undefined);
    const files = m.files; a.room = 3; r = await a.save({ overview: true, area: NORTH }); assert.equal(r.state, 'full'); m = await a.list(); assert.equal(m.areas[0].depth, 4); assert.equal(m.areas[0].partial, undefined); assert.equal(m.overview.partial, true); assert.equal(m.files, files + 3); a.room = Infinity;
    const stop = new AbortController(); stop.abort(); await assert.rejects(a.save({ overview: true }, stop.signal)); assert.equal((await a.list()).areas.length, 1);
    // A newer version of the map replaces every tile; what was asked for in less detail keeps its finer tiles.
    await a.save({ overview: true, area: { ...NORTH, ra: 90 } }); a.release = '2026-01-01'; a.asked.length = 0; r = await a.save({ area: { ...NORTH, detail: 2 } }); m = await a.list(); assert.equal(m.release, '2026-01-01'); const mine = m.areas.find((x) => x.ra === NORTH.ra), other = m.areas.find((x) => x.ra === 90); assert.equal(mine.depth, 4); assert.equal(mine.partial, undefined); assert.ok(a.asked.filter((u) => /Norder4/.test(u)).length > 5);
    assert.equal(other.partial, true, 'other places of the same map are marked as out of date'); assert.equal(m.overview.partial, true);
  } finally { a.end(); }
});
