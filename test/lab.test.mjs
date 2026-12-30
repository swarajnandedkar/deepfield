// Timeline lab: filters, the playback comparison and brightness over time. Offline: every image here is synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as filt from '../public/js/filters.js';
import { normalise, sources, study, pairUp, strongest, aperture, skyNoise, lightCurve, widthAt, starWidth, tooSharp } from '../public/js/changes.js';
import { resample } from '../public/js/wcs.js';
import { chooseFrames, compass, barHeight, dateTicks, dayNumber, MAX_FRAMES } from '../public/js/timeline.js';

const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} is not within ${tol} of ${b}`);
// A deterministic star field, as in timeline.test.mjs: [x, y, flux] stars on a noisy background of 100. width is the stars' Gaussian sigma.
function field(N, stars, seed = 1, noise = 1, width = 1.2) {
  let s = seed; const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }, gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd()), a = new Float32Array(N * N), R = Math.ceil(width * 6), v = 2 * width * width;
  for (let i = 0; i < a.length; i++) a[i] = 100 + gauss() * noise;
  for (const [x, y, f] of stars) for (let j = -R; j <= R; j++) for (let i = -R; i <= R; i++) { const X = Math.round(x) + i, Y = Math.round(y) + j; if (X >= 0 && Y >= 0 && X < N && Y < N) a[Y * N + X] += (f / (Math.PI * v)) * Math.exp(-((X - x) ** 2 + (Y - y) ** 2) / v); }
  return a;
}
const N = 200, base = Array.from({ length: 40 }, (_, i) => [20 + ((i * 37) % 160) + (i % 3) * 0.3, 20 + ((i * 61) % 160) + (i % 4) * 0.2, 300 + i * 90]);
const sd = (a) => { let m = 0, n = 0, q = 0; for (const v of a) if (v === v) { m += v; n++; } m /= n; for (const v of a) if (v === v) q += (v - m) ** 2; return Math.sqrt(q / n); };

// ---------- Filters ----------

test('smooth cuts noise without losing light, and leaves holes as holes', () => {
  const z = normalise(field(N, [[100, 100, 5000]], 3)).z, out = filt.smooth(z, N, 1.5), quiet = (a) => sd(a.subarray(0, N * 40));
  assert.ok(quiet(out) < quiet(z) * 0.3, `noise ${quiet(z)} -> ${quiet(out)}`);
  const sum = (a) => { let t = 0; for (let y = 85; y < 115; y++) for (let x = 85; x < 115; x++) t += a[y * N + x]; return t; }; near(sum(out) / sum(z), 1, 0.02, 'light is conserved');
  assert.ok(out[100 * N + 100] < z[100 * N + 100], 'a star is spread out');
  z[50 * N + 50] = NaN; assert.ok(Number.isNaN(filt.smooth(z, N, 1.5)[50 * N + 50]), 'a hole stays a hole'); assert.ok(!Number.isNaN(filt.smooth(z, N, 1.5)[50 * N + 51]));
});
test('sharpen lifts small things and leaves flat sky flat', () => {
  const z = normalise(field(N, [[100, 100, 5000]], 3, 0.01)).z, out = filt.sharpen(z, N, 1.5);
  assert.ok(out[100 * N + 100] > z[100 * N + 100] * 1.3, 'the peak gains contrast'); near(out[20 * N + 20] - z[20 * N + 20], 0, 3, 'empty sky is unchanged apart from noise');
  assert.deepEqual([...filt.sharpen(new Float32Array(100).fill(7), 10, 2)], Array(100).fill(7));
});
test('remove glow makes a star inside a bright galaxy stand out', () => {
  // A broad, bright "galaxy" with one star in it, 25 pixels from the core.
  const raw = field(N, [[125, 100, 1500]], 5); for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) raw[y * N + x] += 150 * Math.exp(-((x - 100) ** 2 + (y - 100) ** 2) / (2 * 22 * 22));
  const z = normalise(raw).z, out = filt.removeGlow(z, N, 16), at = (a, x, y) => a[y * N + x], star = at(out, 125, 100);
  assert.ok(at(z, 100, 100) > at(z, 125, 100) * 0.5 && at(z, 100, 100) > 50, 'before: the galaxy core is about as bright as the star, and far brighter than sky');
  assert.ok(Math.abs(at(out, 100, 106)) < star * 0.1, `after: the core is flat (${at(out, 100, 106)})`); assert.ok(Math.abs(at(out, 80, 100)) < star * 0.1, 'and so is the galaxy’s far side');
  assert.ok(star > (at(z, 125, 100) - at(z, 125, 108)) * 0.8, `the star keeps its light (${star})`);
  // Before, the star is lost among everything a simple brightness cut lets through; afterwards it is all that is left.
  const lit = (a, cut) => a.reduce((n, v) => n + (v > cut), 0); assert.ok(lit(z, star / 2) > 1000, `${lit(z, star / 2)} pixels of galaxy pass the cut`); assert.ok(lit(out, star / 2) < 25, `${lit(out, star / 2)} pixels pass it afterwards`);
  const b = filt.background(z, N, 16); near(b[100 * N + 110] / at(z, 100, 110), 1, 0.15, 'the background follows the glow'); assert.equal(b.length, N * N);
  // A gap in the image does not make the glow stop dead beside it.
  const holed = Float32Array.from(z); for (let y = 0; y < 60; y++) for (let x = 0; x < 60; x++) holed[y * N + x] = NaN; const hb = filt.background(holed, N, 16); assert.ok(Number.isFinite(hb[70 * N + 70])); assert.ok(Number.isNaN(filt.removeGlow(holed, N)[10 * N + 10]), 'a hole stays a hole');
});
test('hide faint blanks what is below the chosen number of sigma', () => {
  const z = normalise(field(N, base, 2)).z, out = filt.hideFaint(z, N, 3), { mid, noise } = filt.level(z); let kept = 0, wrong = 0;
  for (let i = 0; i < z.length; i++) { if (out[i] !== mid) kept++; if (z[i] - mid >= 3 * noise ? out[i] !== z[i] : out[i] !== mid) wrong++; }
  assert.equal(wrong, 0); assert.ok(kept > 200 && kept < z.length * 0.06, `${kept} pixels survive`);
  // On a difference image a strong fall counts as much as a strong rise.
  const d = new Float32Array(N * N); for (let i = 0; i < d.length; i++) d[i] = ((i * 7919) % 13) / 13 - 0.5; d[10] = -30; d[11] = 30; const two = filt.hideFaint(d, N, 5, true), one = filt.hideFaint(d, N, 5);
  assert.equal(two[10], -30); assert.equal(two[11], 30); assert.notEqual(one[10], -30); assert.equal(one[11], 30);
  const l = filt.level(z); near(l.mid, 0, 0.1, 'level of a normalised grid'); near(l.noise, 1, 0.1, 'noise of a normalised grid'); assert.ok(l.top >= 12);
});
test('colour maps run from dark to light, and invert swaps the ends', () => {
  for (const [id, [name, lut]] of Object.entries(filt.MAPS)) {
    assert.equal(lut.length, 768, name); let last = -1;
    // Perceptually ordered: lightness never falls along the map, so it survives greyscale printing and colour blindness.
    for (let i = 0; i < 256; i++) { const lum = 0.2126 * lut[i * 3] + 0.7152 * lut[i * 3 + 1] + 0.0722 * lut[i * 3 + 2]; assert.ok(lum >= last - 0.8, `${id} gets darker at step ${i}`); last = lum; }
    assert.ok(last > 180, `${id} ends light`);
  }
  assert.ok(Object.keys(filt.MAPS).length >= 3 && filt.MAPS.grey);
  const z = Float32Array.from([0, 0.5, 1, NaN]), px = filt.render(z, (v) => v, filt.MAPS.grey[1], false), neg = filt.render(z, (v) => v, filt.MAPS.grey[1], true);
  assert.deepEqual([...px], [0, 0, 0, 255, 128, 128, 128, 255, 255, 255, 255, 255, 34, 34, 34, 255]);
  assert.deepEqual([...neg].slice(0, 12), [255, 255, 255, 255, 127, 127, 127, 255, 0, 0, 0, 255]); assert.deepEqual([...neg].slice(12), [34, 34, 34, 255], 'a hole looks the same either way');
  const hot = filt.render(Float32Array.from([5, -5]), (v) => v, filt.MAPS.viridis[1], false); assert.deepEqual([...hot], [253, 231, 37, 255, 68, 1, 84, 255], 'out-of-range values are clamped');
  // The difference table is dark in the middle, blue below and orange above.
  const d = filt.DIVERGE; assert.ok(d[127 * 3] < 40 && d[2] > d[0] && d[255 * 3] > d[255 * 3 + 2]);
});
test('a stack of filters is checked, ordered and applied in the order shown', () => {
  const messy = [{ kind: 'colour', v: 'nope' }, { kind: 'smooth', v: 99 }, { kind: 'evil', v: 1 }, null, { kind: 'invert' }, { kind: 'faint', v: 'x' }, { kind: 'colour', v: 'viridis' }, { kind: 'glow', v: -4 }];
  assert.deepEqual(filt.tidy(messy), [{ kind: 'smooth', v: 4 }, { kind: 'faint', v: 3 }, { kind: 'glow', v: 8 }, { kind: 'invert', v: 0 }, { kind: 'colour', v: 'viridis' }]);
  assert.deepEqual(filt.tidy('junk'), []); assert.deepEqual(filt.tidy(null), []);
  let list = []; for (const k of ['invert', 'smooth', 'colour', 'smooth', 'colour']) list = filt.add(list, k);
  assert.deepEqual(list.map((f) => f.kind), ['smooth', 'smooth', 'invert', 'colour'], 'pixel filters keep their order, looks come last and once');
  assert.ok(!filt.addable(list).includes('invert') && filt.addable(list).includes('sharpen'));
  for (let i = 0; i < 12; i++) list = filt.add(list, 'sharpen'); assert.equal(list.length, filt.MAX_FILTERS); assert.deepEqual(filt.addable(list), []);
  assert.deepEqual(filt.add([], 'nonsense'), []);
  // Order matters: hiding faint light and then smoothing is not smoothing and then hiding.
  const z = normalise(field(N, base, 4)).z, a = filt.apply(z, N, [filt.make('faint'), filt.make('smooth')]), b = filt.apply(z, N, [filt.make('smooth'), filt.make('faint')]); let differ = 0; for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 0.5) differ++;
  assert.ok(differ > 200, `${differ} pixels differ`); assert.deepEqual(filt.apply(z, N, [filt.make('faint'), filt.make('smooth')]), filt.smooth(filt.hideFaint(z, N, 3), N, 1.2));
  // Looks do not touch the numbers, and nothing at all returns the grid itself.
  assert.equal(filt.apply(z, N, [filt.make('invert'), filt.make('colour')]), z); assert.equal(filt.apply(z, N, []), z);
  assert.equal(filt.changes([filt.make('invert')]), false); assert.equal(filt.changes([filt.make('glow')]), true); assert.equal(filt.changes([filt.make('glow')], true), false);
  // A difference image takes Smooth and Hide faint only.
  const stack = [filt.make('glow'), filt.make('sharpen'), filt.make('smooth')]; assert.deepEqual(filt.apply(z, N, stack, { diff: true }), filt.smooth(z, N, 1.2));
  assert.equal(filt.key(stack), 'glow24,sharpen1.5,smooth1.2'); assert.equal(filt.key(stack, true), 'smooth1.2'); assert.equal(filt.key([filt.make('invert')]), '');
  assert.equal(filt.look([filt.make('invert')]).invert, true); assert.equal(filt.look([]).colours, filt.MAPS.grey[1]); assert.equal(filt.look([], 'heat').colours, filt.MAPS.heat[1]); assert.equal(filt.look([{ kind: 'colour', v: 'cividis' }], 'heat').colours, filt.MAPS.cividis[1]);
});

// ---------- Playing the difference ----------

test('the playback comparison is the same one the two-image comparator makes', () => {
  const img = (stars, seed) => ({ w: N, h: N, data: field(N, stars, seed), wcs: { crval: [10, 20], crpix: [100.5, 100.5], cd: [-1e-3 / 3.6, 0, 0, 1e-3 / 3.6] } }), place = { ra: 10, dec: 20, fov: (N * 1e-3) / 3.6, N };
  const a = { img: img(base, 1), res: 2, linear: true }, b = { img: img([...base, [101, 97, 4000]], 2), res: 2, linear: true }, whole = study(a, b, place, resample), again = pairUp(whole.A.z, whole.B.z, N, { wa: 2, wb: 2, linear: true });
  assert.deepEqual(again.items, whole.items); assert.equal(again.items.length, 1); assert.equal(again.items[0].kind, 'new'); assert.deepEqual(again.diff, whole.diff); assert.equal(strongest(again.items), again.items[0].snr); assert.equal(strongest([]), 0);
  // A run of frames: quiet, quiet, then a star that appears and stays. Against the first frame every later one is flagged; against the previous one only the night it appeared.
  const z = (stars, seed) => normalise(field(N, stars, seed)).z, run = [z(base, 1), z(base, 2), z(base, 3), z([...base, [101, 97, 4000]], 4), z([...base, [101, 97, 3600]], 5)];
  const first = run.slice(1).map((f) => strongest(pairUp(run[0], f, N, { linear: true }).items)), prev = run.slice(1).map((f, i) => strongest(pairUp(run[i], f, N, { linear: true }).items));
  assert.deepEqual(first.map((v) => v > 0), [false, false, true, true]); assert.deepEqual(prev.map((v) => v > 0), [false, false, true, false]);
  // Stacked surveys need stronger evidence, exactly as in study().
  const noisy = (stars, seed) => normalise(field(N, stars, seed, 10)).z, weak = [...base, [101, 97, 2150]];
  assert.equal(pairUp(noisy(base, 1), noisy(weak, 2), N, { linear: true }).items.length, 1); assert.equal(pairUp(noisy(base, 1), noisy(weak, 2), N, { linear: true, merged: true }).items.length, 0);
});
test('a cosmic-ray hit is told from a star by its sharpness', () => {
  // Stars of one seeing, plus a one-pixel-wide streak and a single hot pixel of the same total light.
  const stars = [[40, 40, 3000], [90.4, 60.7, 2000], [150, 120.5, 4000], [60, 150, 1500], [120, 30, 2500]], a = field(N, stars, 8, 1, 1.3);
  for (let k = 0; k < 6; k++) a[(100 + k) * N + 100 + k] += 400; a[170 * N + 60] += 2500;
  const typical = starWidth(a, N, stars); assert.equal(typical.n, 5); near(typical.minor, 0.95, 0.2, 'a star is about as wide as the seeing'); assert.ok(typical.major / typical.minor < 1.3, 'and round');
  const star = widthAt(a, N, 91, 61), streak = widthAt(a, N, 102, 102), pixel = widthAt(a, N, 60, 170);
  assert.equal(tooSharp(star, typical), false); assert.equal(tooSharp(streak, typical), true, `streak ${streak.minor} by ${streak.major}`); assert.equal(tooSharp(pixel, typical), true); assert.ok(streak.major > 3 * streak.minor && pixel.minor < 0.4);
  // A position good to a pixel or two finds the same star; a new star in sharper or softer seeing is still a star.
  near(widthAt(a, N, 92, 60).minor, star.minor, 1e-6, 'recentred'); assert.equal(tooSharp(widthAt(field(N, [[100, 100, 3000]], 9, 1, 1.05), N, 100, 100), typical), false);
  // An asteroid that trails a little is longer than a star but no narrower, so it is kept.
  const trail = field(N, [[100, 100, 1500], [101.5, 100, 1500], [103, 100, 1500]], 9, 1, 1.3); assert.equal(tooSharp(widthAt(trail, N, 101, 100), typical), false);
  assert.equal(widthAt(a, N, 3, 100), null); assert.equal(starWidth(a, N, [[40, 40]]), null); assert.equal(tooSharp(null, typical), false); assert.equal(tooSharp(star, null), false);
});
test('bars, compass points and the time axis', () => {
  assert.equal(barHeight(0), 0); assert.ok(barHeight(12) >= 0.15 && barHeight(12) < barHeight(40) && barHeight(40) < barHeight(400) && barHeight(400) < barHeight(3000)); assert.equal(barHeight(1e9), 1);
  // On the grid north is up and east is left.
  assert.equal(compass(0, -10), 'north'); assert.equal(compass(-10, 0), 'east'); assert.equal(compass(10, 0), 'west'); assert.equal(compass(0, 10), 'south'); assert.equal(compass(-7, -7), 'north-east'); assert.equal(compass(27, -359), 'north');
  const d = (iso) => Date.parse(`${iso}T00:00:00Z`) / 864e5; assert.equal(dayNumber({ date: '1970-01-02' }), 1); near(dayNumber({ from: 2009, to: 2014 }), d('2011-07-02'), 2, 'a stacked survey sits mid-way');
  assert.deepEqual(dateTicks(d('2023-04-20'), d('2023-08-20')).map((t) => t[1]), ['May 2023', 'Jun', 'Jul', 'Aug']); assert.deepEqual(dateTicks(d('1950-07-09'), d('2026-01-19')).map((t) => t[1]), ['1960', '1980', '2000', '2020']);
  assert.deepEqual(dateTicks(d('2023-05-15'), d('2023-05-25')).map((t) => t[1]), ['15 May', '17 May', '19 May', '21 May', '23 May', '25 May']); for (const [v] of dateTicks(d('2022-11-01'), d('2023-03-01'))) assert.ok(v >= d('2022-11-01') && v <= d('2023-03-01'));
});
test('frames are narrowed by telescope and date, then capped with an even spread', () => {
  const night = (i) => ({ id: `ztf:${i}`, telescope: 'Zwicky Transient Facility', date: new Date(Date.UTC(2023, 0, 1 + i * 3)).toISOString().slice(0, 10), from: 2023 + (i * 3) / 365, to: 2023 + (i * 3) / 365 });
  const all = [{ id: 'dss:1', telescope: 'Palomar Sky Survey I', date: '1955-04-23', from: 1955.3, to: 1955.3 }, { id: 'hips:ps1_r', telescope: 'Pan-STARRS stack', date: null, from: 2009, to: 2014 }, ...Array.from({ length: 100 }, (_, i) => night(i))];
  const every = chooseFrames(all, {}, 48); assert.equal(every.chosen.length, 102); assert.equal(every.set.length, 48); assert.equal(every.left.length, 54); assert.equal(every.set[0].id, 'dss:1'); assert.equal(every.set.at(-1).id, 'ztf:99');
  assert.deepEqual(every.tels, [['Palomar Sky Survey I', 1], ['Pan-STARRS stack', 1], ['Zwicky Transient Facility', 100]]);
  assert.equal(new Set([...every.set, ...every.left]).size, 102, 'every frame is either played or named as left out');
  // Evenly spread: no two neighbours in what plays are more than three apart in the full list.
  const at = every.set.map((e) => all.indexOf(e)); for (let i = 1; i < at.length; i++) assert.ok(at[i] - at[i - 1] <= 3);
  const ztf = chooseFrames(all, { tel: 'Zwicky Transient Facility', from: '2023-05-01', to: '2023-06-30' }, 48); assert.ok(ztf.set.length > 15 && ztf.set.length < 25); assert.equal(ztf.left.length, 0); assert.ok(ztf.set.every((e) => e.date >= '2023-05-01' && e.date <= '2023-06-30'));
  // A survey stacked over several years is in range when its years overlap the range.
  assert.deepEqual(chooseFrames(all, { from: '2012-03-01', to: '2012-09-01' }).set.map((e) => e.id), ['hips:ps1_r']); assert.equal(chooseFrames(all, { from: '2015-01-01', to: '2016-01-01' }).set.length, 0);
  assert.equal(chooseFrames(all, { tel: 'Nobody' }).set.length, 0); assert.equal(chooseFrames([], {}).set.length, 0); assert.ok(MAX_FRAMES >= 20 && MAX_FRAMES <= 80);
});

// ---------- Brightness over time ----------

test('aperture photometry returns the light of a star, wherever it sits on the pixel grid', () => {
  const flat = field(N, [[100, 100, 5000], [60.5, 140.5, 5000], [140.3, 60.8, 5000]], 6, 0.2);
  for (const [x, y] of [[100, 100], [60.5, 140.5], [140.3, 60.8]]) { const a = aperture(flat, N, x, y, 4.5); near(a.flux, 5000, 100, `flux at ${x}, ${y}`); near(a.sky, 100, 0.2, 'sky'); assert.ok(a.peak > 400); }
  near(aperture(flat, N, 30, 30, 4.5).flux, 0, 15, 'empty sky holds no light');
  assert.equal(aperture(flat, N, 4, 100, 4.5), null, 'too close to the edge'); assert.equal(aperture(flat, N, 100, 196, 4.5), null);
  const holed = Float32Array.from(flat); for (let y = 97; y < 103; y++) for (let x = 97; x < 103; x++) holed[y * N + x] = NaN; assert.equal(aperture(holed, N, 100, 100, 4.5), null, 'a hole under the aperture');
  assert.equal(aperture(new Float32Array(N * N).fill(5), N, 100, 100), null, 'a patch of one constant value is a filled-in gap');
  // A wide image that is not square.
  const W = 300, H = 120, wide = new Float32Array(W * H).map((_, i) => 50 + ((i * 7919) % 11) * 0.01); for (let j = -8; j <= 8; j++) for (let i = -8; i <= 8; i++) wide[(60 + j) * W + 250 + i] += (2000 / (2 * Math.PI * 1.44)) * Math.exp(-(i * i + j * j) / 2.88);
  near(aperture(wide, W, 250, 60, 4.5, H).flux, 2000, 30, 'flux on a wide image'); assert.equal(aperture(wide, W, 250, 115, 4.5, H), null);
  const s = skyNoise(field(N, [], 7), N, 3.5); near(s.flux, Math.sqrt(Math.PI * 3.5 ** 2), 3, 'an empty aperture scatters by about the root of its area'); near(s.sd, 1, 0.2, 'pixel scatter'); assert.equal(skyNoise(new Float32Array(N * N).fill(NaN), N), null);
});
// Stars far enough apart to measure one at a time: a loose six-by-six lattice, each a little off the pixel grid.
const lattice = Array.from({ length: 36 }, (_, k) => [25 + 30 * (k % 6) + ((k * 7) % 5) * 0.4, 25 + 30 * Math.floor(k / 6) + ((k * 3) % 5) * 0.4, 400 + k * 110]), SPOT = { x: 100.3, y: 99.6 };
const HAZE = [1, 0.7, 1.3, 0.55, 0.9, 1.15, 0.8, 1.05];
// Nights of one field, each with its own haze (scale), noise and seeing. target: flux of the star at SPOT on each night (0 = absent).
const nights = (target, { wobble = null } = {}) => target.map((f, i) => {
  const haze = HAZE[i % 8], width = [1.2, 1.5, 1.1, 1.7, 1.3, 1.2, 1.6, 1.4][i % 8], stars = lattice.map(([x, y, b], k) => [x, y, b * haze * (wobble && k === wobble.star && i % 2 ? wobble.by : 1)]);
  return { z: field(N, f ? [...stars, [SPOT.x, SPOT.y, f * haze]] : stars, 10 + i, 1 + (i % 3) * 0.4, width) };
});
test('a star that brightens by a known amount is measured against steady stars', () => {
  // The target: absent for two nights, then 600, then ten times brighter (2.5 magnitudes), then fading by a factor of 2.512 (1 magnitude).
  const flux = [0, 0, 600, 6000, 6000, 6000 / 2.512, 6000 / 2.512, 600], frames = nights(flux), lc = lightCurve(frames, N, SPOT, { radius: 4.5 }), p = lc.points;
  assert.equal(lc.few, false); assert.equal(lc.calibrated, false); assert.ok(lc.used >= 20, `${lc.used} comparison stars`); assert.equal(p.length, 8);
  assert.deepEqual(p.map((q) => q.limit), [true, true, false, false, false, false, false, false], 'not detected on the first two nights');
  near(p[2].mag - p[3].mag, 2.5, 0.08, 'brightens by 2.5 magnitudes'); near(p[5].mag - p[4].mag, 1, 0.05, 'fades by 1 magnitude'); near(p[3].mag, p[4].mag, 0.04, 'steady between nights of different haze'); near(p[7].mag, p[2].mag, 0.12, 'back where it started');
  // An upper limit is fainter than every detection, and is a statement about the frame, not a measurement.
  for (const q of p.slice(0, 2)) { assert.ok(q.mag > p[2].mag, `limit ${q.mag} against detection ${p[2].mag}`); assert.equal(q.magErr, 0); assert.ok(q.snr < 3); }
  for (const q of p.slice(2)) { assert.ok(q.magErr > 0 && q.magErr < 0.15, `error ${q.magErr}`); assert.ok(q.snr > 10); assert.equal(q.sat, false); assert.ok(q.n >= 20); }
  assert.ok(p[2].magErr > p[3].magErr, 'a fainter star carries a larger error');
  // Fluxes are on one scale: the ratio is the true ratio whatever the haze.
  near(p[3].flux / p[2].flux, 10, 0.8, 'flux ratio');
});
test('a comparison star that varies is left out, and a steady star stays flat', () => {
  const k = 29, frames = nights([0, 0, 0, 0, 0, 0, 0, 0], { wobble: { star: k, by: 1.6 } }), lc = lightCurve(frames, N, SPOT, { radius: 4.5 });
  const out = lc.stars.filter((s) => !s.used); assert.equal(out.length, 1, `${out.length} left out`); near(out[0].x, lattice[k][0], 0.6, 'the variable is the one left out'); near(out[0].y, lattice[k][1], 0.6, 'y'); assert.ok(out[0].scatter > 0.2);
  assert.ok(lc.points.every((q) => q.limit), 'nothing at an empty spot');
  // Measure a steady star itself: it must not be its own comparison, and it must come out flat.
  const steady = lattice[26], flat = lightCurve(frames, N, { x: steady[0], y: steady[1] }, { radius: 4.5 }), mags = flat.points.map((q) => q.mag);
  assert.ok(!flat.stars.some((s) => Math.hypot(s.x - steady[0], s.y - steady[1]) < 5)); assert.ok(Math.max(...mags) - Math.min(...mags) < 0.06, `range ${Math.max(...mags) - Math.min(...mags)}`); assert.ok(flat.points.every((q) => !q.limit && !q.gap));
  // The variable, measured as a target, shows its swing of 2.5 log10(1.6) = 0.51 magnitudes.
  const swing = lightCurve(frames, N, { x: lattice[k][0], y: lattice[k][1] }, { radius: 4.5 }).points.map((q) => q.mag); near(swing[0] - swing[1], 0.51, 0.06, 'swing');
});
test('calibration, burnt-out stars, gaps and frames measured on their own pixels', () => {
  const flux = [0, 600, 6000, 6000], frames = nights(flux);
  // With a survey zero point the magnitudes are real ones: zp - 2.5 log10(flux in that frame's units).
  const zp = lightCurve(frames.map((f, i) => ({ ...f, zp: 25 + 2.5 * Math.log10(HAZE[i]) })), N, SPOT, { radius: 4.5 });
  assert.equal(zp.calibrated, true); near(zp.points[2].mag, 25 - 2.5 * Math.log10(6000), 0.05, 'calibrated magnitude'); near(zp.points[1].mag, 25 - 2.5 * Math.log10(600), 0.1, 'calibrated magnitude of the faint night');
  near(Math.min(...zp.stars.map((q) => q.mag)), 25 - 2.5 * Math.log10(lattice.at(-1)[2]), 0.05, 'and of the brightest comparison star');
  // A camera that burns out at a pixel value the target reaches on the clear, sharp third night but not on the hazy, blurred fourth:
  // the measurement is kept but flagged, and comparison stars that burn out are not used.
  const peak = aperture(frames[2].z, N, SPOT.x, SPOT.y, 4.5).peak, hot = lightCurve(frames.map((f) => ({ ...f, sat: 900 })), N, SPOT, { radius: 4.5 }); assert.ok(peak > 900);
  assert.deepEqual(hot.points.map((q) => !!q.sat), [false, false, true, false]); assert.ok(hot.used < zp.used, 'the brightest comparison stars burn out too'); near(hot.points[2].mag, hot.points[3].mag, 0.05, 'the flag changes no number');
  // A frame with a hole at the spot is a gap, not a zero.
  const holed = frames.map((f, i) => { if (i !== 1) return f; const z = Float32Array.from(f.z); for (let y = 93; y < 107; y++) for (let x = 93; x < 107; x++) z[y * N + x] = NaN; return { z }; });
  const gap = lightCurve(holed, N, SPOT, { radius: 4.5 }); assert.equal(gap.points[1].gap, true); assert.equal(gap.points[2].gap, undefined); near(gap.points[2].mag, gap.points[3].mag, 0.04, 'the rest still measure');
  // Too few stars to compare with: every frame is a gap and the caller is told why.
  const bare = lightCurve([{ z: field(N, [[100, 100, 900]], 1) }, { z: field(N, [[100, 100, 900]], 2) }], N, { x: 100, y: 100 }); assert.equal(bare.few, true); assert.ok(bare.points.every((q) => q.gap));
  // Each frame can be measured on its own, finer pixels through its own map of the sky: here twice the scale and shifted.
  const S = 2, W = N * S, fine = (stars, seed, haze) => ({ z: field(W, stars.map(([x, y, f]) => [x * S + 7, y * S - 5, f * haze]), seed, 1, 2.4), W, H: W, r: 9, to: (x, y) => [x * S + 7, y * S - 5], src: sources(normalise(field(N, stars, seed)).z, N) });
  const own = lightCurve([fine([...lattice, [SPOT.x, SPOT.y, 1500]], 1, 1), fine([...lattice, [SPOT.x, SPOT.y, 6000]], 2, 0.6), fine([...lattice, [SPOT.x, SPOT.y, 6000]], 3, 1.2)], N, SPOT, { radius: 4.5, memo: new Map() });
  near(own.points[0].mag - own.points[1].mag, 2.5 * Math.log10(4), 0.08, 'on its own pixels'); near(own.points[1].mag, own.points[2].mag, 0.03, 'steady on its own pixels'); assert.ok(own.used >= 20);
  // The memo makes a second spot cheap without changing any answer.
  const memo = new Map(), one = lightCurve(frames, N, SPOT, { radius: 4.5, memo }), size = memo.size, two = lightCurve(frames, N, SPOT, { radius: 4.5, memo });
  assert.deepEqual(two.points, one.points); assert.equal(memo.size, size); assert.deepEqual(one.points, lightCurve(frames, N, SPOT, { radius: 4.5 }).points);
});
