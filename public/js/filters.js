// Filters a person can stack on the Timeline's pictures. Pure functions over N by N Float32Array grids whose values are
// "sigmas above the background" (see normalise in changes.js); NaN marks a hole. Nothing here touches the page.
import { blur } from './changes.js';

const quantile = (sorted, f) => sorted[Math.min(sorted.length - 1, Math.floor(f * sorted.length))];
/** The background level of a grid and the noise about it, judged from the faint side so that stars and galaxies do not count. */
export function level(z, every = 3) {
  const s = []; for (let i = 0; i < z.length; i += every) if (z[i] === z[i]) s.push(z[i]); if (!s.length) return { mid: 0, noise: 1, top: 12 };
  const q = Float64Array.from(s).sort(), mid = quantile(q, 0.5), noise = (mid - quantile(q, 0.16)) || (quantile(q, 0.84) - mid) || 1;
  return { mid, noise, top: Math.max(12, (quantile(q, 0.998) - mid) / noise) };
}

/** Gaussian blur; radius is the Gaussian's sigma in pixels. Hides noise, and fine detail with it. */
export const smooth = (z, N, radius = 1.2) => blur(z, N, Math.max(0.3, radius));

/** Unsharp mask: add back a multiple of what a blur removes, so that edges and small things gain contrast. */
export function sharpen(z, N, amount = 1.5, radius = 1.5) {
  const soft = blur(z, N, radius), out = new Float32Array(z.length); for (let i = 0; i < out.length; i++) out[i] = z[i] + amount * (z[i] - soft[i]); return out;
}

/**
 * The large-scale glow: the median of each cell of a coarse mesh, joined up smoothly. A median ignores anything that
 * fills less than half a cell, so stars are left out of it and a galaxy's broad light is kept in.
 */
export function background(z, N, cell = 24) {
  const c = Math.max(4, Math.round(cell)), M = Math.max(1, Math.ceil(N / c)), mesh = new Float64Array(M * M).fill(NaN), buf = [];
  for (let j = 0; j < M; j++) for (let i = 0; i < M; i++) {
    buf.length = 0; for (let y = j * c; y < Math.min(N, (j + 1) * c); y++) for (let x = i * c; x < Math.min(N, (i + 1) * c); x++) { const v = z[y * N + x]; if (v === v) buf.push(v); }
    if (buf.length >= 4) { const q = Float64Array.from(buf).sort(); mesh[j * M + i] = (q[(q.length - 1) >> 1] + q[q.length >> 1]) / 2; }
  }
  // A cell that is all hole borrows from its neighbours, so that the glow does not stop dead at the edge of a gap.
  for (let k = 0; k < mesh.length; k++) if (mesh[k] !== mesh[k]) { let s = 0, n = 0; for (const d of [-M, M, -1, 1]) { const q = k + d; if (q >= 0 && q < mesh.length && (Math.abs(d) > 1 || Math.floor(q / M) === Math.floor(k / M)) && mesh[q] === mesh[q]) { s += mesh[q]; n++; } } if (n) mesh[k] = s / n; }
  const out = new Float32Array(N * N), at = (i, j) => mesh[Math.max(0, Math.min(M - 1, j)) * M + Math.max(0, Math.min(M - 1, i))];
  for (let y = 0; y < N; y++) { const gy = (y + 0.5) / c - 0.5, j = Math.floor(gy), fy = gy - j; for (let x = 0; x < N; x++) { const gx = (x + 0.5) / c - 0.5, i = Math.floor(gx), fx = gx - i; out[y * N + x] = (at(i, j) * (1 - fx) + at(i + 1, j) * fx) * (1 - fy) + (at(i, j + 1) * (1 - fx) + at(i + 1, j + 1) * fx) * fy; } }
  return out;
}
/** Subtract the large-scale glow, so that a point of light inside a bright galaxy stands out as it would on empty sky. */
export function removeGlow(z, N, cell = 24) {
  const b = background(z, N, cell), out = new Float32Array(z.length); for (let i = 0; i < out.length; i++) out[i] = z[i] - b[i]; return out;
}

