import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { pixelAt, pixelCentre, discPixels, tilesFor, tilesUnder, tileIn, tileCount, tilePath, readMoc, covers } from '../public/js/healpix.js';
import { galactic } from '../public/js/astro.js';
import { estimate, needed, weigh, genuine, sharpness, MOST, saveMap, forget, recount } from '../public/js/offline.js';
import { heldAt, bestAt, ranked, aged } from '../public/js/offline-boot.js';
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

test('reads what a map covers from its own file', () => {
  const file = gunzipSync(Buffer.from(JSON.parse(readFileSync(at('./healpix-truth.json'), 'utf8')).moc, 'base64')), moc = readMoc(new Uint8Array(file).buffer);
  // ASKAP's RACS mid, which reaches from the south pole to declination +49.
  assert.equal(moc.gal, false); for (const [ra, dec, want] of [[201.365, -43.019, true], [0, 0, true], [359.99, -89.9, true], [120, 45, true], [37.95, 89.26, false], [200, 60, false]]) assert.equal(covers(moc, ra, dec), want, `${ra}, ${dec}`);
  // A wide view that reaches into the covered part does show something.
  assert.equal(covers(moc, 200, 60, 5), false); assert.equal(covers(moc, 200, 60, 20), true); assert.equal(covers(moc, 37.95, 89.26, 0.8), false);
  assert.equal(readMoc(new TextEncoder().encode('<!DOCTYPE html>'.padEnd(9000)).buffer), null, 'a web page in its place is not taken for one'); assert.equal(readMoc(new ArrayBuffer(0)), null);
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
});
test('without the map that was asked for, shows one that is not black there', async () => {
  const whole = { depth: 1 }, place = { ...CEN, depth: 8 }, maps = { chandra: { kind: 'xray', sky: 0.02, overview: whole, areas: [{ ...place, depth: 11 }] }, wise: { kind: 'infrared', sky: 1, overview: whole, areas: [place] }, racs: { kind: 'radio', sky: 0.88, overview: whole, areas: [] }, empty: { kind: 'gamma', sky: 1, overview: null, areas: [] } };
  const order = (kind) => ranked(maps, CEN.ra, CEN.dec, kind).map((x) => x.id);
  assert.deepEqual(order('gamma'), ['wise', 'racs', 'chandra', 'empty'], 'maps of small patches come last, however sharp, and a map with nothing here is no use');
  assert.equal(order('radio')[0], 'racs', 'the same kind of light comes first'); assert.equal(order('xray')[0], 'chandra'); assert.equal((await bestAt(maps, CEN.ra, CEN.dec)).id, 'wise'); assert.equal(await bestAt({}, 0, 0), null);
});
test('says how old the answers on a page are', () => {
  const one = '2026-12-28T10:15:00.000Z', two = '2026-12-30T10:15:00.000Z';
  assert.equal(aged([], 'server'), null); assert.match(aged([one, one], 'server'), /server cannot be reached.*saved on December 28, 2026/); assert.match(aged([one, two], 'device'), /^No connection\. Some of .*oldest part on December 28, 2026/);
  assert.match(aged([one], 'switch'), /^“Work offline” is on/); assert.match(aged([one], null), /^The connection is back/); assert.match(aged([one], 'device', true), /^The archive records on this page were saved on December 28/);
});
test('counts what is held for each part of a map', () => {
  const file = (o, p) => [tilePath(o, p, 'png'), 100], map = { min: 0, order: 8, frame: 'equatorial', overview: { depth: -1, want: 1 }, areas: [{ ...CEN, want: 8 }] }, here = tilesFor(CEN.ra, CEN.dec, 0.5, 8)[0];
  const files = [['properties', 9], ['Norder3/Allsky.png', 1000], file(0, 11), file(1, 3), file(8, here)]; assert.equal(weigh(map, 'overview', files), 1200); assert.equal(weigh(map, map.areas[0], files), tilesFor(CEN.ra, CEN.dec, 0.5, 0).includes(11) ? 200 : 100);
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
  // Planck's own description is wrong, so the viewer is told what the map is like, and never asks for the tiles that turn out black.
  const planck = STOPS.find((x) => x.as), row = SAVEABLE.find((m) => m.id === planck.id); let told = null; layer({ imageHiPS: (id, o) => { told = { id, ...o }; } }, planck);
  assert.equal(told.maxOrder, row.cap); assert.equal(row.order, row.cap); assert.equal(row.low, row.cap, 'its overview holds all of it'); assert.match(told.id, /^https:/);
  delete globalThis.location;
});
test('the API lists the maps and checks the position it is given', async () => {
  const ask = async (q) => { const r = await handle(new Request(`http://localhost/api/${q}`)); return [r.status, await r.json()]; };
  const [status, list] = await ask('offlinemaps'); assert.equal(status, 200); assert.equal(list.length, SAVEABLE.length);
  assert.equal((await ask('offlinecover?ra=400&dec=0'))[0], 400); assert.equal((await ask('offlinecover?ra=10&dec=0&r=99'))[0], 400);
});

