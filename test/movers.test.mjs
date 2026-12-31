// Moving-object hunt: made-up exposures with a made-up object hidden in them. No archive is contacted.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CubeReader, projector } from '../public/js/stack/cube.js';
import { clean, plant, velocityGrid, searchTiered, refine, measure, slices, halves, without, grade, distance, focus, starOnPath, ARCSEC_PER_PX } from '../public/js/stack/stack.js';
import { era, bytesFor, routes } from '../lib/movers.mjs';
import { anywhere, sexa } from '../public/js/movers.js';

let seed = 11; const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return ((seed >>> 8) & 0xffffff) / 0x1000000; }, gauss = () => Math.sqrt(-2 * Math.log(rnd() || 1e-9)) * Math.cos(2 * Math.PI * rnd());
/** Hourly exposures of a small field: sky, stars that stand still, and noise. */
function field({ nx = 41, ny = 41, days = 12, noise = 1 } = {}) {
  const n = days * 24, P = nx * ny, flux = new Float32Array(n * P), time = Float64Array.from({ length: n }, (_, i) => 1500 + i / 24), stars = Array.from({ length: 14 }, () => [rnd() * nx, rnd() * ny, 20 * 10 ** (rnd() * 1.6)]), still = new Float32Array(P);
  for (const [x, y, f] of stars) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) still[j * nx + i] += f * Math.exp(-((i - x) ** 2 + (j - y) ** 2) / 1.1);
  for (let f = 0; f < n; f++) { const sky = 100 + 5 * Math.sin(f / 30); for (let i = 0; i < P; i++) flux[f * P + i] = sky + still[i] + noise * gauss(); }
  return { nx, ny, n, time, quality: new Int32Array(n), flux, still };
}
const HOW = { star: 'running', window: 4, inner: 1, spike: 3, weights: true, clip: 5, psf: 0.6, hat: true, mesh: 3 }, cadence = 1 / 24;

test('an object too faint for any single image is found by adding images along its path', () => {
  const cube = field({ days: 16 }), t0 = (cube.time[0] + cube.time.at(-1)) / 2, truth = { x0: 21.3, y0: 18.6, vx: 1.6, vy: 0.5 };
  plant(cube, { mag: 19.1, t0, ...truth });   // about 1.3 times the noise in one image
  const c = clean(cube, { ...HOW, t0 }), v = velocityGrid({ min: 0.4, max: 3, step: 0.2 }), r = searchTiered(c, v, cadence); let at = 0; for (let i = 0; i < r.best.length; i++) if (r.best[i] > r.best[at]) at = i;
  const p = refine(c, { x: at % 41, y: Math.floor(at / 41), vx: r.vx[at], vy: r.vy[at] }, 0.2);
  assert.ok(Math.hypot(p.x - truth.x0, p.y - truth.y0) < 0.7, `position off by ${Math.hypot(p.x - truth.x0, p.y - truth.y0)} pixels`); assert.ok(Math.hypot(p.vx - truth.vx, p.vy - truth.vy) < 0.1, `speed ${p.vx}, ${p.vy}`); assert.ok(p.snr > 12, `signal ${p.snr}`);
  const e = slices(c, p, 8, p.mapScatter), h = halves(e); assert.ok(e.filter((q) => q.snr > 1).length >= 6, 'it shines nearly all the time'); assert.ok(Math.abs(h[0].share - 0.5) < 0.1);
  assert.equal(grade({ snr: p.snr, halves: h, speed: (Math.hypot(p.vx, p.vy) * ARCSEC_PER_PX) / 24, star: null }).grade, 'strong');
  const f = focus(c, p, 0.6), mid = f[(f.length - 1) / 2][1]; assert.ok(f[0][1] < 0.75 * mid && f.at(-1)[1] < 0.75 * mid, 'it fades at the wrong speed');
  // With its track blotted out, nothing of it is left to mislead a second search.
  const again = searchTiered(without(c, p), v, cadence); assert.ok(Math.max(...again.best) < 8, `left over ${Math.max(...again.best)}`);
});
test('a slow object is not subtracted from itself along with the stars', () => {
  const cube = field({ days: 16 }), t0 = (cube.time[0] + cube.time.at(-1)) / 2; plant(cube, { mag: 18.8, t0, x0: 20, y0: 20, vx: 0.8, vy: 0.1 });
  const plain = measure(clean(cube, { ...HOW, inner: 0, t0 }), 0.8, 0.1, 20, 20).snr, gap = measure(clean(cube, { ...HOW, t0 }), 0.8, 0.1, 20, 20).snr; assert.ok(gap > 1.15 * plain, `with the gap ${gap}, without ${plain}`);
});
test('a field with only stars and noise gives nothing to list', () => {
  const c = clean(field(), HOW), r = searchTiered(c, velocityGrid({ min: 0.4, max: 3, step: 0.2 }), cadence); assert.ok(Math.max(...r.best) < 8, `strongest ${Math.max(...r.best)}`);
});
test('a flash in one half of the time is doubted, and so is a crawl or a faint thing on a star', () => {
  const steady = [{ snr: 10, share: 0.5 }, { snr: 9.6, share: 0.5 }];
  assert.equal(grade({ snr: 14, halves: steady, speed: 2, star: null }).grade, 'strong'); assert.equal(grade({ snr: 9, halves: [{ snr: 6, share: 0.5 }, { snr: 6.4, share: 0.5 }], speed: 2, star: null }).grade, 'possible'); assert.equal(grade({ snr: 7, halves: steady, speed: 2, star: null }).grade, 'none');
  assert.match(grade({ snr: 24, halves: [{ snr: 1, share: 0.5 }, { snr: 33, share: 0.5 }], speed: 2, star: null }).why[0], /one half/); assert.equal(grade({ snr: 20, halves: steady, speed: 0.1, star: null }).grade, 'doubtful');
  assert.equal(grade({ snr: 11, halves: steady, speed: 2, star: 12 }).grade, 'doubtful'); assert.equal(grade({ snr: 20, halves: [{ snr: 14, share: 0.5 }, { snr: 14, share: 0.5 }], speed: 2, star: 12 }).grade, 'strong');
  // Something that drifted out of the patch cannot be called steady.
  assert.match(grade({ snr: 30, halves: [{ snr: 30, share: 0.97 }, { snr: 5, share: 0.03 }], speed: 2, star: null }).why[0], /larger patch/);
});
test('speed gives the distance of known dwarf planets', () => {
  assert.ok(Math.abs(distance(1.57) - 84) < 6, `Sedna ${distance(1.57)}`); assert.ok(Math.abs(distance(2.57) - 52) < 5, `Makemake ${distance(2.57)}`); assert.equal(distance(0), null); assert.equal(distance(500), null);
});
test('the brightest star under a path is noticed', () => {
  const mean = new Float32Array(400); mean[10 * 20 + 14] = 100; const s = starOnPath(mean, 20, 20, { x: 10, y: 10, vx: 1, vy: 0 }, -6, 6); assert.ok(Math.abs(s.mag - 15.44) < 0.01); assert.equal(starOnPath(mean, 20, 20, { x: 10, y: 3, vx: 1, vy: 0 }, -6, 6), null);
});