/**
 * Blank everything fainter than `sigmas` times the noise. Blanked pixels are set to the background level, which draws as black.
 * With bothWays (for difference images) a pixel survives when it is that far from the background in either direction.
 */
export function hideFaint(z, N, sigmas = 3, bothWays = false) {
  const { mid, noise } = level(z), cut = sigmas * noise, out = new Float32Array(z.length);
  for (let i = 0; i < out.length; i++) { const v = z[i], d = v - mid; out[i] = v !== v ? NaN : (bothWays ? Math.abs(d) : d) >= cut ? v : mid; }
  return out;
}

// ---------- Colours ----------

/** A 256-step colour table (r, g, b, r, g, b, …) through evenly spaced stops. */
export const lut = (stops) => { const out = new Uint8Array(768); for (let i = 0; i < 256; i++) { const t = (i / 255) * (stops.length - 1), k = Math.min(stops.length - 2, Math.floor(t)), f = t - k; for (let c = 0; c < 3; c++) out[i * 3 + c] = Math.round(stops[k][c] + (stops[k + 1][c] - stops[k][c]) * f); } return out; };
// Heat, viridis and cividis are "perceptually ordered": each step along them looks a little lighter than the last, so
// they read correctly in greyscale and for colour-blind eyes. Samples of the matplotlib maps of the same names.
export const MAPS = {
  grey: ['Grey', lut([[0, 0, 0], [255, 255, 255]])],
  heat: ['Heat (black to yellow)', lut([[0, 0, 4], [40, 11, 84], [101, 21, 110], [159, 42, 99], [212, 72, 66], [245, 125, 21], [250, 193, 39], [252, 255, 164]])],
  viridis: ['Viridis (purple to yellow)', lut([[68, 1, 84], [71, 45, 123], [59, 82, 139], [44, 114, 142], [33, 145, 140], [40, 174, 128], [94, 201, 98], [173, 220, 48], [253, 231, 37]])],
  cividis: ['Cividis (blue to yellow)', lut([[0, 34, 78], [18, 53, 112], [59, 73, 108], [87, 93, 109], [112, 113, 115], [138, 134, 120], [165, 156, 116], [195, 179, 105], [225, 204, 85], [254, 232, 56]])],
};
/** Two-sided table for difference images: blue where the earlier image is brighter, orange where the later one is. */
export const DIVERGE = lut([[150, 200, 255], [51, 140, 237], [22, 52, 92], [24, 22, 20], [104, 48, 20], [231, 102, 36], [255, 206, 170]]);

/**
 * Turn a grid into picture pixels. scale maps a value to 0..1; colours is a table from lut(); invert swaps light and dark.
 * out is RGBA bytes, four per grid pixel (an ImageData's data). Holes are drawn mid-grey so they are not mistaken for dark sky.
 */
export function render(z, scale, colours, invert, out = new Uint8ClampedArray(z.length * 4)) {
  for (let i = 0; i < z.length; i++) {
    const v = z[i], o = i * 4; out[o + 3] = 255; if (v !== v) { out[o] = out[o + 1] = out[o + 2] = 34; continue; }
    let t = Math.max(0, Math.min(255, Math.round(scale(v) * 255))); if (invert) t = 255 - t;
    out[o] = colours[t * 3]; out[o + 1] = colours[t * 3 + 1]; out[o + 2] = colours[t * 3 + 2];
  }
  return out;
}

// ---------- The stack a person builds ----------

/**
 * Each kind of filter: [name, what it does, setting label, min, max, step, default, where it works].
 * 'pixel' filters change the brightness values and run in the order shown; 'look' filters change only how values are drawn.
 */
