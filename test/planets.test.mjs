// Planet hunt: made-up light curves with planted dips. No archive is contacted.
import test from 'node:test';
import assert from 'node:assert/strict';
import { hdus, column } from '../public/js/transit/fitstable.js';
import { read, prepare, trend, bin } from '../public/js/transit/lightcurve.js';
import { bls, periodGrid, detection, refine, measure, search, harmonic, share } from '../public/js/transit/bls.js';
import { hunt } from '../public/js/transit/hunt.js';
import { match, suspects, checks, headline, world, runs, fold, average, peaks } from '../public/js/transit/report.js';
import { goodFile, pick, binary, routes, raw } from '../lib/planets.mjs';
import { vet, brightest } from '../public/js/transit/bls.js';
import { sourceOf, pulled } from '../public/js/transit/centroid.js';

let seed = 7; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }, gauss = () => Math.sqrt(-2 * Math.log(rnd() || 1e-12)) * Math.cos(2 * Math.PI * rnd());
const dip = (t, P, T0, dur, depth) => { const x = (t - T0) / P; return Math.abs(x - Math.round(x)) * P < dur / 2 ? depth : 0; };

// A minimal TESS-like file: empty primary HDU, then one binary table with TIME (D), PDCSAP_FLUX (E), PDCSAP_FLUX_ERR (E), QUALITY (J).
function fits(rows) {
  const card = (k, v) => `${k.padEnd(8)}= ${typeof v === 'string' ? `'${v.padEnd(8)}'`.padEnd(20) : String(v === true ? 'T' : v).padStart(20)}`.padEnd(80), block = (cards) => { const s = [...cards, 'END'.padEnd(80)].join(''); return s.padEnd(Math.ceil(s.length / 2880) * 2880); };
  const head = block([card('SIMPLE', true), card('BITPIX', 8), card('NAXIS', 0), card('EXTEND', true), card('TICID', 1), card('SECTOR', 1)]);
  const ext = block([card('XTENSION', 'BINTABLE'), card('BITPIX', 8), card('NAXIS', 2), card('NAXIS1', 20), card('NAXIS2', rows.length), card('PCOUNT', 0), card('GCOUNT', 1), card('TFIELDS', 4), card('TTYPE1', 'TIME'), card('TFORM1', 'D'), card('TTYPE2', 'PDCSAP_FLUX'), card('TFORM2', 'E'), card('TTYPE3', 'PDCSAP_FLUX_ERR'), card('TFORM3', 'E'), card('TTYPE4', 'QUALITY'), card('TFORM4', 'J'), card('EXTNAME', 'LIGHTCURVE')]);
  const data = new ArrayBuffer(Math.ceil((rows.length * 20) / 2880) * 2880), v = new DataView(data);
  rows.forEach(([t, f, q], i) => { v.setFloat64(i * 20, t); v.setFloat32(i * 20 + 8, f); v.setFloat32(i * 20 + 12, 1); v.setInt32(i * 20 + 16, q); });
  const out = new Uint8Array(head.length + ext.length + data.byteLength); out.set(new TextEncoder().encode(head + ext)); out.set(new Uint8Array(data), head.length + ext.length);
  return out.buffer;
}
const P = 3.2137, T0 = 1001.31, DUR = 2.5 / 24, DEPTH = 800e-6;
const rows = []; for (let t = 1000; t < 1027; t += 2 / 1440) { if (Math.abs(t - 1013.5) < 0.5) continue; const bad = rnd() < 0.01; rows.push([t, bad ? NaN : 5000 * (1 + 0.002 * Math.sin(t / 3) + 600e-6 * gauss() - dip(t, P, T0, DUR, DEPTH)) + (rnd() < 0.002 ? 40 : 0), rnd() < 0.005 ? 128 : Math.abs(((t - 1000) % 4.9) - 2.1) < 0.002 ? 32 : 0]); }
const file = fits(rows);

