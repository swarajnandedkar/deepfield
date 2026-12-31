// The small part of offline support that every page loads: it registers the service worker, keeps the list of saved maps,
// works out whether there is a connection, and says so when a page shows answers that were saved earlier. Saving maps and the Offline page
// are in offline.js, loaded only when needed.
import { h, fill } from './dom.js';
import { separation } from './astro.js';
import { readMoc, covers } from './healpix.js';

const MAP = 'deepfield-map-v1:', MAPS = 'deepfield-maps-v1', LIST = '/_maps/manifest.json';
const NOTHING = () => ({ version: 1, offline: false, maps: {} });
/** Browsers allow saved files and service workers only on https addresses and on this computer itself. */
export const possible = () => 'caches' in globalThis && 'serviceWorker' in navigator;
const register = () => navigator.serviceWorker.register('/sw.js');
/** Some private windows have both but refuse to use them, which only trying can tell. */
export async function works() {
  if (!possible()) return false;
  try { await caches.open(MAPS); } catch { return false; }
  return register().then(() => true, (e) => !['SecurityError', 'NotSupportedError'].includes(e.name));   // any other failure is the network's, and passes
}

// ---------- The list of saved maps ----------
// { offline, maps: { <map ID>: { name, agency, range, kind, sky, frame, width, order, min, bases, ext, release, bytes, files, overview, areas } } }
// sky: the share of the sky the map covers.
// overview: { depth, want, bytes, at, partial } for the whole sky at low detail, or null. areas: [{ name, ra, dec, radius, depth, want, asked, bytes, at, partial }],
// where depth is the finest order held in full, want the one to reach, and asked the one asked for before the limits on size were applied.
export async function manifest() {
  if (!possible()) return NOTHING();
  try { return (await (await (await caches.open(MAPS)).match(LIST))?.json()) || NOTHING(); } catch { return NOTHING(); }
}
/** Read the list, change it, write it back and tell the worker. One at a time, also between two open tabs. */
export async function change(edit) {
  const go = async () => {
    const m = await manifest(), out = await edit(m);
    await (await caches.open(MAPS)).put(LIST, new Response(JSON.stringify(m), { headers: { 'content-type': 'application/json' } }));
    await tell('changed'); return out;
  };
  return navigator.locks ? navigator.locks.request('deepfield-maps', go) : go();
}
/** Ask the worker something; null when there is no worker or it does not answer in time. */
export async function tell(type, wait = 3000) {
  const worker = possible() && (navigator.serviceWorker.controller || (await navigator.serviceWorker.getRegistration().catch(() => null))?.active); if (!worker) return null;   // some private windows refuse even to be asked
  return new Promise((ok) => { const c = new MessageChannel(), bell = setTimeout(ok, wait, null); c.port1.onmessage = (e) => { clearTimeout(bell); ok(e.data); }; worker.postMessage({ type }, [c.port2]); });
}
/** The "Work offline" switch: while it is on the worker answers from saved copies only and opens no connection. */
export async function workOffline(on) { await change((m) => { m.offline = Boolean(on); }); await badge(); }

