// Runs the planet search away from the page, so the page stays responsive. The same file also serves as the helper
// that takes a share of the trial periods, one helper per spare processor core.
//   in:  { files: [ArrayBuffer], star, options }            out: { progress } ..., then { result } or { error }
//   in:  { share: { time, flux, weight, periods, options } } out: { share: { power, depth, duration, mid } }
import { bls } from './bls.js';
import { hunt } from './hunt.js';

const buffers = (r) => [r.power.buffer, r.depth.buffer, r.duration.buffer, r.mid.buffer];
let helpers = null;
function team() {
  if (helpers) return helpers;
  const want = Math.min(7, (globalThis.navigator?.hardwareConcurrency || 2) - 1);
  // Older browsers cannot start a worker from a worker; the search then runs on this one alone.
  try { helpers = typeof Worker === 'function' && want > 1 ? Array.from({ length: want }, () => new Worker(import.meta.url, { type: 'module' })) : []; } catch { helpers = []; }
  return helpers;
}
/** Drop-in for bls(): trial periods are dealt out like cards, so every helper gets the same mix of cheap and costly ones. */
async function shared(time, flux, weight, periods, options) {
  const ws = team(), k = ws.length, m = periods.length;
  if (!k) return bls(time, flux, weight, periods, options);
  try {
    const got = await Promise.all(ws.map((w, i) => new Promise((ok, fail) => {
      w.onmessage = (e) => ok(e.data.share); w.onerror = () => fail(new Error('helper failed'));
      w.postMessage({ share: { time, flux, weight, options, periods: Float64Array.from({ length: Math.ceil((m - i) / k) }, (_, j) => periods[i + j * k]) } });
    })));
    const out = { periods, power: new Float32Array(m), depth: new Float32Array(m), duration: new Float32Array(m), mid: new Float64Array(m) };
    got.forEach((g, i) => { for (const q of ['power', 'depth', 'duration', 'mid']) for (let j = 0; j < g[q].length; j++) out[q][i + j * k] = g[q][j]; });
    return out;
  } catch { ws.forEach((w) => w.terminate()); helpers = []; return bls(time, flux, weight, periods, options); }
}

addEventListener('message', async ({ data }) => {
  if (data.share) { const { time, flux, weight, periods, options } = data.share, r = bls(time, flux, weight, periods, options); return postMessage({ share: { power: r.power, depth: r.depth, duration: r.duration, mid: r.mid } }, buffers(r)); }
  try {
    const r = await hunt(data.files, { ...data.options, star: data.star, engine: shared, progress: (s) => postMessage({ progress: { period: s.period, sde: s.sde } }) });
    postMessage({ result: r });
  } catch (e) { postMessage({ error: e.message }); }
});
