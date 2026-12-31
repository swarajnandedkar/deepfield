// The moving-object search, away from the page. One worker holds the exposures; helpers each try a share of the speeds.
//   { load: { url, bin } }                  -> { bytes } ..., { stage }, { loaded: { nx, ny, n, wcs, mean, ... } }
//   { search: { within, min, max, step } }  -> { tried, of } ..., { found: { map, list } }
//   { test: { mags, within, ... } }         -> { tested: [{ mag, found, of, snr }] }
//   { share: { c, list, cover } }           -> { shared: { best, which } }     (helpers only)
import { CubeReader, projector } from './cube.js';
import { clean, velocityGrid, search, binCube, refine, slices, halves, without, focus, glare, clearOf, plainlySeen, grade, distance, drift, plant, ARCSEC_PER_PX, RULES } from './stack.js';

// Exposures the mission marks as spoiled: attitude tweaks, safe mode, pointing trouble, thruster firings, manual exclusion. Scattered light is left to the weights.
const SPOILED = 1 | 2 | 4 | 8 | 32 | 128;
// Each pixel's starlight is judged from the two days before and after, but not from the day on either side of the moment itself: a slow body
// lingers in a pixel that long, and would be taken for part of the star. On Sedna's images this gap lifts her from 1.9 to 3.4 times the strongest false peak.
const HOW = { star: 'running', window: 4, inner: 1, spike: 3, weights: true, psf: 0.6, hat: true, mesh: 3 };
let cube = null, ready = null, bright = null, helpers = null, cadence = 0;

function team() {
  if (helpers) return helpers;
  const want = Math.min(6, (globalThis.navigator?.hardwareConcurrency || 2) - 1);
  try { helpers = typeof Worker === 'function' && want > 1 ? Array.from({ length: want }, () => new Worker(import.meta.url, { type: 'module' })) : []; } catch { helpers = []; }
  return helpers;
}
async function load({ url, bin }) {
  let r; try { r = await fetch(url); } catch { throw new Error('the images could not be fetched from the archive’s storage'); }
  if (!r.ok) throw new Error(`the archive’s storage answered with ${r.status}`);
  const total = Number(r.headers.get('content-length')) || 0, reader = new CubeReader({ bin, badBits: SPOILED }), from = r.body.getReader(); let bytes = 0, said = 0;
  for (;;) { const { done, value } = await from.read(); if (done) break; bytes += value.length; if (!reader.done) reader.feed(value); if (bytes - said > 2e6) { said = bytes; postMessage({ bytes, total }); } }
  if (!reader.table || reader.rows < reader.total) throw new Error('the download broke off before the end');
  postMessage({ bytes, total: bytes }); postMessage({ stage: 'clean' });
  cube = reader.result(); cadence = Number(cube.header.TIMEDEL) * bin; helpers?.forEach((w) => w.terminate()); helpers = null; bright = null;
  ready = clean(cube, { ...HOW, clip: 5 });
  // The average image, for showing the stars. Its darkest tenth stands for the sky.
  const P = cube.nx * cube.ny, mean = new Float32Array(P); let used = 0;
  for (const f of ready.frames) { const o = f * P; for (let i = 0; i < P; i++) { const v = cube.flux[o + i]; if (v === v) mean[i] += v; } used++; }
  for (let i = 0; i < P; i++) mean[i] /= used; const lit = mean.filter((_, i) => !ready.blank[i]).sort(), sky = lit[Math.floor(lit.length / 10)]; for (let i = 0; i < P; i++) mean[i] = ready.blank[i] ? 0 : mean[i] - sky; ready.mean = mean; ready.glared = glare(mean, cube.nx, cube.ny, RULES.star);
  const pr = projector(cube.wcs), h = cube.header, ecl = drift(pr.toPix, Number(h.RA_OBJ), Number(h.DEC_OBJ), ready.t0 + 2457000), [c1, c2, c3, c4] = cube.wcs.cd, scale = Math.sqrt(Math.abs(c1 * c4 - c2 * c3)) * 3600; Object.assign(ready, { ecl, pr, scale });
  let corr = 0; for (let f = 0; f < cube.n; f++) corr += cube.timecorr[f] / cube.n;
  // Barycentric TESS time to Universal Time at the spacecraft; dynamical time has run 69.184 s ahead of it since 2017.
  const utc = (t) => new Date((t + ready.t0 - corr + 2457000 - 69.184 / 86400 - 2440587.5) * 864e5).toISOString().slice(0, 19); ready.utc = utc;
  postMessage({ loaded: { nx: cube.nx, ny: cube.ny, n: ready.n, dropped: ready.dropped, wcs: cube.wcs, mean, sector: Number(h.SECTOR), camera: Number(h.CAMERA), ccd: Number(h.CCD), from: utc(ready.t[0]), mid: utc(0), to: utc(ready.t[ready.n - 1]), days: ready.t[ready.n - 1] - ready.t[0], ecl, hours: cadence * 24 } });
}

