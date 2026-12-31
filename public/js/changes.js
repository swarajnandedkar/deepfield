// Finds what differs between two aligned images of the same sky: things that appeared, vanished, moved, or changed brightness.
// Also measures how bright one spot is through a stack of frames (the last section). Pure functions; nothing here touches the page.
const median = (a) => { if (!a.length) return NaN; const s = Float64Array.from(a).sort(), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/** Rescale to "sigmas above the background", so plates, CCDs and radio maps can share one scale. */
export function normalise(a) {
  let s = []; for (let i = 0; i < a.length; i += 3) if (a[i] === a[i]) s.push(a[i]); if (s.length < 200) return null;
  s = Float64Array.from(s).sort();   // a typed array sorts by value, several times faster than an array with a comparator
  const q = (f) => s[Math.min(s.length - 1, Math.floor(f * s.length))], mid = q(0.5), noise = (mid - q(0.16)) || (q(0.84) - mid) || Math.abs(mid) * 1e-3 || 1, out = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = (a[i] - mid) / noise;
  return { z: out, top: Math.max(12, (q(0.998) - mid) / noise), filled: s.length / Math.ceil(a.length / 3), mid, noise };
}
export function blur(a, N, r = 1.2) {
  const R = Math.ceil(r * 2.5), k = Array.from({ length: 2 * R + 1 }, (_, i) => Math.exp(-((i - R) ** 2) / (2 * r * r))), pass = (src, dx, dy) => { const out = new Float32Array(N * N); for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { let s = 0, w = 0; for (let i = -R; i <= R; i++) { const u = x + i * dx, v = y + i * dy; if (u < 0 || v < 0 || u >= N || v >= N) continue; const q = src[v * N + u]; if (q === q) { s += q * k[i + R]; w += k[i + R]; } } out[y * N + x] = w > 0 && src[y * N + x] === src[y * N + x] ? s / w : NaN; } return out; };
  return pass(pass(a, 1, 0), 0, 1);
}
/** Point-like sources: local peaks, with a centroid, a background-subtracted flux and a signal-to-noise ratio. */
export function sources(z, N, { limit = 6, max = 500, radius = 3.5 } = {}) {
  const b = blur(z, N), sample = []; for (let i = 0; i < b.length; i += 7) if (b[i] === b[i]) sample.push(b[i]); const m = median(sample), sd = 1.4826 * median(sample.map((v) => Math.abs(v - m))) || 1, found = [], E = 8, I = Math.ceil(radius) + 4;
  for (let y = E; y < N - E; y++) for (let x = E; x < N - E; x++) {
    const i = y * N + x, v = b[i]; if (!(v > m + limit * sd)) continue;
    let peak = true; for (let j = -3; j <= 3 && peak; j++) for (let k = -3; k <= 3; k++) { const w = b[i + j * N + k]; if (w !== w || w > v || (w === v && (j < 0 || (j === 0 && k < 0)))) { peak = false; break; } } if (!peak) continue;
    const ring = []; for (let j = -I; j <= I; j++) for (let k = -I; k <= I; k++) { const r = Math.hypot(j, k); if (r > radius + 2 && r <= I && y + j >= 0 && y + j < N && x + k >= 0 && x + k < N) { const w = z[i + j * N + k]; if (w === w) ring.push(w); } }
    const bg = median(ring); let f = 0, n = 0, sx = 0, sy = 0, sw = 0; for (let j = -4; j <= 4; j++) for (let k = -4; k <= 4; k++) if (Math.hypot(j, k) <= radius) { const w = z[i + j * N + k] - bg; if (w !== w) continue; f += w; n++; if (w > 0 && Math.hypot(j, k) <= 2.5) { sx += w * k; sy += w * j; sw += w; } }
    if (f > 0 && sw > 0) found.push({ x: x + sx / sw, y: y + sy / sw, flux: f, snr: f / Math.sqrt(n) / Math.max(1, sd * 2), peak: v - m });
  }
  found.sort((p, q) => q.flux - p.flux);
  // Around very bright stars, plates and CCDs show spikes and halos; ignore faint "sources" there.
  const keep = []; for (const s of found) { if (keep.length >= max) break; if (!keep.some((k) => k.flux > s.flux * 40 && Math.hypot(k.x - s.x, k.y - s.y) < 10 + 4 * Math.log10(k.flux / s.flux))) keep.push(s); }
  return keep;
}
const nearest = (s, list, r) => { let best = null, d = r; for (const t of list) { const q = Math.hypot(t.x - s.x, t.y - s.y); if (q < d) { d = q; best = t; } } return best; };

/** The small leftover offset between two images, from the sources they share. Null when too few agree. */
export function offset(A, B, reach = 5) {
  const top = A.slice(0, 150), bins = new Map(); for (const a of top) for (const b of B) { const dx = b.x - a.x, dy = b.y - a.y; if (Math.abs(dx) <= reach && Math.abs(dy) <= reach) { const k = `${Math.round(dx)},${Math.round(dy)}`; bins.set(k, (bins.get(k) || 0) + 1); } }
  let best = null, n = 0; for (const [k] of bins) { const [x, y] = k.split(',').map(Number); let c = 0; for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) c += bins.get(`${x + i},${y + j}`) || 0; if (c > n) { n = c; best = [x, y]; } }
  if (!best || n < 5) return null;
  const dx = [], dy = []; for (const a of top) { const b = nearest({ x: a.x + best[0], y: a.y + best[1] }, B, 1.8); if (b) { dx.push(b.x - a.x); dy.push(b.y - a.y); } }
  return dx.length >= 5 ? { dx: median(dx), dy: median(dy), n: dx.length, scatter: 1.4826 * median(dx.map((v) => Math.abs(v - median(dx)))) } : null;
}
// How much light sits at a point, compared with a source measured the same way elsewhere. NaN where the image has a hole.
function lightAt(z, N, x, y, radius = 3.5) {
  const X = Math.round(x), Y = Math.round(y), ring = [], I = Math.ceil(radius) + 4; let f = 0, n = 0, holes = 0;
  if (X < I || Y < I || X >= N - I || Y >= N - I) return NaN;
  for (let j = -I; j <= I; j++) for (let k = -I; k <= I; k++) { const r = Math.hypot(j, k), v = z[(Y + j) * N + X + k]; if (r <= radius) { if (v !== v) holes++; else { f += v; n++; } } else if (r > radius + 2 && r <= I && v === v) ring.push(v); }
  // Some surveys fill their gaps with one constant value in place of blanks; that is a hole too.
  let lo = Infinity, hi = -Infinity; for (const v of ring) { if (v < lo) lo = v; if (v > hi) hi = v; }
  return holes > 3 || ring.length < 20 || hi === lo ? NaN : f - median(ring) * n;
}
/**
 * a and b are aligned grids in sigmas (see normalise), a the earlier. linear: both record true brightness; plates and stretched pictures do not.
 * Returns candidates, strongest first. None is a discovery until someone has looked at it.
 */