test('reads a binary table and drops flagged and blank cadences', () => {
  const [, t] = hdus(file); assert.equal(t.rows, rows.length); assert.deepEqual(t.columns.map((c) => c.name), ['TIME', 'PDCSAP_FLUX', 'PDCSAP_FLUX_ERR', 'QUALITY']);
  assert.equal(column(file, t, 'TIME')[0], 1000);
  const lc = read(file); assert.equal(lc.meta.project, 'SPOC'); assert.equal(lc.meta.rows, rows.length); assert.ok(lc.meta.flagged > 0 && lc.meta.blank > 0); assert.equal(lc.meta.kept + lc.meta.flagged + lc.meta.blank, rows.length);
  assert.ok(Math.abs(lc.meta.cadence * 1440 - 2) < 1e-6); assert.ok(lc.dumps.length > 0);
});
test('the trend follows the star and not the transit once the transit is excluded', () => {
  const t = Float64Array.from({ length: 2000 }, (_, i) => i * 0.007), f = t.map((x) => 1 + 0.001 * x - (Math.abs(x - 7) < 0.1 ? 0.002 : 0)), skip = Uint8Array.from(t, (x) => (Math.abs(x - 7) < 0.15 ? 1 : 0));
  const at = t.findIndex((x) => x >= 7), plain = trend(t, f, { window: 0.6 }), masked = trend(t, f, { window: 0.6, skip });
  assert.ok(Math.abs(masked[at] - 1.007) < 2e-5, 'masked trend is the straight line'); assert.ok(Math.abs(plain[at] - 1.007) < 8e-4);
  const b = bin(t, f, 0.07); assert.ok(b.time.length >= 180 && b.time.length <= 200); assert.equal(b.weight.reduce((x, y) => x + y, 0), 2000);
});
test('finds a planted transit and measures it', async () => {
  const lc = prepare([file]), res = await search(lc, { most: 2, sdeStop: 7 }), s = res.signals[0];
  assert.ok(Math.abs(s.period / P - 1) < 2e-3, `period ${s.period}`); assert.ok(Math.abs(s.depth / DEPTH - 1) < 0.2, `depth ${s.depth}`); assert.ok(Math.abs(s.duration / DUR - 1) < 0.25, `duration ${s.duration * 24} h`);
  const phase = ((s.epoch - T0) / P) % 1; assert.ok(Math.min(Math.abs(phase), 1 - Math.abs(phase)) * P < 0.02, 'mid-transit time'); assert.ok(s.sde > 8 && s.snr > 8 && s.transits >= 7); assert.ok(s.oddEven.sigma < 4);   // the level at which the app objects; this first pass runs high because the trend still bends into the dips
  assert.equal(s.flags.filter((f) => f.bad).length, 0);
  assert.ok(res.signals.length === 1 || res.signals[1].sde < 8, 'nothing convincing after the planet is cut out');
});
test('an eclipsing binary with unequal eclipses is flagged at half its period', async () => {
  const t = [], f = []; for (let x = 0; x < 27; x += 10 / 1440) { t.push(x); f.push(1 + 300e-6 * gauss() - dip(x, 4, 1, 0.12, 0.02) - dip(x, 4, 3, 0.12, 0.012)); }
  const lc = { time: Float64Array.from(t), flux: Float64Array.from(f), weight: new Float64Array(t.length).fill(1) }, s = (await search(lc, { most: 1 })).signals[0];
  assert.ok(Math.abs(s.period - 2) < 0.01, `period ${s.period}`); assert.ok(s.oddEven.sigma > 4); assert.ok(s.flags.some((x) => x.id === 'oddeven' && x.bad));
});
test('period grids and harmonics', () => {
  const u = periodGrid(27.4), c = periodGrid(27.4, { uniform: false }); assert.ok(u.length > 3 * c.length); assert.ok(Math.abs(u[0] - 13.7) < 1e-9 && Math.abs(u.at(-1) - 0.5) < 1e-3 && Math.abs(c.at(-1) - 0.5) < 1e-3);
  assert.equal(harmonic(2.0, 4.001), '1/2'); assert.equal(harmonic(3.7, 7.45), null);
  const spec = bls(Float64Array.from({ length: 500 }, (_, i) => i * 0.02), new Float64Array(500).fill(1), new Float64Array(500).fill(1), periodGrid(10)); assert.equal(detection(spec.periods, spec.power).sde, 0);
  assert.ok(refine && measure);
});

