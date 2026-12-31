// Shared plumbing: timeouts, per-host concurrency, and a small in-memory cache.
import { readFile } from 'node:fs/promises';
import path from 'node:path';

/** A bundled file from data/. A hosted copy packs the code into one file elsewhere, so the folder is then found from where the program runs. */
export const bundled = (f) => readFile(new URL(`../data/${f}`, import.meta.url)).catch(() => readFile(path.join(process.cwd(), 'data', f)));

export class UpstreamError extends Error {
  constructor(host, message) { super(message); this.host = host; }
}

/** Thrown for a request the caller got wrong; the API answers 400 with the message. */
export class BadRequest extends Error {}
/** A number from the query string, checked against a range. */
export const inRange = (v, lo, hi, name) => {
  const n = v === null || v === '' ? NaN : Number(v);
  if (!Number.isFinite(n) || n < lo || n > hi) throw new BadRequest(`${name} must be between ${lo} and ${hi}`);
  return n;
};
/** A required, short text parameter. */
export const text = (p, k, max = 120) => { const v = (p.get(k) || '').trim(); if (!v || v.length > max) throw new BadRequest(`${k} is required`); return v; };

const lanes = new Map();
const LANE = { 'ssd-api.jpl.nasa.gov': 'ssd.jpl.nasa.gov' };
const LIMIT = { 'ssd.jpl.nasa.gov': 1 };   // JPL's fair-use policy: one request at a time across all its services

async function lane(host, fn) {
  const l = lanes.get(host) || lanes.set(host, { active: 0, queue: [] }).get(host);
  if (l.active >= (LIMIT[host] || 5)) await new Promise((r) => l.queue.push(r));
  l.active++;
  try { return await fn(); } finally { l.active--; l.queue.shift()?.(); }
}

export async function get(url, { timeout = 20000, as = 'json', headers = {}, keepErrors = false } = {}) {
  const u = new URL(url);
  return lane(LANE[u.host] || u.host, async () => {
    let r;
    try {
      r = await fetch(u, { signal: AbortSignal.timeout(timeout), headers: { 'user-agent': 'deepfield/1.0 (archive browser)', ...headers }, redirect: as === 'location' ? 'manual' : 'follow' });
    } catch (e) {
      throw new UpstreamError(u.host, e.name === 'TimeoutError' ? `no answer within ${Math.round(timeout / 1000)} s` : 'could not connect');
    }
    // TAP services explain a bad query in the body of a 400, so let the caller read it.
    if (keepErrors && r.status >= 400 && r.status < 500) return r.text();
    if (as === 'location') { const to = r.headers.get('location'); if (to) { await r.body?.cancel(); return { location: to }; } if (r.ok) return { body: await r.text() }; }
    if (!r.ok) throw new UpstreamError(u.host, `answered with HTTP ${r.status}`);
    if (as === 'bytes') return r.arrayBuffer();
    const text = await r.text();
    if (as === 'text') return text;
    try { return JSON.parse(text); } catch { throw new UpstreamError(u.host, 'sent an unreadable answer'); }
  });
}

/** Start each candidate a little after the last, or as soon as the last one fails, and take whichever answers first. */
export function race(attempts, gap = 1500) {
  const runs = [];
  attempts.forEach((a, i) => {
    const before = runs[i - 1];
    runs.push((async () => {
      if (before) await Promise.race([new Promise((r) => { setTimeout(r, i * gap); }), new Promise((r) => { before.catch(r); })]);
      return a();
    })());
  });
  return Promise.any(runs).catch((e) => { throw e.errors?.find((x) => x instanceof UpstreamError) || e.errors?.at(-1) || e; });
}