// ---------- Is there a connection? ----------
const HOME = /^(localhost|127\.|\[::1\]|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;
// Two unrelated map servers, so that one being closed for maintenance is not taken for a missing connection. Only whether they answer matters.
const KNOCK = ['https://alasky.cds.unistra.fr/', 'https://casda.csiro.au/'];
const answers = async (wait) => { for (const u of KNOCK) try { await fetch(u, { method: 'HEAD', mode: 'no-cors', cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(wait) }); return true; } catch { /* try the other one */ } return false; };
/**
 * { offline, why, maps }. why: 'switch' (the person chose it), 'device' (the browser reports no connection), 'server' (this app's own address
 * did not answer), 'archives' (the app answers, but from this computer, and the map servers cannot be reached).
 */
export async function connection(wait = 4000) {
  const m = await manifest(), say = async (why) => { if (why && possible() && !navigator.serviceWorker.controller) await tell('claim', 1000); return { offline: Boolean(why), why, maps: m.maps }; };
  if (m.offline) return say('switch');
  if (navigator.onLine === false) return say('device');
  const away = (await tell('state', 800))?.away;
  if (away === 'failed') return say('server');
  // A page that came from a distant server proves there is a connection. One from this computer, or from the saved copy, does not.
  if (away === 'slow' || HOME.test(location.hostname)) return say(await answers(wait) ? null : 'archives');
  return say(null);
}

// ---------- What is saved where ----------
/** What is saved of a map at a position. level: 'area', 'overview' or null. depth: the finest order held there. */
export function heldAt(map, ra, dec) {
  const here = (map?.areas || []).filter((a) => a.depth >= 0 && (a.radius >= 180 || separation(a, { ra, dec }) <= a.radius)).sort((a, b) => b.depth - a.depth)[0];
  if (here) return { level: 'area', depth: here.depth, area: here };
  return map?.overview ? { level: 'overview', depth: map.overview.depth } : { level: null, depth: -1 };
}
const moc = new Map();   // map ID -> what the map covers, read once
/** Does a saved map have anything within a circle on the sky? false only when its own coverage file says no; null when that is not known. */
export async function covered(id, ra, dec, radius = 0) {
  if (!moc.has(id)) try { const r = await (await caches.open(MAP + id)).match(`/_maps/${id}/Moc.fits`), m = r && readMoc(await r.arrayBuffer()); if (m) moc.set(id, m); } catch { /* not known */ }
  const m = moc.get(id); return m ? covers(m, ra, dec, radius) : null;
}
/**
 * Saved maps in the order to try them at a position: the kind of light that was asked for first, then maps of most of the sky before maps
 * of small patches, which look black in between, then those saved in detail there, and only then the sharpest.
 */
export function ranked(maps, ra, dec, kind = null) {
  const list = Object.entries(maps).map(([id, x]) => { const at = heldAt(x, ra, dec); return { id, ...at, marks: [at.level !== null, Boolean(kind) && x.kind === kind, (x.sky ?? 1) >= 0.2, at.level === 'area', at.depth] }; });
  return list.sort((a, b) => b.marks.reduce((d, m, i) => d || m - a.marks[i], 0));
}
/** The saved map to show at a position when the one asked for is not saved: the first of those that covers the place. */
export async function bestAt(maps, ra, dec, kind = null) {
  const list = ranked(maps, ra, dec, kind); for (const x of list) if (x.level && await covered(x.id, ra, dec) !== false) return x;
  return list[0] || null;
}

// ---------- Saying so, on every page ----------
let server = null;   // how this app's own address did when last asked: null, 'failed' or 'slow'
const older = new Map();   // address of an answer on this page that is not new -> { saved: when it was written, kept: the worker had stored it }
const pageName = () => location.hash.replace(/^#\/?/, '').split('?')[0];
/** The sentence for a page that shows old answers. dates: when they were saved. sky: the page is the Sky page, where the map has a message and a date of its own. */
export function aged(dates, why, sky = false) {
  if (!dates.length) return null;
  const [first, last] = [dates[0], dates.at(-1)].map((d) => new Date(d).toLocaleString('en', { day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit' }));
  if (sky && why) return `${first === last ? `The archive records on this page were saved on ${first}` : `Some of the archive records on this page were saved earlier, the oldest on ${first}`}, so they may be out of date.`;
  const what = first === last ? `What you see here was saved on ${first}` : `Some of what you see here was saved earlier, the oldest part on ${first}`;
  return why ? `${why === 'switch' ? '“Work offline” is on.' : why === 'server' ? 'Deepfield’s server cannot be reached.' : 'No connection.'} ${what}, so it may be out of date.` : `The connection is back. ${what}.`;
}
let drawing = 0;
/** Show in the header that answers come from saved copies, and under it how old the ones on this page are. */
async function badge() {
  const mine = ++drawing, why = (await manifest()).offline ? 'switch' : navigator.onLine === false ? 'device' : server === 'failed' ? 'server' : null; if (mine !== drawing) return;
  const bar = document.querySelector('.bar'), text = why === 'switch' ? 'Working offline' : 'No connection', now = document.getElementById('offnow');
  if (!why) now?.remove(); else if (now?.textContent !== text) { now?.remove(); bar?.append(h('a', { id: 'offnow', class: 'offnow', href: '#/offline' }, text)); }
  // Made once and then only filled, so that screen readers hear each new sentence.
  let strip = document.getElementById('offold'); if (!strip && bar) bar.after(strip = h('p', { id: 'offold', class: 'offold', role: 'status' }));
  // With a connection, an answer the browser held on to for a few minutes is nothing to mention.
  const say = aged([...older.values()].filter((x) => x.kept || why).map((x) => x.saved).sort(), why, document.body.dataset.view === 'sky') || ''; if (!strip || strip.dataset.say === say) return; strip.dataset.say = say;
  fill(strip, say && h('span', null, say), say && !why && h('button', { onclick: () => location.reload() }, 'Load the latest'));
}
let soon = 0;
/** The worker reports every answer it hands to this page. */
function heard({ data }) {
  if (data?.type !== 'answer') return;
  if (data.saved) older.set(data.key, { saved: data.saved, kept: data.kept }); else older.delete(data.key);
  server = data.away; clearTimeout(soon); soon = setTimeout(badge, 60);
}
// Runs once when the app starts. The app works without any of this.
export function boot() {
  if (!possible()) return;
  // The worker opens the page at this address when newer and saved files had got mixed (see /sw.js). Nobody needs to see it.
  if (location.search === '?saved') history.replaceState(history.state, '', `/${location.hash}`);
  // Saving the app's files (about 4 MB) can wait until the page itself has what it needs.
  const start = () => register().catch((e) => console.warn('Offline support did not start:', e.message));
  if (document.readyState === 'complete') setTimeout(start, 1500); else addEventListener('load', () => setTimeout(start, 1500), { once: true });
  let page = pageName(); navigator.serviceWorker.addEventListener('message', heard);
  // Another page brings its own answers. The Sky page asks anew at every place.
  addEventListener('hashchange', () => { const next = pageName(); if (next !== page || /^(sky)?$/.test(next)) older.clear(); page = next; badge(); });
  addEventListener('online', badge); addEventListener('offline', badge);
  tell('state', 800).then((s) => { server ??= s?.away || null; badge(); });
}
