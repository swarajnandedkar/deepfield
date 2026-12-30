import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFits, wcsFrom, project, gridSky, resample, linearise } from '../public/js/wcs.js';
import { normalise, sources, offset, compare, study, difference, blur } from '../public/js/changes.js';
import { parseHla, thin } from '../lib/timeline.mjs';
import { handle } from '../lib/api.mjs';

const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} is not within ${tol} of ${b}`);
// A deterministic star field: fixed pseudo-random positions and fluxes on a noisy background.
function field(N, stars, seed = 1, noise = 1) {
  let s = seed; const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }, gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd()), a = new Float32Array(N * N);
  for (let i = 0; i < a.length; i++) a[i] = 100 + gauss() * noise;
  for (const [x, y, f] of stars) for (let j = -9; j <= 9; j++) for (let i = -9; i <= 9; i++) { const X = Math.round(x) + i, Y = Math.round(y) + j; if (X >= 0 && Y >= 0 && X < N && Y < N) a[Y * N + X] += (f / (2 * Math.PI * 1.44)) * Math.exp(-((X - x) ** 2 + (Y - y) ** 2) / 2.88); }
  return a;
}
const N = 200, base = Array.from({ length: 40 }, (_, i) => [20 + ((i * 37) % 160) + (i % 3) * 0.3, 20 + ((i * 61) % 160) + (i % 4) * 0.2, 300 + i * 90]);
const z = (stars, seed) => normalise(field(N, stars, seed)).z;

test('sky to pixel and back agree, for plain and distorted cameras', () => {
  const plain = { crval: [150, 2], crpix: [200.5, 200.5], cd: [-0.0005, 0, 0, 0.0005] }, [x, y] = project(plain)(150, 2); near(x, 199.5, 1e-9, 'x'); near(y, 199.5, 1e-9, 'y');
  const [x2, y2] = project(plain)(150.01, 2.02); near(x2, 199.5 - (0.01 * Math.cos((2.02 * Math.PI) / 180)) / 0.0005, 0.05, 'east is left'); near(y2, 199.5 + 40, 0.05, 'north is up');
  // The centre of the common grid is the requested position, and one step right is west.
  const [r0, d0] = gridSky(10, 20, 0.2, 400, 199.5, 199.5); near(r0, 10, 1e-9, 'ra'); near(d0, 20, 1e-9, 'dec'); assert.ok(gridSky(10, 20, 0.2, 400, 300, 199.5)[0] < 10);
  // A camera with distortion: going sky to pixel must undo what pixel to sky does.
  const pv = wcsFrom({ CTYPE1: 'RA---TPV', CRVAL1: '83.4', CRVAL2: '-69.25', CRPIX1: '859', CRPIX2: '-26', CD1_1: '-1.379e-4', CD1_2: '4.1e-6', CD2_1: '4.2e-6', CD2_2: '1.38e-4', PV1_1: '1.0002', PV2_1: '0.9997', PV1_4: '3e-4', PV2_6: '-2e-4', PV1_7: '1e-3' });
  assert.ok(pv.pv); const [u, v] = project(pv)(83.6, -69.2); assert.ok(Number.isFinite(u) && Number.isFinite(v));
  const sip = wcsFrom({ CTYPE1: 'RA---TAN-SIP', CRVAL1: '269.4', CRVAL2: '5.0', CRPIX1: '155', CRPIX2: '-913', CD1_1: '2.8e-4', CD1_2: '0', CD2_1: '0', CD2_2: '-2.8e-4', A_ORDER: '2', A_2_0: '1e-7', B_0_2: '-2e-7' }), p = project(sip)(269.45, 4.69), q = p.map((c, i) => c - sip.crpix[i] + 1);
  near(q[0] + 1e-7 * q[0] ** 2, ((269.45 - 269.4) * Math.cos((4.69 * Math.PI) / 180)) / 2.8e-4, 0.5, 'SIP x');
});
test('reads a FITS image and lays it on the common grid', () => {
  const W = 60, cards = ['SIMPLE  =                    T', 'BITPIX  =                  -32', 'NAXIS   =                    2', `NAXIS1  = ${W}`, `NAXIS2  = ${W}`, "CTYPE1  = 'RA---TAN'", "CTYPE2  = 'DEC--TAN'", 'CRVAL1  = 10.0', 'CRVAL2  = 20.0', 'CRPIX1  = 30.5', 'CRPIX2  = 30.5', 'CDELT1  = -0.001', 'CDELT2  = 0.001', 'END'];
  const buf = new ArrayBuffer(2880 + Math.ceil((W * W * 4) / 2880) * 2880), u8 = new Uint8Array(buf).fill(32, 0, 2880), d = new DataView(buf); cards.forEach((c, i) => [...c].forEach((ch, j) => { u8[i * 80 + j] = ch.charCodeAt(0); }));
  for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) d.setFloat32(2880 + (y * W + x) * 4, x === 40 && y === 45 ? 500 : 1);   // one bright pixel, east... west of centre and north
  const im = parseFits(buf); assert.equal(im.w, W); near(im.wcs.cd[0], -0.001, 1e-12, 'cd');
  const g = resample(im, 10, 20, 0.06, 120); let best = 0, at = 0; g.forEach((v, i) => { if (v > best) { best = v; at = i; } });
  // Pixel (40,45) is 10 px right (west) and 15 px up (north) of centre; the grid is twice as fine and has north at the top.
  near(at % 120, 60 + 20, 1.5, 'column'); near(Math.floor(at / 120), 60 - 30, 1.5, 'row');
  assert.ok(Number.isNaN(resample(im, 10, 20, 0.2, 120)[0]), 'outside the image is blank');
  const lin = linearise({ data: Float32Array.from([0, 1.0857]) }); near(lin.data[0], 0, 1e-9, 'zero'); near(lin.data[1], 2 * Math.sinh(1), 1e-3, 'asinh undone');
});
test('finds sources and the offset between two images', () => {
  const A = sources(z(base, 1), N), B = sources(z(base.map(([x, y, f]) => [x + 1.4, y - 0.8, f]), 2), N);
  assert.ok(A.length >= 38 && A.length <= 44, `found ${A.length}`); const o = offset(A, B); near(o.dx, 1.4, 0.15, 'dx'); near(o.dy, -0.8, 0.15, 'dy');
  assert.equal(offset(A.slice(0, 2), B), null);
});
test('an unchanged field gives no candidates, and each kind of change is found', () => {
  assert.equal(compare(z(base, 1), z(base, 2), N).items.length, 0, 'quiet field');
  const nova = compare(z(base, 1), z([...base, [101, 97, 4000]], 2), N).items; assert.equal(nova.length, 1); assert.equal(nova[0].kind, 'new'); near(nova[0].x, 101, 0.6, 'x'); near(nova[0].y, 97, 0.6, 'y');
  const lost = compare(z([...base, [101, 97, 4000]], 1), z(base, 2), N).items; assert.equal(lost.length, 1); assert.equal(lost[0].kind, 'gone');
  const moved = compare(z([...base, [60, 97, 4000]], 1), z([...base, [84, 104, 4000]], 2), N).items; assert.equal(moved.length, 1); assert.equal(moved[0].kind, 'moved'); near(moved[0].px, 25, 0.6, 'distance');
  const flare = compare(z(base, 1), z(base.map(([x, y, f], i) => [x, y, i === 20 ? f * 4 : f]), 2), N).items; assert.equal(flare.length, 1); assert.equal(flare[0].kind, 'brighter'); near(flare[0].mag, 2.5 * Math.log10(4), 0.25, 'magnitudes');
  // A deeper second image shows extra faint stars; those are not changes.
  const faint = Array.from({ length: 25 }, (_, i) => [15 + ((i * 53) % 170), 15 + ((i * 29) % 170), 60]); assert.equal(compare(z(base, 1), normalise(field(N, [...base, ...faint], 2, 0.3)).z, N).items.length, 0, 'deeper image');
  // A hole in one image is not a disappearance.
  const holed = field(N, base, 2); for (let y = 80; y < 120; y++) for (let x = 80; x < 120; x++) holed[y * N + x] = NaN; assert.equal(compare(z(base, 1), normalise(holed).z, N).items.filter((i) => i.kind === 'gone').length, 0, 'hole');
});
test('plates do not report brightness changes, and merged surveys need strong evidence', () => {
  const img = (stars, seed) => ({ w: N, h: N, data: field(N, stars, seed), wcs: { crval: [10, 20], crpix: [100.5, 100.5], cd: [-1e-3 / 3.6, 0, 0, 1e-3 / 3.6] } }), place = { ra: 10, dec: 20, fov: (N * 1e-3) / 3.6, N };
  const burnt = base.map(([x, y, f], i) => [x, y, i === 20 ? f * 4 : f]);
  assert.equal(study({ img: img(base, 1), res: 2, linear: false }, { img: img(burnt, 2), res: 2, linear: true }, place, resample).items.length, 0);
  assert.equal(study({ img: img(base, 1), res: 2, linear: true }, { img: img(burnt, 2), res: 2, linear: true }, place, resample).items.length, 1);
  // A new star that is clear but not overwhelming: reported between single exposures, held back when one side is a stacked survey.
  const noisy = (stars, seed) => ({ ...img(stars, seed), data: field(N, stars, seed, 10) }), weak = [...base, [101, 97, 2150]];
  assert.equal(study({ img: noisy(base, 1), res: 2, linear: true }, { img: noisy(weak, 2), res: 2, linear: true }, place, resample).items.length, 1);
  assert.equal(study({ img: noisy(base, 1), res: 2, linear: true, merged: true }, { img: noisy(weak, 2), res: 2, linear: true }, place, resample).items.length, 0);
  const r = study({ img: img(base, 1), res: 2, linear: true }, { img: img(base.map(([x, y, f]) => [x + 1.2, y + 0.6, f]), 2), res: 2, linear: true }, place, resample); assert.equal(r.items.length, 0, 'a small pointing error is removed'); assert.ok(r.shift.arcsec > 1);
  const d = difference(z(base, 1), z([...base, [101, 97, 4000]], 2), N); let peak = 0, at = 0; d.forEach((v, i) => { if (v > peak) { peak = v; at = i; } }); near(at % N, 101, 1, 'difference peaks at the new star'); assert.ok(blur(d, N).length === N * N);
});
test('reads Hubble listings and keeps only images that contain the position', () => {
  const f = ['URL', 'Detector', 'Spectral_Elt', 'ExpTime', 'StartTime', 'Dataset', 'naxis', 'crpix', 'crval', 'cd_matrix'], row = (...c) => `<TR>${c.map((x) => `<TD>${x}</TD>`).join('')}</TR>`, cd = '-2.777E-05 0 0 2.777E-05';
  const xml = f.map((n) => `<FIELD name="${n}"/>`).join('') + row('u', 'WFPC2', 'F502N', '400', '1994-09-24 01:02:03', 'hst_05753_03_wfpc2_f502n_wf', '2000 2000', '1000 1000', '83.8667 -69.2697', cd) + row('u', 'ACS/WFC', 'F658N', '800', '2003-01-05 00:00:00', 'hst_far_away', '2000 2000', '1000 1000', '84.5 -69.2697', cd) + row('u', 'ACS/WFC', 'detection', '800', '2003-01-05 00:00:00', 'hst_x_total', '2000 2000', '1000 1000', '83.8667 -69.2697', cd) + row('u', 'ACS/WFC', 'F435W', '0', '1900-01-01 00:00:00', 'hst_undated', '2000 2000', '1000 1000', '83.8667 -69.2697', cd);
  const got = parseHla(xml, 83.8667, -69.2697); assert.equal(got.length, 1); assert.equal(got[0].id, 'hla:hst_05753_03_wfpc2_f502n_wf'); assert.equal(got[0].family, 'hst-f502n'); assert.equal(got[0].date, '1994-09-24'); near(got[0].from, 1994.73, 0.01, 'year');
});
test('keeps the sharpest image of each year', () => {
  const e = (date, res, family = 'red', telescope = 'ZTF') => ({ id: `${date}${res}`, date, from: +date.slice(0, 4) + 0.5, family, telescope, res }), t = thin([e('2020-01-01', 2.5), e('2020-06-01', 1.4), e('2021-06-01', 3), e('2020-06-02', 1.2, 'blue')]);
  assert.equal(t.length, 3); assert.equal(t.find((x) => x.family === 'red' && x.from < 2021).res, 1.4); assert.equal(t.find((x) => x.from < 2021 && x.family === 'red').of, 2);
});
test('image requests are checked before anything is fetched', async () => {
  const ask = async (p) => (await handle(new Request(`http://x/api/${p}`))).status;
  assert.equal(await ask('epochimage?id=ztf:../../etc/passwd&ra=1&dec=1&fov=0.1'), 400); assert.equal(await ask('epochimage?id=file:x&ra=1&dec=1&fov=0.1'), 400); assert.equal(await ask('epochimage?id=hips:nope&ra=1&dec=1&fov=0.1'), 400);
  assert.equal(await ask('epochimage?id=dss:poss1_red&ra=1&dec=1&fov=9'), 400); assert.equal(await ask('epochs?source=evil&ra=1&dec=1'), 400); assert.equal(await ask('epochs?source=ztf&ra=1&dec=1&year=1066'), 400);
});
