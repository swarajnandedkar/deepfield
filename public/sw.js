// Service worker: lets Deepfield open, and show saved sky maps, without a connection.
//   App files      network first. The saved copy steps in when the network fails or takes over 3 seconds, or when "Work offline" is on.
//   /api/ answers  network first. The last good answer steps in when there is no connection.
//   Saved maps     kept under made-up paths on this origin, /_maps/<map ID>/<file>, so that every mirror of a map finds the same copy.
// The page saves maps (public/js/offline.js); this file only reads them. With nothing saved and a working connection it stays out of the way.

// Every file the app needs, so that it can open without a connection. Add new modules, workers, styles and data files here:
// test/offline.test.mjs walks the app and fails when one is missing.
const FILES = [
  '/', '/app.css', '/icon.svg',
  '/css/hunt.css', '/css/lab.css', '/css/movers.css', '/css/offline.css', '/css/planets.css', '/css/watch.css',
  '/js/alerts.js', '/js/astro.js', '/js/changes.js', '/js/charts.js', '/js/dom.js', '/js/epochs.js', '/js/exoplanets.js', '/js/filters.js', '/js/frames.js',
  '/js/gallery.js', '/js/healpix.js', '/js/hunt.js', '/js/known.js', '/js/main.js', '/js/missions.js', '/js/movers.js', '/js/object.js', '/js/offline-boot.js',
  '/js/offline.js', '/js/orbits.js', '/js/planets.js', '/js/planner.js', '/js/query.js', '/js/sky.js', '/js/sources.js', '/js/surveys.js', '/js/tags.js',
  '/js/timeline.js', '/js/tools.js', '/js/viewer.js', '/js/watch.js', '/js/wcs.js',
  '/vendor/aladin/aladin.js', '/data/objects.json',
];
// Small answers that never change much and that the Sky and Offline pages need to start.
const WARM = ['/api/archives', '/api/offlinemaps'];

const SHELL = 'deepfield-shell-v1', API = 'deepfield-api-v1', MAPS = 'deepfield-maps-v1', MAP = 'deepfield-map-v1:', LIST = '/_maps/manifest.json';
const PATIENCE = 3000, KEEP = 300, KEEP_BYTES = 60e6, BIG = 8e6;   // milliseconds; how many /api/ answers to keep, how much room they may take, and the largest one kept
const LOGGER = 'https://alasky.unistra.fr/cgi/AladinLiteLogger/';   // the viewer reports each start here, with the page's address and the position looked at
const REGISTRY = ['https://alasky.cds.unistra.fr/MocServer/query', 'https://alaskybis.cds.unistra.fr/MocServer/query'];
const LOOSE = { ignoreVary: true };

// ---------- What is saved ----------
// The worker is stopped whenever it is idle, so the list of saved maps and the "Work offline" switch live in the cache, not in memory.
const NOTHING = { offline: false, maps: {} };
let now = null, reading = null;
const load = () => (reading ||= caches.open(MAPS).then((c) => c.match(LIST)).then((r) => (r ? r.json() : NOTHING)).catch(() => NOTHING).then((s) => (now = s)));
load();
// Set when this app's own address last failed or was too slow, so that one page load takes all its files from the same place.
let away = null;   // { at, why: 'failed' | 'slow' }

self.addEventListener('install', (e) => e.waitUntil(saveShell().then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  // Old copies of the app go. Saved maps and answers outlive every update.
  for (const k of await caches.keys()) if (k.startsWith('deepfield-shell-') && k !== SHELL) await caches.delete(k);
  const shell = await caches.open(SHELL);
  for (const k of await shell.keys()) if (!FILES.includes(new URL(k.url).pathname)) await shell.delete(k);
  await self.clients.claim();
  await Promise.allSettled(WARM.map(async (p) => { const c = await caches.open(API); if (await c.match(p, LOOSE)) return; const r = await fetch(p); if (r.ok) await keep(p, r); }));
})()));
self.addEventListener('message', (e) => {
  const reply = (x) => e.ports[0]?.postMessage(x), type = e.data?.type;
  if (type === 'changed') { reading = null; e.waitUntil(load().then(() => reply({ ok: true }))); }   // the page has written a new list
  if (type === 'claim') e.waitUntil(self.clients.claim().then(() => reply({ ok: true })));   // a page reloaded past the worker (Shift and reload) asks for it back
  if (type === 'state') e.waitUntil(load().then((s) => reply({ offline: s.offline, away: away?.why || null })));
});

