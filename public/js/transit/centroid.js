// Does the star's image shift when the dip happens? TESS pixels are 21 arcseconds wide, so a faint eclipsing binary next
// door can put its dip into the target's light curve. If it does, the centre of light moves away from it during each dip.
// Works on the mission's own 2-minute, 20-second and TESS-SPOC files, which carry MOM_CENTR1 (column) and MOM_CENTR2 (row).
import { table, column } from './fitstable.js';
import { SPOC_MASK, bin, trend, median, scatter } from './lightcurve.js';

const PIXEL = 21;   // arcseconds

function series(buf) {
  const { primary, hdu } = table(buf, ['TIME', 'MOM_CENTR1', 'MOM_CENTR2']), has = (n) => hdu?.columns.some((c) => c.name === n);
  if (!hdu || !has('MOM_CENTR1')) return null;
  const T = column(buf, hdu, 'TIME'), X = column(buf, hdu, 'MOM_CENTR1'), Y = column(buf, hdu, 'MOM_CENTR2'), Q = column(buf, hdu, 'QUALITY'), F = has('PDCSAP_FLUX') ? column(buf, hdu, 'PDCSAP_FLUX') : null, keep = [];
  for (let i = 0; i < T.length; i++) if (T[i] === T[i] && X[i] === X[i] && Y[i] === Y[i] && !(Q[i] & SPOC_MASK) && (!F || F[i] === F[i])) keep.push(i);
  return { sector: primary.SECTOR ?? hdu.header.SECTOR, time: Float64Array.from(keep, (i) => T[i]), x: Float64Array.from(keep, (i) => X[i]), y: Float64Array.from(keep, (i) => Y[i]) };
}
// Remove slow drift the same way as for brightness, on 10-minute averages.
function flatten(time, v, window) {
  const b = bin(time, v, 10 / 1440), tr = trend(b.time, b.flux, { method: 'biweight', window }), out = new Float64Array(v.length); let j = 0;
  for (let i = 0; i < v.length; i++) { while (j < b.time.length - 2 && b.time[j + 1] < time[i]) j++; const a = b.time[j], c = b.time[j + 1], u = c === undefined || c === a ? 0 : Math.min(1, Math.max(0, (time[i] - a) / (c - a))); out[i] = v[i] - (tr[j] + ((tr[j + 1] ?? tr[j]) - tr[j]) * u); }
  return out;
}
// Mean inside the dips minus mean outside, with an error from how much averages of the same length wander anyway.
function inOut(time, v, { period, epoch, duration }) {
  let si = 0, ni = 0; const out = [], ot = [];
  for (let i = 0; i < time.length; i++) { const x = (time[i] - epoch) / period, dt = Math.abs(x - Math.round(x)) * period; if (dt <= duration / 2) { si += v[i]; ni++; } else if (dt > duration) { out.push(v[i]); ot.push(time[i]); } }
  if (ni < 5 || out.length < 50) return null;
  const means = [], counts = []; let from = 0;
  while (from < ot.length) { let to = from, s = 0; while (to < ot.length && ot[to] < ot[from] + duration) { s += out[to]; to++; } means.push(s / (to - from)); counts.push(to - from); from = to; }
  const full = median(counts), solid = means.filter((_, i) => counts[i] >= 0.6 * full), slow = scatter(solid, median(solid));
  return { shift: si / ni - median(out), err: slow / Math.sqrt(ni / full), n: ni };
}

/**
 * files: light-curve ArrayBuffers; sig: { period, epoch, duration, depth } from the search.
 * Per sector: the shift in thousandths of a pixel, its significance, and how far away the true source would be (shift / depth).
 * A shift under 3 sigma says nothing either way; one over 5 sigma that points the same distance in several sectors is a neighbour's dip.
 */
export function centroidShift(files, sig, { window = 0.75 } = {}) {
  return files.map(series).filter(Boolean).map((s) => {
    const dx = inOut(s.time, flatten(s.time, s.x, window), sig), dy = inOut(s.time, flatten(s.time, s.y, window), sig);
    if (!dx || !dy) return { sector: s.sector, usable: false };
    const shift = Math.hypot(dx.shift, dy.shift), err = Math.hypot(dx.shift * dx.err, dy.shift * dy.err) / (shift || 1), sigma = Math.hypot(dx.shift / dx.err, dy.shift / dy.err);
    return { sector: s.sector, usable: true, column: dx.shift, row: dy.shift, shift, err, sigma, arcsec: (shift / sig.depth) * PIXEL, arcsecErr: (err / sig.depth) * PIXEL, points: dx.n };
  });
}

/** How far the middle of the light sits from the star itself, at most, because neighbours shine into the same pixels. In arcseconds. */
export function pulled(star) { let f = 0, d = 0; for (const n of star.neighbours || []) { const w = 10 ** (-0.4 * (n.tmag - star.tmag)); f += w; d += w * n.sep; } return d / (1 + f); }
/**
 * What the shifts say, taken over all sectors. The camera is turned between sectors, so directions cannot be compared, but distances can.
 * Returns { state, within?, arcsec?, sectors }:
 *   'here'  no sector shows a shift, so the light is lost within "within" arcseconds of the star
 *   'away'  every sector shows one, all pointing about equally far away, and further than the neighbours' own light can explain
 *   'open'  the sectors disagree, or show something that is no neighbour (a jump of seven pixels is the camera, not a star)
 */
export function sourceOf(list, star = {}) {
  const use = list.filter((c) => c.usable && c.arcsecErr < 40), sectors = use.map((c) => c.sector); if (!use.length) return { state: 'open', none: true, sectors };
  if (use.every((c) => c.sigma < 3 || c.arcsec + 2 * c.arcsecErr < 10.5)) return { state: 'here', within: Math.max(5, ...use.map((c) => c.arcsec + 3 * c.arcsecErr)), sectors };
  const far = use.map((c) => c.arcsec), lo = Math.min(...far), hi = Math.max(...far), least = use.length > 1 ? 5 : 8;
  if (use.every((c) => c.sigma >= least) && lo >= 10 && hi < 150 && hi < 2 * lo && lo > 1.5 * pulled(star) + 8) return { state: 'away', arcsec: far.reduce((a, b) => a + b, 0) / far.length, sectors };
  return { state: 'open', sectors };
}