async function sweep(c, velocities, say) {
  // If a helper cannot start or dies, do the work here instead: slower, but it finishes.
  try { return await shared(c, velocities, say); } catch (e) { if (!helpers?.length) throw e; helpers.forEach((w) => w.terminate()); helpers = []; return shared(c, velocities, say); }
}
/** Every speed on the grid, shared out. Slow speeds use exposures added together first, which costs proportionally less. */
async function shared(c, velocities, say) {
  const P = c.nx * c.ny, best = new Float32Array(P).fill(-Infinity), vx = new Float32Array(P), vy = new Float32Array(P), groups = new Map(); let tried = 0;
  // Nearby group sizes are merged: an object may smear by up to half a pixel inside one group.
  for (const v of velocities) { let b = Math.max(1, Math.min(24, Math.floor(0.5 / (Math.hypot(v[0], v[1]) * cadence + 1e-9)))); b = [24, 18, 14, 11, 9, 7, 6, 5, 4, 3, 2, 1].find((q) => q <= b); (groups.get(b) || groups.set(b, []).get(b)).push(v); }
  const ws = team(), take = (r, list) => { for (let i = 0; i < P; i++) if (r.best[i] > best[i]) { best[i] = r.best[i]; vx[i] = list[r.which[i]][0]; vy[i] = list[r.which[i]][1]; } };
  for (const [b, list] of [...groups].sort((p, q) => q[0] - p[0])) {
    const cb = binCube(c, b, cadence), slim = { A: cb.A, B: cb.B, t: cb.t, n: cb.n, nx: cb.nx, ny: cb.ny };
    if (!ws.length) { for (let i = 0; i < list.length; i += 100) { const some = list.slice(i, i + 100); take(search(slim, some), some); tried += some.length; say(tried, velocities.length); } continue; }
    ws.forEach((w) => w.postMessage({ hold: slim })); let next = 0;
    await Promise.all(ws.map((w) => new Promise((ok, fail) => {
      const more = () => { if (next >= list.length) return ok(); const some = list.slice(next, next += 60); w.onmessage = ({ data }) => { take(data.shared, some); tried += some.length; say(tried, velocities.length); more(); }; w.postMessage({ share: some }); };
      w.onerror = () => fail(new Error('a search helper stopped')); more();
    })));
  }
  return { best, vx, vy };
}
const speeds = ({ within, min, max, step = 0.1 }) => velocityGrid({ min, max, step: (step * 25.5) / Math.max(5, ready.t[ready.n - 1] - ready.t[0]), towards: within < 180 ? ready.ecl.angle : null, within });

function describe(c, p, step) {
  const f = refine(c, p, step), a = c.t[0], b = c.t[c.n - 1], eighths = slices(c, f, 8, f.mapScatter), half = halves(eighths), clear = clearOf(c, f, ready.glared, f.mapScatter);
  const sky = (t) => ready.pr.toSky(f.x + f.vx * t, f.y + f.vy * t), [ra, dec] = sky(0), [ra1, dec1] = sky(-0.5), [ra2, dec2] = sky(0.5), k = Math.cos((dec * Math.PI) / 180), dra = ((((ra2 - ra1 + 540) % 360) - 180) * k), ddec = dec2 - dec1;
  const sky2 = [(dra * 3600) / 24, (ddec * 3600) / 24], rate = Math.hypot(...sky2), s = { snr: f.snr, halves: half, speed: rate, clear }, g = grade(s);
  return { ...s, ...g, x: f.x, y: f.y, vx: f.vx, vy: f.vy, ra, dec, rate: sky2, towards: ((Math.atan2(dra, ddec) * 180) / Math.PI + 360) % 360, distance: distance(rate), slices: eighths, focus: focus(c, f, ready.scale),
    stamp: Float32Array.from(f.map), track: [-1, -0.5, 0, 0.5, 1].map((q) => { const t = q < 0 ? -q * a : q * b, [A, D] = sky(t); return { at: ready.utc(t), ra: A, dec: D, x: f.x + f.vx * t, y: f.y + f.vy * t }; }) };
}
async function look(o) {
  // Anything bright enough to show in a single exposure is cut away by the 5-sigma rule, so a second pass leaves it in.
  // It does without the gap, which would let so much light into the baseline of the days around it.
  if (o.bright && !bright) { postMessage({ stage: 'clean' }); bright = clean(cube, { ...HOW, window: 3, inner: 0, clip: 0 }); }
  const c = o.bright ? bright : ready, list = speeds(o), step = (0.1 * 25.5) / Math.max(5, c.t[c.n - 1] - c.t[0]), out = [];
  const add = (from, r) => { for (const p of local(r, c.nx, c.ny).slice(0, 14)) { const d = describe(from, p, step); if (d.grade !== 'none' && !out.some((q) => Math.hypot(q.x - d.x, q.y - d.y) < 3)) out.push(d); } };
  let r = await sweep(c, list, (tried, of) => postMessage({ tried, of })); postMessage({ stage: 'judge' });
  const first = local(r, c.nx, c.ny)[0], star = first && first.snr > 25 ? describe(c, first, step) : null;
  // Paths that cross a bright object's track pick up its light and look like objects themselves. Blot it out and search again.
  if (star) { out.push(star); const rest = without(c, star); r = await sweep(rest, list, (tried, of) => postMessage({ tried, of, again: true })); add(rest, r); } else add(c, r);
  // Something bright enough to be seen in single images had its brightest moments cut away as if they were cosmic rays, which can split it in two. Keep them and look again.
  if (!o.bright && out.some((q) => q.grade !== 'doubtful' && plainlySeen(ready, q) > 0.15)) return look({ ...o, bright: true, found: true });
  const order = { strong: 0, possible: 1, doubtful: 2 }; out.sort((a, b) => order[a.grade] - order[b.grade] || b.snr - a.snr);
  const sorted = Float32Array.from(r.best).filter((v) => v > -1e9).sort();
  postMessage({ found: { list: out.slice(0, 8), paths: list.length, usual: sorted[Math.floor(sorted.length * 0.99)], bright: !!o.bright, switched: !!o.found } });
}
function local(r, nx, ny) {
  const { best, vx, vy } = r, list = [];
  for (let y = 1; y < ny - 1; y++) for (let x = 1; x < nx - 1; x++) { const i = y * nx + x, v = best[i]; if (v >= RULES.look - 1 && v >= best[i - 1] && v >= best[i + 1] && v >= best[i - nx] && v >= best[i + nx]) list.push({ x, y, snr: v, vx: vx[i], vy: vy[i] }); }
  list.sort((a, b) => b.snr - a.snr); const out = []; for (const p of list) if (!out.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < 5)) out.push(p); return out;
}