/**
 * New stars do not come in straight rows; the spikes of a bright star and the trails of satellites do. Five or more marks of one kind within
 * two pixels of a line, and closer together than chance would put them, are set aside. Returns { rest, rows } with rows the number of lines.
 */
export function straight(items, { least = 5, wide = 2 } = {}) {
  let rest = items, rows = 0;
  for (const kind of ['new', 'gone']) for (;;) {
    const set = rest.filter((q) => q.kind === kind).slice(0, 80); let best = [];
    for (let i = 0; i < set.length; i++) for (let j = i + 1; j < set.length; j++) {
      const p = set[i], dx = set[j].x - p.x, dy = set[j].y - p.y, L = Math.hypot(dx, dy); if (L < 6) continue;
      const on = set.filter((q) => Math.abs((q.x - p.x) * dy - (q.y - p.y) * dx) / L <= wide); if (on.length <= best.length) continue;
      // Along the line, the marks must follow each other at under a fifth of its length on the whole, so that scattered ones do not count.
      const at = on.map((q) => ((q.x - p.x) * dx + (q.y - p.y) * dy) / L).sort((a, b) => a - b), gaps = at.slice(1).map((v, k) => v - at[k]); if (Math.max(...gaps) < Math.max(25, 0.4 * (at.at(-1) - at[0]))) best = on;
    }
    if (best.length < least) break; rows++; rest = rest.filter((q) => !best.includes(q));
  }
  return { rest, rows };
}
/** How much darkening a star left on a plate: everything joined to its middle that stands clear of the grain. Bright stars make larger dots, not darker ones. Returns { sum, reach } with reach the dot's radius. */
export function dot(z, N, s, level = 4, most = 2500) {
  const from = Math.round(s.y) * N + Math.round(s.x), seen = new Set([from]), queue = [from]; let sum = level;
  while (queue.length && seen.size < most * 2) { const o = queue.pop(), v = z[o]; if (!(v > level)) continue; sum += v; const x = o % N, y = (o / N) | 0; if (x > 0 && !seen.has(o - 1)) { seen.add(o - 1); queue.push(o - 1); } if (x < N - 1 && !seen.has(o + 1)) { seen.add(o + 1); queue.push(o + 1); } if (y > 0 && !seen.has(o - N)) { seen.add(o - N); queue.push(o - N); } if (y < N - 1 && !seen.has(o + N)) { seen.add(o + N); queue.push(o + N); } }
  return { sum, reach: Math.sqrt(seen.size / Math.PI) };
}
export function compare(a, b, N, { linear = true, plates = false, reach = 60, strong = 12, step = 0.8, match = 2.6 } = {}) {
  const A = sources(a, N), B = sources(b, N), pairs = [], usedB = new Set(), loneA = [], loneB = [];
  for (const s of A) { const t = nearest(s, B.filter((q) => !usedB.has(q)), match); if (t) { usedB.add(t); pairs.push([s, t]); } else loneA.push(s); }
  for (const t of B) if (!usedB.has(t)) loneB.push(t);
  if (pairs.length < 3) return { pairs: pairs.length, found: [A.length, B.length], items: [], rows: 0, thin: true };
  const good = pairs.filter(([s, t]) => s.snr > strong && t.snr > strong), use = good.length >= 5 ? good : pairs, zero = median(use.map(([s, t]) => Math.log10(t.flux / s.flux))), scatter = 1.4826 * median(use.map(([s, t]) => Math.abs(Math.log10(t.flux / s.flux) - zero))), k = 10 ** zero, items = [];
  // Faintest thing each image shows reliably, on its own scale.
  const floor = (list) => { const f = list.filter((s) => s.snr > 6).map((s) => s.flux).sort((p, q) => p - q); return f.length ? f[Math.floor(f.length * 0.1)] : Infinity; }, seenA = floor(A), seenB = floor(B);
  // Glass plates do not record brightness in proportion, so ask instead how many stars about as bright as this one the other image does show.
  // Nine in ten of the twelve closest in brightness must be there before the absence of one means anything.
  const paired = new Set(pairs.flat()), order = new Map(); const company = (s, list) => { let r = order.get(list); if (!r) order.set(list, r = [...list].sort((p, q) => q.flux - p.flux)); const i = r.indexOf(s), from = Math.max(0, Math.min(r.length - 13, i - 8)), near = r.slice(from, from + 13).filter((q) => q !== s); return near.length >= 8 && near.filter((q) => paired.has(q)).length >= 0.9 * near.length; };
  // "Missing" means: bright enough that the other image must have shown it, and nothing like enough light at that spot.
  const missing = (s, other, expected, limit, list) => { if (!(s.snr > (linear ? strong : strong * 1.6) && (expected > limit * 3 ? linear || company(s, list) : !linear && company(s, list)))) return false; const f = lightAt(other, N, s.x, s.y); return f === f && f < expected * 0.25; };
  const gone = loneA.filter((s) => missing(s, b, s.flux * k, seenB, A)), fresh = loneB.filter((t) => missing(t, a, t.flux / k, seenA, B)), taken = new Set(), dm = (s, t) => Math.abs(Math.log10(t.flux / s.flux) - zero), move = (s, t) => { taken.add(s); taken.add(t); items.push({ kind: 'moved', from: { x: s.x, y: s.y }, x: t.x, y: t.y, px: Math.hypot(s.x - t.x, s.y - t.y), snr: Math.min(s.snr, t.snr) }); };
  for (const s of gone) { let best = null, cost = Infinity; for (const t of fresh) { if (taken.has(t)) continue; const d = Math.hypot(s.x - t.x, s.y - t.y), m = dm(s, t), c = d * (1 + 3 * m); if (d < reach && m < 0.25 + 1.5 * scatter && c < cost) { cost = c; best = t; } } if (best) move(s, best); }
  // A nearby star can cross the whole field in decades. Pair far-apart ones only when both are among the brightest here.
  const topA = new Set(A.slice(0, 12)), topB = new Set(B.slice(0, 12));
  for (const s of gone) { if (taken.has(s) || !topA.has(s)) continue; const t = fresh.find((q) => !taken.has(q) && topB.has(q) && (linear ? dm(s, q) < 1.3 : true)); if (t) move(s, t); }
  // Plates burn out on bright stars and misjudge their brightness, so accept one leftover pair on position alone.
  if (!linear) { const p = gone.filter((s) => !taken.has(s)), q = fresh.filter((t) => !taken.has(t)); if (p.length === 1 && q.length === 1 && topB.has(q[0])) move(p[0], q[0]); }
  for (const s of gone) if (!taken.has(s)) items.push({ kind: 'gone', x: s.x, y: s.y, snr: s.snr });
  for (const t of fresh) if (!taken.has(t)) items.push({ kind: 'new', x: t.x, y: t.y, snr: t.snr });
  const burns = [];   // stars too bright for one of the detectors
  // Brightness changes are judged against stars of similar brightness, because detectors saturate and bright stars then all read low together.
  if (linear && good.length >= 10) {
    const g = good.map(([s, t]) => ({ s, t, l: Math.log10(s.flux), r: Math.log10(t.flux / s.flux) })).sort((p, q) => p.l - q.l);
    // Stars that burn out do so from the brightest down. When most of the very brightest changed the same way, two at least, that is the detector and not the sky.
    // Brightest means in either image, since a burnt-out star reads low in the one it burnt.
    const by = (p) => -2.5 * (p.r - zero), top = [...g].sort((p, q) => Math.max(q.s.flux * k, q.t.flux) - Math.max(p.s.flux * k, p.t.flux)).slice(0, 12), burnt = new Set();
    for (const sign of [1, -1]) { let hits = 0, cut = 0; top.forEach((p, i) => { if (by(p) * sign > step * 0.6) hits++; if (hits >= 2 && hits >= 0.6 * (i + 1)) cut = i + 1; }); for (const p of top.slice(0, cut)) if (by(p) * sign > step * 0.6) { burnt.add(p); burns.push(p.s); } }
    g.forEach((p, i) => { if (burnt.has(p)) return; const from = Math.max(0, Math.min(g.length - 9, i - 4)), near = g.slice(from, from + 9).filter((q) => q !== p).map((q) => q.r), m = median(near), sd = Math.max(scatter, 1.4826 * median(near.map((v) => Math.abs(v - m)))), mag = -2.5 * (p.r - m);
      if (Math.abs(mag) > Math.max(step, 5 * 2.5 * sd) && p.s.flux * k > seenB * 3 && p.t.flux / k > seenA * 3) items.push({ kind: mag < 0 ? 'brighter' : 'fainter', x: p.t.x, y: p.t.y, mag: Math.abs(mag), snr: Math.min(p.s.snr, p.t.snr) }); });
  }
  // On plates only large changes can be told, by company: stars whose dots were the same size then should still have dots of one size now.
  if (plates && good.length >= 14) {
    const g = good.map(([s, t]) => { const d = [dot(a, N, s), dot(b, N, t)]; return { s, t, v: d.map((q) => q.sum), reach: Math.max(d[0].reach, d[1].reach) }; });
    // Where two dots run into each other, their sizes say nothing about either star.
    const alone = (p) => ![[A, p.s], [B, p.t]].some(([list, me]) => list.some((q) => q !== me && Math.hypot(q.x - me.x, q.y - me.y) < p.reach + 4));
    for (const [i, j, kind] of [[0, 1, 'brighter'], [1, 0, 'fainter']]) for (const p of g) {
      const peers = g.filter((q) => q !== p).map((q) => [Math.abs(Math.log(q.v[i] / p.v[i])), q.v[j]]).sort((x, y) => x[0] - y[0]).slice(0, 8), now = peers.map((q) => q[1]);
      if (peers[7][0] < 1.1 && p.v[j] > 4 * median(now) && p.v[j] > 1.8 * Math.max(...now) && alone(p)) items.push({ kind, rough: true, x: p.t.x, y: p.t.y, snr: Math.max(p.s.snr, p.t.snr) });
    }
  }
  // The trail of light a burnt-out star spills along its column is no object, and neither is the star itself when its burnt middle seems to have shifted.
  const spill = (q) => (q.kind === 'new' || q.kind === 'gone') && (burns.some((s) => Math.hypot(s.x - q.x, s.y - q.y) < 16) || (linear && q.snr > 200 && (q.kind === 'new' ? loneA : loneB).some((s) => !taken.has(s) && s.snr > 200 && Math.hypot(s.x - q.x, s.y - q.y) < 9)));
  const kept = items.filter((q) => !spill(q)).sort((p, q) => q.snr - p.snr), { rest, rows } = straight(kept);
  return { pairs: pairs.length, found: [A.length, B.length], zero, scatter, items: rest, rows };
}
/** Later minus earlier, after putting both on one brightness scale. Positive where the later image is brighter. */
export function difference(a, b, N, zero = 0) {
  const k = 10 ** (zero || 0), out = new Float32Array(N * N); for (let i = 0; i < out.length; i++) out[i] = b[i] / k - a[i];
  const d = blur(out, N, 0.9), s = []; for (let i = 0; i < d.length; i += 5) if (d[i] === d[i]) s.push(Math.abs(d[i])); const sd = 1.4826 * median(s) || 1; for (let i = 0; i < d.length; i++) d[i] /= sd; return d;
}
/** Blur the sharper of two images to the other's resolution; widths are in grid pixels. */
export const soften = (z, N, from, to) => (to > from * 1.15 && to > 1.2 ? blur(z, N, Math.min(6, Math.sqrt(to * to - from * from) / 2.355)) : z);

