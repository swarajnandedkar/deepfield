// One patch of sky through time: every dated image and observation, a blink comparator, and automatic change finding.
import { h, fill, api, store, n, day, BANDS, swatch, img as thumb, ext, expo, failure, loading } from './dom.js';
import { parseFits, resample, gridSky, linearise } from './wcs.js';
import { study, normalise, sources, offset } from './changes.js';
import { hms, dms } from './astro.js';
import * as tags from './tags.js';

const N = 400, WIDTHS = [[0.2, '12″'], [0.6, '36″'], [2, '2′'], [5, '5′'], [10, '10′'], [14, '14′'], [30, '30′'], [60, '1°']], NOW = new Date().getFullYear() + new Date().getMonth() / 12;
const SOURCES = ['merged', 'plates', 'ps1', 'ptf', 'ztf', 'skymapper', 'hubble'];
const LIMITS = { ps1: 20, ptf: 20, ztf: 20, skym: 10, hla: 6 };   // widest field, in arcminutes, each cutout service handles well
const EXAMPLES = [
  ['A supernova appears', 'SN 2023ixf in M 101', 210.9107, 54.3117, 10, 'red', 'ztf:2023/0122/392431/ztf_20230122392431_000792_zr_c07_o_q2_sciimg.fits', 'ztf:2023/0602/270313/ztf_20230602270313_001794_zr_c14_o_q1_sciimg.fits', 2023],
  ['A star on the move', 'Barnard’s Star', 269.4521, 4.66, 14, 'red', 'dss:poss1_red', ''], ['An echo of light', 'V838 Monocerotis', 106.017, -3.8474, 2, 'hst-f814w', '', ''], ['A supernova’s ring', 'SN 1987A', 83.8667, -69.2697, 0.2, 'hst-f502n', '', ''],
  ['An exploding star’s cloud', 'Eta Carinae', 161.265, -59.6845, 0.6, 'hst-f658n', '', ''], ['The radio sky, 25 years on', 'NVSS and ASKAP', 150.1, 12, 60, 'r1400', '', ''],
];
const lut = (stops) => { const out = new Uint8Array(768); for (let i = 0; i < 256; i++) { const t = (i / 255) * (stops.length - 1), k = Math.min(stops.length - 2, Math.floor(t)), f = t - k; for (let c = 0; c < 3; c++) out[i * 3 + c] = stops[k][c] + (stops[k + 1][c] - stops[k][c]) * f; } return out; };
const GREY = lut([[0, 0, 0], [255, 255, 255]]), INFERNO = lut([[0, 0, 4], [40, 11, 84], [101, 21, 110], [159, 42, 99], [212, 72, 66], [245, 125, 21], [250, 193, 39], [252, 255, 164]]), DIVERGE = lut([[150, 200, 255], [51, 140, 237], [22, 52, 92], [24, 22, 20], [104, 48, 20], [231, 102, 36], [255, 206, 170]]);
function paint(canvas, z, scale, colours) {
  canvas.width = canvas.height = N; const g = canvas.getContext('2d'), im = g.createImageData(N, N), d = im.data;
  for (let i = 0; i < z.length; i++) { const v = z[i], o = i * 4; if (v !== v) { d[o] = d[o + 1] = d[o + 2] = 34; d[o + 3] = 255; continue; } const k = Math.max(0, Math.min(255, Math.round(scale(v) * 255))) * 3; d[o] = colours[k]; d[o + 1] = colours[k + 1]; d[o + 2] = colours[k + 2]; d[o + 3] = 255; }
  g.putImageData(im, 0, 0);
}
const stretch = (top, gain) => { const hi = Math.max(8, top * gain), k = Math.asinh(hi / 3); return (v) => Math.asinh(Math.max(0, v - 0.5) / 3) / k; };
const both = (v) => 0.5 + Math.asinh(v / 5) / Math.asinh(40) / 2;
const when = (e) => (e.date ? day(e.date) : `${e.from} to ${Math.min(e.to, Math.floor(NOW))}`), mid = (e) => (e.from + Math.min(e.to, NOW)) / 2, short = (e) => (e.date ? e.date.slice(0, 4) : `${e.from}–${String(e.to).slice(2)}`);
const famName = (f, names) => names[f]?.[0] || (f.startsWith('hst-') ? `Hubble ${f.slice(4).toUpperCase()}` : f);
// Two images from one year are told apart by day, otherwise by year.
const sameYear = (a, b) => a.date && b.date && a.date.slice(0, 4) === b.date.slice(0, 4), tell = (e, o) => (sameYear(e, o) ? day(e.date).replace(/,? \d{4}$/, '') : short(e)), inOn = (e, o) => `${sameYear(e, o) ? 'on' : 'in'} ${tell(e, o)}`;
const VERB = { new: 'Appeared', gone: 'Vanished', moved: 'Moved', brighter: 'Brightened', fainter: 'Faded' };