test('the whole hunt: a planted planet passes the checks, pure noise finds nothing', async () => {
  const star = { rho: 1, radius: 1, tmag: 9, teff: 5772 }, r = await hunt([file], { star }), x = r.signals[0];
  assert.equal(x.grade, 'signal', JSON.stringify(x.flags)); assert.ok(x.oddEven.sigma < 3, `odd-even ${x.oddEven.sigma}`); assert.ok(Math.abs(x.period / P - 1) < 2e-3);
  assert.ok(Math.abs(x.radius - 109.2 * Math.sqrt(DEPTH)) < 0.4, `radius ${x.radius}`);   // 3.1 Earths
  assert.equal(checks(x, star).filter((c) => c.ok === false).length, 0);
  assert.match(headline(x), /repeats every 3\.21\d+ days/); assert.match(headline(x), /not the same as being one/); assert.doesNotMatch(headline(x), /you (have )?found a planet/i);
  const quiet = []; for (let t = 1000; t < 1027; t += 10 / 1440) quiet.push([t, 5000 * (1 + 600e-6 * gauss()), 0]);
  const none = await hunt([fits(quiet)], { star }); assert.ok(['none', 'weak'].includes(none.signals[0].grade), `noise graded ${none.signals[0].grade} at ${none.signals[0].sde}`);
});
test('a found period is matched to the catalogues, multiples included, and near misses are not', () => {
  const items = [{ kind: 'tce', name: 'Mission signal 1', period: 3.6907 }, { kind: 'planet', name: 'c', period: 3.6906764, transits: true }, { kind: 'planet', name: 'seen only by its pull', period: 3.6906764, transits: false }, { kind: 'planet', name: 'd', period: 7.450729, transits: true }, { kind: 'note', name: 'no period', period: null }];
  assert.deepEqual(match({ period: 3.6910 }, items).map((x) => x.name), ['c', 'Mission signal 1']);   // d is 0.9 percent from twice c, and must not match
  const [b] = match({ period: 0.63419 }, [{ kind: 'binary', name: 'CM Dra', period: 1.268389 }]); assert.equal(b.same, false); assert.match(b.relation, /half/);
});
test('neighbours are suspects only when bright enough to make the whole dip', () => {
  // A star 2.5 magnitudes fainter gives a tenth of the light, so it can fake a dip of up to about 9 percent and no more.
  const list = [{ tic: 1, sep: 20, tmag: 12.5 }, { tic: 2, sep: 20, tmag: 16 }, { tic: 3, sep: 90, tmag: 9 }];
  assert.deepEqual(suspects(0.05, 10, list).map((s) => s.tic), [1]); assert.deepEqual(suspects(0.2, 10, list), []); assert.deepEqual(suspects(0.001, 10, list).map((s) => s.tic), [1, 2]);
});
test('what a planet would be like follows from the star: the Earth around the Sun', () => {
  const w = world({ period: 365.25, radius: 1 }, { rho: 1, radius: 1, teff: 5772 }); assert.ok(Math.abs(w.orbit - 1) < 0.02, `orbit ${w.orbit}`); assert.ok(Math.abs(w.temp - 279) < 4, `temperature ${w.temp}`);
});
test('sectors are grouped into unbroken runs, one file per sector', () => {
  const f = (project, sector, start, cadence = 120) => ({ project, sector, start, end: start + 27, cadence }), r = runs([f('SPOC', 3, 54), f('SPOC', 1, 0), f('SPOC', 2, 27.5), f('SPOC', 30, 800), f('QLP', 1, 0, 1800)]);
  assert.deepEqual(r.filter((x) => x.project === 'SPOC').map((x) => x.files.map((y) => y.sector)), [[1, 2, 3], [30]]); assert.equal(r.length, 3);
});
test('folding puts every dip at zero, and averaging keeps the depth', () => {
  const t = [], f = []; for (let x = 0; x < 20; x += 0.005) { t.push(x); f.push(1 - dip(x, 2.5, 1, 0.1, 0.01)); }
  const pts = fold(t, f, { period: 2.5, epoch: 1, duration: 0.1 }), b = average(pts, 0.6); assert.ok(pts.every((p, i) => !i || p[0] >= pts[i - 1][0]));
  const middle = b.reduce((p, q) => (Math.abs(q[0]) < Math.abs(p[0]) ? q : p)); assert.ok(Math.abs(middle[1] + 1) < 0.02); assert.ok(Math.abs(b[0][1]) < 1e-9);
  const power = new Float32Array(5000); power[1234] = 9; assert.ok(peaks(Float64Array.from({ length: 5000 }, (_, i) => 10 - i / 1000), power, 300).some((p) => p[1] === 9), 'a one-point peak survives thinning');
});
test('depths are put in words a person can read', () => { assert.equal(share(0.0171), '1.71%'); assert.equal(share(277e-6), '277 parts per million'); });
test('the server only relays light curves, picks the right star and knows the bundled binaries', async () => {
  assert.ok(goodFile('mast:TESS/product/tess2020186164531-s0027-0000000150428135-0189-s_lc.fits'));
  assert.ok(goodFile('mast:HLSP/qlp/s0013/0000/0001/5042/8135/hlsp_qlp_tess_ffi_s0013-0000000150428135_tess_v01_llc.fits'));
  for (const bad of ['mast:TESS/product/tess2020186164531-s0027-0000000150428135-0189-s_dvt.fits', 'https://example.org/x_lc.fits', 'mast:HLSP/qlp/../../secret_lc.fits', 'mast:JWST/product/a_lc.fits', '', null]) assert.equal(goodFile(bad), false, String(bad));
  await assert.rejects(raw.tessfile(new URLSearchParams({ uri: 'https://example.org/a_lc.fits' })), /unknown light curve/);
  await assert.rejects(routes.tesscurves(new URLSearchParams({ tic: "1' or 1=1" })), /TESS Input Catalog number/);
  const near = [{ tic: 1, sep: 1, tmag: 17 }, { tic: 2, sep: 7, tmag: 9 }, { tic: 3, sep: 30, tmag: 5 }]; assert.equal(pick(near).tic, 2); assert.equal(pick(near, 1).tic, 1); assert.equal(pick(near, 9), null); assert.equal(pick([]), null);
  const [cm] = await binary(199574208); assert.ok(Math.abs(cm.period - 1.268389) < 1e-4); assert.deepEqual(await binary(150428135), []);
});

