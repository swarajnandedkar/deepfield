// The Offline page: choose places and sky maps, save them in this browser, see what is saved and remove it.
// This page downloads the files and stores them; the worker (/sw.js) hands them back to the sky viewer.
import { h, fill, api, store, n, day, BANDS, swatch, failure, loading } from './dom.js';
import { STOPS, RADIO_STOPS, PLACES, RADIO_PLACES } from './surveys.js';
import { tilesFor, tilesUnder, tileIn, tileCount, tilePath } from './healpix.js';
import { works, manifest, change, workOffline, connection } from './offline-boot.js';

const MAP = 'deepfield-map-v1:', REGISTRY = 'https://alasky.cds.unistra.fr/MocServer/query';
const EXT = { jpeg: 'jpg', png: 'png', webp: 'webp' }, TYPE = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', fits: 'image/fits' };
/** The most files and bytes one map may take at one place. Past that it is saved in less detail. */
export const MOST = { files: 1500, bytes: 300e6 };
const WHOLE = 180;   // a radius that covers the whole sky

// ---------- Sums ----------
// The low-detail copy of the whole sky is one preview file and every tile down to order `low`: 1 for most maps, because the viewer fills in finer
// ones from what it has. It does not do that when tiles are smaller than 512 pixels, so the small maps of that kind are saved whole (low 3).
const typical = (t, o) => t.mean[o - t.min] ?? t.mean.at(-1) ?? 0;
/**
 * What saving would take. t: the map's entry from /api/offlinemaps; has: its entry in the list of saved maps, if any.
 * Returns files and bytes still to fetch, the order it reaches, and how many steps that is short of the finest.
 */
export function estimate(t, { ra, dec, radius, detail = 0, overview = false }, has = null) {
  const top = Math.max(t.min, t.order - detail), low = t.low, old = radius > 0 && (has?.areas || []).find((a) => !a.partial && same(a, { ra, dec, radius }) && (a.asked ?? a.want) >= top);
  let files = 0, bytes = 0, depth = -1, all = 0, sum = 0;
  if (overview && !(has?.overview && !has.overview.partial)) { files += t.over[0]; bytes += t.over[1]; }
  if (radius > 0) for (let o = t.min; o <= top; o++) {
    const count = tileCount(radius, o), tiles = count > 3000 ? count : tilesFor(ra, dec, radius, o, t.frame).length;
    if (o > t.min && (all + tiles > MOST.files || sum + tiles * typical(t, o) > MOST.bytes)) break;
    depth = o; all += tiles; sum += tiles * typical(t, o);
    if (!old && !(o <= low && (overview || has?.overview))) { files += tiles; bytes += tiles * typical(t, o); }   // the overview already holds the coarsest orders
  }
  return { files, bytes, depth, short: radius > 0 ? t.order - depth : 0 };
}
export const same = (a, b) => Math.abs(a.ra - b.ra) < 1e-4 && Math.abs(a.dec - b.dec) < 1e-4 && Math.abs(a.radius - b.radius) < 1e-4;
/** Does what is left of a saved map still need this file? map: its entry in the list of saved maps. file: a path under the map's address. */
export function needed(map, file) {
  if (['properties', 'record.json', 'Moc.fits'].includes(file)) return true;
  if (file.startsWith('Norder3/Allsky')) return Boolean(map.overview);
  const [, o, p] = file.match(/^Norder(\d+)\/Dir\d+\/Npix(\d+)\./) || []; if (!o) return false;
  return Boolean(map.overview && +o <= map.overview.want) || map.areas.some((a) => +o <= a.want && tileIn(+p, a.ra, a.dec, a.radius, +o, map.frame));
}
/** What the held files add up to for one part of a saved map: its overview ('overview') or one of its places. files: [path, bytes]. */
export function weigh(map, part, files) { const only = { ...map, overview: part === 'overview' ? map.overview : null, areas: part === 'overview' ? [] : [part] }; return files.reduce((a, [f, size]) => a + (f.startsWith('Norder') && needed(only, f) ? size : 0), 0); }
export const megabytes = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e7 ? `${Math.round(b / 1e6)} MB` : b >= 1e5 ? `${(b / 1e6).toFixed(1)} MB` : b > 0 ? 'under 0.1 MB' : '0 MB');
export const sharpness = (short) => (short <= 0 ? 'finest detail' : short === 1 ? 'half the finest sharpness' : short === 2 ? 'a quarter of the finest sharpness' : `1/${2 ** short} of the finest sharpness`);