/** A cutout as TESScut sends it: a stored zip around a FITS file with one table row per exposure. */
function zipped(rows, nx, ny) {
  const card = (k, v) => `${k.padEnd(8)}= ${typeof v === 'string' ? `'${v}'`.padEnd(20) : String(v).padStart(20)}`.padEnd(80), block = (c) => { const s = [...c, 'END'.padEnd(80)].join(''); return Buffer.from(s.padEnd(Math.ceil(s.length / 2880) * 2880), 'latin1'); }, P = nx * ny, w = 8 + 4 + 4 + 4 * P + 4;
  const cols = [['TIME', 'D'], ['TIMECORR', 'E'], ['CADENCENO', 'J'], ['FLUX', `${P}E`], ['QUALITY', 'J']], wcs = [['1CRVL4', 150], ['2CRVL4', 2], ['1CRPX4', (nx + 1) / 2], ['2CRPX4', (ny + 1) / 2], ['1CDLT4', -21 / 3600], ['2CDLT4', 21 / 3600], ['11PC4', 1], ['12PC4', 0], ['21PC4', 0], ['22PC4', 1]];
  const head = Buffer.concat([block([card('SIMPLE', 'T'), card('NAXIS', 0), card('SECTOR', 5)]), block([card('XTENSION', 'BINTABLE'), card('NAXIS1', w), card('NAXIS2', rows.length), card('TFIELDS', 5), ...cols.flatMap(([n, f], i) => [card(`TTYPE${i + 1}`, n), card(`TFORM${i + 1}`, f)]), card('TDIM4', `(${nx},${ny})`), ...wcs.map(([k, v]) => card(k, v))])]);
  const data = Buffer.alloc(Math.ceil((rows.length * w) / 2880) * 2880); rows.forEach((r, i) => { let o = i * w; data.writeDoubleBE(r.t, o); data.writeFloatBE(0.001, o + 8); data.writeInt32BE(i, o + 12); r.f.forEach((v, k) => data.writeFloatBE(v, o + 16 + 4 * k)); data.writeInt32BE(r.q || 0, o + 16 + 4 * P); });
  const name = Buffer.from('cut.fits'), z = Buffer.alloc(30); z.writeUInt32LE(0x04034b50, 0); z.writeUInt16LE(name.length, 26); return Buffer.concat([z, name, head, data, block([card('XTENSION', 'IMAGE')])]);
}
test('a cutout is read in pieces of any size, averaged as it arrives, and spoiled images are left out', () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({ t: 1000 + i / 48, q: i === 3 ? 32 : 0, f: Array.from({ length: 12 }, (_, k) => i * 100 + k) })), z = zipped(rows, 4, 3), whole = new CubeReader({ bin: 1 }); whole.feed(z); const a = whole.result();
  assert.equal(a.n, 12); assert.equal(a.nx, 4); assert.equal(a.ny, 3); assert.equal(a.flux[5 * 12 + 7], 507);
  const bits = new CubeReader({ bin: 2, badBits: 32 }); for (let i = 0; i < z.length; i += 137) bits.feed(z.subarray(i, i + 137)); const b = bits.result();
  assert.equal(b.n, 6); assert.equal(b.flux[0], 50); assert.equal(b.flux[12], 200, 'the spoiled image is not averaged in');
  const pr = projector(a.wcs), [ra, dec] = pr.toSky(1.5, 1); assert.ok(Math.abs(ra - 150) < 1e-9 && Math.abs(dec - 2) < 1e-9); const [x, y] = pr.toPix(...pr.toSky(3, 0)); assert.ok(Math.abs(x - 3) < 1e-6 && Math.abs(y) < 1e-6);
  assert.throws(() => new CubeReader().feed(Buffer.from('{"msg":"Missing sector information for input target."}')), /did not send a cutout/);
});
test('download sizes are told before the download, and impossible requests are refused', async () => {
  // Real files: sector 23 at 99 x 99 pixels is 242.8 MB, sector 71 at 99 x 99 is 2,144 MB.
  assert.ok(Math.abs(bytesFor(23, 99, 99) / 242.8e6 - 1) < 0.02); assert.ok(Math.abs(bytesFor(71, 99, 99) / 2143.7e6 - 1) < 0.02); assert.equal(era(27).minutes, 10);
  await assert.rejects(routes.skycut(new URLSearchParams({ ra: 10, dec: 10, sector: 71, nx: 99, ny: 99 })), /too large/); await assert.rejects(routes.skycut(new URLSearchParams({ ra: 10, dec: 10, sector: 5, nx: 100, ny: 99 })), /nx must be between/); await assert.rejects(routes.skysectors(new URLSearchParams({ ra: 'x', dec: 1 })), /ra must be/);
});
test('suggested patches lie where distant worlds pass, off the Milky Way', () => {
  const D = Math.PI / 180, e = 23.4393 * D;
  for (let i = 0; i < 200; i++) {
    const { ra, dec } = anywhere(rnd), a = ra * D, d = dec * D, lat = Math.asin(Math.sin(d) * Math.cos(e) - Math.cos(d) * Math.sin(e) * Math.sin(a)) / D, gal = Math.asin(Math.sin(d) * Math.sin(27.13 * D) + Math.cos(d) * Math.cos(27.13 * D) * Math.cos(a - 192.86 * D)) / D;
    assert.ok(Math.abs(lat) > 6.9 && Math.abs(lat) < 25.1, `ecliptic latitude ${lat}`); assert.ok(Math.abs(gal) > 29.9, `galactic latitude ${gal}`);
  }
  assert.equal(sexa(56.9959, 7.6249), '03h 47m 59.0s, +07° 37′ 30″'); assert.equal(sexa(359.99999, -0.5), '00h 00m 00.0s, −00° 30′ 00″');
});
test('the search workers answer their messages', async () => {
  // A worker file cannot be imported by the other tests, so load it with stand-ins for the browser's functions.
  const said = [], heard = []; Object.assign(globalThis, { addEventListener: (t, f) => heard.push(f), postMessage: (m) => said.push(m) });
  await import('../public/js/stack/worker.js'); await import('../public/js/transit/worker.js'); const [stack, transit] = heard;
  const c = clean(field({ days: 6 }), HOW); stack({ data: { hold: { A: c.A, B: c.B, t: c.t, n: c.n, nx: c.nx, ny: c.ny } } }); stack({ data: { share: [[1, 0], [0, 1]] } }); assert.equal(said[0].shared.best.length, 41 * 41);
  stack({ data: { load: { url: 'data:,not a cutout but long enough to be read as one', bin: 1 } } }); await new Promise((ok) => { setTimeout(ok, 200); }); assert.match(said.find((m) => m.error).error, /did not send a cutout/);
  const time = Float64Array.from({ length: 400 }, (_, i) => i / 50); await transit({ data: { share: { time, flux: time.map(() => 1), weight: time.map(() => 1), periods: Float64Array.of(1, 2), options: {} } } }); assert.equal(said.at(-1).share.power.length, 2);
  await transit({ data: { files: [new ArrayBuffer(10)], star: {}, options: {} } }); assert.ok(said.at(-1).error);
});
