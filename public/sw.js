// Service worker: lets Deepfield open, and show saved sky maps, without a connection.
//   App files      network first. The saved copy steps in when the network fails or takes over 3 seconds, or when "Work offline" is on.
//   /api/ answers  network first. The last good answer steps in when there is no connection, and the page is told how old it is.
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
  '/js/check.js', '/js/stamps.js', '/js/variability.js', '/js/watch-worker.js',
  '/js/stack/cube.js', '/js/stack/stack.js', '/js/stack/worker.js',
  '/js/transit/bls.js', '/js/transit/centroid.js', '/js/transit/fitstable.js', '/js/transit/hunt.js', '/js/transit/lightcurve.js', '/js/transit/report.js', '/js/transit/worker.js',
  '/vendor/aladin/aladin.js', '/data/objects.json',
];
// Small answers that never change much and that the Sky and Offline pages need to start.
const WARM = ['/api/archives', '/api/offlinemaps'];

const SHELL = 'deepfield-shell-v1', API = 'deepfield-api-v1', MAPS = 'deepfield-maps-v1', MAP = 'deepfield-map-v1:', LIST = '/_maps/manifest.json';
const PATIENCE = 3000, LONGEST = 20000, KEEP = 300, KEEP_BYTES = 60e6, BIG = 8e6;   // milliseconds; how many /api/ answers to keep, how much room they may take, and the largest one kept
const LOGGER = 'https://alasky.unistra.fr/cgi/AladinLiteLogger/';   // the viewer reports each start here, with the page's address and the position looked at
const REGISTRY = ['https://alasky.cds.unistra.fr/MocServer/query', 'https://alaskybis.cds.unistra.fr/MocServer/query'];
const LOOSE = { ignoreVary: true };

// ---------- What is saved ----------
// The worker is stopped whenever it is idle, so the list of saved maps and the "Work offline" switch live in the cache, not in memory.
const NOTHING = { offline: false, maps: {} };
let now = null, reading = null;
const load = () => (reading ||= caches.open(MAPS).then((c) => c.match(LIST)).then((r) => (r ? r.json() : NOTHING)).catch(() => NOTHING).then((s) => (now = s)));
load();
// How this app's own address did when it was last asked: null when it answered.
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
/** Fetch every file to its last byte, then store them together, so that the saved copy is never half one version and half another. */
async function saveShell() {
  const got = await Promise.all(FILES.map(async (f) => { const r = await fetch(f, { cache: 'no-cache', signal: AbortSignal.timeout(60000) }); if (!r.ok) throw new Error(`${f} answered with HTTP ${r.status}`); return [f, stored(await r.arrayBuffer(), r)]; }));
  storing = caches.open(SHELL).then((c) => Promise.all(got.map(([f, r]) => c.put(f, r)))).then(() => null, (x) => x); const bad = await storing; storing = null; if (bad) throw bad;
  for (const p of pages.values()) p.fresh = false;   // whatever newer files those pages have, the saved copy now has them too
}
let renewing = null, storing = null;   // storing: set, and waited for, in the moment in which the files are being replaced
const stored = (body, r) => { const headers = new Headers(r.headers); for (const k of ['content-encoding', 'content-length']) headers.delete(k); return new Response(body, { headers }); };
/** Is this newer than the saved copy? If so the app was updated, so save all of it again. If that fails, the old copy stays, whole, and the next page load tries again. */
async function renew(path, now) {
  const body = await now.arrayBuffer(), c = await caches.open(SHELL), old = await c.match(path, LOOSE), tag = (r) => r.headers.get('etag');
  if (!old) { await c.put(path, stored(body, now)); return false; }
  if (tag(now) && tag(now) === tag(old)) return false;
  const a = new Uint8Array(body), b = new Uint8Array(await old.arrayBuffer()); if (a.length === b.length && a.every((x, i) => x === b[i])) return false;
  renewing ||= saveShell().catch(() => { /* the next page load tries again */ }).finally(() => { renewing = null; }); return true;
}