export const KINDS = {
  smooth: ['Smooth', 'Blurs away noise so that faint, broad things show', 'Radius', 0.5, 4, 0.1, 1.2, 'pixel'],
  sharpen: ['Sharpen', 'Boosts edges and small things (unsharp mask)', 'Strength', 0.5, 4, 0.1, 1.5, 'pixel'],
  glow: ['Remove glow', 'Subtracts broad light, such as a galaxy’s, so that stars inside it stand out', 'Keep detail smaller than', 8, 64, 2, 24, 'pixel'],
  faint: ['Hide faint', 'Blanks everything fainter than a multiple of the noise', 'Cut-off', 1, 10, 0.5, 3, 'pixel'],
  invert: ['Invert', 'Dark stars on a light sky, as on a photographic negative', '', 0, 0, 0, 0, 'look'],
  colour: ['Colours', 'Draws brightness as colour', 'Colours', 0, 0, 0, 'heat', 'look'],
};
export const MAX_FILTERS = 8;
const isLook = (f) => KINDS[f.kind][7] === 'look';
/** A fresh filter of one kind, at its default setting. */
export const make = (kind) => (Object.hasOwn(KINDS, kind) ? { kind, v: KINDS[kind][6] } : null);
/**
 * Check a stack read from storage or just edited: unknown kinds go, settings are pulled into range, Invert and Colours
 * appear once each and sit last, because they act on the finished picture.
 */
export function tidy(list) {
  const out = [];
  for (const f of Array.isArray(list) ? list : []) {
    if (!f || !Object.hasOwn(KINDS, f.kind)) continue; const [, , , lo, hi, , def] = KINDS[f.kind];
    if (f.kind === 'colour') out.push({ kind: 'colour', v: Object.hasOwn(MAPS, f.v) ? f.v : def }); else if (f.kind === 'invert') out.push({ kind: 'invert', v: 0 });
    else { const v = Number(f.v); out.push({ kind: f.kind, v: Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : def }); }
  }
  const pixel = out.filter((f) => !isLook(f)).slice(0, MAX_FILTERS), looks = ['invert', 'colour'].map((k) => out.filter((f) => f.kind === k).at(-1)).filter(Boolean);
  return [...pixel, ...looks].slice(0, MAX_FILTERS);
}
/** Add one filter to a stack, keeping the rule that Invert and Colours come last and appear once. */
export const add = (list, kind) => { const f = make(kind); return f ? tidy([...list.filter((x) => !(isLook(f) && x.kind === kind)), f]) : tidy(list); };
/** Which kinds may still be added. */
export const addable = (list) => Object.keys(KINDS).filter((k) => list.length < MAX_FILTERS && !(KINDS[k][7] === 'look' && list.some((f) => f.kind === k)));

/**
 * Run the pixel filters in order. For a difference image (diff: true) only Smooth and Hide faint apply: its glow is
 * already gone and sharpening it would only sharpen noise. Returns the same grid when nothing applies.
 */
export function apply(z, N, list, { diff = false } = {}) {
  let out = z;
  for (const f of list) {
    if (f.kind === 'smooth') out = smooth(out, N, f.v);
    else if (f.kind === 'faint') out = hideFaint(out, N, f.v, diff);
    else if (diff) continue;
    else if (f.kind === 'sharpen') out = sharpen(out, N, f.v);
    else if (f.kind === 'glow') out = removeGlow(out, N, f.v);
  }
  return out;
}
/** True when apply() would change a grid of this sort. */
export const changes = (list, diff = false) => list.some((f) => (diff ? f.kind === 'smooth' || f.kind === 'faint' : !isLook(f)));
/** How the finished picture is drawn: { colours, invert }. fallback names the map to use when the stack has no Colours filter. */
export const look = (list, fallback = 'grey') => ({ colours: MAPS[list.find((f) => f.kind === 'colour')?.v || fallback]?.[1] || MAPS.grey[1], invert: list.some((f) => f.kind === 'invert') });
/** A short key for caching: two stacks with the same key give the same pixels. */
export const key = (list, diff = false) => list.filter((f) => (diff ? f.kind === 'smooth' || f.kind === 'faint' : !isLook(f))).map((f) => `${f.kind}${f.v}`).join(',');