// ---------- App files ----------
/** Fetch every file, then store them together, so that the saved copy is never half one version and half another. */
async function saveShell() {
  const got = await Promise.all(FILES.map(async (f) => { const r = await fetch(f, { cache: 'no-cache' }); if (!r.ok) throw new Error(`${f} answered with HTTP ${r.status}`); return [f, r]; }));
  const c = await caches.open(SHELL); await Promise.all(got.map(([f, r]) => c.put(f, r)));
}
let renewing = null;
/** Keep the newest copy of a file. If one has changed the app was updated, so fetch the rest again as well. */
async function renew(path, fresh, old) {
  const tag = (r) => r?.headers.get('etag'); if (tag(fresh) && tag(fresh) === tag(old)) return;
  const c = await caches.open(SHELL), body = await fresh.arrayBuffer();
  if (old) { const a = new Uint8Array(body), b = new Uint8Array(await old.arrayBuffer()); if (a.length === b.length && a.every((x, i) => x === b[i])) return; }
  await c.put(path, new Response(body, { headers: fresh.headers }));
  if (old) await (renewing ||= saveShell().catch(() => { /* the next page load tries again */ }).finally(() => { renewing = null; }));
}
async function appFile(e, path) {
  const s = await load(), old = await (await caches.open(SHELL)).match(path, LOOSE), page = e.request.mode === 'navigate';
  if (s.offline && old) return old;
  // Once a page has opened from the saved copy, its other files should come from there too, without waiting 3 seconds for each.
  if (old && !page && away && Date.now() - away.at < 30000) return old;
  const ask = fetch(e.request).then((r) => { if (r.ok && r.type === 'basic' && !r.redirected) e.waitUntil(renew(path, r.clone(), old?.clone())); return r; });
  if (!old) return ask;
  let bell; const late = new Promise((ok) => { bell = setTimeout(ok, PATIENCE, 'slow'); }), r = await Promise.race([ask, late]).catch(() => 'failed'); clearTimeout(bell);
  if (typeof r !== 'string' && r.status < 500) { if (page) away = null; return r; }
  e.waitUntil(ask.catch(() => { /* already answered from the saved copy */ }));
  away = { at: Date.now(), why: r === 'slow' ? 'slow' : 'failed' };
  return old;
}

// ---------- Answers from the app's own server ----------
// The app's api() helper shows the error text of a failed call, so these sentences are what people read.
const refuse = (error) => new Response(JSON.stringify({ error }), { status: 503, headers: { 'content-type': 'application/json; charset=utf-8', 'x-deepfield-offline': '1' } });
async function answer(e, url) {
  const s = await load(), key = url.pathname + url.search, last = async () => (await caches.open(API)).match(key, LOOSE);
  if (s.offline) return (await last()) || refuse('“Work offline” is on, and this was not loaded before');
  let r;
  try { r = await fetch(e.request); } catch (x) {
    if (x.name === 'AbortError') throw x;   // the page changed its mind
    return (await last()) || refuse(navigator.onLine === false ? 'You are offline, and this was not loaded before' : 'Deepfield’s own server cannot be reached, and this was not loaded before');
  }
  if (r.ok) { if (lasting(r)) e.waitUntil(keep(key, r.clone())); return r; }
  // On someone's own computer the server answers without the internet, but it cannot reach the archives behind it.
  return (r.status >= 500 && navigator.onLine === false && await last()) || r;
}
/** Live answers (health checks, which antenna is talking to which craft) say so in cache-control. An old one would mislead, so it is not kept. */
const lasting = (r) => { const c = r.headers.get('cache-control') || '', age = c.match(/max-age=(\d+)/); return !/no-store/.test(c) && (!age || +age[1] >= 60); };
let kept = 0;
async function keep(key, r) {
  const body = await r.blob(); if (body.size > BIG) return;
  const headers = new Headers(r.headers); for (const k of ['vary', 'content-encoding', 'set-cookie']) headers.delete(k);
  headers.set('content-length', String(body.size)); headers.set('x-deepfield-saved', new Date().toISOString());
  const c = await caches.open(API); await c.put(key, new Response(body, { headers })).catch(() => { /* no room: the answer still reached the page */ });
  if (kept++ % 20 === 0) await trim(c);
}
/** Drop the oldest answers once there are too many. */
async function trim(c) {
  const keys = await c.keys(), all = await c.matchAll(); let bytes = 0, n = 0;
  for (let i = all.length - 1; i >= 0; i--) { bytes += +all[i].headers.get('content-length') || 0; if (++n > KEEP || bytes > KEEP_BYTES) if (!WARM.includes(new URL(keys[i].url).pathname)) await c.delete(keys[i]); }
}

