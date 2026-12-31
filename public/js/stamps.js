// Small pictures of one spot, north up and east left, cut from survey images.
import { h, fill } from './dom.js';
import { listEpochs, listYear, fetchEpoch, when } from './epochs.js';
import { resample } from './wcs.js';
import { normalise } from './changes.js';
import { render, MAPS } from './filters.js';

/** A stretch that shows faint light without burning out the bright. */
const stretch = (top) => { const hi = Math.max(8, top), k = Math.asinh(hi / 3); return (v) => Math.asinh(Math.max(0, v - 0.5) / 3) / k; };
export function paint(canvas, z, N, top) { canvas.width = canvas.height = N; const g = canvas.getContext('2d'), im = g.createImageData(N, N); render(z, stretch(top), MAPS.grey[1], false, im.data); g.putImageData(im, 0, 0); return canvas; }
/** A gap in the middle, so that the thing itself stays visible. ring: radius of a circle as a share of the picture's width. */
export const cross = (ring = 0) => h('svg:svg', { viewBox: '0 0 100 100', class: 'marks', 'aria-hidden': 'true' }, h('svg:g', { class: 'aimx' }, [[34, 50, 43, 50], [57, 50, 66, 50], [50, 34, 50, 43], [50, 57, 50, 66]].map(([x1, y1, x2, y2]) => h('svg:line', { x1, y1, x2, y2 })), ring > 0 && ring < 0.5 && h('svg:circle', { cx: 50, cy: 50, r: ring * 100 })));

// The deepest pictures first, then plates, which cover everything.
const DEEP = ['hips:ps1_r', 'hips:des_r', 'hips:sdss_r', 'hips:mass_j'], SIZE = 240;
/** Fetch the first of these images that really covers the spot. Returns { e, z, top } or null. */
async function firstGood(list, place, signal) {
  for (const e of list) { try { const f = await fetchEpoch(e, place, signal), n = normalise(resample(f.img, place.ra, place.dec, place.fov, SIZE)); if (n && n.filled > 0.7) return { e, z: n.z, top: n.top }; } catch (x) { if (x.name === 'AbortError') throw x; } }
  return null;
}
const figure = (got, label, note, ring) => { const c = h('canvas', { role: 'img', 'aria-label': `${label}: ${got.e.telescope}, ${when(got.e)}` }); paint(c, got.z, SIZE, got.top); return h('figure', { class: 'frame' }, h('div', { class: 'pic1' }, c, cross(ring)), h('figcaption', null, h('b', null, label), h('span', null, `${got.e.telescope}, ${when(got.e)}`), note && h('small', null, note))); };

/**
 * Two pictures of a spot in `host`: a deep reference, and the Zwicky, Pan-STARRS or PTF image nearest a date (the newest one without a date).
 * ring: the radius of the search circle in arcseconds.
 */
export async function pictures(host, place, { at, ring, signal }) {
  const wide = { ...place, fov: Math.max(2 / 60, Math.min(0.1, (ring * 12) / 3600)) }, slot = (t) => h('div', { class: 'slot' }, h('p', { class: 'dim busy', role: 'status' }, t)), a = slot('Fetching a deep image…'), b = slot(at ? 'Looking for an image near your date…' : 'Looking for the newest image…'); fill(host, a, b);
  const width = `${(wide.fov * 60).toFixed(0)}′ wide`, r = ring / 3600 / wide.fov, gone = (el, t) => fill(el, h('p', { class: 'dim' }, t));
  const deep = async () => {
    const { items } = await listEpochs(wide, { sources: ['merged'], signal }), first = await firstGood(DEEP.map((id) => items.find((e) => e.id === id)).filter(Boolean).slice(0, 2), wide, signal);
    const got = first || await firstGood((await listEpochs(wide, { sources: ['plates'], signal })).items.filter((e) => e.family === 'red').sort((p, q) => q.from - p.from), wide, signal);
    if (got) fill(a, figure(got, 'What is usually here', `${width}, north up, east left`, r)); else gone(a, 'No reference image of this spot arrived.');
  };
  const near = async () => {
    const day = at ? Date.parse(at.slice(0, 10)) : Date.now(), y = new Date(day).getUTCFullYear(), src = y >= 2018 ? ['ztf'] : y >= 2009 ? ['ptf', 'ps1'] : [];
    if (!src.length || place.dec < -30) return gone(b, at && y < 2009 ? 'The nightly surveys Deepfield reads began in 2009, so there is no image near your date.' : 'No nightly survey that Deepfield reads covers this part of the sky.');
    let list = []; for (const back of at ? [0] : [0, 1, 2]) { const got = await Promise.all(src.map((s) => listYear(wide, s, y - back, signal).catch((e) => { if (e.name === 'AbortError') throw e; return []; }))); list = got.flat(); if (list.length) break; }
    const off = (e) => Math.abs(Date.parse(e.date) - day) / 864e5, got = await firstGood(list.sort((p, q) => off(p) - off(q) || (p.family === 'red' ? -1 : 1)).slice(0, 4), wide, signal); if (!got) return gone(b, `No image of this spot ${at ? 'near your date' : 'from the last few years'} arrived.`);
    const d = Math.round(off(got.e)); fill(b, figure(got, at ? (d < 1 ? 'On your date' : 'Nearest to your date') : 'The newest image', at ? (d < 1 ? 'The Zwicky survey happened to look that night' : `${d} ${d === 1 ? 'day' : 'days'} away from your date`) : `${width}`, r));
  };
  await Promise.all([deep, near].map((f, i) => f().catch((e) => { if (e.name !== 'AbortError') gone([a, b][i], `This image did not arrive: ${e.message}.`); })));
}