/**
 * Lay an image on the common grid again so that its sources sit on those of a reference image. ref, seen: sources() of the reference and of the
 * image as first laid; place: [ra, dec, fov, N]; lay: resample from wcs.js. Returns what normalise() gives, plus the shift that was
 * removed and the sources in their corrected places, or null when too few sources agree.
 */
export function lineUp(ref, seen, img, place, lay) {
  const o = offset(ref, seen), again = o && normalise(lay(img, ...place, [-o.dx, -o.dy]));
  return again ? { ...again, shift: o, src: seen.map((q) => ({ ...q, x: q.x - o.dx, y: q.y - o.dy })) } : null;
}
/** The share of the field, 0 to 1, that shows in both of two grids. Nothing can be said about change in the rest. */
export function overlap(a, b) { let k = 0; for (let i = 0; i < a.length; i++) if (a[i] === a[i] && b[i] === b[i]) k++; return k / a.length; }

/**
 * The whole comparison. a, b: { img, res, linear } with res the sharpness in arcseconds; place: { ra, dec, fov, N }; lay: resample from wcs.js.
 * Returns both images on one grid, lined up and equally sharp for the comparison, plus the candidates.
 */
export function study(a, b, { ra, dec, fov, N }, lay) {
  const scale = (fov * 3600) / N, wa = Math.max(1, a.res / scale), wb = Math.max(1, b.res / scale), A = normalise(lay(a.img, ra, dec, fov, N)); let B = normalise(lay(b.img, ra, dec, fov, N));
  if (!A || !B) return { A, B, empty: !A ? 'a' : 'b' };
  const { shift, src, ...laid } = lineUp(sources(A.z, N), sources(B.z, N), b.img, [ra, dec, fov, N], lay) || {}; if (shift) B = laid;
  return { A, B, shift: shift ? { arcsec: Math.hypot(shift.dx, shift.dy) * scale, from: shift.n } : null, ...pairUp(A.z, B.z, N, { wa, wb, linear: a.linear && b.linear, plates: !a.linear && !b.linear, merged: a.merged || b.merged }) };
}
/**
 * The comparison itself, for two grids that are already lined up (a the earlier). wa, wb: their sharpness in grid pixels.
 * Both are brought to the same sharpness, searched for changes, put on one brightness scale and subtracted. seen is the share of the field both cover.
 */