/**
 * Plant made-up objects of known brightness in the real exposures, search as the real search does, and see which ones it would have listed and how.
 * o: { mags, slow, fast (arcsec per hour), search: the options of the search that was run }.
 */
async function trial(o) {
  const P = cube.nx * cube.ny, span = ready.t[ready.n - 1] - ready.t[0], mid = ready.t0, out = [], how = { ...HOW, ...(o.search.bright ? { window: 3, inner: 0, clip: 0 } : { clip: 5 }) }; let seed = 7; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
  const fakes = []; for (let tries = 0; fakes.length < 6 && tries < 6000; tries++) {
    const s = ((o.slow + rnd() * (o.fast - o.slow)) * 24) / ready.scale, a = ((ready.ecl.angle + (rnd() * 2 - 1) * 10) * Math.PI) / 180, vx = s * Math.cos(a), vy = s * Math.sin(a), hx = Math.min((Math.abs(vx) * span) / 2 + 4, cube.nx / 2 - 3), hy = Math.min((Math.abs(vy) * span) / 2 + 4, cube.ny / 2 - 3), x0 = hx + rnd() * (cube.nx - 2 * hx), y0 = hy + rnd() * (cube.ny - 2 * hy);
    if (!fakes.some((f) => Math.abs(f.y0 - y0) < 7 && Math.abs(f.x0 - x0) < 12)) fakes.push({ x0, y0, vx, vy });
  }
  // Every direction would take minutes; the hidden objects all drift the likely way, so the likely paths are the same test.
  const list = speeds({ within: 20, min: Math.max(0.4, o.slow - 0.5), max: o.fast + 0.5 }), step = (0.1 * 25.5) / Math.max(5, span);
  for (const mag of o.mags) {
    const flux = Float32Array.from(cube.flux), c0 = { ...cube, flux }; for (const f of fakes) plant(c0, { mag, t0: mid, ...f });
    const c = clean(c0, { ...how, t0: mid }), r = await sweep(c, list, (tried, of) => postMessage({ tried: tried + out.length * of, of: of * o.mags.length })), listed = local(r, c.nx, c.ny);
    const seen = fakes.map((f) => { const p = listed.find((q) => Math.hypot(q.x - f.x0, q.y - f.y0) < 2.5 && Math.hypot(q.vx - f.vx, q.vy - f.vy) < 0.3); return p ? describe(c, p, step) : null; }), as = (g) => seen.filter((d) => d?.grade === g).length;
    out.push({ mag, of: fakes.length, strong: as('strong'), possible: as('possible'), doubtful: as('doubtful'), snr: seen.map((d) => d?.snr || 0).sort((a, b) => a - b)[seen.length >> 1] });
  }
  postMessage({ tested: out });
}

let held = null, queue = Promise.resolve();
addEventListener('message', ({ data }) => {
  if (data.hold) { held = data.hold; return; }
  if (data.share) { const r = search(held, data.share); return postMessage({ shared: { best: r.best, which: r.which } }, [r.best.buffer, r.which.buffer]); }
  const job = data.load ? () => load(data.load) : data.search ? () => look(data.search) : data.test ? () => trial(data.test) : null;
  if (job) queue = queue.then(job).catch((e) => postMessage({ error: e.message }));
});
