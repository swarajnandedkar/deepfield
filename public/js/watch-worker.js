// The watch list's image comparison: fetches a new image and an older one of a place and looks for what changed, with the Timeline's own
// study(). Runs as a module worker, because fetching and comparing megabytes of pixels must not slow the page. The functions are exported for tests.
import { N, fetchEpoch } from './epochs.js';
import { study, sources, widthAt, starWidth, tooSharp } from './changes.js';
import { resample, gridSky, project } from './wcs.js';

export const WIDEST = 20;   // arcminutes that the cutout service sends in one go
const D = Math.PI / 180, CROP = 44;
/** Arcseconds between two places close together. */
export const apart = (a, b) => Math.hypot((((a.ra - b.ra + 540) % 360) - 180) * Math.cos(a.dec * D), a.dec - b.dec) * 3600;

/** Centres and width of the squares a field is compared in: at most 12 arcminutes each, so that faint things are not lost between coarse pixels. */
export function tiles({ ra, dec }, width) {
  const w = Math.min(WIDEST, Math.max(8, width)), k = Math.ceil(w / 12), step = w / k, out = [];
  for (let j = 0; j < k; j++) for (let i = 0; i < k; i++) { const x = (i - (k - 1) / 2) * step, y = (j - (k - 1) / 2) * step, d = dec + y / 60; out.push({ ra: (ra + x / 60 / Math.cos(d * D) + 360) % 360, dec: d, fov: (step * 1.06) / 60, N }); }
  return { width: w, list: out };
}
/** Fetch images in turn until one covers the field. get(e, place, signal) is fetchEpoch, or a stand-in in tests. */
async function firstFull(list, place, get, signal, tries = 3) {
  let part = null, why = null;
  for (const e of list.slice(0, tries)) { try { const f = await get(e, place, signal), z = resample(f.img, place.ra, place.dec, place.fov, 100); let on = 0; for (const v of z) if (v === v) on++; if (on > 9200) return { e, f }; if (on > 5000 && (!part || on > part.on)) part = { e, f, on }; } catch (x) { if (x.name === 'AbortError') throw x; why = x; } }
  if (part) return { ...part, part: part.on / 1e4 }; if (why) throw why; return null;
}
const crop = (side, x, y) => { const X = Math.max(0, Math.min(N - CROP, Math.round(x - CROP / 2))), Y = Math.max(0, Math.min(N - CROP, Math.round(y - CROP / 2))), out = new Float32Array(CROP * CROP); for (let j = 0; j < CROP; j++) for (let i = 0; i < CROP; i++) out[j * CROP + i] = side.z[(Y + j) * N + X + i]; return { z: Array.from(out, (v) => (v === v ? +v.toFixed(2) : null)), top: +side.top.toFixed(1), n: CROP }; };