export function pairUp(a, b, N, { wa = 1, wb = 1, linear, plates = false, merged = false } = {}) {
  const x = normalise(soften(a, N, wa, wb))?.z || a, y = normalise(soften(b, N, wb, wa))?.z || b,
    // Surveys stacked from many nights carry stacking flaws, so only flag what is unmistakable in them.
    result = compare(x, y, N, { linear, plates, strong: merged ? 40 : 12 });
  return { linear, seen: overlap(a, b), ...result, diff: difference(x, y, N, result.zero) };
}
/** How strong the strongest candidate in a list is: its signal-to-noise ratio, or 0 for an empty list. */
export const strongest = (items) => items.reduce((m, i) => Math.max(m, i.snr || 0), 0);

// ---------- A run of frames ----------

/** Which frame of a run frame i is compared with: the one before it when view is 'prev', otherwise the first. -1 for the first frame, which has nothing before it. */
export const referenceFor = (view, i) => (i < 1 ? -1 : view === 'prev' ? i - 1 : 0);
/**
 * What changed in frame i of a run that is already lined up. frames: [{ z, w, src, to, f }] with z the grid in sigmas, w its sharpness in grid
 * pixels, src its sources, to(x, y) the way from the grid to the frame's own pixels, and f what fetchEpoch() returned.
 * Returns what pairUp() does plus hits, the number of cosmic-ray marks set aside; { picture: true, items: [] } when either is a processed
 * picture; null for the first frame.
 */