// An old module may lack what a newer one asks of it, and then the page stays blank. So the files of one page must all be new or all be old.
// saved: they come from the saved copy. fresh: one was newer than the saved copy. patched: a saved file stood in for one that did not arrive.
const pages = new Map();   // by browser tab and page load
function pageOf(id) {
  // The worker forgets when it is stopped, so a page it does not know is judged by how the app's address did a moment ago.
  if (!pages.has(id)) pages.set(id, { saved: Boolean(away && Date.now() - away.at < 30000), fresh: false, patched: false }); if (pages.size > 60) pages.delete(pages.keys().next().value);
  return pages.get(id);
}
/** A page that ended up with both newer and saved files is opened again, this time wholly from the saved copy. */
async function untangle(page, id) {
  if (!page.fresh || !page.patched || page.again) return; page.again = true;
  await storing; const c = await self.clients.get(id); await c?.navigate?.(`/?saved${new URL(c.url).hash}`);
}
async function appFile(e, path) {
  const s = await load(); await storing;
  const nav = e.request.mode === 'navigate', id = nav ? e.resultingClientId : e.clientId, page = nav ? { saved: false, fresh: false, patched: false } : pageOf(id), old = await (await caches.open(SHELL)).match(path, LOOSE);
  if (nav && id) pages.set(id, page);
  if (old && nav && new URL(e.request.url).search === '?saved') page.saved = true;
  if (old && (s.offline || page.saved)) { page.saved = true; return old; }
  let waiting = true;
  const mix = (what) => { page[what] = true; return untangle(page, id).catch(() => { /* the person can still reload */ }); };
  const ask = fetch(e.request).then((r) => {
    const used = waiting && r.status < 500;
    if (r.ok && r.type === 'basic' && !r.redirected) e.waitUntil(renew(path, r.clone()).then((newer) => newer && Promise.all([used && mix('fresh'), renewing])).catch(() => { /* no room to save it: the page has it all the same */ }));
    return r;
  });
  if (!old) return ask;
  // Three seconds is long enough, unless this page already has newer files: then the rest must be new as well, and are worth a longer wait.
  let bell; const late = new Promise((ok) => { bell = setTimeout(() => { if (page.fresh) bell = setTimeout(ok, LONGEST - PATIENCE, 'slow'); else ok('slow'); }, PATIENCE); }), r = await Promise.race([ask, late]).catch(() => 'failed'); clearTimeout(bell);
  if (typeof r !== 'string' && r.status < 500) { away = null; return r; }
  waiting = false; e.waitUntil(ask.catch(() => { /* already answered from the saved copy */ }));
  away = { at: Date.now(), why: r === 'slow' ? 'slow' : 'failed' };
  if (!page.fresh) page.saved = true;   // the rest of this page comes from the saved copy too, without another wait
  if (!nav) e.waitUntil(mix('patched'));
  return old;
}

// ---------- Answers from the app's own server ----------
// The app's api() helper shows the error text of a failed call, so these sentences are what people read.
const refuse = (error) => new Response(JSON.stringify({ error }), { status: 503, headers: { 'content-type': 'application/json; charset=utf-8', 'x-deepfield-offline': '1' } });
/** When the server wrote an answer. The browser itself also keeps answers for as long as the server allows, so one can be old without the worker having stored it. */
const written = (r) => { const t = Date.parse(r.headers.get('date')); return t < Date.now() ? t : Date.now(); };
/** Did this come from the server just now? The short-lived answers did for certain. */
const live = (r) => !lasting(r) || Date.now() - written(r) < 10000;
/** Tell the page about an answer, so that it can say how old it is (public/js/offline-boot.js). saved: when it was written, or null if just now. kept: it comes from the worker's store. */
async function report(e, key, saved, kept) {
  const c = await self.clients.get(e.clientId), all = c?.type === 'window' ? [c] : await self.clients.matchAll({ type: 'window' });   // a page's own worker can ask as well
  for (const x of all) x.postMessage({ type: 'answer', key, saved: saved && !WARM.includes(key) ? saved : null, kept, away: away?.why || null });
}
async function answer(e, url) {
  const s = await load(), key = url.pathname + url.search, tell = (saved, kept) => e.waitUntil(report(e, key, saved, kept).catch(() => { /* the page has gone */ }));
  const last = async () => { const r = await (await caches.open(API)).match(key, LOOSE); tell(r?.headers.get('x-deepfield-saved') || null, Boolean(r)); return r; };
  if (s.offline) return (await last()) || refuse('“Work offline” is on, and this was not loaded before');
  let r;
  try { r = await fetch(e.request); } catch (x) {
    if (x.name === 'AbortError') throw x;   // the page changed its mind
    away = { at: Date.now(), why: 'failed' };
    return (await last()) || refuse(navigator.onLine === false ? 'You are offline, and this was not loaded before' : 'Deepfield’s own server cannot be reached, and this was not loaded before');
  }
  const now = live(r); if (now) away = null;
  // On someone's own computer the server answers without the internet, but it cannot reach the archives behind it.
  if (r.status >= 500 && navigator.onLine === false) return (await last()) || r;
  if (r.ok && lasting(r) && !BULK.test(url.pathname)) e.waitUntil(keep(key, r.clone()));
  tell(now ? null : new Date(written(r)).toISOString(), false); return r;
}
/** Live answers (health checks, which antenna is talking to which craft) say so in cache-control. An old one would mislead, so it is not kept. */
const lasting = (r) => { const c = r.headers.get('cache-control') || '', age = c.match(/max-age=(\d+)/); return !/no-store/.test(c) && (!age || +age[1] >= 60); };
// Light curves are two megabytes each and a hunt reads dozens. They would push out everything else and are of no use without the search's other answers.
const BULK = /^\/api\/tessfile$/;
let kept = 0;
async function keep(key, r) {
  const body = await r.blob(); if (body.size > BIG) return;
  const headers = new Headers(r.headers); for (const k of ['vary', 'content-encoding', 'set-cookie']) headers.delete(k);
  headers.set('content-length', String(body.size)); headers.set('x-deepfield-saved', new Date(written(r)).toISOString());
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
  if (url.hostname === 'stpubdata.s3.amazonaws.com') return;   // image patches of up to a gigabyte for the moving-object hunt: straight to the network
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
