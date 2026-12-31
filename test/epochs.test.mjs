// The Timeline's image plumbing: cutting pieces out of large FITS files, and cleaning them. No archive is contacted.
import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { rice, writeFits, crop, remoteCrop, uncosmic, fillCores } from '../lib/fitscut.mjs';
import { parseFits, project, lineariseMap, linearise } from '../public/js/wcs.js';
import { compare, sources, straight, dot } from '../public/js/changes.js';
import { parseHst, parseVlass, parseLegacy, parsePlates, wiseVisits, thin, image, epochs } from '../lib/timeline.mjs';

let seed = 5; const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return ((seed >>> 8) & 0xffffff) / 0x1000000; }, gauss = () => Math.sqrt(-2 * Math.log(rnd() || 1e-9)) * Math.cos(2 * Math.PI * rnd());
const ab = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} is not ${b}`);
const geo = (w, h, step = 0.25 / 3600, ra = 150, dec = 2) => ({ CTYPE1: 'RA---TAN', CTYPE2: 'DEC--TAN', CRVAL1: ra, CRVAL2: dec, CRPIX1: (w + 1) / 2, CRPIX2: (h + 1) / 2, CD1_1: -step, CD1_2: 0, CD2_1: 0, CD2_2: step });
const star = (px, w, h, x, y, flux, fwhm) => { const s = fwhm / 2.355; for (let j = Math.max(0, Math.floor(y - 5 * s)); j < Math.min(h, y + 5 * s); j++) for (let i = Math.max(0, Math.floor(x - 5 * s)); i < Math.min(w, x + 5 * s); i++) px[j * w + i] += flux * Math.exp(-((i - x) ** 2 + (j - y) ** 2) / (2 * s * s)); };

test('a piece cut from a file by byte range is the same as one cut from the whole, and lands on the right sky', async () => {
  const w = 700, h = 500, px = new Float32Array(w * h).map(() => gauss()); star(px, w, h, 420, 310, 900, 4);
  const file = writeFits({ w, h, pixels: px, extra: geo(w, h) }), whole = parseFits(ab(file)), P = project(whole.wcs); let asked = 0;
  // The star's place on the sky, found from the full picture.
  const step = 0.25 / 3600, ra = 150 - ((420 - (w - 1) / 2) * step) / Math.cos((2 * Math.PI) / 180), dec = 2 + (310 - (h - 1) / 2) * step; near(P(ra, dec)[0], 420, 0.02, 'x'); near(P(ra, dec)[1], 310, 0.02, 'y');
  const range = async (a, b) => { asked += b - a + 1; return file.subarray(a, b + 1); }, far = parseFits(ab(await remoteCrop(range, ra, dec, 60 / 3600, { first: 2880 }))), local = parseFits(ab(crop(file, ra, dec, 60 / 3600)));
  assert.ok(asked < file.length * 0.6, `read ${asked} of ${file.length}`); assert.deepEqual([far.w, far.h], [local.w, local.h]); assert.deepEqual(far.data, local.data);
  const [x, y] = project(far.wcs)(ra, dec).map(Math.round); assert.ok(far.data[y * far.w + x] > 800, 'the star is where the header says'); assert.ok(crop(gzipSync(file), ra, dec, 60 / 3600).length > 1000);
  await assert.rejects(remoteCrop(range, 10, 10, 0.01, { first: 2880 }), /outside/); await assert.rejects(remoteCrop(range, ra, dec, 60 / 3600, { first: 2880, maxBytes: 1000 }), /too wide/);
});
test('a wide piece is averaged down without moving anything', () => {
  const w = 2400, h = 2400, px = new Float32Array(w * h); star(px, w, h, 1801, 902, 1000, 9); const file = writeFits({ w, h, pixels: px, extra: geo(w, h, 0.1 / 3600) }), im = parseFits(ab(crop(file, 150, 2, null)));
  assert.deepEqual([im.w, im.h], [800, 800]); const big = parseFits(ab(file)), s = 0.1 / 3600, ra = 150 - ((1801 - 1199.5) * s) / Math.cos((2 * Math.PI) / 180), dec = 2 + (902 - 1199.5) * s, a = project(big.wcs)(ra, dec), b = project(im.wcs)(ra, dec);
  near(a[0], 1801, 0.05, 'full x'); near(b[0], (1801 - 1) / 3, 0.05, 'small x'); near(b[1], (902 - 1) / 3, 0.05, 'small y'); assert.ok(im.data[Math.round(b[1]) * 800 + Math.round(b[0])] > 850);
});
test('Rice decompression undoes a hand-made block', () => {
  // One pixel value 7 stored first, then a block coded "all differences zero".
  assert.deepEqual([...rice(Uint8Array.of(0, 7, 0x00, 0x00), 5, 2, 32)], [7, 7, 7, 7, 7]);
});
test('cosmic-ray hits go, stars stay', () => {
  const w = 300, h = 300, px = new Float32Array(w * h).map(() => 800 + 12 * gauss()), stars = Array.from({ length: 25 }, () => [15 + rnd() * 270, 15 + rnd() * 270, 300 * 10 ** (rnd() * 1.6)]); for (const [x, y, f] of stars) star(px, w, h, x, y, f, 3.4); const clean = Float32Array.from(px);
  const hits = [[60, 200], [150, 40], [222, 141]].filter(([x, y]) => stars.every(([a, b]) => Math.hypot(a - x, b - y) > 14)); for (const [x, y] of hits) { px[y * w + x] += 2500; px[(y + 1) * w + x] += 1900; px[(y + 1) * w + x + 1] += 400; }
  const n = uncosmic(px, w, h, 3.4); assert.ok(hits.length >= 1); assert.equal(n, hits.length); for (const [x, y] of hits) assert.ok(px[y * w + x] < 900, 'the hit is gone');
  let changed = 0; for (const [x, y] of stars) if (Math.abs(px[Math.round(y) * w + Math.round(x)] - clean[Math.round(y) * w + Math.round(x)]) > 1) changed++; assert.equal(changed, 0, 'no star was touched'); assert.equal(uncosmic(Float32Array.from(px), w, h, 2), 0, 'too sharp an image is left alone');
});
test('a burnt-out star gets its middle back, with the peak in the right place', () => {
  const N = 60, px = new Float32Array(N * N); star(px, N, N, 30, 25, 5000, 8); for (let i = 0; i < px.length; i++) if (px[i] > 1500) px[i] = NaN; for (let i = 0; i < N * 4; i++) px[i] = NaN;
  fillCores(px, N, N); const at = px.reduce((b, v, i) => (v > px[b] || !(px[b] === px[b]) ? i : b), N * 5); near(at % N, 30, 1, 'x'); near(Math.floor(at / N), 25, 1, 'y'); assert.ok(Number.isNaN(px[3]), 'a blank edge stays blank');
});
test('the blue map is not stretched twice', () => {
  const linear = { data: Float32Array.from([-200, 1, 164554]) }; assert.equal(lineariseMap(linear).data[2], 164554); const packed = [0, 1.0857, 7.4]; near(lineariseMap({ data: Float32Array.from(packed) }).data[2], linearise({ data: Float32Array.from(packed) }).data[2], 1e-3, 'packed values are undone');
});

const N = 200, sky = () => new Float32Array(N * N).map(() => gauss()), spots = Array.from({ length: 45 }, (_, i) => [12 + ((i * 37) % 176), 12 + ((i * 71) % 176), 60 * 10 ** (rnd() * 0.9)]);
const draw = (extra = [], change = () => 1) => { const z = sky(); spots.forEach(([x, y, f], i) => star(z, N, N, x, y, f * change(i), 3)); for (const [x, y, f] of extra) star(z, N, N, x, y, f, 3); return z; };
test('several brightest stars dimming together is the detector; one star alone is news', () => {
  const bright = [[40, 150, 9000], [160, 60, 7000], [100, 100, 6000]], burnt = bright.map(([x, y, f]) => [x, y, f / 8]), same = compare(draw(burnt), draw(bright), N); assert.equal(same.items.length, 0, JSON.stringify(same.items));
  const one = compare(draw([[40, 150, 900], [160, 60, 7000]]), draw([[40, 150, 9000], [160, 60, 7000]]), N); assert.deepEqual(one.items.map((x) => x.kind), ['brighter']); assert.ok(sources(draw(bright), N).length > 30);
  const nova = compare(draw(), draw([[120, 120, 800]]), N); assert.deepEqual(nova.items.map((x) => x.kind), ['new']);
});
test('a straight row of marks is a spike or a trail, not a row of new stars', () => {
  const row = Array.from({ length: 9 }, (_, i) => ({ kind: 'new', x: 40 + i * 9, y: 60 + i * 2 + (i % 2), snr: 30 })), real = [{ kind: 'new', x: 150, y: 20, snr: 50 }, { kind: 'gone', x: 70, y: 67, snr: 40 }], r = straight([...real, ...row]); assert.equal(r.rows, 1); assert.deepEqual(r.rest, real);
  // Marks strewn at random are not taken for rows.
  let taken = 0; for (let k = 0; k < 30; k++) taken += straight(Array.from({ length: 12 }, () => ({ kind: 'new', x: rnd() * 400, y: rnd() * 400, snr: 20 }))).rows; assert.ok(taken <= 1, `${taken} of 30 random fields lost marks`);
});
test('on glass plates a star is judged by the size of its dot, among stars that looked alike before', () => {
  // A plate darkens only so far, and light scatters in the emulsion, so a bright star makes a wider dot. One star, well clear of the others, grows a hundredfold.
  const loose = Array.from({ length: 49 }, (_, i) => [20 + (i % 7) * 26 + Math.round(rnd() * 5), 20 + Math.floor(i / 7) * 26 + Math.round(rnd() * 5), 60 * 10 ** (rnd() * 0.9)]), pick = 24;
  const plate = (grow) => { const z = new Float32Array(N * N); loose.forEach(([x, y, f], k) => { const F = f * (k === pick ? grow : 1); for (let j = Math.max(0, y - 25); j < Math.min(N, y + 25); j++) for (let i = Math.max(0, x - 25); i < Math.min(N, x + 25); i++) z[j * N + i] += F / (1 + ((i - x) ** 2 + (j - y) ** 2) / 2) ** 2; }); return z.map((v) => 40 * (1 - Math.exp(-v / 40)) + gauss()); };
  const before = plate(1), after = plate(100), r = compare(before, after, N, { linear: false, plates: true }), at = { x: loose[pick][0], y: loose[pick][1] };
  assert.deepEqual(r.items.map((x) => [x.kind, !!x.rough]), [['brighter', true]]); near(r.items[0].x, at.x, 2, 'x'); assert.equal(compare(before, plate(1), N, { linear: false, plates: true }).items.length, 0);
  assert.ok(dot(after, N, at).sum > 4 * dot(before, N, at).sum);
});

test('lists from the archives become dated images, and anything unexpected is dropped', () => {
  const h = parseHst([{ uri: 'mast:HST/product/hst_9490_01_acs_wfc_f555w_j8d601_drc.fits', energy_bandpassName: 'F555W', time_bounds_lower: '52593.5', instrument_name: 'ACS/WFC', time_exposure: '720' }, { uri: 'mast:HST/product/../x.fits', energy_bandpassName: 'F555W', time_bounds_lower: '52593.5' }, { uri: 'mast:HST/product/hst_9490_01_acs_wfc_total_j8d601_drc.fits', energy_bandpassName: 'detection', time_bounds_lower: '52593.5' }]); assert.equal(h.length, 1); assert.equal(h[0].date, '2002-11-15'); assert.equal(h[0].family, 'hst-f555w');
  const v = parseVlass([{ uri: 'nrao:VLASS/VLASS2.2.ql.T11t19.J123001+023000.10.2048.v2.I.iter1.image.pbcor.tt0.subim.fits', time_bounds_lower: '59506' }, { uri: 'nrao:VLASS/other.fits', time_bounds_lower: '59506' }]); assert.equal(v.length, 1); assert.match(v[0].filter, /pass 2/);
  const l = parseLegacy('<a href="x">decam g 240540 S2</a>, 200.0 sec\n observed 2013-10-02 @ 05:34:54 <a>decam N 1 S2</a>, 1.0 sec observed 2013-10-02 @ 05:34:54', 'ls-dr10'); assert.deepEqual(l.map((x) => [x.id, x.date, x.family]), [['ls:ls-dr10/decam-240540-S2', '2013-10-02', 'blue']]);
  const p = parsePlates(['series,platenum,solnum,mosnum,wcssource,limMagApass,edgedist,expdate', 'b,55600,0,1,imwcs,14.2,5,1931-10-12T00:00:00', 'b,55601,-1,1,imwcs,14.2,5,1931-10-13T00:00:00', 'ac,5,0,1,imwcs,,5,1931-10-14T00:00:00']); assert.deepEqual(p.map((x) => x.id), ['dasch:b55600:0']); assert.equal(p[0].plate, true);
  // Of two plates in one year the deeper one is shown.
  assert.equal(thin([{ ...p[0], depth: 12 }, { ...p[0], id: 'dasch:b2:0', depth: 15 }])[0].id, 'dasch:b2:0');
});
test('infrared exposures are gathered into visits', () => {
  const row = (scan, frame, mjd, ra = 150) => ({ band: '1', qual_frame: '10', scan_id: scan, frame_num: String(frame), mjd_obs: String(mjd), crval1: String(ra), crval2: '2' }), rows = [...Array.from({ length: 12 }, (_, i) => row(`0603${i % 10}r`, 230 + i, 58600 + i * 0.1, 150 + i * 0.02)), ...Array.from({ length: 3 }, (_, i) => row('07000a', i, 58780 + i * 0.1))], v = wiseVisits(rows, 'n', 150, 2);
  assert.equal(v.length, 1, 'three exposures are too few to tell a star from a cosmic ray'); assert.match(v[0].id, /^wise:w1(\.n\d{5}[a-z]\d{3}){9}$/); assert.ok(v[0].id.startsWith('wise:w1.n06030r230'), 'the best centred exposure comes first');
});
test('identifiers that do not look like the archives’ own are refused before any request', async () => {
  for (const id of ['hst:../../etc/passwd', 'wise:w1.n06030r230', 'wise:w3.n06030r230.n06030r231.n06030r232', 'ls:ls-dr10/decam-1-S2?x=1', 'vla:nrao:VLASS/../x.fits', 'dasch:b55600:0;drop', 'dasch:https://example.org', 'nosuch:1']) assert.equal(await image(id, 150, 2, 0.1), null, id);
  assert.equal(epochs('constructor', 1, 1, 0.1), null); const far = epochs('merged', 86.3, 9.1, 0.2).items.filter((x) => x.family === 'plate'); assert.deepEqual(far.map((x) => x.id), ['hips:dss_b', 'hips:ps1_gg']);
});