/** Footprints can run to thousands of vertices; keep enough to draw the outline. */
export function outline(s) {
  const t = s === null || s === undefined ? '' : String(s).trim();
  if (!/POLYGON|CIRCLE/i.test(t)) return null;
  const shapes = [...t.matchAll(/(POLYGON|CIRCLE)\s+(?:[A-Z][A-Z0-9]*\s+)*((?:[-+\d.eE]+\s*)+)/gi)].slice(0, 8).map(([, k, n]) => {
    const v = n.trim().split(/\s+/).map(Number);
    if (v.some((x) => !Number.isFinite(x))) return null;
    if (k.toUpperCase() === 'CIRCLE') return v.length >= 3 ? { circle: v.slice(0, 3) } : null;
    const pts = [];
    for (let i = 0; i + 1 < v.length; i += 2) pts.push([+v[i].toFixed(5), +v[i + 1].toFixed(5)]);
    // Drop vertices that sit on top of the previous one, then cap the rest.
    const lat = pts.map((p) => p[1]), tiny = (Math.max(...lat) - Math.min(...lat)) * 0.03;
    const keep = pts.filter((p, i) => !i || Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) > tiny);
    const use = keep.length >= 3 ? keep : pts, step = Math.ceil(use.length / 40);
    return use.length >= 3 ? { polygon: use.filter((_, i) => i % step === 0) } : null;
  }).filter(Boolean);
  return shapes.length ? shapes : null;
}

const store = new Map();
/** Cache successful results; share one in-flight request between callers. */
export function cached(key, ttlMs, fn) {
  const hit = store.get(key);
  if (hit && hit.until > Date.now()) return hit.value;
  const value = Promise.resolve().then(fn);
  store.set(key, { until: Date.now() + ttlMs, value });
  value.catch(() => { if (store.get(key)?.value === value) store.delete(key); });
  if (store.size > 500) store.delete(store.keys().next().value);
  return value;
}

export const mjdToIso = (mjd) => {
  if (mjd === null || mjd === undefined || mjd === '') return null;
  const n = Number(mjd);
  return Number.isFinite(n) && n > 0 ? new Date((n - 40587) * 86400000).toISOString().slice(0, 19) : null;
};
export const num = (v) => (v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? null : Number(v));
export const clean = (s) => (s === null || s === undefined ? null : String(s).trim() || null);
export const https = (u) => (u ? String(u).replace(/^http:/, 'https:') : null);

export function tap(base, query, extra = {}) {
  const u = new URL(base);
  const p = { REQUEST: 'doQuery', LANG: 'ADQL', FORMAT: 'json', QUERY: query, ...extra };
  for (const [k, v] of Object.entries(p)) if (v !== null) u.searchParams.set(k, v);
  return u.href;
}

/** RA/Dec box as an ADQL clause, for services whose cone search is slow. Handles the RA 0/360 seam. */
export function box(raCol, decCol, ra, dec, r) {
  const d1 = Math.max(-90, dec - r), d2 = Math.min(90, dec + r);
  const decl = `${decCol} between ${d1.toFixed(6)} and ${d2.toFixed(6)}`;
  const c = Math.cos((Math.max(Math.abs(d1), Math.abs(d2)) * Math.PI) / 180);
  const w = c < 0.01 ? 180 : Math.min(180, r / c);
  if (w >= 180) return decl;
  const lo = ra - w, hi = ra + w;
  const f = (x) => x.toFixed(6);
  const ras = lo < 0 ? `(${raCol} >= ${f(lo + 360)} or ${raCol} <= ${f(hi)})`
    : hi > 360 ? `(${raCol} >= ${f(lo)} or ${raCol} <= ${f(hi - 360)})`
      : `${raCol} between ${f(lo)} and ${f(hi)}`;
  return `${decl} and ${ras}`;
}

export function separation(ra1, dec1, ra2, dec2) {
  const k = Math.PI / 180;
  const a = Math.sin(((dec2 - dec1) * k) / 2) ** 2 + Math.cos(dec1 * k) * Math.cos(dec2 * k) * Math.sin(((ra2 - ra1) * k) / 2) ** 2;
  return (2 * Math.asin(Math.min(1, Math.sqrt(a)))) / k;
}