/** Compare one older and one newer image over all the squares of a field. Returns { items, pairs, thin }: items carry ra, dec, kind, snr, sharp and small crops. */
export function compareField(old, fresh, place, width) {
  const t = tiles(place, width), items = []; let pairs = 0, thin = 0;
  for (const p of t.list) {
    const r = study(old.f, fresh.f, p, resample); if (r.empty || r.thin) { thin++; continue; } pairs += r.pairs;
    let star; const toPix = project(fresh.f.img.wcs), im = fresh.f.img, at = (q) => gridSky(p.ra, p.dec, p.fov, N, q.x, q.y);
    for (const it of r.items) {
      const [ra, dec] = at(it); if (apart(place, { ra, dec }) > Math.max(60, width * 30) || items.some((q) => apart(q, { ra, dec }) < 3)) continue;
      // Light sharper than any star in the image did not come through the telescope: a particle hit the camera.
      let sharp = false; if (it.kind === 'new') { star ??= starWidth(im.data, im.w, sources(r.B.z, N).filter((q) => q.snr > 30).slice(0, 40).map((q) => toPix(...at(q))), im.h, Number(im.header?.SATURATE) || 0); sharp = tooSharp(widthAt(im.data, im.w, ...toPix(ra, dec), im.h), star); }
      items.push({ kind: it.kind, ra: +ra.toFixed(6), dec: +dec.toFixed(6), snr: +it.snr.toFixed(1), mag: it.mag ? +it.mag.toFixed(2) : null, px: it.px || null, sharp, before: crop(r.A, it.x, it.y), after: crop(r.B, it.x, it.y) });
    }
  }
  return { items, pairs, thin: thin === t.list.length };
}
const alike = (a, b) => a.kind === b.kind || (/new|brighter/.test(a.kind) && /new|brighter/.test(b.kind)) || (/gone|fainter/.test(a.kind) && /gone|fainter/.test(b.kind));
/**
 * The whole job. job: { place: { ra, dec }, width in arcminutes, fresh: newest images first, older: best reference first }, all entries from listEpochs or listYear in one colour.
 * A second new image, from another night, is compared too: what shows on both is steady, what shows on one may be an asteroid or a flaw.
 * Things that vanished or moved are also looked for in a second older image, because the first may have caught an asteroid.
 * Returns { a, b, second, items, pairs, thin, part }; items have nights: 2 when the other images agree, 1 when one does not, null when there was none to ask.
 */
export async function comparePlace({ place, width, fresh, older }, { get = fetchEpoch, signal, step = () => {} } = {}) {
  const field = { ...place, fov: tiles(place, width).width / 60 }; step('Fetching the newest image');
  const b = await firstFull(fresh, field, get, signal); if (!b) return null; step('Fetching an older image');
  const a = await firstFull(older.filter((e) => e.id !== b.e.id), field, get, signal); if (!a) return null; step('Comparing the two');
  const one = compareField(a, b, place, width); let second = null;
  if (one.items.length) {
    const rest = fresh.filter((e) => e.date !== b.e.date && e.date !== a.e.date); step('Checking against another night');
    second = rest.length ? await firstFull(rest, field, get, signal, 2).catch((e) => { if (e.name === 'AbortError') throw e; return null; }) : null;
    const two = second && compareField(a, second, place, width); for (const it of one.items) it.nights = !two || two.thin ? null : two.items.some((q) => alike(q, it) && apart(q, it) < 4) ? 2 : 1;
    if (one.items.some((q) => q.kind !== 'new')) {
      const more = older.filter((e) => e.id !== a.e.id && e.id !== b.e.id), prior = more.length ? await firstFull(more, field, get, signal, 2).catch((e) => { if (e.name === 'AbortError') throw e; return null; }) : null, was = prior && compareField(prior, b, place, width);
      if (was && !was.thin) for (const it of one.items) if (it.kind !== 'new' && !was.items.some((q) => alike(q, it) && apart(q, it) < 4)) it.nights = 1;
    }
  }
  return { a: a.e, b: b.e, second: second?.e || null, items: one.items, pairs: one.pairs, thin: one.thin, part: Math.min(a.part || 1, b.part || 1) };
}

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) self.onmessage = async ({ data }) => {
  try { self.postMessage({ result: await comparePlace(data, { step: (text) => self.postMessage({ step: text }) }) }); } catch (e) { self.postMessage({ error: e.message }); }
};
/** Run it off the page's own thread. Aborting the signal stops the downloads and the sums. */
export const comparePlaceAway = (job, { signal, step } = {}) => new Promise((ok, no) => {
  const w = new Worker('/js/watch-worker.js', { type: 'module' }), end = (f, v) => { w.terminate(); signal?.removeEventListener('abort', stop); f(v); }, stop = () => end(no, new DOMException('stopped', 'AbortError'));
  if (signal?.aborted) return stop(); signal?.addEventListener('abort', stop);
  w.onmessage = ({ data }) => { if (data.step) step?.(data.step); else if (data.error) end(no, new Error(data.error)); else end(ok, data.result); }; w.onerror = () => end(no, new Error('the comparison could not be started')); w.postMessage(job);
});