const M = (o) => ({ period: 3, depth: 0.01, duration: 0.1, transits: 9, snr: 90, radius: 11, oddEven: { odd: 0.01, even: 0.01, sigma: 0.3 }, secondary: { depth: 0, err: 1e-4, sigma: 0 }, scan: { phase: 0.3, depth: 0, sigma: 1 }, biggestShare: 0.12, nearDumps: 0, wave: 0.05, ...o }), ids = (m, star = { radius: 1, rho: 1, teff: 5772 }) => vet(M(m), [], star).filter((f) => f.bad).map((f) => f.id);
test('each check objects to its own impostor and to nothing else', () => {
  assert.deepEqual(ids({}), []);
  assert.deepEqual(ids({ oddEven: { odd: 0.012, even: 0.008, sigma: 9 } }), ['oddeven']); assert.deepEqual(ids({ transits: 2, oddEven: { odd: 0.012, even: 0, sigma: 9 } }), [], 'two dips cannot be compared');
  assert.deepEqual(ids({ secondary: { depth: 0.004, err: 1e-4, sigma: 40 } }), ['secondary']); assert.deepEqual(ids({ scan: { phase: 0.6, depth: 0.003, sigma: 20 } }), ['secondary']); assert.deepEqual(ids({ scan: { phase: 0.6, depth: 0.0004, sigma: 4.5 } }), [], 'one of a hundred places may reach 4.5 by chance');
  assert.deepEqual(ids({ nearDumps: 6 }), ['dumps']); assert.deepEqual(ids({ biggestShare: 0.8 }), ['oneevent']); assert.deepEqual(ids({ radius: 40 }), ['big']);
  // A large planet of a small star makes a deep dip (TOI-5205 b); the depth alone only counts when the star's size is unknown.
  assert.deepEqual(ids({ depth: 0.056, radius: 10.2 }, { radius: 0.4, rho: 6, teff: 3400 }), []); assert.deepEqual(ids({ depth: 0.056, radius: null }, {}), ['deep']);
});
test('a pulsating star is not taken for a planet', async () => {
  const rows = []; for (let t = 1000; t < 1027; t += 10 / 1440) rows.push([t, 5000 * (1 + 200e-6 * gauss() + 0.0006 * Math.sin((2 * Math.PI * t) / 0.65)), 0]);
  const r = await hunt([fits(rows)], { star: { rho: 0.5, radius: 1.5, tmag: 9, teff: 8000 } }); assert.ok(!r.signals.some((x) => x.grade === 'signal'), JSON.stringify(r.signals.map((x) => [x.grade, x.period, x.wave]))); assert.ok(r.signals.some((x) => x.flags.some((f) => f.id === 'wave')));
});
test('a very hot planet may glow, a cool one may not', () => {
  // WASP-18 b's day side gives 0.034 percent of the starlight, 3.5 percent of its transit depth (Shporer et al. 2019).
  const hot = brightest(0.9415, { rho: 0.7, teff: 6400 }); assert.ok(hot > 0.035 && hot < 0.4, `hot ${hot}`); assert.ok(brightest(20, { rho: 1, teff: 5772 }) < 0.002);
});
test('the neighbour test needs the sectors to agree', () => {
  const c = (sector, sigma, arcsec, arcsecErr = 2) => ({ usable: true, sector, sigma, arcsec, arcsecErr });
  assert.equal(sourceOf([c(1, 1, 2), c(2, 2, 3)]).state, 'here'); assert.equal(sourceOf([c(1, 1, 2), c(2, 2, 3)]).within, 9); assert.equal(sourceOf([c(1, 9, 30), c(2, 12, 34)]).state, 'away');
  assert.equal(sourceOf([c(74, 1.4, 4), c(75, 21.8, 110)]).state, 'open', 'one bad sector is no neighbour (TOI-1768 b)'); assert.equal(sourceOf([c(8, 92, 377), c(9, 1, 2)]).state, 'open', 'a jump of 18 pixels is the camera'); assert.equal(sourceOf([c(1, 6, 30)]).state, 'open', 'a single sector needs more'); assert.equal(sourceOf([]).state, 'open');
  // YY Gem sits beside the much brighter Castor, whose light pulls the middle of the image away from it.
  const yy = { tmag: 7.8, neighbours: [{ sep: 71, tmag: 1.9 }] }; assert.ok(pulled(yy) > 60); assert.equal(sourceOf([c(44, 300, 30), c(45, 330, 27)], yy).state, 'open');
});
test('what is shown first is the most trusted data, whichever starts first', () => {
  const f = (project, sector, start) => ({ project, sector, start, end: start + 27, cadence: 120 }); assert.deepEqual(runs([f('SPOC', 5, 100), f('GSFC-ELEANOR-LITE', 1, 0), f('GSFC-ELEANOR-LITE', 2, 27)]).map((r) => r.project), ['SPOC', 'GSFC-ELEANOR-LITE']);
});
test('five and six sectors in a row can be searched', () => {
  const span = 27.4 * 6; assert.ok(periodGrid.count(span, { pmax: 60, rho: 10 }) > 400000); assert.ok(periodGrid(span, { pmax: 60, rho: 10, uniform: false }).length < 150000);
});
test('one or two dips are called what they are', async () => {
  const once = (when) => { const out = []; for (let t = 1000; t < 1027; t += 10 / 1440) out.push([t, 5000 * (1 + 300e-6 * gauss() - (when.some((w) => Math.abs(t - w) < 0.12) ? 0.006 : 0)), 0]); return fits(out); }, star = { rho: 1, radius: 1, tmag: 9, teff: 5772 };
  const one = (await hunt([once([1011.3])], { star })).signals[0]; assert.equal(one.grade, 'few'); assert.equal(one.transits, 1); assert.match(headline(one), /^One dip/); assert.ok(!checks(one, star).some((c) => c.ok === false), JSON.stringify(checks(one, star)));
  const two = (await hunt([once([1005.2, 1017.6])], { star })).signals[0]; assert.equal(two.grade, 'few'); assert.match(headline(two), /12\.(39|40)\d days apart/);
});
test('a star that nearly goes out does not make a dip deeper than itself', () => {
  const rows = []; for (let t = 1000; t < 1020; t += 10 / 1440) rows.push([t, Math.max(2, 5000 * (1 + 0.97 * Math.sin(t * 1.1)) * (1 + 0.001 * gauss())), 0]); const lc = prepare([fits(rows)]); assert.ok(lc.flux.every((v) => Number.isFinite(v) && v > -1 && v < 3), `${Math.min(...lc.flux)} to ${Math.max(...lc.flux)}`);
});
test('an answer with a service missing is not remembered as complete', async () => {
  const real = globalThis.fetch; let down = true; const q = new URLSearchParams({ tic: 199574208, ra: 248.5847, dec: 57.1623 });
  globalThis.fetch = async (u) => { const host = new URL(u).host; if (host.startsWith('vsx')) return down ? new Response('', { status: 503 }) : new Response('{"VSXObjects":{"VSXObject":[{"Name":"CM Dra","VariabilityType":"EA","Period":"1.26838965","RA2000":"248.5847","Declination2000":"57.1623"}]}}'); return new Response(host.startsWith('exoplanet') ? '[]' : '{"TCE":[]}'); };
  try { const [a, age] = await routes.tesssignals(q); assert.deepEqual(a.failed, ['the AAVSO variable star index']); assert.equal(age, 0); down = false; const [b] = await routes.tesssignals(q); assert.equal(b.failed.length, 0); assert.ok(b.items.some((x) => x.name === 'CM Dra')); assert.ok(b.items.some((x) => x.kind === 'binary')); } finally { globalThis.fetch = real; }
});
