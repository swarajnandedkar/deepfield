// Timeline lab: filters, the playback comparison and brightness over time. Offline: every image here is synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as filt from '../public/js/filters.js';
import { normalise, sources, study, pairUp, strongest, aperture, skyNoise, lightCurve, widthAt, starWidth, tooSharp, lineUp, overlap, referenceFor, changeIn, nextChange, crossed } from '../public/js/changes.js';
import { resample } from '../public/js/wcs.js';
import { chooseFrames, compass, barHeight, dateTicks, dayNumber, MAX_FRAMES, carryOver, dateSpan, goodDate, toPixels, partly, coverNote, barSummary } from '../public/js/timeline.js';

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
// A frame as the player keeps it: the grid in sigmas, its sources, and what was fetched. Here the grid is the image itself.
const frame = (stars, seed, { hole = null, spoil = null, ...f } = {}) => { const data = field(N, stars, seed); if (hole) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) if (hole(x, y)) data[y * N + x] = NaN; spoil?.(data); const g = normalise(data); return { ...g, w: 1, src: sources(g.z, N), to: (x, y) => [x, y], f: { img: { w: N, h: N, data }, linear: true, ...f } }; };
test('each frame is compared with the first, or with the one before it', () => {
  assert.deepEqual([0, 1, 2, 3].map((i) => referenceFor('first', i)), [-1, 0, 0, 0]); assert.deepEqual([0, 1, 2, 3].map((i) => referenceFor('prev', i)), [-1, 0, 1, 2]); assert.equal(referenceFor('img', 3), 0, 'plain images list what changed since the first');
  // Quiet, quiet, then a star that appears, stays, and goes again.
  const star = [101, 97, 4000], run = [frame(base, 1), frame(base, 2), frame([...base, star], 3), frame([...base, star], 4), frame(base, 5)], what = (view) => run.map((_, i) => changeIn(run, i, view)?.items.map((it) => it.kind).join() ?? null);
  assert.deepEqual(what('first'), [null, '', 'new', 'new', '']); assert.deepEqual(what('prev'), [null, '', 'new', '', 'gone']);
  const since = run.map((_, i) => changeIn(run, i, 'first')); assert.equal(nextChange(since, 0, 1), 2); assert.equal(nextChange(since, 2, 1), 3); assert.equal(nextChange(since, 3, 1), -1, 'nothing after the last'); assert.equal(nextChange(since, 3, -1), 2); assert.equal(nextChange(since, 2, -1), -1, 'nothing before the first'); assert.equal(nextChange([], 0, 1), -1);
  assert.equal(since[2].seen, 1); assert.equal(since[2].hits, 0);
  // Processed pictures are not judged, whichever of the two is one.
  const mixed = [run[0], frame([...base, star], 6, { picture: true, linear: false }), run[2]]; assert.deepEqual(changeIn(mixed, 1, 'first'), { picture: true, items: [] }); assert.deepEqual(changeIn(mixed, 2, 'prev'), { picture: true, items: [] }); assert.equal(changeIn(mixed, 2, 'first').items.length, 1);
  // A cosmic-ray hit is set aside and counted, in raw frames only.
  const ray = (data) => { for (let k = 0; k < 6; k++) data[(97 + k) * N + 101 + k] += 700; }, struck = [run[0], frame(base, 7, { spoil: ray })]; assert.equal(changeIn(struck, 1, 'first').items.length, 0); assert.equal(changeIn(struck, 1, 'first').hits, 1);
  struck[1].f.merged = true; struck[1].psf = undefined; assert.equal(changeIn(struck, 1, 'first').hits, 0);
});
test('a frame that shows only part of the field is never reported as unchanged', () => {
  // A new star on nights 2 and 3, but on night 3 the half of the field that holds it is missing.
  const star = [140, 97, 6000], run = [frame(base, 1), frame([...base, star], 2), frame([...base, star], 3, { hole: (x) => x >= 90 })], r = run.map((_, i) => changeIn(run, i, 'first'));
  assert.equal(r[1].items.length, 1); assert.equal(r[2].items.length, 0); near(r[2].seen, 0.45, 0.01, 'share seen in both'); assert.equal(partly(r[1]), false); assert.equal(partly(r[2]), true); assert.equal(partly(null), false); assert.equal(partly({ picture: true, items: [] }), false);
  near(overlap(run[2].z, frame(base, 4, { hole: (x) => x < 80 }).z), 0.05, 0.01, 'two halves share a strip'); assert.equal(overlap(run[0].z, run[1].z), 1);
  const name = 'the first image (Mar 1, 2023)'; assert.equal(coverNote(r[1], 1, 1, name), ''); assert.equal(coverNote(r[2], run[2].filled, 1, name), 'This frame covers only 45% of the field, so changes elsewhere cannot be seen.');
  assert.equal(coverNote({ seen: 0.4 }, 1, 0.4, name), 'The first image (Mar 1, 2023) covers only 40% of the field, so changes elsewhere cannot be seen.'); assert.equal(coverNote({ seen: 0.2 }, 0.6, 0.6, name), 'Only 20% of the field shows in both this frame and the first image (Mar 1, 2023), so changes elsewhere cannot be seen.');
  assert.match(coverNote({ seen: 0.86 }, 0.93, 0.93, name), /^Only 86% /, 'two small gaps in different places add up'); assert.match(coverNote({ seen: 0.001 }, 0.001, 1, name), /only 1%/);
});
test('the words under the bars count only frames that were checked', () => {
  const quiet = { items: [], seen: 1 }, hit = { items: [{ snr: 20 }], seen: 1 }, pic = { picture: true, items: [] }, thin = { thin: true, items: [], seen: 1 }, half = { items: [], seen: 0.4 };
  assert.equal(barSummary([null, quiet, quiet]), 'No frame has one.'); assert.equal(barSummary([null, hit, quiet]), '1 frame has one.'); assert.equal(barSummary([null, hit, hit]), '2 frames have one.'); assert.equal(barSummary([null]), ''); assert.equal(barSummary([]), '');
  assert.match(barSummary([null, pic, pic]), /^None of these frames could be checked, because processed pictures/); assert.match(barSummary([null, thin]), /^None .* too few stars/); assert.match(barSummary([null, thin, pic]), /^None .* processed pictures or share too few stars/);
  assert.equal(barSummary([null, quiet, quiet, pic, pic, pic, thin]), 'No change in the 2 frames that could be checked; 4 could not be.'); assert.equal(barSummary([null, quiet, pic]), 'No change in the one frame that could be checked; 1 could not be.'); assert.equal(barSummary([null, hit, pic, pic]), '1 frame has one; 2 could not be checked.');
  assert.match(barSummary([null, quiet, half]), /One frame, with a striped bar, shows only part of the field/); assert.match(barSummary([null, half, half]), /2 frames, with striped bars, show only part/); for (const r of [[null, pic], [null, thin, pic], [null, quiet, pic]]) assert.doesNotMatch(barSummary(r), /No frame has one/);
});
test('a frame whose pointing is off is lined up, and measured where its own stars are', () => {
  // The second image shows every star 2.4 pixels to the right and 1.7 down. On the grid, where north is up, that is 2.4 right and 1.7 up or down as the map of the sky says.
  const wcs = { crval: [10, 20], crpix: [100.5, 100.5], cd: [-1e-3 / 3.6, 0, 0, 1e-3 / 3.6] }, image = (stars, seed) => ({ w: N, h: N, data: field(N, stars, seed), wcs }), place = [10, 20, (N * 1e-3) / 3.6, N], off = [2.4, -1.7], moved = base.map(([x, y, f]) => [x + off[0], y + off[1], f]);
  const A = image(base, 1), B = image(moved, 2), lay = (im) => sources(normalise(resample(im, ...place)).z, N), ref = lay(A), up = lineUp(ref, lay(B), B, place, resample), close = (list) => { const d = ref.slice(0, 20).map((s) => Math.min(...list.map((q) => Math.hypot(q.x - s.x, q.y - s.y)))).sort((p, q) => p - q); return d[14]; };
  near(Math.hypot(up.shift.dx, up.shift.dy), Math.hypot(...off), 0.15, 'size of the shift'); assert.ok(close(lay(B)) > 2, 'before: the stars do not coincide'); assert.ok(close(sources(up.z, N)) < 0.3, `after: the pictures coincide (${close(sources(up.z, N))})`); assert.ok(close(up.src) < 0.3, 'and so do the listed sources');
  // A place on the grid leads to the star's own pixels in each image, so the light measured there is the star's.
  const [x, y, f] = base[30], home = toPixels(A.wcs, place), there = toPixels(B.wcs, place, up.shift), g = ref.reduce((m, s) => { const p = home(s.x, s.y), d = Math.hypot(p[0] - x, p[1] - y); return d < m[0] ? [d, s] : m; }, [9, null])[1];
  const p = there(g.x, g.y); near(p[0], x + off[0], 0.3, 'its x in the second image'); near(p[1], y + off[1], 0.3, 'its y'); near(aperture(B.data, N, ...p, 4.5).flux / f, 1, 0.06, 'its light');
  assert.equal(lineUp(ref.slice(0, 3), lay(B), B, place, resample), null, 'too few stars to line up on');
});
test('a spot on the path of something that moves is recognised', () => {
  const moved = { kind: 'moved', from: { x: 100, y: 180 }, x: 100, y: 60, snr: 90 }, r = [null, { items: [] }, { items: [moved, { kind: 'new', x: 20, y: 20 }] }];
  assert.equal(crossed(r, { x: 100, y: 60 }, 4), true, 'where it ended'); assert.equal(crossed(r, { x: 102, y: 120 }, 4), true, 'half-way'); assert.equal(crossed(r, { x: 100, y: 180 }, 4), true, 'where it began');
  assert.equal(crossed(r, { x: 110, y: 120 }, 4), false, 'beside the path'); assert.equal(crossed(r, { x: 100, y: 40 }, 4), false, 'beyond its end'); assert.equal(crossed(r, { x: 20, y: 20 }, 4), false, 'a new star is not a moving one'); assert.equal(crossed([null], { x: 1, y: 1 }, 4), false);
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

test('a date is acted on only when it is whole, and a new colour keeps the narrowing that still fits', () => {
  // What a browser reports while 03/10/2023 is typed, and then odd ones.
  assert.deepEqual(['', '0002-03-10', '0020-03-10', '0202-03-10', '2023-03-10'].map((v) => goodDate(v, 2026.9)), [false, false, false, false, true]);
  assert.equal(goodDate('1948-12-31', 2026.9), false); assert.equal(goodDate('1949-01-01', 2026.9), true); assert.equal(goodDate('2026-12-31', 2026.1), true); assert.equal(goodDate('2027-01-01', 2026.9), false); assert.equal(goodDate('20230-03-10', 2026.9), false);
  const e = (tel, date) => ({ telescope: tel, date, from: +date.slice(0, 4), to: +date.slice(0, 4) }), blue = [e('Palomar Sky Survey I', '1955-04-23'), e('Zwicky', '2022-05-01'), e('Zwicky', '2023-05-21')], year = (tel, y) => ({ tel, from: `${y}-01-01`, to: `${y}-12-31` });
  assert.deepEqual(carryOver(blue, year('Zwicky', 2023)), year('Zwicky', 2023), 'kept'); assert.deepEqual(carryOver(blue, year('Pan-STARRS', 2023)), year('', 2023), 'the dates still fit'); assert.deepEqual(carryOver(blue, year('Zwicky', 2015)), { tel: 'Zwicky', from: '', to: '' }, 'the telescope still fits'); assert.deepEqual(carryOver(blue, year('Hubble', 2015)), { tel: '', from: '', to: '' }); assert.deepEqual(carryOver([], year('Zwicky', 2023)), { tel: '', from: '', to: '' });
  // The span is known whenever there are images, however the person has narrowed them.
  assert.deepEqual(dateSpan(blue), ['1955-04-23', '2023-05-21']); assert.deepEqual(dateSpan([...blue, { telescope: 'Stack', date: null, from: 1950, to: 2024 }]), ['1950-01-01', '2024-12-31']); assert.equal(dateSpan([]), null);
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
// Every third star of the lattice. In a crowded field some of the "empty" places used to judge the noise catch a star, which makes the errors larger than they need be; here they should be about right.
const sparse = lattice.filter((_, k) => k % 3 === 0);
test('quoted errors match the scatter from night to night', () => {
  // Forty nights of one steady sky. For stars of known, constant light the spread of the answers is the true error.
  const many = 40, targets = [[SPOT.x, SPOT.y, 260], [70.4, 129.7, 900]], frames = Array.from({ length: many }, (_, i) => ({ z: field(N, [...sparse, ...targets], 100 + i, 1, 1.3) })), memo = new Map();
  for (const [x, y, f] of targets) {
    const p = lightCurve(frames, N, { x, y }, { radius: 4.5, memo }).points, m = p.map((q) => q.mag), mean = m.reduce((a, b) => a + b) / many, real = Math.sqrt(m.reduce((a, b) => a + (b - mean) ** 2, 0) / (many - 1)), told = p.map((q) => q.magErr).sort((a, b) => a - b)[many / 2];
    assert.ok(p.every((q) => !q.limit && !q.gap)); assert.ok(told / real > 0.8 && told / real < 1.6, `a star of ${f}: quoted ${told.toFixed(4)}, real ${real.toFixed(4)}`);
  }
});
test('an upper limit is three times the noise of the aperture, and rough light raises it', () => {
  // With a zero point of 25 the limit is 25 - 2.5 log10(3 x noise). The noise of one empty aperture is measured here directly, over many empty places and nights.
  const frames = Array.from({ length: 16 }, (_, i) => ({ z: field(N, sparse, 300 + i, 1, 1.3), zp: 25 })), fl = frames.flatMap((f) => [40, 70, 100, 130, 160].flatMap((x) => [40, 70, 100, 130].map((y) => aperture(f.z, N, x, y, 4.5).flux))), noise = Math.sqrt(fl.reduce((a, b) => a + b * b, 0) / fl.length);
  const p = lightCurve(frames, N, SPOT, { radius: 4.5 }).points, limits = p.filter((q) => q.limit); assert.ok(limits.length >= 15, 'an empty place is empty'); const mid = limits.map((q) => q.mag).sort((a, b) => a - b)[limits.length >> 1]; near(mid, 25 - 2.5 * Math.log10(3 * noise), 0.15, 'the limit');
  // A patch four times rougher than open sky, as in a spiral arm: the error there must grow to match, or noise would pass for a star.
  const rough = frames.map((f, i) => { const z = Float32Array.from(f.z), extra = field(N, [], 400 + i, 4); for (let y = 84; y < 116; y++) for (let x = 84; x < 116; x++) z[y * N + x] += extra[y * N + x] - 100; return { ...f, z }; }), r = lightCurve(rough, N, SPOT, { radius: 4.5 }).points;
  assert.ok(r.filter((q) => !q.limit).length <= 1, `${r.filter((q) => !q.limit).length} false detections`); near(r[0].err / p[0].err, 4, 1.2, 'how much larger the error is'); assert.ok(r.every((q, i) => !q.limit || q.mag < p[i].mag - 1), 'and the limit is brighter');
});
test('one bad comparison star among few does not move the answer, and the caller is told how far to trust them', () => {
  // Three comparison stars are too few to throw one out, so the frame scale itself has to resist the one that flares on night 3.
  const three = [[40, 40, 3000], [160, 50, 2600], [60, 160, 3400]], night = (i, k = three.length) => ({ z: field(N, [...three.slice(0, k).map(([x, y, f], j) => [x, y, f * (i === 2 && j === 1 ? 4 : 1)]), [SPOT.x, SPOT.y, 1500]], 500 + i, 1, 1.3) }), lc = lightCurve([0, 1, 2, 3, 4].map((i) => night(i)), N, SPOT, { radius: 4.5 }), m = lc.points.map((q) => q.mag);
  assert.equal(lc.used, 3); assert.equal(lc.judged, false, 'three stars cannot vouch for each other'); near(m[2], (m[0] + m[1] + m[3] + m[4]) / 4, 0.05, 'the night of the flare');
  assert.equal(lightCurve(nights([600, 600, 600]), N, SPOT, { radius: 4.5 }).judged, true); assert.equal(lightCurve(nights([600, 600]), N, SPOT, { radius: 4.5 }).judged, false, 'nor can two nights'); assert.equal(lightCurve([0, 1, 3].map((i) => night(i, 1)), N, SPOT, { radius: 4.5 }).judged, false);
});