// ---------- The service worker ----------
const timer = setTimeout, FASTER = 50;
/**
 * Runs public/sw.js with stand-ins for the browser's cache, network and open pages. Waiting times are divided by 50.
 * Every load of the page is a client of its own, as in a browser; other requests come from the last one loaded.
 */
function worker(net) {
  const stores = new Map(), on = {}, calls = [], waits = [], key = (r) => { const u = new URL(typeof r === 'string' ? r : r.url, 'http://localhost'); return u.pathname + u.search; };
  const cache = () => { const m = new Map(); return { m, match: async (r) => m.get(key(r))?.clone(), put: async (r, x) => { m.delete(key(r)); m.set(key(r), x); }, keys: async () => [...m.keys()].map((k) => ({ url: `http://localhost${k}` })), matchAll: async () => [...m.values()].map((x) => x.clone()), delete: async (r) => m.delete(key(r)) }; };
  const caches = { open: async (n) => stores.get(n) || stores.set(n, cache()).get(n), keys: async () => [...stores.keys()], delete: async (n) => stores.delete(n) };
  const w = { stores, caches, calls, net, navigator: { onLine: true }, pages: new Map(), page: '', told: [], opened: [] };
  const client = (id, url) => ({ id, url, type: 'window', postMessage: (d) => w.told.push(d), navigate: async (u) => { w.opened.push(u); } });
  const box = vm.createContext({ self: { addEventListener: (k, f) => { on[k] = f; }, skipWaiting: async () => {}, clients: { claim: async () => {}, get: async (id) => w.pages.get(id), matchAll: async () => [...w.pages.values()] }, location: { origin: 'http://localhost' } }, caches, navigator: w.navigator, URL, Response, Headers, Blob, Uint8Array, AbortSignal, console, clearTimeout, setTimeout: (f, ms, ...a) => timer(f, ms / FASTER, ...a),
    fetch: async (r) => { const url = new URL(typeof r === 'string' ? r : r.url, 'http://localhost').href; calls.push(url); const x = await w.net(url); Object.defineProperty(x, 'type', { value: 'basic' }); return x; } });
  vm.runInContext(readFileSync(new URL('sw.js', PUBLIC), 'utf8'), box);
  const event = (more) => ({ waitUntil: (p) => waits.push(p), ...more });
  w.settle = async () => { while (waits.length) await waits.shift(); };
  w.files = vm.runInContext('FILES', box);
  w.install = async () => { on.install(event()); await w.settle(); on.activate(event()); await w.settle(); calls.length = 0; };
  w.message = (data, ports = []) => on.message(event({ data, ports }));
  w.list = async (m) => { (await caches.open('deepfield-maps-v1')).m.set('/_maps/manifest.json', Response.json(m)); w.message({ type: 'changed' }); await w.settle(); };
  /** The worker's answer, or null when it leaves the request to the browser. */
  w.ask = async (url, mode = 'cors', cache = 'default') => {
    let answer = null; const full = new URL(url, 'http://localhost').href, nav = mode === 'navigate'; if (nav) { w.page = `load ${w.pages.size + 1}`; w.pages.set(w.page, client(w.page, `${full}#/hunt`)); }
    on.fetch(event({ request: { method: 'GET', url: full, mode, cache }, clientId: nav ? '' : w.page, resultingClientId: nav ? w.page : '', respondWith: (p) => { answer = Promise.resolve(p).catch(() => 'failed'); } })); const t = Date.now(), r = await answer; w.took = Date.now() - t; if (!w.busy) await w.settle(); return r;
  };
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
  w.net = async () => new Response('three'); assert.equal(await text(await w.ask('/', 'navigate')), 'three'); assert.deepEqual(w.opened, []);
  assert.equal(await w.ask('/robots.txt'), null, 'other addresses are left to the browser');
});
test('a slow network does not keep anyone waiting', async () => {
  const w = worker(async () => new Response('saved')); await w.install(); w.net = () => new Promise((ok) => { setTimeout(ok, 600, new Response('saved')); });
  assert.equal(await text(await w.ask('/', 'navigate')), 'saved'); assert.ok(w.took < 450, `answered after ${w.took} ms, before the network did`);
  w.calls.length = 0; assert.equal(await text(await w.ask('/js/sky.js')), 'saved'); assert.deepEqual(w.calls, [], 'the rest of that page load does not wait again');
});
/** A page load in which files arrive at different speeds. slow: path -> milliseconds, or 'never'. Resolves with path -> what the page got. */
async function pageLoad(w, version, slow, paths = ['/js/main.js', '/js/dom.js', '/js/sky.js']) {
  w.net = async (u) => { const p = new URL(u).pathname, t = slow[p] ?? 0; if (t === 'never') throw new TypeError('Failed to fetch'); await new Promise((ok) => { timer(ok, t / FASTER); }); return new Response(`${version} ${p}`); };
  w.busy = true; const got = { '/': await text(await w.ask('/', 'navigate')) }; await Promise.all(paths.map(async (p) => { got[p] = await text(await w.ask(p)); })); w.busy = false; await w.settle(); return got;
}
test('one page never keeps a mixture of old and new files', async () => {
  const fresh = async () => { const w = worker(async (u) => new Response(`one ${new URL(u).pathname}`)); await w.install(); return w; }, whole = (got) => new Set(Object.values(got).map((x) => x.split(' ')[0])).size === 1;
  // After an update, a file that takes longer than the others is waited for.
  let w = await fresh(), got = await pageLoad(w, 'two', { '/js/dom.js': 3600 }); assert.ok(whole(got), JSON.stringify(got)); assert.equal(got['/js/dom.js'], 'two /js/dom.js'); assert.deepEqual(w.opened, []);
  // One that never arrives is taken from the saved copy, and the page is then opened again from that copy alone, on the same page of the app.
  w = await fresh(); got = await pageLoad(w, 'two', { '/js/dom.js': 'never' }); assert.equal(got['/js/dom.js'], 'one /js/dom.js'); assert.deepEqual(w.opened, ['/?saved#/hunt']);
  w.calls.length = 0; w.busy = true; for (const p of ['/?saved', '/js/main.js', '/js/dom.js', '/js/sky.js']) assert.match(await text(await w.ask(p, p === '/?saved' ? 'navigate' : 'cors')), /^one /); assert.deepEqual(w.calls, []); w.busy = false;
  // The same when the new file is the late one: here the page itself is quick and unchanged, and one newer file slips in after another was replaced.
  w = await fresh(); w.net = async (u) => { const p = new URL(u).pathname; await new Promise((ok) => { timer(ok, { '/js/dom.js': 9000, '/js/sky.js': 2900 }[p] / FASTER || 0); }); return new Response(`${p === '/js/sky.js' || p === '/js/dom.js' ? 'two' : 'one'} ${p}`); };
  w.busy = true; await w.ask('/', 'navigate'); const late = w.ask('/js/dom.js'); await new Promise((ok) => { timer(ok, 500 / FASTER); }); const next = w.ask('/js/sky.js'); assert.equal(await text(await late), 'one /js/dom.js'); assert.equal(await text(await next), 'two /js/sky.js'); w.busy = false; await w.settle(); assert.deepEqual(w.opened, ['/?saved#/hunt']);
  // Without an update nothing is waited for or opened again.
  w = await fresh(); got = await pageLoad(w, 'one', { '/js/dom.js': 9000 }); assert.ok(whole(got)); assert.deepEqual(w.opened, []);
});
test('the saved copy of the app stays whole when an update cannot be fetched in full', async () => {
  const w = worker(async (u) => new Response(`one ${new URL(u).pathname}`)); await w.install(); const shell = w.stores.get('deepfield-shell-v1').m;
  w.net = async (u) => { const p = new URL(u).pathname; if (p === '/js/wcs.js') throw new TypeError('Failed to fetch'); return new Response(`two ${p}`); }; assert.equal(await text(await w.ask('/js/sky.js')), 'two /js/sky.js');
  for (const f of FILES) assert.match(await shell.get(f).clone().text(), /^one /, f);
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
test('tells the page how old an answer is, and when the server is back', async () => {
  const say = (ago = 0, cache = 'public, max-age=900') => async () => new Response('{"list":[]}', { headers: { 'content-type': 'application/json', 'cache-control': cache, date: new Date(Date.now() - ago).toUTCString() } });
  const w = worker(say()); await w.install(); await w.ask('/', 'navigate'); const list = '/api/transients?days=21', heard = async (u) => { w.told.length = 0; await w.ask(u); assert.equal(w.told.length, 1); return { ...w.told[0] }; }, near = (iso, ago = 0) => Math.abs(Date.now() - ago - Date.parse(iso)) < 5000;
  assert.deepEqual(await heard(list), { type: 'answer', key: list, saved: null, kept: false, away: null });
  w.net = dead; let m = await heard(list); assert.equal(m.away, 'failed'); assert.ok(m.kept && near(m.saved));
  m = await heard('/api/transients?days=7'); assert.deepEqual([m.saved, m.away], [null, 'failed'], 'nothing old is shown, but the server is gone');
  assert.equal((await heard('/api/archives')).saved, null, 'the list of archives is part of the app and does not go out of date');
  // The browser's own store answers for a server that is gone: that is an old answer, and no sign of life.
  w.net = say(600e3); m = await heard(list); assert.ok(near(m.saved, 600e3)); assert.deepEqual([m.kept, m.away], [false, 'failed']); w.net = dead; m = await heard(list); assert.ok(m.kept && near(m.saved, 600e3), 'stored later, but dated when it was written');
  w.net = say(0, 'public, max-age=5'); assert.equal((await heard('/api/dsn')).away, null); w.net = dead; await heard(list); w.net = say(); m = await heard(list); assert.deepEqual([m.saved, m.away], [null, null]);
  await w.list({ offline: true, maps: {} }); assert.ok((await heard(list)).kept);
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
const ID = 'TEST/P/north';
/**
 * A stand-in archive with one map on two servers: orders 0 to 4, PNG, data only north of the equator. The downloader reaches it through the
 * worker, as in a browser, so that what the worker makes of a lost connection is tested too.
 */
async function archive() {
  const w = worker(dead), png = new Uint8Array(1000).fill(1); png.set([0x89, 0x50, 0x4e, 0x47]); await w.caches.open('deepfield-shell-v1');
  const a = { w, base: 'https://maps.example/north', mirror: 'https://mirror.example/north', release: '2025-01-01', down: false, bad: () => null, room: Infinity, asked: [], lost: 0, cut: null, empty: false, mute: false, onTile: null };
  const real = { caches: globalThis.caches, fetch: globalThis.fetch, MessageChannel: globalThis.MessageChannel, setTimeout: globalThis.setTimeout, navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator') };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { serviceWorker: { controller: { postMessage: (data, ports) => w.message(data, ports) }, getRegistration: async () => null } } });
  globalThis.MessageChannel = class { constructor() { this.port1 = {}; this.port2 = { postMessage: (data) => this.port1.onmessage?.({ data }) }; } };
  globalThis.setTimeout = (f, ms, ...x) => timer(f, ms / FASTER, ...x);
  globalThis.caches = { ...w.caches, open: async (n) => { const c = await w.caches.open(n); return n.startsWith('deepfield-map-') ? { ...c, put: async (k, r) => { if (/Norder/.test(k) && a.room-- <= 0) throw Object.assign(new Error('full'), { name: 'QuotaExceededError' }); return c.put(k, r); } } : c; } };
  a.has = (f) => { if (a.empty) return false; const [, o, p] = f.match(/^Norder(\d)\/Dir0\/Npix(\d+)\.png$/); return +p < 12 * 4 ** o && pixelCentre(+o, +p)[1] > -20 / 2 ** o; };
  w.net = async (u) => {
    a.asked.push(u); if (/Npix/.test(u) && a.cut && a.asked.filter((x) => /Npix/.test(x)).length > a.cut.after) { a.lost = Date.now() + a.cut.ms / FASTER; a.cut = null; }
    if (a.down || Date.now() < a.lost) throw new TypeError('Failed to fetch'); await new Promise((ok) => { timer(ok, 1); }); if (Date.now() < a.lost) throw new TypeError('Failed to fetch');
    if (u.includes('MocServer')) return Response.json([{ ID, hips_service_url: a.base, hips_service_url_1: a.mirror, hips_order: '4' }]);
    const base = [a.base, a.mirror].find((b) => u.startsWith(b)), f = u.slice(base.length + 1); if (f === 'properties') return new Response(`hips_order = 4\nhips_order_min = 0\nhips_tile_format = png fits\nhips_frame = equatorial\nhips_release_date = ${a.release}\n`);
    const wrong = a.bad(f, base); if (wrong) return wrong; if (f === 'Moc.fits') return new Response('SIMPLE  = T'); if (f.includes('Allsky')) return new Response(png);
    if (a.mute && base === a.base && !a.has(f)) throw new TypeError('Failed to fetch');   // its "no such file" is not for web pages to read
    a.onTile?.(f); return a.has(f) ? new Response(png) : new Response('', { status: 404 });
  };
  globalThis.fetch = async (u, { cache = 'default', signal } = {}) => {
    const gaveUp = () => Object.assign(new Error('aborted'), { name: 'AbortError' }); if (signal?.aborted) throw gaveUp();
    w.busy = true; const answer = (async () => { const r = await w.ask(u, 'cors', cache); if (r === 'failed') throw new TypeError('Failed to fetch'); return r || w.net(u); })();
    return Promise.race([answer, new Promise((_, no) => { signal?.addEventListener('abort', () => no(gaveUp()), { once: true }); })]);
  };
  a.save = (want, signal = new AbortController().signal) => saveMap(ID, { overview: false, area: null, label: { name: 'North', kind: 'radio' }, ...want }, { signal, gate: async () => {}, progress() {} });
  a.list = async () => { const r = await (await w.caches.open('deepfield-maps-v1')).match('/_maps/manifest.json'); return (await r.json()).maps[ID] || null; };
  a.files = async () => (await (await w.caches.open(`deepfield-map-v1:${ID}`)).keys()).map((k) => k.url.split(`${ID}/`)[1]);
  /** Tiles down to the depth that the list claims for each place, which the archive has and the browser has not. */
  a.holes = async () => { const held = new Set(await a.files()), out = []; for (const x of (await a.list())?.areas || []) for (let o = 0; o <= x.depth; o++) for (const p of tilesFor(x.ra, x.dec, x.radius, o)) { const f = tilePath(o, p, 'png'); if (a.has(f) && !held.has(f)) out.push(f); } return out; };
  a.end = () => { for (const k of ['caches', 'fetch', 'MessageChannel', 'setTimeout']) globalThis[k] = real[k]; Object.defineProperty(globalThis, 'navigator', real.navigator); };
  return a;
}
const withArchive = (f) => async () => { const a = await archive(); try { await f(a); } finally { a.end(); } };
const NORTH = { name: 'North', ra: 40, dec: 50, radius: 2 }, WIDE = { ...NORTH, radius: 8 }, html = () => new Response('<html>closed</html>');
test('saves an overview and a place, and says how it went', withArchive(async (a) => {
  const r = await a.save({ overview: true, area: NORTH }); assert.equal(r.state, 'saved'); const m = await a.list(), held = (await a.files()).length;
  assert.equal(m.overview.partial, undefined); assert.equal(m.areas[0].depth, 4); assert.equal(m.areas[0].partial, undefined); assert.equal(m.files, held); assert.ok(m.bytes >= (m.files - 3) * 1000 && m.files > 25); assert.equal(m.bases[0], a.base); assert.deepEqual(await a.holes(), []);
  const again = await a.save({ overview: true, area: NORTH }); assert.equal(again.state, 'saved'); assert.equal(again.bytes, 0, 'nothing that is held is fetched twice');
  // Nothing south of the equator, so the overview stays and no place is listed.
  assert.equal((await a.save({ area: { ...NORTH, name: 'South', dec: -60 } })).state, 'none'); assert.equal((await a.list()).areas.length, 1);
  await forget(ID, NORTH); assert.equal((await a.list()).areas.length, 0); await forget(ID, 'overview'); assert.equal(await a.list(), null); assert.equal((await a.files()).length, 0);
}));
test('a save that goes wrong keeps what it has and never costs an earlier one', withArchive(async (a) => {
  a.down = true; await assert.rejects(a.save({ area: NORTH }), (e) => e.state === 'silent'); a.down = false;
  a.bad = (f) => /Norder4/.test(f) && html(); let r = await a.save({ area: NORTH }); assert.equal(r.state, 'part'); let m = await a.list(); assert.equal(m.areas[0].partial, true); assert.equal(m.areas[0].depth, 3);
  a.bad = () => null; r = await a.save({ area: NORTH }); assert.equal(r.state, 'saved'); m = await a.list(); assert.equal(m.areas.length, 1); assert.equal(m.areas[0].partial, undefined);
  const files = m.files; a.room = 3; r = await a.save({ overview: true, area: NORTH }); assert.equal(r.state, 'full'); m = await a.list(); assert.equal(m.areas[0].depth, 4); assert.equal(m.areas[0].partial, undefined); assert.equal(m.overview.partial, true); assert.equal(m.files, files + 3); a.room = Infinity;
  const stop = new AbortController(); stop.abort(); await assert.rejects(a.save({ overview: true }, stop.signal)); assert.equal((await a.list()).areas.length, 1);
  // A newer version of the map replaces every tile; what was asked for in less detail keeps its finer tiles.
  await a.save({ overview: true, area: { ...NORTH, ra: 90 } }); a.release = '2026-01-01'; a.asked.length = 0; r = await a.save({ area: { ...NORTH, detail: 2 } }); m = await a.list(); assert.equal(m.release, '2026-01-01'); const mine = m.areas.find((x) => x.ra === NORTH.ra), other = m.areas.find((x) => x.ra === 90); assert.equal(mine.depth, 4); assert.equal(mine.partial, undefined); assert.ok(a.asked.filter((u) => /Norder4/.test(u)).length > 5);
  assert.equal(other.partial, true, 'other places of the same map are marked as out of date'); assert.equal(m.overview.partial, true);
}));
// A drop of a moment is made good; a longer one is reported. Neither may ever read as "this map has nothing here", or as "saved" over holes.
for (const [when, after] of [['at the start', 1], ['half-way', 14], ['near the end', 34]]) for (const [how, ms] of [['is reset once', 0.5 * FASTER], ['drops for two seconds', 2000], ['drops for good', 1e9]]) test(`the connection ${how} ${when} of a save`, withArchive(async (a) => {
  a.cut = { after, ms }; const r = await a.save({ area: WIDE }).catch((e) => ({ state: e.state })), m = await a.list(); assert.ok(a.lost, 'the connection did drop');
  if (ms < 1e6) { assert.equal(r.state, 'saved'); assert.equal(m.areas[0].partial, undefined); assert.equal(m.areas[0].depth, 4); } else { assert.ok(['part', 'silent'].includes(r.state), r.state); if (m) assert.equal(m.areas[0].partial, true); }
  assert.deepEqual(await a.holes(), []); a.lost = 0; assert.equal((await a.save({ area: WIDE })).state, 'saved'); assert.deepEqual(await a.holes(), []); assert.equal((await a.list()).areas[0].depth, 4);
}));
for (const [how, set] of [['connection', (a) => { a.down = true; }], ['device', (a) => { a.down = true; a.w.navigator.onLine = false; }]]) test(`losing the ${how} during a second save keeps the first`, withArchive(async (a) => {
  assert.equal((await a.save({ overview: true, area: { ...NORTH, detail: 1 } })).state, 'saved'); const before = await a.files(); assert.equal((await a.list()).areas[0].depth, 3);
  a.bad = (f) => { if (/Norder4/.test(f)) set(a); return null; }; const r = await a.save({ area: NORTH }); assert.ok(['part', 'silent'].includes(r.state), r.state); let m = await a.list(), held = await a.files();
  assert.ok(before.every((f) => held.includes(f)), 'every file of the first save is still there'); assert.equal(m.areas[0].depth, 3); assert.equal(m.areas[0].want, 4); assert.equal(m.overview.partial, undefined); assert.deepEqual(await a.holes(), []);
  // The same with a newer version of the map, where nothing of the first save counts any more.
  a.down = false; a.w.navigator.onLine = true; a.release = '2026-01-01'; a.bad = (f) => { if (f === 'Moc.fits') set(a); return null; }; await a.save({ area: NORTH }).catch(() => {}); m = await a.list(); held = await a.files(); assert.ok(before.every((f) => held.includes(f))); assert.equal(m.areas[0].depth, 3); assert.equal(m.areas[0].partial, true); assert.equal(m.overview.depth, 1);
}));
test('an error from the archive is not taken for an empty map', withArchive(async (a) => {
  const tile = tilePath(4, tilesFor(NORTH.ra, NORTH.dec, NORTH.radius, 4)[3], 'png');
  for (const status of [403, 500, 503]) { a.bad = (f) => f === tile && new Response('', { status }); const r = await a.save({ area: NORTH }); assert.equal(r.state, 'part', `one tile answers ${status}`); assert.match(r.message, /^1 of/); assert.equal((await a.list()).areas[0].partial, true); await forget(ID); }
  a.bad = (f) => /Npix/.test(f) && new Response('', { status: 503 }); const r = await a.save({ area: NORTH }).catch((e) => e); assert.notEqual(r.state, 'none'); assert.notEqual(r.state, 'saved'); await forget(ID);
  // A mirror that lacks a file says nothing about the archive, which has it but is slow to say so.
  let first = true; a.bad = (f, base) => { if (f !== tile) return null; if (base === a.mirror) return new Response('', { status: 404 }); if (first) { first = false; return new Response('', { status: 503 }); } return null; };
  assert.equal((await a.save({ area: NORTH })).state, 'saved'); assert.deepEqual(await a.holes(), []);
}));
test('a server whose "no such file" cannot be read is not mistaken for a lost connection', withArchive(async (a) => {
  // At the edge of what the map covers, some tiles exist and some do not. Chandra's and MAXI's own servers are like this; their mirrors are not.
  const edge = { ...NORTH, dec: 1, radius: 8 }; a.mute = true; const r = await a.save({ area: edge }), m = await a.list(); assert.equal(r.state, 'saved', r.message); assert.equal(m.bases[0], a.mirror); assert.ok(m.bases.includes(a.base)); assert.deepEqual(await a.holes(), []);
  assert.ok(tilesFor(edge.ra, edge.dec, edge.radius, 4).some((p) => !a.has(tilePath(4, p, 'png')))); assert.equal((await a.save({ area: { ...NORTH, dec: -60 } })).state, 'none');
}));
test('an earlier copy outlives a map that has since been emptied or an archive that hangs', withArchive(async (a) => {
  await a.save({ area: NORTH }); const before = await a.files(); a.empty = true; a.release = '2026-01-01'; const r = await a.save({ area: NORTH }); assert.equal(r.state, 'none'); assert.match(r.message, /saved earlier is kept/); assert.equal((await a.list()).areas.length, 1); assert.ok((await a.files()).length >= before.length);
  // 26 tiles that each take half a minute to fail, twice, four at a time, would be six minutes.
  a.empty = false; a.release = '2027-01-01'; const net = a.w.net; a.w.net = (u) => (/Norder4/.test(u) ? new Promise(() => {}) : net(u)); const t = Date.now(), hung = await a.save({ area: WIDE }); assert.equal(hung.state, 'part'); assert.ok(Date.now() - t < 150000 / FASTER, `gives up after ${Date.now() - t} ms`); assert.equal((await a.list()).areas.find((x) => x.radius === 2).depth, 4);
}));
test('a map removed while it is being saved is not called saved', withArchive(async (a) => {
  let n = 0; a.onTile = () => { if (++n === 12) a.w.caches.open('deepfield-maps-v1').then((c) => c.put('/_maps/manifest.json', Response.json({ version: 1, offline: false, maps: {} }))); };
  const r = await a.save({ area: NORTH }); assert.equal(r.state, 'stopped'); assert.match(r.message, /removed/); assert.equal(await a.list(), null); assert.ok(!a.w.stores.has(`deepfield-map-v1:${ID}`), 'and nothing is left behind');
}));
test('a save cut short by closing the tab is counted when the page opens again', withArchive(async (a) => {
  await a.save({ overview: true, area: NORTH }); const c = await a.w.caches.open('deepfield-maps-v1'), m = await (await c.match('/_maps/manifest.json')).json(), x = m.maps[ID], { files, bytes } = x;
  Object.assign(x, { files: 0, bytes: 0, overview: { ...x.overview, depth: -1, partial: true, bytes: 0 } }); Object.assign(x.areas[0], { depth: -1, partial: true, bytes: 0 }); await c.put('/_maps/manifest.json', Response.json(m));
  await recount(); const now = await a.list(); assert.equal(now.files, files); assert.equal(now.bytes, bytes); assert.ok(now.overview.bytes > 30000 && now.areas[0].bytes >= 10000 && now.areas[0].bytes < now.overview.bytes, JSON.stringify(now)); assert.equal(now.areas[0].partial, true);
}));
test('a map whose finest tiles are faulty is saved without them, and says so to the viewer', withArchive(async (a) => {
  const r = await a.save({ overview: true, low: 3, cap: 3, area: NORTH }); assert.equal(r.state, 'saved'); assert.equal(a.asked.filter((u) => /Norder4/.test(u)).length, 0); const m = await a.list(), c = await a.w.caches.open(`deepfield-map-v1:${ID}`);
  assert.equal(m.order, 3); assert.equal(m.areas[0].partial, undefined); assert.match(await (await c.match(`/_maps/${ID}/properties`)).text(), /^hips_order = 3\nhips_order_min = 0$/m); assert.equal((await (await c.match(`/_maps/${ID}/record.json`)).json())[0].hips_order, '3');
}));