// ---------- Saving ----------
// At most four downloads at a time from one archive, however many maps are being saved.
const lanes = new Map();
async function lane(url, job) {
  const host = new URL(url).host, l = lanes.get(host) || lanes.set(host, { active: 0, queue: [] }).get(host);
  if (l.active >= 4) await new Promise((ok) => l.queue.push(ok));
  l.active++; try { return await job(); } finally { l.active--; l.queue.shift()?.(); }
}
/** fresh: ask the archive itself, past any older copy held by the browser or the worker. */
async function load(url, signal, { wait = 30000, fresh = false } = {}) {
  const c = new AbortController(), stop = () => c.abort(), bell = setTimeout(stop, wait); signal.addEventListener('abort', stop, { once: true });
  try {
    signal.throwIfAborted(); const r = await fetch(url, { mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer', cache: fresh ? 'reload' : 'default', signal: c.signal });
    // The worker answers for a tile it could not fetch as if the map had none there, which is what the viewer needs. Here it means that the connection is gone.
    if (r.headers.get('x-deepfield-offline')) throw new TypeError('no connection');
    return { ok: r.ok, status: r.status, type: r.headers.get('content-type'), body: r.ok ? await r.blob() : null };
  } finally { clearTimeout(bell); signal.removeEventListener('abort', stop); }
}
/** Wait, or less if the person cancels. */
const pause = (ms, signal) => new Promise((ok) => { const done = () => { clearTimeout(bell); signal.removeEventListener('abort', done); ok(); }, bell = setTimeout(done, ms); signal.addEventListener('abort', done, { once: true }); });
// The first bytes of each kind of file. A server closed for maintenance can answer every address with "200 OK" and a web page, which must not be stored as a picture.
const MAGIC = { png: [0x89, 0x50, 0x4e, 0x47], jpg: [0xff, 0xd8, 0xff], webp: [0x52, 0x49, 0x46, 0x46], fits: [0x53, 0x49, 0x4d, 0x50, 0x4c, 0x45] };
export async function genuine(body, ext) { const want = MAGIC[ext], got = new Uint8Array(await body.slice(0, 8).arrayBuffer()); return Boolean(want) && want.every((b, i) => got[i] === b); }
class Trouble extends Error { constructor(state, message) { super(message); this.state = state; } }

/**
 * What the archive says about a map: its servers, how deep it goes and which picture format it has. cap: go no deeper than this order,
 * and say so in the saved description, so that the viewer does not ask for more.
 */
async function describe(id, signal, cap = Infinity) {
  let list; try { list = JSON.parse(await (await load(`${REGISTRY}?${new URLSearchParams({ get: 'record', fmt: 'json', ID: id })}`, signal)).body.text()); } catch (e) { signal.throwIfAborted(); throw new Trouble('silent', 'The registry of sky maps did not answer.'); }
  const rec = list.find((x) => x.ID === id); if (!rec) throw new Trouble('silent', 'The registry of sky maps no longer lists this one.');
  const bases = [rec.hips_service_url]; for (let i = 1; rec[`hips_service_url_${i}`]; i++) bases.push(rec[`hips_service_url_${i}`]);
  const all = bases.map((u) => String(u).replace(/^http:/, 'https:').replace(/\/$/, '')); let second = null;
  for (const base of all) {
    let props, text; try { props = (await load(`${base}/properties`, signal, { wait: 9000 })).body; text = await props.text(); } catch { signal.throwIfAborted(); continue; }
    if (!/^\s*hips_\w+\s*=/m.test(text)) continue;   // a web page, not a map
    const read = (k) => text.match(new RegExp(`^\\s*${k}\\s*=\\s*(.*?)\\s*$`, 'm'))?.[1] ?? [].concat(rec[k] ?? '')[0], formats = read('hips_tile_format').split(/\s+/);
    // The viewer takes webp if a map has it, then png, then jpeg. Save the one it will ask for.
    const format = ['webp', 'png', 'jpeg'].find((f) => formats.includes(f)); if (!format) throw new Trouble('silent', 'This map has no picture version to save.');
    const order = Math.min(cap, +read('hips_order'));
    if (order < +read('hips_order')) { props = new Blob([text.replace(/^(\s*hips_order\s*=).*$/m, `$1 ${order}`)]); rec.hips_order = String(order); }
    const found = { base, bases: [base, ...all.filter((x) => x !== base)], props, record: new Blob([JSON.stringify([rec])], { type: 'application/json' }), ext: EXT[format], order, min: +(read('hips_order_min') || 0), frame: read('hips_frame') || 'equatorial', width: +read('hips_tile_width') || 512, release: read('hips_release_date') || null };
    // Some servers answer "no such file" in a way that browsers keep from the page, so it looks like a lost connection. Ask for a tile that cannot
    // exist, and take the first server whose no can be read. Without that, tiles outside the map's coverage would count as missing.
    if (all.length === 1 || await load(`${base}/Norder3/Dir0/Npix9999.${found.ext}`, signal, { wait: 9000 }).then((r) => r.status === 404, () => false)) return found;
    signal.throwIfAborted(); second ||= found;
  }
  if (second) return second;
  throw new Trouble('silent', 'Its server did not answer.');
}

// While a map is being saved, in any tab, nobody may remove parts of it or count it: both would work from a list that is about to change.
const LOCK = 'deepfield-save:', holding = (id, mode, job) => (navigator.locks ? navigator.locks.request(LOCK + id, mode === 'alone' ? { ifAvailable: true } : { mode }, (l) => (l ? job() : false)) : job());
/** Maps being saved right now, in this tab or another one. */
export const saving = async () => new Set(((await navigator.locks?.query())?.held || []).filter((l) => l.name.startsWith(LOCK)).map((l) => l.name.slice(LOCK.length)));

/**
 * Save one map: the whole sky at low detail, one place in full detail, or both.
 * want: { overview, low (the order the overview goes down to), cap (the finest order to save, if not the map's own), area: { name, ra, dec, radius, detail } | null, label }.
 * ctl: { signal, gate(), progress(done, total, bytes) }.
 * Resolves with { state, message }: 'saved', 'part', 'none' (the map has no data there), 'silent' (no answer), 'full' (no room), 'stopped'.
 */
export const saveMap = (id, want, ctl) => holding(id, 'shared', () => save(id, want, ctl));
async function save(id, want, ctl) {
  const { signal } = ctl, root = `/_maps/${id}/`, d = await describe(id, signal, want.cap), cache = await caches.open(MAP + id);
  // Stored copies carry only these headers: no Vary and no cookies from the archive, and a length that can be added up without reading the file.
  const put = (file, body, type) => cache.put(root + file, new Response(body, { headers: { 'content-type': type || 'application/octet-stream', 'content-length': String(body.size), 'x-deepfield-release': d.release || '' } }));
  let fresh, before, top, low, area;
  // List the map before its first file arrives, so that whatever is stored can be seen and removed even if the tab closes half-way.
  await change((m) => {
    const entry = m.maps[id]; fresh = Boolean(entry) && entry.release !== d.release; before = (want.area && entry?.areas.find((a) => same(a, want.area))) || null;
    // Asking for less detail than is already saved here must not throw the finer tiles away.
    top = want.area ? Math.min(d.order, Math.max(d.min, d.order - (want.area.detail || 0), before && !before.partial ? before.want : 0)) : -1; low = Math.max(entry?.overview?.want ?? 0, Math.min(d.order, want.low ?? 1));
    area = want.area && { name: want.area.name, ra: want.area.ra, dec: want.area.dec, radius: want.area.radius, depth: before?.depth ?? -1, want: top, asked: top, bytes: before?.bytes || 0, at: new Date().toISOString(), partial: true };
    const x = m.maps[id] ||= { overview: null, areas: [], files: 0, bytes: 0 }; Object.assign(x, want.label, { frame: d.frame, width: d.width, order: d.order, min: d.min, bases: d.bases, ext: d.ext, release: d.release });
    // The archive has replaced this map: what else is saved of it is now out of date, and is offered for finishing.
    if (fresh) { for (const a of x.areas) a.partial = true; if (x.overview) x.overview.partial = true; if (before) before.partial = true; }
    if (want.overview && !x.overview) x.overview = { depth: -1, want: low, at: new Date().toISOString(), partial: true, bytes: 0 };
    if (area) { x.areas = x.areas.filter((a) => !same(a, area)); x.areas.push(area); }
  });
  // Looked up only now that the map is listed, so that nothing counted here can still be removed. Files from an older version of the map do not
  // count as held, so they are fetched again.
  const have = new Map(), keys = await cache.keys(), old = await cache.matchAll();
  keys.forEach((k, i) => { if ((old[i].headers.get('x-deepfield-release') || '') === (d.release || '')) have.set(decodeURIComponent(new URL(k.url).pathname).slice(root.length), +old[i].headers.get('content-length') || 0); });
  let done = 0, fetched = 0, failed = 0, quiet = 0, hung = 0, stored = 0, tiles = 0, total = 1 + (want.overview ? 1 + 4 * (4 ** (low + 1) - 4 ** Math.min(d.min, low + 1)) : 0) + (area ? Array.from({ length: top - d.min + 1 }, (_, i) => tileCount(area.radius, d.min + i)).reduce((a, b) => (a + b > MOST.files ? a : a + b), 0) : 0), full = false, dead = false;
  const spare = d.bases.filter((b) => b !== d.base)[0] || d.base;
  /**
   * Fetch and store one file unless it is held. Returns its size, 0 if the archive says it has no such file, or null if it could not be had.
   * Three tries spread over about four seconds, so that a connection that drops for a moment costs nothing. When eight files in a row could
   * not be had, or eight tries in a row ran out of time, the rest are not tried: the archive or the connection is gone.
   */
  async function file(f) {
    let size = have.get(f) ?? null; const held = size !== null;
    for (let go = 0; size === null && go < 3 && !full && !dead; go++) try {
      if (go) { await pause([0, 800, 3000][go], signal); signal.throwIfAborted(); }
      const base = go === 1 ? spare : d.base, r = await lane(base, async () => { await ctl.gate(); return full || dead ? null : load(`${base}/${f}`, signal, { fresh }); }), ext = f.split('.').pop();
      if (!r) break; hung = 0;
      if (r.status === 404) size = base === d.base ? 0 : null;   // a mirror may lack files that the archive has
      else if (r.ok && await genuine(r.body, ext)) { await put(f, r.body, r.type || TYPE[ext]); size = r.body.size; have.set(f, size); fetched += size; stored++; if (f.startsWith('Norder')) tiles++; }
    } catch (e) { signal.throwIfAborted(); if (e.name === 'QuotaExceededError') full = true; else if (e.name === 'AbortError') { go = Math.max(1, go); if (++hung >= 8) dead = true; } }   // half a minute without an answer: one more try is enough
    if (size === null) { failed++; if (!full && ++quiet >= 8) dead = true; } else if (!held) quiet = 0;
    done++; ctl.progress(Math.min(done, total), total, fetched); return size;
  }
  /** One layer of tiles. Returns the ones the archive has. */
  async function layerOf(o, pixels) {
    // Wait for every download to end, also after a failure, so that nothing is still being stored when the list is written.
    const got = await Promise.allSettled(pixels.map((p) => file(tilePath(o, p, d.ext)))); signal.throwIfAborted();
    if (dead && !tiles) throw new Trouble('silent', 'Its server stopped answering, or the connection was lost.');
    return { there: pixels.filter((_, i) => got[i].value), bytes: got.reduce((a, x) => a + (x.value || 0), 0) };
  }
  let wideBytes = 0, wideDone = false, none = false, short = false, stopped = null, preview = null;
  try {
    await put('properties', d.props, 'text/plain'); await put('record.json', d.record, 'application/json'); await file('Moc.fits');
    if (want.overview) {
      const missed = failed; preview = file(`Norder3/Allsky.${d.ext}`); preview.catch(() => { /* reported below, when it is waited for */ });   // several megabytes, so do not hold up the rest
      for (let o = d.min; o <= low; o++) wideBytes += (await layerOf(o, tilesFor(0, 0, WHOLE, o))).bytes;
      wideBytes += await preview || 0;
      wideDone = failed === missed && !full;
    }
    if (area) {
      let there = null, files = 0; area.depth = -1; area.bytes = 0;
      for (let o = d.min; o <= top; o++) {
        // Where the archive has no tile, it has none deeper down either. That spares thousands of requests on maps made of small patches.
        // It holds from order 3 on: some maps leave out orders 0 to 2, which are optional, without saying so.
        const list = there && (o > 3 || there.length) ? tilesUnder(there, area.ra, area.dec, area.radius, o, d.frame) : tilesFor(area.ra, area.dec, area.radius, o, d.frame), each = files ? area.bytes / files : 0;
        if (o > d.min && (files + list.length > MOST.files || area.bytes + list.length * each > MOST.bytes)) { short = true; area.want = o - 1; break; }
        const missed = failed, got = await layerOf(o, list); there = got.there; files += there.length; area.bytes += got.bytes;
        if (failed > missed || full) break;
        if (!there.length && (o >= 3 || o === top)) { none = true; break; }
        area.depth = o;
      }
    }
  } catch (e) { stopped = e.state ? e : e.name === 'QuotaExceededError' ? (full = true, null) : signal.aborted ? new Trouble('stopped', 'What had arrived is kept.') : e; }
  await preview?.catch(() => { /* dealt with above */ });   // nothing may still be arriving when the list is written
  const whole = !stopped && !full, some = [...have].some(([f, size]) => size && f.startsWith('Norder'));   // did any picture arrive, now or before?
  // Whatever happened, a later save must never cost anyone what an earlier one had stored.
  const keep = before?.depth >= 0 && (none || area.depth < before.depth); let gone = false;
  await change(async (m) => {
    const x = m.maps[id]; if (!x) { gone = true; await caches.delete(MAP + id); return; }
    if (want.overview && x.overview && (wideDone || x.overview.partial)) x.overview = { depth: wideDone ? low : x.overview.depth, want: low, at: new Date().toISOString(), bytes: wideBytes, ...(wideDone ? {} : { partial: true }) };
    if (!some && !(x.overview?.depth >= 0)) x.overview = null;
    if (area) { x.areas = x.areas.filter((a) => !same(a, area)); if (whole && area.depth === area.want) delete area.partial; if (keep) x.areas.push(before); else if (!none && some) x.areas.push(area); }
    await tidy(m, id);
  });
  if (stopped && !stopped.state) throw stopped;
  if (gone) return { state: 'stopped', message: 'This map was removed while it was being saved.', bytes: 0 };
  if (stopped) return { state: stopped.state, message: stopped.state === 'stopped' && !some ? 'Nothing had arrived yet.' : stopped.message, bytes: fetched };
  if (full) return { state: 'full', message: `${n(stored)} files were saved before the browser ran out of room.`, bytes: fetched };
  if (failed) return { state: 'part', message: `${n(failed)} of ${n(done)} files did not arrive${dead ? ', because its server stopped answering or the connection was lost' : ''}.${none ? '' : ' The rest are kept.'}`, bytes: fetched };
  if (none) return { state: 'none', message: keep ? 'The archive now says that this map has nothing here. The copy saved earlier is kept.' : want.overview ? 'This map has nothing at this place. Its overview is saved.' : 'This map has nothing at this place, so nothing was saved.', bytes: fetched };
  const left = area ? d.order - area.depth : 0;
  return { state: 'saved', message: `${stored ? `${megabytes(fetched)} in ${n(stored)} ${stored === 1 ? 'file' : 'files'}` : 'Everything was already here'}${short || left ? `, at ${sharpness(left)}` : ''}.`, bytes: fetched };
}
/** Delete files that nothing in the list needs, count what is left, and drop the map if that is nothing. */
async function tidy(m, id) {
  const x = m.maps[id], cache = await caches.open(MAP + id), root = `/_maps/${id}/`, empty = !x.overview && !x.areas.length, files = [];
  const keys = await cache.keys(), all = await cache.matchAll();
  // Each file is deleted by itself: a cache deleted in one go can hold on to its space until the page is reloaded.
  for (let i = 0; i < keys.length; i++) { const f = decodeURIComponent(new URL(keys[i].url).pathname).slice(root.length); if (empty || !needed(x, f)) await cache.delete(keys[i]); else files.push([f, +all[i].headers.get('content-length') || 0]); }
  Object.assign(x, { files: files.length, bytes: files.reduce((a, [, size]) => a + size, 0) }); if (empty) { delete m.maps[id]; await caches.delete(MAP + id); }
  if (x.overview?.partial) x.overview.bytes = weigh(x, 'overview', files); for (const a of x.areas) if (a.partial) a.bytes = weigh(x, a, files);
}
/** Remove a map (part = null), its overview ('overview'), or one of its places. Works without a connection. Resolves with false when the map is being saved just now. */
export const forget = (id, part = null) => holding(id, 'alone', () => change(async (m) => { const x = m.maps[id]; if (!x) return true; if (part === null || part === 'overview') x.overview = null; if (part === null) x.areas = []; else if (part !== 'overview') x.areas = x.areas.filter((a) => !same(a, part)); await tidy(m, id); return true; }));
/** A save that was cut short, because its tab was closed, could not write down what it had stored. Count that now. */
export async function recount() {
  const cut = Object.entries((await manifest()).maps).filter(([, x]) => x.overview?.partial || x.areas.some((a) => a.partial));
  for (const [id] of cut) await holding(id, 'alone', () => change((m) => m.maps[id] && tidy(m, id)));
}

// ---------- The page ----------
const KINDS = [['radio', 'Radio'], ['submm', 'Microwave and millimetre'], ['infrared', 'Infrared'], ['uv', 'Ultraviolet'], ['xray', 'X-ray'], ['gamma', 'Gamma ray']];
const WIDTHS = [[0.25, 'Half a degree (one full Moon)'], [0.5, '1 degree'], [1, '2 degrees'], [2.5, '5 degrees'], [5, '10 degrees'], [WHOLE, 'The whole sky']];
const DETAIL = [[0, 'Finest'], [1, 'Half as sharp, about a quarter of the size'], [2, 'A quarter as sharp, smaller still']];
const at = (p) => `${p.ra.toFixed(3)}°, ${p.dec < 0 ? '−' : '+'}${Math.abs(p.dec).toFixed(3)}°`;
const plain = (e) => `${String(e.message).replace(/\.+$/, '')}.`;   // an error's own words, as one sentence
const wide = (a) => (a.radius >= WHOLE ? 'the whole sky' : `${+(a.radius * 2).toFixed(2)}° wide`);
/** The app's own name for a map, with the radio list first because its names are the more exact ones. */
const named = (id) => { const s = [...RADIO_STOPS, ...STOPS].find((x) => x.id === id); return { name: s?.name || id.split('/').slice(1).join(' '), agency: s?.agency || '', range: s?.range || '' }; };

export async function show(root, params) {
  let gone = false, maps = null, saved = { offline: false, maps: {} }, here = null, coverCtl = null, coverNote = '', net = null, run = null, room = null, elsewhere = new Set(), look = 0;   // elsewhere: maps that another tab is saving
  const st = { place: null, radius: 0.5, detail: 0, overview: true, picked: new Set(), asked: null };   // asked: the map named in the address
  const page = h('section', { class: 'page offline' }), top = h('div', { class: 'offtop' }), form = h('div', { class: 'out' }), work = h('div', { class: 'out offwork', role: 'group', 'aria-label': 'Progress' }), list = h('div', { class: 'out' });
  root.append(page);
  fill(page, h('h1', null, 'Offline'), h('p', { class: 'lede' }, 'Save sky maps in this browser, then look around the sky without a connection. Radio, microwave, infrared, ultraviolet, X-ray and gamma-ray maps can be saved. Visible-light surveys are not offered, because their pictures are too large to keep in a browser.'));
  const able = await works(); if (!able) { page.append(h('p', { class: 'note' }, 'This browser cannot save maps here. Browsers allow it only on an https address, or on the computer that runs Deepfield, opened as http://localhost. Private windows and strict privacy settings may refuse as well.')); return {}; }
  page.append(top, h('div', { class: 'offgrid' }, h('section', { class: 'out', 'aria-labelledby': 'offs' }, h('h2', { id: 'offs' }, 'Save maps of a place'), form, work), h('section', { class: 'out', 'aria-labelledby': 'offl' }, h('h2', { id: 'offl' }, 'Saved in this browser'), list)));
  fill(form, loading('Fetching the list of maps…')); fill(list, loading('Looking at what is saved…'));

  const known = (id) => maps?.find((x) => x.id === id), entry = (id) => saved.maps[id] || null;
  async function refresh() {
    saved = await manifest(); elsewhere = run ? new Set() : await saving(); sums.clear(); clearTimeout(look); if (elsewhere.size && !gone) look = setTimeout(async () => { await refresh(); if (!gone && !run && !elsewhere.size) drawForm(); }, 3000);
    room = await navigator.storage?.estimate?.().catch(() => null) || null; if (room) room.safe = await navigator.storage.persisted?.().catch(() => false); if (!gone) { drawTop(); drawList(); }
  }

  // ---------- Status ----------
  function drawTop() {
    page.classList.toggle('cut', Boolean(net?.offline));   // without a connection the saved maps come first on a narrow screen
    const used = Object.values(saved.maps).reduce((a, x) => a + (x.bytes || 0), 0), count = Object.keys(saved.maps).length;
    fill(top,
      h('div', { class: 'offcard' }, h('label', { class: 'chk switch' }, h('input', { type: 'checkbox', id: 'offsw', role: 'switch', checked: saved.offline, disabled: Boolean(run), onchange: (e) => flip(e.target.checked) }), h('b', null, 'Work offline')),
        h('p', null, saved.offline ? 'On. Deepfield uses only what is saved here and opens no connection.' : 'Off. Switch it on to use only what is saved here, for example to check your maps before you travel.'),
        net?.offline && net.why !== 'switch' && h('p', { class: 'warn' }, net.why === 'server' ? 'Deepfield’s own address cannot be reached. This page opened from the copy saved here.' : 'There is no connection to the map servers right now, so nothing new can be saved.')),
      h('div', { class: 'offcard' }, h('b', null, 'Storage'),
        room?.quota ? [h('meter', { min: 0, max: room.quota, value: room.usage, 'aria-label': 'Storage used' }), h('p', null, `${megabytes(room.usage)} used of about ${megabytes(room.quota)} this browser allows. Saved maps take ${megabytes(used)}${count ? ` for ${n(count)} ${count === 1 ? 'map' : 'maps'}` : ''}.`)] : h('p', null, `Saved maps take ${megabytes(used)}. This browser does not say how much room is left.`),
        h('p', { class: 'dim' }, room?.safe ? 'The browser has agreed not to clear saved maps by itself.' : 'The browser may clear saved maps if this device runs short of space.', ' Clearing this site’s data removes them.')),
      h('div', { class: 'offcard' }, h('b', null, 'What opens without a connection'),
        h('p', null, 'If you run Deepfield on your own computer, its server and built-in catalogues keep answering without the internet. If you use a hosted copy, the page itself opens from the files saved in this browser.'),
        h('p', { class: 'dim' }, 'Searches of the archives need a connection. Answers you have already loaded are kept for a while.')));
  }
  async function flip(on) {
    try { await workOffline(on); } catch (e) { if (gone) return; drawTop(); document.getElementById('offsw')?.after(h('span', { class: 'warn', role: 'alert' }, `This browser did not store the change: ${plain(e)}`)); return; }
    if (gone) return;
    // The viewer remembers for as long as the page is open that its registry could not be reached, so start fresh.
    if (!on) return location.reload();
    net = await connection(); await refresh(); if (!gone) drawForm();
  }

  // ---------- Choosing ----------
  const usable = (t) => (t.mean.length > 0 || t.open) && !(st.radius < WHOLE && here?.[t.id] === false);
  const sums = new Map();   // costs worked out since the last change
  const cost = (t, only = false) => { const k = `${t.id}|${only}`; if (!sums.has(k)) sums.set(k, estimate(t, only ? { radius: 0, overview: true } : { ...st.place, radius: st.radius, detail: st.detail, overview: st.overview }, entry(t.id))); return sums.get(k); };
  // The whole sky in full detail is only sensible for the few maps that are coarse everywhere.
  const tooBig = (t) => st.radius >= WHOLE && cost(t).short > 0;
  const ticked = () => (maps || []).filter((t) => st.picked.has(t.id) && usable(t) && !tooBig(t) && cost(t).files > 0);
  function choose(p) { st.place = { name: p.name, ra: +p.ra, dec: +p.dec }; here = null; coverNote = ''; if (maps) { drawForm(); cover(); } }
  let due = 0;
  /** Ask the registry which maps have data at this place, before anyone spends time on a download. */
  async function cover() {
    coverCtl?.abort(); clearTimeout(due); if (net?.offline || !st.place) return;
    if (st.radius >= WHOLE) { here = null; coverNote = ''; return drawForm(); }
    const ctl = coverCtl = new AbortController();
    due = setTimeout(async () => {
      try { const d = await api('offlinecover', { ra: st.place.ra.toFixed(4), dec: st.place.dec.toFixed(4), r: st.radius }, ctl.signal); here = d.here; coverNote = ''; } catch (e) { if (e.name === 'AbortError') return; here = null; coverNote = 'The registry of sky maps did not answer, so it was not checked which maps have data at this place. Those that have none will say so when you save.'; }
      if (!gone && ctl === coverCtl) drawForm();
    }, 250);
  }
  const q = h('input', { type: 'search', id: 'offq', placeholder: 'Object name or coordinates', autocomplete: 'off' }), err = h('p', { class: 'err', role: 'alert' });
  async function find(e) {
    e.preventDefault(); const text = q.value.trim(); if (!text || st.finding) return; err.textContent = ''; st.finding = true; drawForm();
    const mine = [...PLACES, ...RADIO_PLACES].find((p) => p.name.toLowerCase().replace('’', "'") === text.toLowerCase().replace('’', "'"));
    try { const p = mine || await api('resolve', { q: text }); if (gone) return; q.value = ''; st.finding = false; choose({ name: mine || p.type === 'Position' ? p.name : text, ra: p.ra, dec: p.dec }); } catch (x) { if (gone) return; st.finding = false; drawForm(); err.textContent = `${x.message}.`.replace(/\.\.$/, '.'); }
  }
  const spot = () => { const s = store.get('spot'); return s && Number.isFinite(s.ra) && Number.isFinite(s.dec) ? s : null; };
  function row(t) {
    const c = named(t.id), e = cost(t), big = tooBig(t), full = e.files === 0 && Boolean(entry(t.id)), off = !usable(t) || big || full, size = !t.mean.length ? (t.open ? 'Size not known' : 'Its server is not answering') : st.radius < WHOLE && here?.[t.id] === false ? 'No data here' : big ? `Too large, about ${megabytes(12 * 4 ** t.order * t.mean.at(-1) * t.sky)}` : full ? 'Saved' : `${t.sky < 0.2 && st.radius < WHOLE ? 'up to ' : ''}${megabytes(e.bytes)}`;
    return h('li', { class: off ? 'off' : null }, h('label', null, h('input', { type: 'checkbox', id: `off-${t.id.replace(/\W+/g, '-')}`, checked: st.picked.has(t.id) && !off, disabled: off || Boolean(run), onchange: (x) => { x.target.checked ? st.picked.add(t.id) : st.picked.delete(t.id); drawFoot(); } }),
      h('span', null, h('b', null, c.name), h('small', null, [c.agency, c.range].filter(Boolean).join(', '))), h('span', { class: 'num' }, size, !off && !full && e.short > 0 && t.sky >= 0.2 && h('small', null, sharpness(e.short)))));
  }
  const foot = h('div', { class: 'offfoot' });
  function drawFoot() {
    const list = ticked(), e = list.map((t) => cost(t)), bytes = e.reduce((a, x) => a + x.bytes, 0), files = e.reduce((a, x) => a + x.files, 0), free = room?.quota ? room.quota - room.usage : Infinity;
    const go = `Save ${list.length === 1 ? 'this map' : `${n(list.length)} maps`}`;
    fill(foot, h('p', { role: 'status' }, list.length ? [h('b', null, `${n(list.length)} ${list.length === 1 ? 'map' : 'maps'}, ${st.radius < WHOLE && list.some((t) => t.sky < 0.2) ? 'up to ' : ''}about ${megabytes(bytes)}`), ` in ${n(files)} files${bytes > free ? '. That is more than this browser has room for' : ''}`] : 'Tick the maps you want to save.', net?.offline && h('span', { class: 'warn' }, saved.offline ? ' Switch off “Work offline” to save more.' : ' There is no connection to save with.')),
      h('button', { class: 'btn main', id: 'offsave', disabled: !list.length || !files || Boolean(run) || net?.offline || bytes > free, onclick: () => start(list.map((t) => ({ id: t.id, overview: st.overview, area: { ...(st.radius >= WHOLE ? { name: 'Whole sky', ra: 0, dec: 0 } : st.place), radius: st.radius, detail: st.detail } }))) }, list.length ? go : 'Save maps'));
  }
  function drawForm() {
    if (gone || !maps) return; sums.clear();
    const s = spot(), keep = document.activeElement?.id, p = st.place, all = maps.filter((t) => usable(t) && !tooBig(t)), rest = maps.filter((t) => t.mean.length && !(entry(t.id)?.overview && !entry(t.id).overview.partial)), over = rest.map((t) => cost(t, true)), sum = over.reduce((a, x) => a + x.bytes, 0);
    const places = [['Places', PLACES], ['Radio sources', RADIO_PLACES]].map(([label, items], g) => h('optgroup', { label }, items.map((x, i) => h('option', { value: `${g}-${i}` }, x.name))));
    fill(form,
      h('form', { class: 'find', onsubmit: find }, h('label', { class: 'grow2' }, 'Place', q), h('button', { class: 'btn', disabled: Boolean(st.finding) }, st.finding ? 'Finding…' : 'Find'),
        h('label', null, 'Or pick one', h('select', { id: 'offp', onchange: (e) => { const [g, i] = e.target.value.split('-').map(Number); const x = [PLACES, RADIO_PLACES][g]?.[i]; if (x) choose(x); } }, h('option', { value: '' }, 'Places in Deepfield'), places)),
        s && h('button', { class: 'btn', type: 'button', id: 'offsky', onclick: () => choose(s) }, 'Use the Sky page’s position')),
      err,
      h('p', { class: 'offplace' }, h('b', null, st.radius >= WHOLE ? 'The whole sky' : p.name), st.radius < WHOLE && h('span', { class: 'dim' }, at(p))),
      h('div', { class: 'find' }, h('label', null, 'Width', h('select', { id: 'offw', disabled: Boolean(run), onchange: (e) => { st.radius = +e.target.value; drawForm(); cover(); } }, WIDTHS.map(([v, t]) => h('option', { value: String(v), selected: v === st.radius }, t)))),
        h('label', null, 'Detail', h('select', { id: 'offd', disabled: Boolean(run), onchange: (e) => { st.detail = +e.target.value; drawForm(); } }, DETAIL.map(([v, t]) => h('option', { value: String(v), selected: v === st.detail }, t))))),
      h('label', { class: 'chk' }, h('input', { type: 'checkbox', id: 'offo', checked: st.overview, disabled: Boolean(run), onchange: (e) => { st.overview = e.target.checked; drawForm(); } }), 'Also save each map’s whole sky at low detail, so there is something to see when you zoom out or move away'),
      st.asked && !known(st.asked) && h('p', { class: 'warn' }, STOPS.some((x) => x.id === st.asked && x.band === 'optical') ? `${named(st.asked).name} is a visible-light survey, too large to save. These maps show the same place in other kinds of light.` : `${named(st.asked).name} is not one of the maps that can be saved. Pick from the ones below.`),
      coverNote && h('p', { class: 'warn' }, coverNote),
      h('div', { class: 'split' }, h('h3', null, 'Maps'), h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', id: 'offall', disabled: Boolean(run), onclick: () => { st.picked = new Set(all.map((t) => t.id)); drawForm(); } }, `Tick all ${n(all.length)}`), h('button', { class: 'btn', type: 'button', id: 'offnone', disabled: Boolean(run) || !st.picked.size, onclick: () => { st.picked.clear(); drawForm(); } }, 'Untick all'))),
      KINDS.map(([k, t]) => { const l = maps.filter((x) => x.kind === k); return l.length > 0 && h('fieldset', { class: 'offkind' }, h('legend', null, swatch(k), t), h('ul', null, l.map(row))); }),
      foot,
      h('div', { class: 'offcard' }, h('h3', null, 'Or save the overview of every map'), h('p', null, 'The whole sky at low detail: enough to see where things are, not to zoom in.'),
        h('div', { class: 'row' }, h('button', { class: 'btn', id: 'offover', disabled: !rest.length || Boolean(run) || net?.offline, onclick: () => start([...rest].sort((a, b) => a.over[0] - b.over[0]).map((t) => ({ id: t.id, overview: true, area: null }))) }, rest.length ? `Save ${n(rest.length)} ${rest.length === 1 ? 'overview' : 'overviews'}, about ${megabytes(sum)}` : 'Every overview is saved'))));
    drawFoot(); if (keep) document.getElementById(keep)?.focus({ preventScroll: true });
  }

  // ---------- Saving, with progress ----------
  const WORD = { wait: 'Waiting', saving: 'Saving', saved: 'Saved', part: 'Partly saved', none: 'No data here', silent: 'No answer', full: 'No room', stopped: 'Stopped', failed: 'Not saved' };
  async function start(jobs) {
    if (run || !jobs.length) return;
    const ctl = new AbortController(), mine = run = { ctl, held: null, open: null, jobs: jobs.map((j) => ({ ...j, state: 'wait', message: '', done: 0, total: 0, bytes: 0 })) };
    drawTop(); drawForm(); const ui = progress(mine); work.scrollIntoView({ block: 'start' });
    // Ask the browser not to clear these files when space runs short. It may say no; saving goes ahead either way.
    navigator.storage?.persist?.().catch(() => false);
    const queue = [...mine.jobs], one = async () => {
      for (let j; (j = queue.shift());) {
        if (ctl.signal.aborted) { j.state = 'stopped'; j.message = 'Not started.'; ui.draw(); continue; }
        j.state = 'saving'; ui.draw();
        try {
          const r = await saveMap(j.id, { overview: j.overview, low: known(j.id)?.low, cap: known(j.id)?.cap, area: j.area, label: { ...named(j.id), kind: known(j.id)?.kind || entry(j.id)?.kind || 'radio', sky: known(j.id)?.sky ?? entry(j.id)?.sky } }, { signal: ctl.signal, gate: async () => { if (mine.held) await mine.held; }, progress: (done, total, bytes) => { Object.assign(j, { done, total, bytes }); ui.soon(); } });
          Object.assign(j, r); if (r.state === 'full') { mine.full = true; ctl.abort(); }
        } catch (e) { j.state = ctl.signal.aborted ? 'stopped' : e.state || 'failed'; j.message = ctl.signal.aborted ? 'Nothing had arrived yet.' : e.state ? e.message : `This browser could not store it: ${plain(e)}`; if (!e.state && !ctl.signal.aborted) console.error(e); }
        ui.draw();
      }
    };
    // Three maps side by side, so that one slow archive does not hold up the rest.
    await Promise.all([one(), one(), one()]);
    run = null; if (gone) return;
    ui.finish(); await refresh(); if (!gone) drawForm();
  }
  /** Rows are made once and then updated in place, so that focus and screen readers are left in peace. */
  function progress(r) {
    const line = h('p', { role: 'status' }), bar = h('progress', { max: 1, value: 0, 'aria-label': 'Progress of this save' }), hold = h('button', { class: 'btn', onclick: () => pause() }, 'Pause'), stop = h('button', { class: 'btn', onclick: () => { stop.disabled = true; r.ctl.abort(); if (r.open) r.open(); } }, 'Cancel'), acts = h('div', { class: 'row' }, hold, stop);
    const rows = r.jobs.map((j) => { const word = h('b'), note = h('span'), again = h('span'), el = h('li', null, h('span', null, h('b', null, named(j.id).name), h('small', null, named(j.id).range)), h('span', { class: 'offstate' }, word, note, again)); return { j, el, word, note, again }; });
    const began = Date.now(); let bell = 0;
    function pause() { if (r.held) { r.open(); r.held = r.open = null; } else r.held = new Promise((ok) => { r.open = ok; }); hold.textContent = r.held ? 'Carry on' : 'Pause'; draw(); }
    function draw() {
      if (gone) return;
      const over = r.jobs.filter((j) => !['wait', 'saving'].includes(j.state)).length, part = r.jobs.reduce((a, j) => a + (['wait', 'saving'].includes(j.state) ? (j.total ? j.done / j.total : 0) : 1), 0) / r.jobs.length, bytes = r.jobs.reduce((a, j) => a + (j.bytes || 0), 0);
      bar.value = part; const text = r.held ? `Paused at ${megabytes(bytes)}.` : `${n(over)} of ${n(r.jobs.length)} maps finished, ${megabytes(bytes)} so far.`; if (line.textContent !== text) line.textContent = text;
      for (const { j, el, word, note } of rows) { el.className = j.state; word.textContent = WORD[j.state]; note.textContent = j.state === 'saving' ? (j.total ? `${n(j.done)} of up to ${n(j.total)} files, ${megabytes(j.bytes)}` : 'asking the archive') : j.state === 'wait' ? '' : j.message; }
    }
    const kept = h('p', { class: 'dim' }, 'Stay on this page while maps are being saved. If you leave, what has arrived is kept and you can finish later.');
    fill(work, h('div', { class: 'offcard' }, h('h3', null, 'Saving'), line, bar, acts, h('ul', { class: 'offjobs' }, rows.map((x) => x.el)), kept)); draw();
    return { draw, soon() { if (!bell) bell = setTimeout(() => { bell = 0; if (run === r) draw(); }, 200); }, finish() {
      clearTimeout(bell); r.held = null; draw(); const took = Math.max(1, Math.round((Date.now() - began) / 1000)), good = r.jobs.filter((j) => j.state === 'saved').length, bad = r.jobs.filter((j) => ['part', 'silent', 'stopped', 'full', 'failed'].includes(j.state)), bytes = r.jobs.reduce((a, j) => a + (j.bytes || 0), 0);
      line.textContent = `${n(good)} of ${n(r.jobs.length)} ${r.jobs.length === 1 ? 'map' : 'maps'} saved, ${megabytes(bytes)} in ${took === 1 ? '1 second' : `${n(took)} seconds`}.${r.full ? ' The browser ran out of room. Remove a saved map, then try the rest again.' : ''}`;
      kept.remove(); bar.remove(); fill(acts, bad.length > 0 && h('button', { class: 'btn', onclick: () => start(bad.map(({ id, overview, area }) => ({ id, overview, area }))) }, bad.length === 1 ? 'Try the unfinished map again' : `Try the ${n(bad.length)} unfinished maps again`), h('button', { class: 'btn', onclick: () => fill(work) }, 'Close'));
    } };
  }

  // ---------- What is saved ----------
  const newer = new Map();   // map ID -> the date of a newer version
  function drawList() {
    const order = KINDS.map(([k]) => k), ids = Object.keys(saved.maps).sort((a, b) => order.indexOf(saved.maps[a].kind) - order.indexOf(saved.maps[b].kind) || saved.maps[a].name.localeCompare(saved.maps[b].name));
    if (!ids.length) return fill(list, h('p', { class: 'dim' }, net?.offline ? 'No maps are saved in this browser, and there is no connection to save any now. When you have one, come back here first.' : 'No maps are saved yet. Pick a place and tick some maps to start.'));
    // Another tab can have started to save a map since this list was drawn.
    const drop = async (id, part) => { const done = await forget(id, part); await refresh(); if (gone) return; drawForm(); if (!done) checked.textContent = `${saved.maps[id]?.name || 'That map'} is being saved in another tab. Cancel it there first, or wait until it has finished.`; };
    const line = (id, x, a, whole, busy) => h('li', null, h('span', null, whole ? 'Whole sky, low detail' : a.radius >= WHOLE ? 'Whole sky, all detail' : `${a.name}, ${wide(a)}`, h('small', null, a.partial && elsewhere.has(id) ? 'being saved in another tab' : [megabytes(a.bytes || 0), day(a.at), a.partial ? 'only partly saved' : !whole && x.order > a.depth && sharpness(x.order - a.depth)].filter(Boolean).join(', '))),
      h('span', { class: 'row' }, a.partial && !busy && !net?.offline && h('button', { class: 'btn', onclick: () => start([whole ? { id, overview: true, area: null } : { id, overview: false, area: { ...a, detail: Math.max(0, x.order - a.want) } }]) }, 'Finish saving'),
        !a.partial && h('a', { class: 'btn', href: `#/sky?${new URLSearchParams(whole || a.radius >= WHOLE ? { t: 'Galactic Centre', ra: 266.4168, dec: -29.0078, fov: 60, s: id } : { t: a.name, ra: a.ra, dec: a.dec, fov: +Math.min(60, a.radius * 2).toFixed(3), s: id })}`, 'aria-label': `Show ${x.name} at ${whole ? 'the whole sky' : a.name}` }, 'Show'),
        h('button', { class: 'btn', disabled: busy, 'aria-label': `Remove ${whole ? 'the overview' : a.name} from ${x.name}`, onclick: () => drop(id, whole ? 'overview' : a) }, 'Remove')));
    const active = Boolean(run); fill(list, ids.map((id) => { const x = saved.maps[id], busy = active || elsewhere.has(id); return h('article', { class: 'offmap' }, h('div', { class: 'split' }, h('h3', null, swatch(x.kind), x.name, h('small', null, [x.agency, x.range].filter(Boolean).join(', '))), h('span', { class: 'row' }, h('span', { class: 'num' }, megabytes(x.bytes || 0)), h('button', { class: 'btn', disabled: busy, 'aria-label': `Remove ${x.name} and all its places`, onclick: () => drop(id, null) }, 'Remove map'))),
      newer.has(id) && h('p', { class: 'warn' }, `The archive has published a newer version, dated ${day(newer.get(id))}. `, h('button', { class: 'btn', disabled: busy, onclick: () => { newer.delete(id); start([...x.areas.map((a, i) => ({ id, overview: i === 0 && Boolean(x.overview), area: { ...a, detail: Math.max(0, x.order - a.want) } })), ...(x.areas.length ? [] : [{ id, overview: true, area: null }])]); } }, 'Save it again')),
      h('ul', null, x.overview && line(id, x, x.overview, true, busy), x.areas.map((a) => line(id, x, a, false, busy)))); }),
    h('div', { class: 'row' }, h('button', { class: 'btn', disabled: active || net?.offline, onclick: versions }, 'Check for newer versions'), ids.length > 1 && h('button', { class: 'btn', disabled: active || elsewhere.size > 0, onclick: (e) => sure(e.target, 'Remove everything', async () => { for (const id of ids) await forget(id); await refresh(); drawForm(); }) }, 'Remove all maps')), checked);
  }
  const checked = h('p', { class: 'dim', role: 'status' });
  /** A second press confirms. */
  function sure(btn, text, act) { if (btn.dataset.sure) return act(); btn.dataset.sure = '1'; btn.textContent = `${text}? Press again`; setTimeout(() => { if (btn.isConnected) { delete btn.dataset.sure; btn.textContent = 'Remove all maps'; } }, 4000); }
  async function versions() {
    checked.textContent = 'Asking the archives…'; const ctl = new AbortController(); let quiet = 0; newer.clear();
    await Promise.all(Object.entries(saved.maps).map(async ([id, x]) => { 
      for (const base of x.bases) try {
        const r = (await (await lane(base, () => load(`${base}/properties`, ctl.signal, { wait: 10000, fresh: true }))).body.text()).match(/^\s*hips_release_date\s*=\s*(\S+)/m)?.[1];
        if (r) { if (x.release && r > x.release) newer.set(id, r); return; }
      } catch { /* try its next server */ }
      quiet++;
    }));
    if (gone) return; drawList(); checked.textContent = `${newer.size ? `${n(newer.size)} ${newer.size === 1 ? 'map has' : 'maps have'} a newer version.` : 'No newer versions found.'}${quiet ? ` ${n(quiet)} ${quiet === 1 ? 'archive' : 'archives'} did not answer, so ${quiet === 1 ? 'that map was' : 'those maps were'} not checked.` : ''}`;
  }

  // ---------- Start ----------
  function update(p) {
    const ra = Number(p.get('ra')), dec = Number(p.get('dec')), w = Number(p.get('w'));
    if (p.has('ra') && p.has('dec') && ra >= 0 && ra < 360 && Math.abs(dec) <= 90) st.place = { name: (p.get('t') || `${ra}, ${dec}`).slice(0, 80), ra, dec };
    if (w > 0) st.radius = (WIDTHS.find(([r]) => r * 2 >= w * 0.99) || WIDTHS[4])[0];
    if (p.get('s')) { st.asked = p.get('s'); st.picked = new Set([st.asked]); }
    st.place ||= spot() || PLACES.find((x) => x.name === 'Centaurus A'); here = null;
    if (maps) { drawForm(); cover(); }
  }
  async function begin() {
    fill(form, loading('Fetching the list of maps…'));
    try { maps = await api('offlinemaps'); } catch (e) { if (!gone) fill(form, failure(`The list of maps did not load: ${e.message}.`, begin)); return; }
    if (gone) return; drawForm(); cover();
    // A map whose size could not be measured lives on a single server that was closed at the time. Ask whether it is back.
    for (const t of maps.filter((x) => !x.mean.length)) api('mapstatus', { id: t.id }).then((d) => { t.open = d.ok; if (!gone && d.ok && !run) drawForm(); }).catch(() => { /* it stays unavailable */ });
  }
  update(params || new URLSearchParams());
  await recount().catch((e) => console.warn('Saved maps could not be counted:', e.message));
  await refresh(); begin();
  connection().then((c) => { net = c; if (!gone) { drawTop(); drawList(); if (maps) { drawForm(); if (!c.offline && !here) cover(); } } });
  const check = () => connection().then((c) => { net = c; if (!gone && !run) { drawTop(); drawList(); drawForm(); if (!c.offline) cover(); } });
  addEventListener('online', check); addEventListener('offline', check);
  return { update, leave() { gone = true; clearTimeout(look); run?.ctl.abort(); run?.open?.(); coverCtl?.abort(); clearTimeout(due); removeEventListener('online', check); removeEventListener('offline', check); } };
}