// ---------- Saved maps ----------
/** Which saved file an outside address stands for, or null. */
function whose(s, url) {
  const href = url.origin + url.pathname;
  if (REGISTRY.includes(href)) { const id = (url.searchParams.get('ID') || '').replace(/^\*|\*$/g, ''); return Object.hasOwn(s.maps, id) ? { id, file: 'record.json' } : null; }
  for (const id in s.maps) for (const base of s.maps[id].bases || []) if (href.startsWith(`${base}/`)) return { id, file: href.slice(base.length + 1) };
  return null;
}
const held = async (id, file) => (await caches.open(MAP + id)).match(`/_maps/${id}/${file}`, LOOSE);
// A tile that was not saved looks like a tile outside the map's coverage. The viewer then draws the coarser one it does have.
const absent = () => new Response('', { status: 404, headers: { 'x-deepfield-offline': '1' } });
const isTile = (file) => file.startsWith('Norder') || file === 'Moc.fits';
async function outside(req, url) {
  const s = await load(), own = whose(s, url), cut = s.offline || navigator.onLine === false;
  if (own && (cut || isTile(own.file))) { const hit = await held(own.id, own.file); if (hit) return hit; }
  // Anything else must fail the way a dead connection does. The viewer takes any JSON body for a good answer, whatever its status, and asks again without end.
  if (s.offline) return own && isTile(own.file) ? absent() : Response.error();
  try { return await fetch(req); } catch (x) {
    if (own && isTile(own.file)) return absent();
    // Only the registry's record steps in here. A mirror's own description must not: the viewer would take a dead mirror for a quick one.
    return (own?.file === 'record.json' && x.name !== 'AbortError' && await held(own.id, own.file)) || Promise.reject(x);
  }
}
async function local(url) {
  const s = await load(), path = decodeURIComponent(url.pathname), id = Object.keys(s.maps).find((x) => path.startsWith(`/_maps/${x}/`));
  return (id && await held(id, path.slice(`/_maps/${id}/`.length))) || absent();
}

self.addEventListener('fetch', (e) => {
  const req = e.request; if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === self.location.origin) {
    if (url.pathname.startsWith('/api/')) return e.respondWith(answer(e, url));
    if (url.pathname.startsWith('/_maps/')) return e.respondWith(local(url));
    const path = url.pathname === '/index.html' ? '/' : url.pathname;
    if (FILES.includes(path) || /^\/(js|css|data|vendor)\//.test(path)) e.respondWith(appFile(e, path));
    return;
  }
  // Nobody needs to know which patch of sky a person opened, so this report never leaves, online or not.
  if (req.url.startsWith(LOGGER)) return e.respondWith(new Response(null, { status: 204 }));
  if (req.cache === 'reload' && now && !now.offline) return;   // the Offline page is fetching a newer version of a saved map
  if (now && !now.offline && !whose(now, url)) return;   // nothing to do with a saved map: the browser handles it as if there were no worker
  e.respondWith(outside(req, url));
});
