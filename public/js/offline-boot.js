// The small part of offline support that every page loads: it registers the service worker, keeps the list of saved maps,
// and works out whether there is a connection. Saving maps and the Offline page are in offline.js, loaded only when needed.
import { h } from './dom.js';
import { separation } from './astro.js';

const MAPS = 'deepfield-maps-v1', LIST = '/_maps/manifest.json';
const NOTHING = () => ({ version: 1, offline: false, maps: {} });
/** Browsers allow saved files and service workers only on https addresses and on this computer itself. */
export const possible = () => 'caches' in globalThis && 'serviceWorker' in navigator;

// ---------- The list of saved maps ----------
// { offline, maps: { <map ID>: { name, agency, range, kind, frame, width, order, min, bases, ext, release, bytes, files, overview, areas } } }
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
/** The saved map to show first at a position: the one held in most detail there. */
export const bestAt = (maps, ra, dec) => Object.entries(maps).map(([id, x]) => ({ id, ...heldAt(x, ra, dec) })).sort((a, b) => (b.level === 'area') - (a.level === 'area') || b.depth - a.depth)[0] || null;

/** Show in the header, on every page, that answers come from saved copies. fresh: the page has just opened, so how it was answered still counts. */
async function badge(fresh = false) {
  const why = (await manifest()).offline ? 'switch' : navigator.onLine === false ? 'device' : fresh && (await tell('state', 800))?.away === 'failed' ? 'server' : null;
  document.getElementById('offnow')?.remove(); if (why) document.querySelector('.bar')?.append(h('a', { id: 'offnow', class: 'offnow', href: '#/offline' }, why === 'switch' ? 'Working offline' : 'No connection'));
}
// Runs once when the app starts. The app works without any of this.
export function boot() {
  if (!possible()) return;
  // Saving the app's files (about 4 MB) can wait until the page itself has what it needs.
  const start = () => navigator.serviceWorker.register('/sw.js').catch((e) => console.warn('Offline support did not start:', e.message));
  if (document.readyState === 'complete') setTimeout(start, 1500); else addEventListener('load', () => setTimeout(start, 1500), { once: true });
  badge(true); addEventListener('online', () => badge()); addEventListener('offline', () => badge());
}