export function changeIn(frames, i, view) {
  const a = frames[referenceFor(view, i)], b = frames[i]; if (!a || !b) return null;
  // Processed pictures hide faint light and burn out bright stars, so nothing is judged automatically from them.
  if (a.f.picture || b.f.picture) return { picture: true, items: [] };
  const r = pairUp(a.z, b.z, Math.sqrt(b.z.length), { wa: a.w, wb: b.w, linear: a.f.linear && b.f.linear, plates: !a.f.linear && !b.f.linear, merged: a.f.merged || b.f.merged });
  // A cosmic ray striking the detector leaves a mark sharper than any star. Something that appears or vanishes and is that sharp is set aside, and counted.
  const hit = (it) => {
    const f = it.kind === 'new' ? b : it.kind === 'gone' ? a : null; if (!f || !f.f.linear || f.f.merged) return false;
    const im = f.f.img; f.psf ??= starWidth(im.data, im.w, f.src.filter((q) => q.snr > 30).slice(0, 40).map((q) => f.to(q.x, q.y)), im.h, Number(im.header?.SATURATE) || 0);
    return tooSharp(widthAt(im.data, im.w, ...f.to(it.x, it.y), im.h), f.psf);
  };
  const items = r.items.filter((it) => !hit(it)); return { ...r, items, hits: r.items.length - items.length };
}
/** The next frame after i, stepping by step (1 or -1), in which something may have changed; -1 when there is none. results: changeIn() for each frame. */
export function nextChange(results, i, step) { for (let k = i + step; k >= 0 && k < results.length; k += step) if (results[k]?.items.length) return k; return -1; }
/** Whether anything that moved between two frames passed within reach pixels of a spot. Light there comes and goes although no star changes. */
export const crossed = (results, spot, reach) => results.some((r) => r?.items.some(({ from: p, x, y }) => {
  if (!p) return false; const dx = x - p.x, dy = y - p.y, t = Math.max(0, Math.min(1, ((spot.x - p.x) * dx + (spot.y - p.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(spot.x - p.x - t * dx, spot.y - p.y - t * dy) < reach;
}));

// ---------- Brightness over time ----------

/**
 * Aperture photometry: the light inside a small circle around (x, y), less the local sky measured in a ring around it.
 * z is a W by H image (H defaults to W). Returns { flux, n, sky, sd, peak } in the image's own units, or null where the circle or
 * ring meets an edge or a hole. sd is the pixel scatter in the ring; peak the brightest pixel inside the circle, for spotting a burnt-out star.
 */
export function aperture(z, W, x, y, radius = 3.5, H = W) {
  const X = Math.round(x), Y = Math.round(y), R = Math.ceil(radius) + 5, ring = []; let f = 0, n = 0, holes = 0, peak = -Infinity;
  if (!(X >= R && Y >= R && X < W - R && Y < H - R)) return null;
  for (let j = -R; j <= R; j++) for (let k = -R; k <= R; k++) {
    // A pixel on the rim counts in part, so that the answer does not jump as the centre crosses a pixel boundary.
    const d = Math.hypot(X + k - x, Y + j - y), v = z[(Y + j) * W + X + k], w = Math.max(0, Math.min(1, radius + 0.5 - d));
    if (w > 0) { if (v !== v) holes += w; else { f += w * v; n += w; if (v > peak) peak = v; } } else if (d > radius + 2 && d <= R && v === v) ring.push(v);
  }
  if (holes > 1.5 || ring.length < 20) return null;
  const sky = median(ring), sd = 1.4826 * median(ring.map((v) => Math.abs(v - sky)));
  return sd > 0 ? { flux: f - sky * n, n, sky, sd, peak } : null;   // a ring of one constant value is a filled-in gap, not sky
}
/** The noise every measurement in an image carries: how much apertures laid on a lattice of places scatter. Null for a mostly blank image. */
export function skyNoise(z, W, radius = 3.5, H = W) {
  const step = Math.max(8, Math.round(Math.max(W, H) / 18)), fl = [], sd = [];
  for (let y = step; y < H; y += step) for (let x = step; x < W; x += step) { const a = aperture(z, W, x, y, radius, H); if (a) { fl.push(a.flux); sd.push(a.sd); } }
  if (fl.length < 12) return null; const m = median(fl);
  return { flux: 1.4826 * median(fl.map((v) => Math.abs(v - m))) || 1e-9, sd: median(sd) };
}
/**
 * How wide the light at (x, y) is: the widths along its short and long axes, from second moments of the pixels above a quarter of
 * its peak. Returns { minor, major, peak } in pixels of the W by H image z, or null at an edge or a hole.
 * No star can be narrower than the blur of the air and telescope; a cosmic-ray hit on the detector can, and usually is.
 */
export function widthAt(z, W, x, y, H = W) {
  let X = Math.round(x), Y = Math.round(y), top = -Infinity; const R = 4, ring = [];
  if (!(X >= R + 5 && Y >= R + 5 && X < W - R - 5 && Y < H - R - 5)) return null;
  // Centre on the brightest pixel nearby, so that a position good to a pixel or two is good enough.
  for (let j = -2; j <= 2; j++) for (let k = -2; k <= 2; k++) { const v = z[(Y + j) * W + X + k]; if (v > top) { top = v; x = X + k; y = Y + j; } } X = x; Y = y;
  for (let j = -R - 3; j <= R + 3; j++) for (let k = -R - 3; k <= R + 3; k++) { const v = z[(Y + j) * W + X + k]; if (Math.max(Math.abs(j), Math.abs(k)) > R + 1 && v === v) ring.push(v); }
  if (ring.length < 20 || !(top > -Infinity)) return null; const sky = median(ring), cut = (top - sky) * 0.25; if (!(cut > 0)) return null;
  let m = 0, sx = 0, sy = 0, xx = 0, yy = 0, xy = 0; const lit = [];
  for (let j = -R; j <= R; j++) for (let k = -R; k <= R; k++) { const v = z[(Y + j) * W + X + k] - sky; if (v !== v) return null; if (v >= cut) { lit.push([k, j, v]); m += v; sx += v * k; sy += v * j; } }
  for (const [k, j, v] of lit) { xx += v * (k - sx / m) ** 2; yy += v * (j - sy / m) ** 2; xy += v * (k - sx / m) * (j - sy / m); }
  // A pixel is a square, not a point: add its own width (1/12) so that one lit pixel does not measure as zero.
  const a = xx / m + 1 / 12, b = yy / m + 1 / 12, c = xy / m, d = Math.hypot((a - b) / 2, c);
  return { minor: Math.sqrt(Math.max(1 / 12, (a + b) / 2 - d)), major: Math.sqrt((a + b) / 2 + d), peak: top - sky };
}
/** The usual width of the stars at the given pixel positions: the median of widthAt over them, or null when fewer than three can be measured. */
export function starWidth(z, W, places, H = W, sat = 0) {
  const v = places.map(([x, y]) => widthAt(z, W, x, y, H)).filter((q) => q && !(sat > 0 && q.peak > 0.5 * sat)); if (v.length < 3) return null;
  return { minor: median(v.map((q) => q.minor)), major: median(v.map((q) => q.major)), n: v.length };
}
/** True for light too sharp to have come through the telescope: much narrower than the frame's stars, or narrower and drawn out into a streak. */
export const tooSharp = (w, star) => !!(w && star) && (w.minor < 0.6 * star.minor || (w.minor < 0.8 * star.minor && w.major > 2 * w.minor));
const spread = (v) => { const m = median(v); return v.length >= 5 ? 1.4826 * median(v.map((x) => Math.abs(x - m))) : Math.sqrt(v.reduce((t, x) => t + (x - m) ** 2, 0) / Math.max(1, v.length - 1)); };
const MAG = 2.5 / Math.LN10;   // one magnitude of error per unit of fractional error: 1.0857

/**
 * How bright one spot is in each of a stack of frames of the same sky: differential aperture photometry.
 * N is the side of the common grid on which positions are given; spot is { x, y } on it.
 * frames: [{ z, W, H, to, r, src, sky, zp, sat }], every part but z optional:
 *   z   the frame's pixels, which must record true brightness (no plates, no processed pictures). Any linear scale will do.
 *   W, H, to   its size, and a function from a grid position to its own pixel position, when z is the original image and not the grid
 *              itself. Measuring on original pixels avoids the small brightness errors that resampling adds.
 *   r   the aperture radius in the frame's own pixels (otherwise `radius`);  src   sources() of the frame on the common grid;
 *   sky skyNoise() of z;  zp   the magnitude of one unit of flux, when a survey calibration is known;  sat   the pixel value at which the camera burns out.
 *
 * Each frame's scale (haze, exposure, seeing) is found from comparison stars that are measurable in every frame: the median over
 * stars of each one's brightness against its own typical brightness. Stars that vary more than their noise explains are left out.
 * Returns { points, stars, calibrated, used, judged, few }. points[i]: { flux, err, snr, mag, magErr, limit, sat, gap, n } for frame i, where
 * limit marks a frame in which the spot is not detected (mag is then the faintest it could have been and still been seen),
 * sat a burnt-out measurement (the true brightness is higher), gap a frame that could not be measured at all.
 * judged says whether the comparison stars could be checked against each other: that takes at least four of them and three frames.
 * Magnitudes are real ones when any frame has zp, otherwise relative to the typical comparison star (0 = as bright as it).
 */
export function lightCurve(frames, N, spot, { radius = 3.5, detect = 3, maxStars = 40, floor = 0.01, memo = null } = {}) {
  const look = (f, p) => { const [u, v] = f.to ? f.to(p.x, p.y) : [p.x, p.y]; return u === u ? aperture(f.z, f.W || N, u, v, f.r || radius, f.H || f.W || N) : null; };
  // memo: a Map the caller keeps between calls on the same frames, so that choosing another spot does not measure every star again.
  const measure = (f, p) => { if (!memo) return look(f, p); const k = `${frames.indexOf(f)}:${p.x.toFixed(2)},${p.y.toFixed(2)}`; if (!memo.has(k)) memo.set(k, look(f, p)); return memo.get(k); };
  const sky = frames.map((f) => (f.sky !== undefined ? f.sky : skyNoise(f.z, f.W || N, f.r || radius, f.H || f.W || N))), live = frames.map((_, i) => i).filter((i) => sky[i]);
  const none = () => ({ points: frames.map(() => ({ gap: true, n: 0 })), stars: [], calibrated: false, used: 0, judged: false, few: true });
  if (!live.length) return none();
  // Candidates come from the frame that shows the most stars; the rest of the work decides which of them can be trusted.
  let cat = []; for (const i of live) { const s = frames[i].src || (frames[i].to ? [] : sources(frames[i].z, N)); if (s.length > cat.length) cat = s; }
  const apart = 2 * radius + 3, burnt = (f, a) => f.sat > 0 && a.peak > 0.75 * f.sat;   // detectors stop counting evenly some way short of their limit
  const cand = cat.filter((s) => Math.hypot(s.x - spot.x, s.y - spot.y) > apart + 3 && !cat.some((t) => t !== s && t.flux > s.flux * 0.15 && Math.hypot(t.x - s.x, t.y - s.y) < apart)).slice(0, maxStars * 2);
  const F = cand.map((s) => frames.map((f, i) => { const a = sky[i] && measure(f, s); return a && a.flux > 5 * sky[i].flux && !burnt(f, a) ? a.flux : NaN; }));
  const seen = F.map((row) => live.filter((i) => row[i] === row[i]).length);
  // "In all frames" when at least three stars manage it; a stack with gaps falls back to stars seen in most frames.
  let pick = cand.map((_, k) => k).filter((k) => seen[k] === live.length); if (pick.length < 3) pick = cand.map((_, k) => k).filter((k) => seen[k] >= Math.max(2, live.length * 0.6));
  pick = pick.slice(0, maxStars); if (pick.length < 2) return none();
  const stars = pick.map((k) => ({ x: cand[k].x, y: cand[k].y, row: F[k], used: true, scatter: 0 })), c = frames.map(() => 1), on = (i) => stars.filter((s) => s.used && s.row[i] === s.row[i]);
  const solve = () => { for (let it = 0; it < 4; it++) { for (const s of stars) s.m = median(live.filter((i) => s.row[i] === s.row[i]).map((i) => s.row[i] / c[i])); for (const i of live) { const u = on(i); if (u.length) c[i] = median(u.map((s) => s.row[i] / s.m)); } } };
  const resid = (s, i) => -2.5 * Math.log10(s.row[i] / (c[i] * s.m));
  for (let round = 0; round < 3; round++) {
    solve();
    for (const s of stars) { const at = live.filter((i) => s.row[i] === s.row[i]); s.scatter = spread(at.map((i) => resid(s, i))); s.expect = Math.hypot(median(at.map((i) => (MAG * sky[i].flux) / s.row[i])), floor); }
    // A star "varies" when it wanders well beyond what its own noise explains, judged against how the others behave.
    const u = stars.filter((s) => s.used), typical = Math.max(1, median(u.map((s) => s.scatter / s.expect))), bad = u.filter((s) => s.scatter > 0.03 && s.scatter / s.expect > 3 * typical).sort((p, q) => q.scatter / q.expect - p.scatter / p.expect).slice(0, Math.max(0, u.length - 3));
    if (!bad.length || live.length < 3) break; for (const s of bad) s.used = false;
  }
  solve();
  const first = live.find((i) => on(i).length) ?? live[0], k0 = c[first]; for (const i of live) c[i] /= k0; for (const s of stars) s.m *= k0;
  const known = live.filter((i) => Number.isFinite(frames[i].zp) && on(i).length), calibrated = known.length > 0, zero = calibrated ? median(known.map((i) => frames[i].zp - 2.5 * Math.log10(c[i]))) : 2.5 * Math.log10(median(stars.filter((s) => s.used).map((s) => s.m)));
  const points = frames.map((f, i) => {
    const u = sky[i] ? on(i) : [], a = u.length >= 2 ? measure(f, spot) : null; if (!a) return { gap: true, n: u.length };
    // What a well-lit star scatters by in this frame beyond its noise (flat-field error, mostly), judged from the brightest comparisons.
    const lit = [...u].sort((p, q) => q.m - p.m).slice(0, Math.max(3, Math.ceil(u.length / 3))), sys = spread(lit.map((s) => resid(s, i))), zpErr = (1.2533 * spread(u.map((s) => resid(s, i)))) / Math.sqrt(u.length);
    // Structured light around the spot (a spiral arm, say) makes its ring noisier than open sky; scale the error up to match.
    const err = sky[i].flux * Math.max(1, a.sd / sky[i].sd), snr = a.flux / err, found = snr >= detect, flux = (found ? a.flux : detect * err) / c[i];
    return { flux, err: err / c[i], snr, limit: !found, sat: found && burnt(f, a), mag: zero - 2.5 * Math.log10(flux), magErr: found ? Math.hypot(MAG / snr, sys, zpErr) : 0, n: u.length };
  });
  return { points, stars: stars.map((s) => ({ x: s.x, y: s.y, used: s.used, scatter: s.scatter, mag: zero - 2.5 * Math.log10(s.m) })), calibrated, used: stars.filter((s) => s.used).length, judged: stars.length > 3 && live.length > 2, few: false };
}