export async function show(root, params) {
  const s = { t: null, w: 14, fam: '', a: '', b: '', mode: store.get('tlmode', 'side'), gain: 1, lo: 1949, hi: Math.ceil(NOW), hot: -1, playing: false, auto: { a: true, b: true } };
  let list = [], records = [], names = {}, ctl = null, res = null, cache = new Map(), waiting = 0, timer = 0, gone = false, run = 0, recWait = 0, missing = [];
  const q = h('input', { type: 'search', id: 'tq', placeholder: 'Object name or coordinates', 'aria-label': 'Go to an object' }), msg = h('p', { class: 'err', role: 'alert' }), head = h('div'), stage = h('div', { class: 'stagebox' }), bar = h('div', { class: 'tlbar' }), found = h('div', { class: 'found', 'aria-live': 'polite' }), strip = h('div'), chart = h('div'), recs = h('div');
  const width = h('select', { id: 'tw', onchange: (e) => go({ w: e.target.value, a: '', b: '' }) }, WIDTHS.map(([v, t]) => h('option', { value: String(v) }, t)));
  root.append(h('section', { class: 'page' }, h('h1', null, 'Timeline'), h('p', { class: 'lede' }, 'The same patch of sky, seen by different telescopes in different years. Pick two dates and Deepfield lines the images up and looks for what changed.'),
    h('form', { class: 'find', onsubmit: async (e) => { e.preventDefault(); const v = q.value.trim(); if (!v) return; msg.textContent = ''; try { const t = await api('resolve', { q: v }); go({ t: t.type === 'Position' ? t.name : v, ra: t.ra.toFixed(5), dec: t.dec.toFixed(5), f: '', a: '', b: '', y: '' }); } catch (x) { msg.textContent = `${x.message}.`; } } }, h('label', null, 'Place', q), h('button', { class: 'btn' }, 'Go'), h('label', null, 'Field of view', width)), msg,
    h('div', { class: 'ideas' }, EXAMPLES.map(([title, t, ra, dec, w, f, a, b, y]) => h('button', { title: t, onclick: () => go({ t, ra, dec, w, f, a, b, y: y || '' }) }, title))), head, h('div', { class: 'compare' }, h('div', null, bar, stage), found), strip, chart, recs));
  const go = (x) => { const p = { t: s.t.name, ra: s.t.ra, dec: s.t.dec, w: s.w, f: s.fam, a: s.a, b: s.b, y: s.y, ...x }; location.hash = `#/timeline?${new URLSearchParams(Object.entries(p).filter(([, v]) => v !== '' && v !== null && v !== undefined))}`; };
  const quiet = () => history.replaceState(null, '', `#/timeline?${new URLSearchParams(Object.entries({ t: s.t.name, ra: s.t.ra, dec: s.t.dec, w: s.w, f: s.fam, a: s.a, b: s.b, y: s.y }).filter(([, v]) => v))}`);
  const get = (id) => list.find((e) => e.id === id), fov = () => s.w / 60, fam = () => list.filter((e) => e.family === s.fam && !e.none).sort((x, y) => mid(x) - mid(y)), inWidth = (e) => s.w <= (LIMITS[e.id.split(':')[0]] || 60);

  // ---------- Images ----------
  function load(e) {
    if (cache.has(e.id)) return cache.get(e.id);
    const job = (async () => {
      const r = await fetch(`/api/epochimage?${new URLSearchParams({ id: e.id, ra: s.t.ra, dec: s.t.dec, fov: fov(), ...(e.wcs ? { scale: (Math.abs(e.wcs.cd[0]) * 3600).toFixed(4) } : {}) })}`, { signal: ctl.signal });
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.error || `HTTP ${r.status}`);
      if (/fits/.test(r.headers.get('content-type'))) { const im = parseFits(await r.arrayBuffer()); if (e.asinh) linearise(im); return { img: im, res: e.res, linear: !e.plate, merged: !!e.merged }; }
      // A picture cutout: its geometry comes from the full image it was cut from.
      const w = JSON.parse(r.headers.get('x-wcs') || 'null') || e.wcs, size = Number(r.headers.get('x-size')), bmp = await createImageBitmap(await r.blob()), c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height; const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(bmp, 0, 0);
      const px = g.getImageData(0, 0, c.width, c.height).data, data = new Float32Array(c.width * c.height); for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) data[(c.height - 1 - y) * c.width + x] = px[(y * c.width + x) * 4];
      const f = size / c.width; return { img: { w: c.width, h: c.height, data, wcs: { crval: [s.t.ra, s.t.dec], crpix: [(c.width + 1) / 2, (c.height + 1) / 2], cd: w.cd.map((v) => v * f) } }, res: e.res, linear: false, picture: true };
    })();
    cache.set(e.id, job); job.catch(() => cache.delete(e.id)); return job;
  }
  async function compare() {
    const A = get(s.a), B = get(s.b), mine = ++run; stop(); res = null; s.hot = -1; drawBar();
    if (!A || !B) { fill(stage, waiting ? loading('Finding dated images of this place…') : h('p', { class: 'note' }, 'Fewer than two dated images exist here in one colour. Try a different field of view, or pick images yourself below.')); fill(found); return; }
    fill(stage, loading(`Fetching ${tell(A, B)} and ${tell(B, A)}…`)); fill(found);
    const got = await Promise.allSettled([load(A), load(B)]); if (mine !== run || gone) return;
    const bad = got.findIndex((g) => g.status === 'rejected');
    if (bad >= 0) { const e = [A, B][bad]; if (got[bad].reason.name === 'AbortError') return; return fill(stage, failure(`The ${short(e)} image from ${e.telescope} did not arrive: ${got[bad].reason.message}.`, compare), h('p', { class: 'dim' }, 'Or choose another date below.')); }
    await new Promise((ok) => { setTimeout(ok, 20); });
    const r = study({ ...got[0].value, linear: got[0].value.linear }, got[1].value, { ra: s.t.ra, dec: s.t.dec, fov: fov(), N }, resample);
    if (r.empty) { const e = r.empty === 'a' ? A : B; e.none = true; if (r.empty === 'a') s.a = ''; else s.b = ''; choose(); drawStrip(); return compare(); }
    // An image that covers only part of the field (the edge of a detector) is swapped for a neighbour when the choice was automatic.
    for (const [k, side, e] of [['a', r.A, A], ['b', r.B, B]]) { if (side.filled >= 0.9) continue; e.partial = side.filled; const alt = s.auto[k] && fam().filter((x) => inWidth(x) && !x.partial && x.id !== s.a && x.id !== s.b && Math.abs(mid(x) - mid(e)) < 3).sort((x, y) => Math.abs(mid(x) - mid(e)) - Math.abs(mid(y) - mid(e)))[0]; if (alt) { s[k] = alt.id; drawStrip(); drawChart(); return compare(); } }
    res = { ...r, A: { ...r.A, e: A }, B: { ...r.B, e: B } }; if (A.family !== B.family) res.items = res.items.filter((i) => !i.mag);
    // Processed pictures hide faint light and burn out bright stars, so nothing is judged automatically from them.
    if (got[0].value.picture || got[1].value.picture) { res.picture = true; res.items = []; } drawStage(); drawFound(); quiet();
  }
  function choose() {
    const span = {}; for (const e of list) if (!e.none && inWidth(e)) { const v = span[e.family] ||= [Infinity, -Infinity, 0]; v[0] = Math.min(v[0], mid(e)); v[1] = Math.max(v[1], mid(e)); v[2]++; }
    if (!s.fam || !(span[s.fam]?.[2] > 0)) s.fam = Object.entries(span).filter(([, v]) => v[2] > 1).sort((x, y) => (y[1][1] - y[1][0]) - (x[1][1] - x[1][0]))[0]?.[0] || s.fam || 'red';
    const f = fam().filter((e) => inWidth(e) && !e.partial); if (!get(s.a) || get(s.a).none) { s.a = f[0]?.id || ''; s.auto.a = true; } if (!get(s.b) || get(s.b).none || s.b === s.a) { s.b = f.filter((e) => e.id !== s.a).at(-1)?.id || ''; s.auto.b = true; }
    if (get(s.a) && get(s.b) && mid(get(s.a)) > mid(get(s.b))) [s.a, s.b] = [s.b, s.a];
  }

  // ---------- Comparator ----------
  const MODES = [['side', 'Side by side'], ['swipe', 'Swipe'], ['blink', 'Blink'], ['diff', 'Difference'], ['play', 'Play all']];
  function drawBar() { fill(bar, h('div', { class: 'tabs small', role: 'group', 'aria-label': 'How to compare' }, MODES.map(([m, t]) => h('button', { 'aria-pressed': String(m === s.mode), onclick: () => { s.mode = m; store.set('tlmode', m); stop(); drawBar(); drawStage(); } }, t))), h('label', { class: 'gain' }, 'Faint detail', h('input', { type: 'range', id: 'tg', min: '-2', max: '1', step: '0.1', value: String(-Math.log10(s.gain) || 0), oninput: (e) => { s.gain = 10 ** -e.target.value; drawStage(true); } }))); }
  const stop = () => { clearInterval(timer); clearTimeout(timer); timer = 0; s.playing = false; };
  const marks = () => h('svg:svg', { viewBox: `0 0 ${N} ${N}`, class: 'marks', 'aria-hidden': 'true' }, res.items.slice(0, 12).map((it, i) => { const c = s.hot < 0 || s.hot === i ? 'mkc' : 'mkc off'; return h('svg:g', { class: c }, it.from && [h('svg:line', { x1: it.from.x, y1: it.from.y, x2: it.x, y2: it.y }), h('svg:circle', { cx: it.from.x, cy: it.from.y, r: 7, class: 'was' })], h('svg:circle', { cx: it.x, cy: it.y, r: 9 }), h('svg:text', { x: it.x + (it.x > N - 30 ? -12 : 12), y: it.y - 8, 'text-anchor': it.x > N - 30 ? 'end' : 'start' }, String(i + 1))); }));
  const picture = (r, cls) => { const c = h('canvas', { class: cls, role: 'img', 'aria-label': `${r.e.telescope}, ${when(r.e)}` }); paint(c, r.z, stretch(r.top, s.gain), /^r\d/.test(r.e.family) ? INFERNO : GREY); return c; };
  const label = (e, side) => h('figcaption', null, h('b', null, when(e)), h('span', null, `${e.telescope}, ${e.filter}`), side && h('small', null, side));
  function drawStage(keep) {
    if (!res) return; if (!keep) stop(); const { A, B } = res, frame = (kids, cap) => h('figure', { class: 'frame' }, h('div', { class: 'pic1' }, kids), cap);
    if (s.mode === 'side') return fill(stage, h('div', { class: 'two' }, frame([picture(A), marks()], label(A.e, 'Before')), frame([picture(B), marks()], label(B.e, 'After'))));
    if (s.mode === 'diff') { const c = h('canvas', { role: 'img', 'aria-label': 'Difference image' }); paint(c, res.diff, both, DIVERGE); return fill(stage, h('div', { class: 'one' }, frame([c, marks()], h('figcaption', { class: 'legend' }, h('span', null, h('i', { style: { '--c': '#e76624' } }), `Brighter ${inOn(B.e, A.e)}`), h('span', null, h('i', { style: { '--c': '#338ced' } }), `Brighter ${inOn(A.e, B.e)}`), h('small', null, res.linear ? 'Images were matched in brightness and sharpness first.' : 'Plates and pictures do not record brightness evenly, so bright stars leave residue.'))))); }
    if (s.mode === 'swipe') { const top = picture(B, 'over1'), line = h('div', { class: 'line' }), r = h('input', { type: 'range', id: 'ts', min: '0', max: '100', value: '50', 'aria-label': 'Swipe between the two dates', oninput: () => set(+r.value) }), box = h('div', { class: 'pic1' }, picture(A), top, line, marks()), set = (v) => { top.style.clipPath = `inset(0 0 0 ${v}%)`; line.style.left = `${v}%`; }; const drag = (e) => { const b = box.getBoundingClientRect(); r.value = String(Math.max(0, Math.min(100, ((e.clientX - b.left) / b.width) * 100))); set(+r.value); }; box.addEventListener('pointerdown', (e) => { box.setPointerCapture(e.pointerId); drag(e); }); box.addEventListener('pointermove', (e) => e.buttons && drag(e)); set(50); return fill(stage, h('div', { class: 'one' }, h('figure', { class: 'frame' }, box, r, h('div', { class: 'ends' }, label(A.e), label(B.e))))); }
    if (s.mode === 'blink') { const top = picture(B, 'over1'), cap = h('div'), btn = h('button', { class: 'btn', onclick: () => { if (timer) { stop(); btn.textContent = 'Resume'; } else start(); } }, 'Pause'), flip = () => { on = !on; top.style.opacity = on ? 1 : 0; fill(cap, label(on ? B.e : A.e, on ? 'After' : 'Before')); }; let on = false; const start = () => { btn.textContent = 'Pause'; timer = setInterval(flip, 700); }; fill(stage, h('div', { class: 'one' }, h('figure', { class: 'frame' }, h('div', { class: 'pic1' }, picture(A), top, marks()), cap, h('div', { class: 'row' }, btn, h('button', { class: 'btn', onclick: () => { stop(); btn.textContent = 'Resume'; flip(); } }, 'Flip'))))); flip(); if (matchMedia('(prefers-reduced-motion: reduce)').matches) btn.textContent = 'Resume'; else start(); return; }
    play();
  }
  async function play() {
    const mine = run, set = fam().filter(inWidth), c = h('canvas', { role: 'img', 'aria-label': 'Time-lapse' }), cap = h('div'), slide = h('input', { type: 'range', id: 'tp', min: '0', max: String(Math.max(0, set.length - 1)), value: '0', 'aria-label': 'Frame', oninput: () => { stop(); btn.textContent = 'Play'; at(+slide.value); } }), frames = [], btn = h('button', { class: 'btn', onclick: () => { if (timer) { stop(); btn.textContent = 'Play'; } else start(); } }, 'Play'), state = h('span', { class: 'dim', role: 'status' });
    fill(stage, h('div', { class: 'one' }, h('figure', { class: 'frame' }, h('div', { class: 'pic1' }, c), cap, slide, h('div', { class: 'row' }, btn, state))));
    const at = (i) => { const f = frames[i]; if (!f) return; slide.value = String(i); paint(c, f.z, stretch(f.top, s.gain), /^r\d/.test(f.e.family) ? INFERNO : GREY); fill(cap, label(f.e)); }, start = () => { btn.textContent = 'Pause'; timer = setInterval(() => at((+slide.value + 1) % frames.length), 900); };
    let base = null, done = 0, skipped = 0;
    for (let i = 0; i < set.length; i += 3) {
      await Promise.all(set.slice(i, i + 3).map(async (e) => { try { const f = await load(e), z = normalise(resample(f.img, s.t.ra, s.t.dec, fov(), N)); if (!z || z.filled < 0.3) throw new Error('empty'); frames.push({ ...z, e, f }); } catch { skipped++; } done++; }));
      if (mine !== run || s.mode !== 'play' || gone) return;
      frames.sort((x, y) => mid(x.e) - mid(y.e)); slide.max = String(Math.max(0, frames.length - 1)); state.textContent = done < set.length ? `Loading ${done} of ${set.length}…` : `${frames.length} frames${skipped ? `, ${skipped} unavailable` : ''}`; if (frames.length && !timer) at(Math.min(+slide.value, frames.length - 1));
    }
    if (!frames.length) return fill(stage, h('p', { class: 'note' }, 'None of these images arrived. Try again in a minute.'));
    base = sources(frames[0].z, N); for (const f of frames.slice(1)) { const o = offset(base, sources(f.z, N)); if (o) Object.assign(f, normalise(resample(f.f.img, s.t.ra, s.t.dec, fov(), N, [-o.dx, -o.dy])) || {}); }
    if (mine === run && s.mode === 'play' && !gone && frames.length > 1 && !matchMedia('(prefers-reduced-motion: reduce)').matches) start();
  }
  function drawFound() {
    if (!res) return; const { A, B, items } = res, years = mid(B.e) - mid(A.e), px = (fov() * 3600) / N, max = 12;
    const say = (i) => (i.kind === 'moved' ? `${n(i.px * px, i.px * px < 10 ? 1 : 0)}″${years > 0.5 ? `, or ${((i.px * px) / years).toFixed(2)}″ a year` : ''}` : i.kind === 'new' ? `Not there ${inOn(A.e, B.e)}` : i.kind === 'gone' ? `Not there ${inOn(B.e, A.e)}` : `By a factor of ${(10 ** (i.mag / 2.5)).toFixed(1)}`);
    const quietNote = res.picture ? `${[A, B].find((x) => x.e.telescope === 'Hubble') ? 'Hubble’s' : 'These'} images arrive here as processed pictures, not raw measurements, so Deepfield does not judge changes in them. Blink, swipe or play them and compare by eye.` : res.thin ? 'The two images share too few sources for an automatic check. Blink or swipe between them and judge by eye.' : !items.length ? `Nothing bright changed between ${tell(A.e, B.e)} and ${tell(B.e, A.e)}.` : null;
    fill(found, h('h2', null, res.picture ? 'Compare by eye' : res.thin ? 'What changed' : items.length ? `${n(items.length)} possible ${items.length === 1 ? 'change' : 'changes'}` : 'No change found'), quietNote && h('p', null, quietNote),
      items.length > 0 && h('ol', null, items.slice(0, max).map((it, i) => { const [ra, dec] = gridSky(s.t.ra, s.t.dec, fov(), N, it.x, it.y), hot = (v) => { s.hot = v; for (const m of stage.querySelectorAll('.marks')) [...m.children].forEach((g, k) => g.setAttribute('class', v < 0 || v === k ? 'mkc' : 'mkc off')); }; return h('li', { onmouseenter: () => hot(i), onmouseleave: () => hot(-1) }, h('b', null, VERB[it.kind]), h('span', null, say(it)), h('small', { class: 'num' }, `${hms(ra)}  ${dms(dec)}`), h('div', { class: 'row' }, h('a', { class: 'link', href: `#/sky?${new URLSearchParams({ t: `${VERB[it.kind]} source`, ra: ra.toFixed(5), dec: dec.toFixed(5), fov: Math.min(0.1, fov()), k: `${tell(A.e, B.e)} to ${tell(B.e, A.e)}` })}` }, 'See in the sky'), h('button', { class: 'link', onclick: (e) => { tags.add({ name: `${VERB[it.kind]} ${tell(A.e, B.e)} to ${tell(B.e, A.e)}`, ra, dec, labels: ['change', it.kind], note: `${say(it)}. ${A.e.telescope} against ${B.e.telescope}.` }); e.target.textContent = 'Tagged'; e.target.disabled = true; } }, 'Tag'))); })),
      items.length > max && h('p', { class: 'dim' }, `The strongest ${max} are marked. So many usually means the images differ in depth or colour.`),
      h('p', { class: 'dim' }, [!res.thin && !res.picture && `${n(res.pairs)} sources match in both${res.shift ? `, lined up to ${res.shift.arcsec < 0.05 ? 'better than 0.05' : res.shift.arcsec.toFixed(2)}″ before correction` : ''}. `, A.e.family !== B.e.family ? 'These two were taken in different colours, so expect differences. ' : '', [A, B].filter((x) => x.filled < 0.9).map((x) => `The ${tell(x.e, x === A ? B.e : A.e)} image covers only ${Math.round(x.filled * 100)}% of this field. `), items.length ? 'Check each one by eye: image flaws, asteroids and satellites can look like changes.' : '']));
  }

  // ---------- Pick dates ----------
  function drawStrip() {
    const c = {}; for (const e of list) if (!e.none && inWidth(e)) c[e.family] = (c[e.family] || 0) + 1; const fams = Object.entries(c).filter(([f, k]) => k > 1 || f === s.fam).sort((x, y) => y[1] - x[1]), set = fam().filter(inWidth), wide = list.filter((e) => e.family === s.fam && !inWidth(e)).length;
    fill(strip, h('div', { class: 'split' }, h('h2', null, 'Images to compare'), h('p', { class: 'dim', role: 'status' }, waiting ? `${waiting} ${waiting === 1 ? 'archive' : 'archives'} still answering` : missing.length ? `No answer from ${missing.join(', ')}` : '')), h('label', { class: 'famsel' }, 'Colour of light ', h('select', { id: 'tf', onchange: (e) => { s.fam = e.target.value; s.a = s.b = ''; choose(); drawStrip(); drawChart(); compare(); } }, fams.map(([f, k]) => h('option', { value: f, selected: f === s.fam }, `${famName(f, names)} (${k})`)))),
      set.length ? h('div', { class: 'epochs' }, set.map((e) => h('div', { class: e.id === s.a || e.id === s.b ? 'ep on' : 'ep' }, h('b', null, when(e)), h('span', null, e.telescope), h('small', null, `${e.filter}${e.partial ? `, covers ${Math.round(e.partial * 100)}% of the field` : e.of > 1 ? `, best of ${n(e.of)} that year` : ''}`), h('div', { class: 'row' }, [['a', 'Before'], ['b', 'After']].map(([k, t]) => h('button', { 'aria-pressed': String(s[k] === e.id), onclick: () => { const o = k === 'a' ? 'b' : 'a'; if (s[o] === e.id) s[o] = s[k]; s[k] = e.id; s.auto[k] = false; drawStrip(); drawChart(); compare(); } }, t))), e.of > 1 && /^(ztf|ptf|ps1|skym|hla):/.test(e.id) && h('button', { class: 'link', onclick: (x) => more(e, x.target) }, `All of ${Math.floor(e.from)}`)))) : h('p', { class: 'note' }, waiting ? 'Looking…' : 'No images in this colour here.'),
      wide > 0 && h('p', { class: 'dim' }, `${n(wide)} more ${wide === 1 ? 'image needs' : 'images need'} a narrower field of view.`));
  }
  async function more(e, btn) {
    const src = { ztf: 'ztf', ptf: 'ptf', ps1: 'ps1', skym: 'skymapper', hla: 'hubble' }[e.id.split(':')[0]]; if (btn) { btn.textContent = 'Loading…'; btn.disabled = true; }
    try { const d = await api('epochs', { source: src, ra: s.t.ra, dec: s.t.dec, year: Math.floor(e.from) }, ctl.signal); const have = new Set(list.map((x) => x.id)); for (const x of list) if (x.telescope === e.telescope && Math.floor(x.from) === Math.floor(e.from)) x.of = 1; list.push(...d.items.filter((x) => !have.has(x.id))); drawStrip(); drawChart(); } catch (x) { if (btn && x.name !== 'AbortError') { btn.textContent = 'Failed, try again'; btn.disabled = false; } }
  }

  // ---------- Every observation on one time axis ----------
  function drawChart() {
    const rows = new Map(), put = (k, x) => (rows.get(k) || rows.set(k, []).get(k)).push(x);
    for (const r of records) if (r.start) put(r.mission, { x: +r.start.slice(0, 4) + (+r.start.slice(5, 7) - 0.5) / 12, band: r.band, r }); for (const e of list) if (!e.none) put(e.telescope, { x: mid(e), e, a: e.merged ? e.from : 0, z: Math.min(e.to, NOW) });
    const keys = [...rows].map(([k, v]) => [k, v, Math.min(...v.map((q) => q.x))]).sort((p, q) => p[2] - q[2]), W = Math.max(320, chart.clientWidth || 900), L = W < 600 ? 118 : 210, R = 14, H = keys.length * 22 + 34, x0 = 1948, x1 = Math.ceil(NOW) + 0.5, px = (v) => L + ((v - x0) / (x1 - x0)) * (W - L - R), sv = (t, p, ...c) => h(`svg:${t}`, p, ...c);
    const dated = records.filter((r) => r.start).length, tip = h('div', { class: 'tip', hidden: true }), year = (ev, el) => { const b = el.getBoundingClientRect(); return Math.max(x0, Math.min(x1, x0 + ((ev.clientX - b.left) * (W / b.width) - L) / (W - L - R) * (x1 - x0))); };
    const point = (p) => { const over = (t, u) => { fill(tip, h('div', null, h('b', null, t)), h('div', null, h('span', null, u))); tip.hidden = false; }, out = () => { tip.hidden = true; }; return p.e ? sv('path', { d: `M0 -6L6 0L0 6L-6 0Z`, transform: `translate(${px(p.x)} ${p.y})`, class: p.e.id === s.a || p.e.id === s.b ? 'dia on' : 'dia', onmouseenter: () => over(when(p.e), `${p.e.telescope}, ${p.e.filter}. Comparable image`), onmouseleave: out }) : sv('circle', { cx: px(p.x), cy: p.y, r: 3.2, fill: BANDS[p.band]?.[1] || '#999', opacity: 0.7, onmouseenter: () => over(day(p.r.start), `${p.r.target || p.r.id}, ${p.r.instrument || p.r.mission}`), onmouseleave: out }); };
    const svg = sv('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, class: 'lanes', role: 'img', 'aria-label': 'When each telescope observed this place' }, sv('rect', { x: px(Math.max(x0, s.lo)), y: 0, width: Math.max(1, px(Math.min(x1, s.hi)) - px(Math.max(x0, s.lo))), height: H - 26, class: 'win' }),
      Array.from({ length: 9 }, (_, i) => 1950 + i * 10).filter((y) => y < x1).map((y) => [sv('line', { x1: px(y), x2: px(y), y1: 0, y2: H - 26, class: 'gl' }), (W > 600 || y % 20 === 10) && sv('text', { x: px(y), y: H - 8, class: 'ax', 'text-anchor': 'middle' }, String(y))]),
      keys.map(([k, v], i) => { const y = i * 22 + 12; return sv('g', null, sv('text', { x: L - 10, y: y + 4, class: 'ax lane', 'text-anchor': 'end' }, k.length > (W < 600 ? 16 : 30) ? `${k.slice(0, W < 600 ? 15 : 29)}…` : k), v.filter((p) => p.a).map((p) => sv('line', { x1: px(p.a), x2: px(p.z), y1: y, y2: y, class: 'span' })), v.filter((p) => !p.e).map((p) => point({ ...p, y })), v.filter((p) => p.e).map((p) => point({ ...p, y }))); }));
    let from = null; svg.addEventListener('pointerdown', (e) => { from = year(e, svg); svg.setPointerCapture(e.pointerId); }); svg.addEventListener('pointerup', (e) => { if (from === null) return; const to = year(e, svg); if (Math.abs(to - from) > 0.7) { s.lo = Math.floor(Math.min(from, to)); s.hi = Math.ceil(Math.max(from, to)); s.shown = 40; drawChart(); drawRecords(); } from = null; }); svg.addEventListener('pointermove', (e) => { const b = chart.getBoundingClientRect(); tip.style.left = `${Math.min(e.clientX - b.left + 14, W - 240)}px`; tip.style.top = `${e.clientY - b.top + 12}px`; });
    const pick = (lo, hi) => { s.lo = lo; s.hi = hi; s.shown = 40; drawChart(); drawRecords(); }, end = Math.ceil(NOW), eras = [['All years', 1949, end], ['Before 1990', 1949, 1990], ['1990s', 1990, 2000], ['2000s', 2000, 2010], ['2010s', 2010, 2020], ['2020s', 2020, end]], num = (id, k) => h('input', { type: 'number', id, min: '1949', max: String(end), value: String(s[k]), onchange: (e) => { const v = Math.max(1949, Math.min(end, Math.round(+e.target.value) || (k === 'lo' ? 1949 : end))); pick(k === 'lo' ? Math.min(v, s.hi - 1) : s.lo, k === 'hi' ? Math.max(v, s.lo + 1) : s.hi); } });
    fill(chart, h('h2', null, 'Everything ever observed here'), h('p', { class: 'dim' }, `${n(dated)} dated observations${recWait ? `, ${recWait} archives still answering` : ''}. Diamonds are images you can compare. Drag across the years to narrow the list.`), h('div', { class: 'split' }, h('div', { class: 'tabs small', role: 'group', 'aria-label': 'Period' }, eras.map(([t, a, b]) => h('button', { 'aria-pressed': String(s.lo === a && s.hi === b), onclick: () => pick(a, b) }, t))), h('div', { class: 'pager' }, h('label', null, 'From ', num('tlo', 'lo')), h('label', null, 'to ', num('thi', 'hi')))), keys.length ? svg : loading('Asking every archive…'), tip);
  }
  function drawRecords() {
    const set = records.filter((r) => r.start && +r.start.slice(0, 4) >= s.lo && +r.start.slice(0, 4) < s.hi + (s.hi >= NOW ? 1 : 0)).sort((x, y) => x.start.localeCompare(y.start)), undated = records.length - records.filter((r) => r.start).length, max = s.shown || 40;
    fill(recs, h('h3', null, `${n(set.length)} observations from ${s.lo} to ${s.hi}`), set.length ? h('div', { class: 'scroll' }, h('table', { class: 'res' }, h('thead', null, h('tr', null, ['Date', 'Telescope', 'Instrument', 'Target', 'Exposure', ''].map((t) => h('th', null, t)))), h('tbody', null, set.slice(0, max).map((r) => h('tr', null, h('td', null, day(r.start)), h('td', null, swatch(r.band), ` ${r.mission}`), h('td', null, [r.instrument, r.filter].filter(Boolean).join(', ').slice(0, 40)), h('td', null, String(r.target || r.id).slice(0, 34)), h('td', { class: 'num' }, expo(r.exposure) || '–'), h('td', null, ext(r.page, 'Archive'), r.page && r.product ? ' · ' : '', ext(r.product, 'Data'))))))) : h('p', { class: 'note' }, recWait ? 'Still asking…' : 'Nothing was observed here in these years.'), set.length > max && h('button', { class: 'btn wide', onclick: () => { s.shown = max + 100; drawRecords(); } }, 'Show more'), undated > 0 && h('p', { class: 'dim' }, `${n(undated)} more records carry no date, including AstroSat’s published catalogues.`));
  }

  // ---------- Start ----------
  async function begin() {
    ctl?.abort(); ctl = new AbortController(); stop(); run++; const { signal } = ctl; list = []; records = []; missing = []; cache = new Map(); res = null; s.lo = 1949; s.hi = Math.ceil(NOW); s.shown = 40; width.value = String(WIDTHS.reduce((p, q) => (Math.abs(Math.log(q[0] / s.w)) < Math.abs(Math.log(p[0] / s.w)) ? q : p))[0]);
    const { ra, dec } = s.t, want = [s.a, s.b].filter(Boolean); q.value = ''; q.placeholder = s.t.name; fill(head, h('div', { class: 'where' }, h('h2', null, s.t.name), h('p', { class: 'dim' }, `${hms(ra)}, ${dms(dec)}`), h('a', { class: 'link', href: `#/sky?${new URLSearchParams({ t: s.t.name, ra, dec, fov: Math.max(0.02, fov()) })}` }, 'See it in the sky')));
    waiting = SOURCES.length; drawBar(); drawStrip(); fill(stage, loading('Finding dated images of this place…')); fill(found);
    // Start when every archive has answered, or sooner once the images asked for by name are in. One slow archive must not hold things up.
    let started = false; const go1 = () => { if (started || gone || signal.aborted) return; started = true; choose(); drawStrip(); drawChart(); compare(); }, have = () => want.every((id) => get(id)), first = () => { if (!waiting || (want.length === 2 && have())) go1(); };
    const year = Number(s.y) || 0; if (year) more({ id: want[1] || want[0] || 'ztf:', from: year, telescope: '' }, null).then(first);
    for (const src of SOURCES) api('epochs', { source: src, ra, dec, fov: fov() }, signal).then((d) => { const seen = new Set(list.map((e) => e.id)); list.push(...d.items.filter((e) => !seen.has(e.id))); }, (e) => { if (e.name !== 'AbortError') missing.push({ ps1: 'Pan-STARRS', ptf: 'PTF', ztf: 'ZTF', plates: 'the plate archive', skymapper: 'SkyMapper', hubble: 'Hubble', merged: 'the survey list' }[src]); }).then(() => { if (signal.aborted || gone) return; waiting--; if (started) { drawStrip(); drawChart(); } first(); });
    setTimeout(() => { if (list.length > 1 && have()) go1(); }, 12000); setTimeout(() => { if (list.length > 1) go1(); }, 26000);
    drawChart(); fill(recs); const archives = await api('archives').catch(() => []); recWait = archives.length; let due = 0;
    for (const a of archives) api('observe', { archive: a.id, ra, dec, r: Math.min(0.2, Math.max(0.005, fov() / 2)) }, signal).then((d) => records.push(...d.rows), () => {}).then(() => { if (signal.aborted || gone) return; recWait--; if (!due) due = setTimeout(() => { due = 0; if (!gone && !signal.aborted) { drawChart(); if (!recs.contains(document.activeElement)) drawRecords(); } }, 300); });
  }
  function read(p) {
    const ra = Number(p.get('ra')), dec = Number(p.get('dec')), ok = p.has('ra') && ra >= 0 && ra < 360 && Math.abs(dec) <= 90, [, t, r0, d0, w0, f0, a0, b0, y0] = EXAMPLES[0];
    s.t = ok ? { name: p.get('t') || `${ra}, ${dec}`, ra, dec } : { name: t, ra: r0, dec: d0 }; s.w = ok ? Math.max(0.2, Math.min(60, Number(p.get('w')) || 10)) : w0; s.fam = ok ? p.get('f') || '' : f0; s.a = ok ? p.get('a') || '' : a0; s.b = ok ? p.get('b') || '' : b0; s.auto = { a: !s.a, b: !s.b }; s.y = ok ? p.get('y') || '' : y0;
  }
  names = await api('families').catch(() => ({})); read(params); begin();
  let wide = 0; const ro = new ResizeObserver(() => { if (Math.abs(chart.clientWidth - wide) > 4) { wide = chart.clientWidth; drawChart(); } }); ro.observe(chart);
  return { update(p) { read(p); begin(); }, leave() { gone = true; ctl?.abort(); stop(); ro.disconnect(); } };
}
