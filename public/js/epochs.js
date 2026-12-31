// Dated images of one place. Shared by the Timeline, the watch list and the hunts.
import { api, day } from './dom.js';
import { parseFits, lineariseMap } from './wcs.js';

export const N = 400;   // side of the common grid that images are laid on, in pixels
export const NOW = new Date().getFullYear() + new Date().getMonth() / 12;
export const SOURCES = ['merged', 'plates', 'ps1', 'ptf', 'ztf', 'skymapper', 'hubble', 'legacy', 'wise', 'vlass', 'harvard'];
export const SOURCE_NAMES = { ps1: 'Pan-STARRS', ptf: 'PTF', ztf: 'ZTF', plates: 'the plate archive', skymapper: 'SkyMapper', hubble: 'Hubble', legacy: 'DECam, Bok and Mayall', wise: 'WISE and NEOWISE', vlass: 'the VLA Sky Survey', harvard: 'the Harvard plates', merged: 'the survey list' };
// Widest field, in arcminutes, that each cutout service handles well.
export const LIMITS = { ps1: 20, ptf: 20, ztf: 20, skym: 10, hla: 6, hst: 2.5, ls: 10, vla: 10, wise: 40, dasch: 20 };
export const inWidth = (e, arcmin) => arcmin <= (LIMITS[e.id.split(':')[0]] || 60);

export const when = (e) => (e.date ? day(e.date) : `${e.from} to ${Math.min(e.to, Math.floor(NOW))}`);
export const mid = (e) => (e.from + Math.min(e.to, NOW)) / 2;
export const short = (e) => (e.date ? e.date.slice(0, 4) : `${e.from}–${String(e.to).slice(2)}`);
export const famName = (f, names) => names[f]?.[0] || (f.startsWith('hst-') ? `Hubble ${f.slice(4).toUpperCase()}` : f);
// Two images from one year are told apart by day, otherwise by year.
export const sameYear = (a, b) => a.date && b.date && a.date.slice(0, 4) === b.date.slice(0, 4);
export const tell = (e, o) => (sameYear(e, o) ? day(e.date).replace(/,? \d{4}$/, '') : short(e));
export const inOn = (e, o) => `${sameYear(e, o) ? 'on' : 'in'} ${tell(e, o)}`;

/**
 * Fetch one dated image. e: an entry from listEpochs; place: { ra, dec, fov } in degrees.
 * Returns { img, res, linear, merged, picture }: img is { w, h, data, wcs } ready for resample() in wcs.js;
 * linear says the pixels record true brightness; picture marks a processed 8-bit rendition, which is for looking at only.
 */
export async function fetchEpoch(e, place, signal) {
  const r = await fetch(`/api/epochimage?${new URLSearchParams({ id: e.id, ra: place.ra, dec: place.dec, fov: place.fov, ...(e.wcs ? { scale: (Math.abs(e.wcs.cd[0]) * 3600).toFixed(4) } : {}) })}`, { signal });
  if (!r.ok) throw new Error((await r.json().catch(() => null))?.error || `HTTP ${r.status}`);
  if (/fits/.test(r.headers.get('content-type'))) { const im = parseFits(await r.arrayBuffer()); if (e.asinh) lineariseMap(im); return { img: im, res: e.res, linear: !e.plate, merged: !!e.merged }; }
  // A picture cutout: its geometry comes from the full image it was cut from.
  const w = JSON.parse(r.headers.get('x-wcs') || 'null') || e.wcs, size = Number(r.headers.get('x-size')), bmp = await createImageBitmap(await r.blob()), c = document.createElement('canvas');
  c.width = bmp.width; c.height = bmp.height; const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(bmp, 0, 0);
  const px = g.getImageData(0, 0, c.width, c.height).data, data = new Float32Array(c.width * c.height);
  for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) data[(c.height - 1 - y) * c.width + x] = px[(y * c.width + x) * 4];
  const f = size / c.width;
  return { img: { w: c.width, h: c.height, data, wcs: { crval: [place.ra, place.dec], crpix: [(c.width + 1) / 2, (c.height + 1) / 2], cd: w.cd.map((v) => v * f) } }, res: e.res, linear: false, picture: true };
}

/**
 * Ask every source for the dated images that cover a place. onPart(newItems, source) fires as each source answers.
 * Resolves with { items, missing } where missing names the sources that did not answer.
 */
export async function listEpochs(place, { signal, onPart, sources = SOURCES } = {}) {
  const items = [], missing = [];
  await Promise.all(sources.map((source) => api('epochs', { source, ra: place.ra, dec: place.dec, fov: place.fov }, signal).then((d) => {
    const seen = new Set(items.map((e) => e.id)), fresh = d.items.filter((e) => !seen.has(e.id)); items.push(...fresh); if (d.partial) missing.push(`some of ${SOURCE_NAMES[source]}`); onPart?.(fresh, source);
  }, (e) => { if (e.name === 'AbortError') throw e; missing.push(SOURCE_NAMES[source] || source); onPart?.([], source); })));
  return { items, missing };
}
/** Every image one survey took of a place in one year. source: ztf, ptf, ps1, skymapper or hubble. */
export const listYear = (place, source, year, signal) => api('epochs', { source, ra: place.ra, dec: place.dec, year }, signal).then((d) => d.items);
