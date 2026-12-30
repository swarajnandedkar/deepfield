// One patch of sky through time: every dated image and observation, a blink comparator, automatic change finding,
// filters, a time-lapse that can play the change from frame to frame, and brightness measured over time.
import { h, fill, api, store, n, day, BANDS, swatch, ext, expo, failure, loading } from './dom.js';
import { resample, gridSky, project } from './wcs.js';
import { N, NOW, SOURCES, SOURCE_NAMES, inWidth as fits, when, mid, short, famName, tell, inOn, fetchEpoch } from './epochs.js';
import { study, normalise, sources, offset, pairUp, strongest, skyNoise, lightCurve, widthAt, starWidth, tooSharp } from './changes.js';
import * as filt from './filters.js';
import { plot, table, save, toCsv, INK } from './charts.js';
import { hms, dms } from './astro.js';
import * as tags from './tags.js';

const WIDTHS = [[0.2, '12″'], [0.6, '36″'], [2, '2′'], [5, '5′'], [10, '10′'], [14, '14′'], [30, '30′'], [60, '1°']];
const EXAMPLES = [
  ['A supernova appears', 'SN 2023ixf in M 101', 210.9107, 54.3117, 10, 'red', 'ztf:2023/0122/392431/ztf_20230122392431_000792_zr_c07_o_q2_sciimg.fits', 'ztf:2023/0602/270313/ztf_20230602270313_001794_zr_c14_o_q1_sciimg.fits', 2023],
  ['A star on the move', 'Barnard’s Star', 269.4521, 4.66, 14, 'red', 'dss:poss1_red', ''], ['An echo of light', 'V838 Monocerotis', 106.017, -3.8474, 2, 'hst-f814w', '', ''], ['A supernova’s ring', 'SN 1987A', 83.8667, -69.2697, 0.2, 'hst-f502n', '', ''],
  ['An exploding star’s cloud', 'Eta Carinae', 161.265, -59.6845, 0.6, 'hst-f658n', '', ''], ['The radio sky, 25 years on', 'NVSS and ASKAP', 150.1, 12, 60, 'r1400', '', ''],
];
function paint(canvas, z, scale, colours, invert) {
  canvas.width = canvas.height = N; const g = canvas.getContext('2d'), im = g.createImageData(N, N);
  filt.render(z, scale, colours, invert, im.data); g.putImageData(im, 0, 0);
}
const stretch = (top, gain) => { const hi = Math.max(8, top * gain), k = Math.asinh(hi / 3); return (v) => Math.asinh(Math.max(0, v - 0.5) / 3) / k; };
const both = (v) => 0.5 + Math.asinh(v / 5) / Math.asinh(40) / 2;
const VERB = { new: 'Appeared', gone: 'Vanished', moved: 'Moved', brighter: 'Brightened', fainter: 'Faded' };

// ---------- Small pure helpers for the time-lapse (tested in test/lab.test.mjs) ----------

/** Most frames one time-lapse plays. Each is a download of a megabyte or two and a tenth of a second of arithmetic. */
export const MAX_FRAMES = 48;
// A survey stacked over several years has no single date: it counts as inside a date range when its years overlap it.
const firstDay = (e) => e.date || `${Math.floor(e.from)}-01-01`, lastDay = (e) => e.date || `${Math.floor(Math.min(e.to, NOW))}-12-31`;
/**
 * Which frames to play. all: entries in date order; only: { tel, from, to } with '' for "any" and dates as YYYY-MM-DD.
 * Returns { chosen, set, left, tels }: chosen passes the narrowing, set is what plays (at most max, spread evenly through
 * chosen, always with its first and last), left is what was dropped to fit, tels the telescopes on offer with their counts.
 */
export function chooseFrames(all, only = {}, max = MAX_FRAMES) {
  const tels = [...all.reduce((m, e) => m.set(e.telescope, (m.get(e.telescope) || 0) + 1), new Map())];
  const chosen = all.filter((e) => (!only.tel || e.telescope === only.tel) && (!only.from || lastDay(e) >= only.from) && (!only.to || firstDay(e) <= only.to));
  if (chosen.length <= max) return { chosen, set: chosen, left: [], tels };
  const keep = new Set(Array.from({ length: max }, (_, i) => Math.round((i * (chosen.length - 1)) / (max - 1))));
  return { chosen, set: chosen.filter((_, i) => keep.has(i)), left: chosen.filter((_, i) => !keep.has(i)), tels };
}
/** Compass direction of a step on the grid, where up is north and left is east. */
export const compass = (dx, dy) => ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'][((Math.round(Math.atan2(-dx, -dy) / (Math.PI / 4)) % 8) + 8) % 8];
/** Height of a frame's bar, 0 to 1, from the signal-to-noise ratio of its strongest candidate. Each doubling adds the same height. */
export const barHeight = (snr) => (snr > 0 ? Math.max(0.15, Math.min(1, Math.log(snr / 6) / Math.log(500))) : 0);
/** Days since 1970 for an entry, for the time axis. A stacked survey sits at the middle of its years. */
export const dayNumber = (e) => (e.date ? Date.parse(`${e.date}T00:00:00Z`) / 864e5 : (mid(e) - 1970) * 365.2425);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** Tick marks for a time axis in days since 1970: years for long spans, months for medium ones, days for short ones. Returns [[value, text]]. */
export function dateTicks(lo, hi, want = 6) {
  const span = Math.max(1, hi - lo), a = new Date(lo * 864e5), out = [], nice = (v, steps) => steps.find((k) => k >= v) || steps.at(-1);
  if (span > 900) { const step = nice(span / 365.25 / want, [1, 2, 5, 10, 20, 50]); for (let y = Math.ceil(a.getUTCFullYear() / step) * step; Date.UTC(y, 0, 1) / 864e5 <= hi; y += step) if (Date.UTC(y, 0, 1) / 864e5 >= lo) out.push([Date.UTC(y, 0, 1) / 864e5, String(y)]); return out; }
  if (span > 70) {
    const step = nice(span / 30.44 / want, [1, 2, 3, 6, 12]);
    const at = (m) => Date.UTC(Math.floor(m / 12), m % 12, 1) / 864e5;
    for (let m = Math.ceil((a.getUTCFullYear() * 12 + a.getUTCMonth()) / step) * step; at(m) <= hi; m += step) if (at(m) >= lo) out.push([at(m), `${MONTHS[m % 12]}${m % 12 === 0 || !out.length ? ` ${Math.floor(m / 12)}` : ''}`]);
    return out;
  }
  const step = nice(span / want, [1, 2, 5, 7, 14]);
  for (let d = Math.ceil(lo / step) * step; d <= hi; d += step) { const t = new Date(d * 864e5); out.push([d, `${t.getUTCDate()} ${MONTHS[t.getUTCMonth()]}`]); }
  return out;
}
const SPEEDS = [['Slow', 1600], ['Normal', 900], ['Fast', 450], ['Fastest', 180]];
const VIEWS = [['img', 'Images'], ['first', 'Change since the first image'], ['prev', 'Change since the previous image']];
const rest = () => new Promise((ok) => { setTimeout(ok, 0); });   // hand the page back to the browser between heavy steps
const arc = (v) => (v >= 90 ? `${(v / 60).toFixed(1)}′` : `${v < 10 ? v.toFixed(1) : Math.round(v)}″`);
const plural = (k, one, many = `${one}s`) => `${n(k)} ${k === 1 ? one : many}`;

export async function show(root, params) {
  const s = { t: null, w: 14, fam: '', a: '', b: '', mode: store.get('tlmode', 'side'), gain: 1, lo: 1949, hi: Math.ceil(NOW), hot: -1, playing: false, auto: { a: true, b: true },
    filters: filt.tidy(store.get('tlfilters', [])), view: VIEWS.some(([v]) => v === store.get('tlview')) ? store.get('tlview') : 'img', speed: SPEEDS.some(([, v]) => v === store.get('tlspeed')) ? store.get('tlspeed') : 900, only: { tel: '', from: '', to: '' } };
  let list = [], records = [], names = {}, ctl = null, res = null, cache = new Map(), waiting = 0, timer = 0, gone = false, run = 0, recWait = 0, missing = [], playRun = 0, player = null, due = 0;
  const q = h('input', { type: 'search', id: 'tq', placeholder: 'Object name or coordinates', 'aria-label': 'Go to an object' }), msg = h('p', { class: 'err', role: 'alert' }), head = h('div'), stage = h('div', { class: 'stagebox' }), bar = h('div', { class: 'tlbar' }), flt = h('div', { class: 'filters' }), found = h('div', { class: 'found', 'aria-live': 'polite' }), strip = h('div'), chart = h('div'), recs = h('div');
  const width = h('select', { id: 'tw', onchange: (e) => go({ w: e.target.value, a: '', b: '' }) }, WIDTHS.map(([v, t]) => h('option', { value: String(v) }, t)));
  root.append(h('section', { class: 'page' }, h('h1', null, 'Timeline'), h('p', { class: 'lede' }, 'The same patch of sky, seen by different telescopes in different years. Pick two dates and Deepfield lines the images up and looks for what changed.'),
    h('form', { class: 'find', onsubmit: async (e) => { e.preventDefault(); const v = q.value.trim(); if (!v) return; msg.textContent = ''; try { const t = await api('resolve', { q: v }); go({ t: t.type === 'Position' ? t.name : v, ra: t.ra.toFixed(5), dec: t.dec.toFixed(5), f: '', a: '', b: '', y: '' }); } catch (x) { msg.textContent = `${x.message}.`; } } }, h('label', null, 'Place', q), h('button', { class: 'btn' }, 'Go'), h('label', null, 'Field of view', width)), msg,
    h('div', { class: 'ideas' }, EXAMPLES.map(([title, t, ra, dec, w, f, a, b, y]) => h('button', { title: t, onclick: () => go({ t, ra, dec, w, f, a, b, y: y || '' }) }, title))), head, h('div', { class: 'compare' }, h('div', null, bar, flt, stage), found), strip, chart, recs));
  const go = (x) => { const p = { t: s.t.name, ra: s.t.ra, dec: s.t.dec, w: s.w, f: s.fam, a: s.a, b: s.b, y: s.y, ...x }; location.hash = `#/timeline?${new URLSearchParams(Object.entries(p).filter(([, v]) => v !== '' && v !== null && v !== undefined))}`; };
  const quiet = () => history.replaceState(null, '', `#/timeline?${new URLSearchParams(Object.entries({ t: s.t.name, ra: s.t.ra, dec: s.t.dec, w: s.w, f: s.fam, a: s.a, b: s.b, y: s.y }).filter(([, v]) => v))}`);
  const get = (id) => list.find((e) => e.id === id), fov = () => s.w / 60, fam = () => list.filter((e) => e.family === s.fam && !e.none).sort((x, y) => mid(x) - mid(y)), inWidth = (e) => fits(e, s.w);

  // ---------- Images ----------
  function load(e) {
    if (cache.has(e.id)) return cache.get(e.id);
    const job = fetchEpoch(e, { ra: s.t.ra, dec: s.t.dec, fov: fov() }, ctl.signal);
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
  function drawBar() { fill(bar, h('div', { class: 'tabs small', role: 'group', 'aria-label': 'How to compare' }, MODES.map(([m, t]) => h('button', { 'aria-pressed': String(m === s.mode), onclick: () => { s.mode = m; store.set('tlmode', m); stop(); drawBar(); drawFilters(); drawStage(); drawFound(); } }, t))), h('label', { class: 'gain' }, 'Faint detail', h('input', { type: 'range', id: 'tg', min: '-2', max: '1', step: '0.1', value: String(-Math.log10(s.gain) || 0), oninput: (e) => { s.gain = 10 ** -e.target.value; repaint(); } }))); }
  const stop = () => { clearInterval(timer); clearTimeout(timer); timer = 0; s.playing = false; };
  // Redraw the pictures once per screen refresh, however fast a slider moves.
  const repaint = () => { if (due) return; due = requestAnimationFrame(() => { due = 0; if (!gone) drawStage(true); }); };

  // ---------- Filters the person stacks up ----------
  // Filters change how a picture is drawn, never what is measured: changes and brightness always come from the unfiltered data.
  // The filtered grid is kept on the object it was made from, and remade only when the stack changes.
  const dressed = (o, z, diff) => { const k = filt.key(s.filters, diff); if (!k) return { z, top: o.top }; const slot = diff ? 'fd' : 'fz'; if (o[slot]?.k !== k) { const out = filt.apply(z, N, s.filters, { diff }), l = diff ? null : filt.level(out); o[slot] = { k, z: out, top: l ? Math.max(12, l.top * l.noise) : 0 }; } return o[slot]; };
  const draw = (c, r) => { const d = dressed(r, r.z, false), l = filt.look(s.filters, /^r\d/.test(r.e.family) ? 'heat' : 'grey'); paint(c, d.z, stretch(d.top, s.gain), l.colours, l.invert); };
  const drawDiff = (c, o, diff) => paint(c, dressed(o, diff, true).z, both, filt.DIVERGE, false);
  function drawFilters(focus) {
    const px = (fov() * 3600) / N, can = filt.addable(s.filters), kind = h('select', { id: 'tfk' }, can.map((k) => h('option', { value: k }, filt.KINDS[k][0])));
    const read = (f) => (f.kind === 'smooth' || f.kind === 'glow' ? arc(f.v * px) : f.kind === 'sharpen' ? `${f.v.toFixed(1)}×` : `${f.v}× the noise`), keep = () => { store.set('tlfilters', s.filters); repaint(); };
    const onDiff = s.mode === 'diff' || (s.mode === 'play' && s.view !== 'img'), idle = (f) => onDiff && f.kind !== 'smooth' && f.kind !== 'faint';
    fill(flt, h('div', { class: 'addf' }, h('label', null, 'Filter', kind), h('button', { class: 'btn', id: 'tfa', disabled: !can.length, onclick: () => { s.filters = filt.add(s.filters, kind.value); keep(); drawFilters(s.filters.findLastIndex((f) => f.kind === kind.value)); } }, 'Add filter'), !can.length && h('small', null, `${filt.MAX_FILTERS} filters is the most that can be stacked.`)),
      s.filters.length > 0 && h('ol', { class: 'frows', 'aria-label': 'Filters, applied from top to bottom' }, s.filters.map((f, i) => {
        const [name, about, label, lo, hi, step] = filt.KINDS[f.kind], out = h('output', null, f.kind === 'colour' || f.kind === 'invert' ? '' : read(f));
        const set = f.kind === 'invert' ? null : f.kind === 'colour' ? h('select', { id: `tf${i}`, onchange: (e) => { f.v = e.target.value; keep(); } }, Object.entries(filt.MAPS).map(([k, [t]]) => h('option', { value: k, selected: k === f.v }, t)))
          : h('input', { type: 'range', id: `tf${i}`, min: String(lo), max: String(hi), step: String(step), value: String(f.v), oninput: (e) => { f.v = +e.target.value; out.textContent = read(f); keep(); } });
        return h('li', { class: idle(f) ? 'idle' : null }, h('div', { class: 'fname' }, h('b', null, name), h('small', null, idle(f) ? 'Not used on difference images' : about)), set && h('label', { class: 'fset' }, h('span', null, label), set, out),
          h('button', { class: 'btn', 'aria-label': `Remove the ${name} filter`, onclick: () => { s.filters = s.filters.filter((x) => x !== f); keep(); drawFilters(-1); } }, 'Remove'));
      })),
      s.filters.length > 0 && h('p', { class: 'dim' }, 'Filters run from top to bottom and change only how the pictures look. Changes and brightness are always worked out from the unfiltered data.'));
    if (focus >= 0) flt.querySelector(`#tf${focus}`)?.focus(); else if (focus === -1) flt.querySelector('#tfa')?.focus();
  }

  const dot = (it, i, cls) => h('svg:g', { class: cls }, it.from && [h('svg:line', { x1: it.from.x, y1: it.from.y, x2: it.x, y2: it.y }), h('svg:circle', { cx: it.from.x, cy: it.from.y, r: 7, class: 'was' })], h('svg:circle', { cx: it.x, cy: it.y, r: 9 }), h('svg:text', { x: it.x + (it.x > N - 30 ? -12 : 12), y: it.y - 8, 'text-anchor': it.x > N - 30 ? 'end' : 'start' }, String(i + 1)));
  const marks = () => h('svg:svg', { viewBox: `0 0 ${N} ${N}`, class: 'marks', 'aria-hidden': 'true' }, res.items.slice(0, 12).map((it, i) => dot(it, i, s.hot < 0 || s.hot === i ? 'mkc' : 'mkc off')));
  const picture = (r, cls) => { const c = h('canvas', { class: cls, role: 'img', 'aria-label': `${r.e.telescope}, ${when(r.e)}` }); draw(c, r); return c; };
  const label = (e, side) => h('figcaption', null, h('b', null, when(e)), h('span', null, `${e.telescope}, ${e.filter}`), side && h('small', null, side));
  const key = (later, earlier) => [h('span', null, h('i', { style: { '--c': '#e76624' } }), `Brighter ${later}`), h('span', null, h('i', { style: { '--c': '#338ced' } }), `Brighter ${earlier}`)];
  function drawStage(keep) {
    if (s.mode === 'play' && keep && player) return player.paint();
    if (!res) return; if (!keep) stop(); const { A, B } = res, frame = (kids, cap) => h('figure', { class: 'frame' }, h('div', { class: 'pic1' }, kids), cap);
    if (s.mode === 'side') return fill(stage, h('div', { class: 'two' }, frame([picture(A), marks()], label(A.e, 'Before')), frame([picture(B), marks()], label(B.e, 'After'))));
    if (s.mode === 'diff') { const c = h('canvas', { role: 'img', 'aria-label': 'Difference image' }); drawDiff(c, res, res.diff); return fill(stage, h('div', { class: 'one' }, frame([c, marks()], h('figcaption', { class: 'legend' }, key(inOn(B.e, A.e), inOn(A.e, B.e)), h('small', null, res.linear ? 'Images were matched in brightness and sharpness first.' : 'Plates and pictures do not record brightness evenly, so bright stars leave residue.'))))); }
    if (s.mode === 'swipe') { const top = picture(B, 'over1'), line = h('div', { class: 'line' }), r = h('input', { type: 'range', id: 'ts', min: '0', max: '100', value: '50', 'aria-label': 'Swipe between the two dates', oninput: () => set(+r.value) }), box = h('div', { class: 'pic1' }, picture(A), top, line, marks()), set = (v) => { top.style.clipPath = `inset(0 0 0 ${v}%)`; line.style.left = `${v}%`; }; const drag = (e) => { const b = box.getBoundingClientRect(); r.value = String(Math.max(0, Math.min(100, ((e.clientX - b.left) / b.width) * 100))); set(+r.value); }; box.addEventListener('pointerdown', (e) => { box.setPointerCapture(e.pointerId); drag(e); }); box.addEventListener('pointermove', (e) => e.buttons && drag(e)); set(50); return fill(stage, h('div', { class: 'one' }, h('figure', { class: 'frame' }, box, r, h('div', { class: 'ends' }, label(A.e), label(B.e))))); }
    if (s.mode === 'blink') { const top = picture(B, 'over1'), cap = h('div'), btn = h('button', { class: 'btn', onclick: () => { if (timer) { stop(); btn.textContent = 'Resume'; } else start(); } }, 'Pause'), flip = () => { on = !on; top.style.opacity = on ? 1 : 0; fill(cap, label(on ? B.e : A.e, on ? 'After' : 'Before')); }; let on = false; const start = () => { btn.textContent = 'Pause'; timer = setInterval(flip, 700); }; fill(stage, h('div', { class: 'one' }, h('figure', { class: 'frame' }, h('div', { class: 'pic1' }, picture(A), top, marks()), cap, h('div', { class: 'row' }, btn, h('button', { class: 'btn', onclick: () => { stop(); btn.textContent = 'Resume'; flip(); } }, 'Flip'))))); flip(); if (matchMedia('(prefers-reduced-motion: reduce)').matches) btn.textContent = 'Resume'; else start(); return; }
    play();
  }

  // ---------- Play all: every frame in turn, what changed in each, and brightness over time ----------
  async function play() {
    const mine = ++playRun, { signal } = ctl, alive = () => mine === playRun && s.mode === 'play' && !gone && !signal.aborted;
    const held = stage.contains(document.activeElement) ? document.activeElement.id : '', px = (fov() * 3600) / N, place = [s.t.ra, s.t.dec, fov(), N];
    stop(); player = null; found.setAttribute('aria-live', 'off');   // the list beside the picture changes with every frame; reading each one out would drown everything else
    const { chosen, set, left, tels } = chooseFrames(fam().filter(inWidth), s.only, MAX_FRAMES), frames = [], lost = [], thin = [], an = { first: null, prev: null }, memo = new Map();
    let cur = null, ready = false, spot = null, picked = false, curve = null, stars = false, ap = 0, done = 0, turn = 0;

    // --- what is on the page ---
    const c = h('canvas', { role: 'img', 'aria-label': 'Time-lapse frame' }), over = h('svg:svg', { viewBox: `0 0 ${N} ${N}`, class: 'marks', 'aria-hidden': 'true' }), big = h('b'), sub = h('span'), count = h('small'), head1 = h('div', { class: 'when', 'aria-live': 'polite' }, big, sub, count);
    const state = h('p', { class: 'dim', role: 'status' }), notes = h('div', { class: 'skips' }), barNote = h('p', { class: 'dim' }), legend = h('figcaption', { class: 'legend' }), curveBox = h('section', { class: 'curve' });
    const slide = h('input', { type: 'range', id: 'tp', min: '0', max: '0', value: '0', 'aria-label': 'Frame', oninput: () => { halt(); show(+slide.value); } }), bars = h('div', { class: 'bars', role: 'group', 'aria-label': 'Strongest possible change in each frame' });
    const btn = h('button', { class: 'btn', id: 'tpp', onclick: () => (s.playing ? halt() : start()) }, 'Play'), toChange = (d) => { for (let i = index() + d; i >= 0 && i < frames.length; i += d) if (result(i)?.items.length) { halt(); return show(i); } };
    const prevB = h('button', { class: 'btn', id: 'tpb', disabled: true, onclick: () => toChange(-1) }, 'Previous change'), nextB = h('button', { class: 'btn', id: 'tpn', disabled: true, onclick: () => toChange(1) }, 'Next change');
    const speed = h('select', { id: 'tpv', onchange: () => { s.speed = +speed.value; store.set('tlspeed', s.speed); if (s.playing) start(); } }, SPEEDS.map(([t, v]) => h('option', { value: String(v), selected: v === s.speed }, t)));
    const pic = h('div', { class: 'pic1 aim', onclick: (e) => { const b = pic.getBoundingClientRect(); aim(((e.clientX - b.left) / b.width) * N - 0.5, ((e.clientY - b.top) / b.height) * N - 0.5, true); } }, c, over);
    const again = (only) => { s.only = { ...s.only, ...only }; play(); }, days = chosen.length ? [firstDay(fam().filter(inWidth)[0] || chosen[0]), lastDay(fam().filter(inWidth).at(-1) || chosen.at(-1))] : ['', ''];
    const date = (id, k) => h('input', { type: 'date', id, value: s.only[k], min: '1949-01-01', max: `${Math.ceil(NOW)}-12-31`, onchange: (e) => again({ [k]: e.target.value }) });
    const chooser = h('fieldset', { class: 'pick' }, h('legend', null, 'Frames to play'),
      h('label', null, 'Telescope', h('select', { id: 'tpt', onchange: (e) => again({ tel: e.target.value }) }, h('option', { value: '' }, `All telescopes (${n(tels.reduce((t, [, k]) => t + k, 0))})`), tels.map(([t, k]) => h('option', { value: t, selected: t === s.only.tel }, `${t} (${n(k)})`)))),
      h('label', null, 'From', date('tpf', 'from')), h('label', null, 'To', date('tpu', 'to')), (s.only.tel || s.only.from || s.only.to) && h('button', { class: 'btn', id: 'tpa', onclick: () => again({ tel: '', from: '', to: '' }) }, 'Show all frames'));
    const views = h('div', { class: 'tabs small wrap', role: 'group', 'aria-label': 'What to play' }, VIEWS.map(([v, t]) => h('button', { id: `tv${v}`, 'aria-pressed': String(v === s.view), onclick: () => { s.view = v; store.set('tlview', v); for (const b of views.children) b.setAttribute('aria-pressed', String(b.id === `tv${v}`)); drawFilters(); if (ready) analyse(); drawBars(); show(index()); } }, t)));
    const fig = h('figure', { class: 'frame player', tabindex: '0', 'aria-label': 'Time-lapse. Left and right arrow keys step through the frames, space plays or pauses, shift with an arrow key moves the measuring spot.', onkeydown: keys },
      head1, pic, slide, bars, barNote, h('div', { class: 'row ctl' }, btn, prevB, nextB, h('label', { class: 'spd' }, 'Speed', speed)), legend,
      h('p', { class: 'dim hintk' }, 'Press any spot on the picture to measure its brightness in every frame. Arrow keys step through the frames and space pauses.'));
    if (!set.length) { fill(stage, h('div', { class: 'lab' }, chooser, h('p', { class: 'note' }, chosen.length || !(s.only.tel || s.only.from || s.only.to) ? 'No images in this colour here yet.' : `No frames match. This colour has images from ${day(days[0])} to ${day(days[1])}: widen the dates or choose another telescope.`))); fill(found); if (held) (stage.querySelector(`#${held}`) || stage.querySelector('#tpt')).focus(); return; }
    fill(stage, h('div', { class: 'lab' }, chooser, views, state, notes, fig, curveBox)); if (held) (stage.querySelector(`#${held}`) || stage.querySelector('#tpt')).focus();

    // --- one frame on screen ---
    const index = () => Math.max(0, frames.indexOf(cur)), which = () => (s.view === 'prev' ? 'prev' : 'first'), result = (i) => an[which()]?.[i] || null, against = (i) => frames[s.view === 'prev' ? i - 1 : 0];
    function paintNow() { const i = index(), r = result(i); if (!cur) return; if (s.view !== 'img' && r?.diff) drawDiff(c, r, r.diff); else draw(c, cur); }
    function drawMarks() {
      const r = result(index()), cross = (p, cls) => h('svg:g', { class: cls }, [[-14, 0, -5, 0], [5, 0, 14, 0], [0, -14, 0, -5], [0, 5, 0, 14]].map(([x1, y1, x2, y2]) => h('svg:line', { x1: p.x + x1, y1: p.y + y1, x2: p.x + x2, y2: p.y + y2 })));
      fill(over, stars && curve?.stars.map((q) => h('svg:rect', { x: q.x - 5, y: q.y - 5, width: 10, height: 10, class: q.used ? 'cmp' : 'cmp no' })), (r?.items || []).slice(0, 12).map((it, i) => dot(it, i, s.hot < 0 || s.hot === i ? 'mkc' : 'mkc off')), spot && cross(spot, 'spot'));
    }
    function show(i) {
      const f = frames[i]; if (!f) return; cur = f; slide.value = String(i); const r = result(i), ref = against(i), diff = s.view !== 'img' && r?.diff;
      big.textContent = when(f.e); sub.textContent = `${f.e.telescope}, ${f.e.filter}`; count.textContent = `Frame ${i + 1} of ${frames.length}${r?.items.length ? `, ${plural(r.items.length, 'possible change')}` : ''}`;
      c.setAttribute('aria-label', `${diff ? 'Change between' : 'Image from'} ${diff ? `${when(ref.e)} and ` : ''}${when(f.e)}, ${f.e.telescope}`);
      paintNow(); drawMarks(); [...bars.children].forEach((b, k) => { b.classList.toggle('cur', k === i); b.tabIndex = k === i ? 0 : -1; });
      fill(legend, diff ? [key(inOn(f.e, ref.e), inOn(ref.e, f.e)), h('small', null, r.linear ? 'Both images were matched in brightness and sharpness before subtracting.' : 'Plates do not record brightness evenly, so bright stars leave residue.')]
        : s.view !== 'img' && h('small', null, !ready ? 'Changes appear here once every frame is in and lined up.' : i === 0 ? (s.view === 'prev' ? 'This is the first image, so there is nothing before it to compare with.' : 'This is the first image. Every later frame is compared with it.') : r?.picture ? 'A processed picture cannot be subtracted, so the picture itself is shown.' : 'Working out the change…'));
      drawSide(i);
    }
    const tip = (i) => { const f = frames[i], r = result(i); return `${when(f.e)}: ${i === 0 ? 'the first image' : !r ? 'not checked yet' : r.picture ? 'a processed picture, not checked' : r.thin ? 'too few stars in common to check' : r.items.length ? `${plural(r.items.length, 'possible change')}, the strongest ${n(strongest(r.items))} times the noise` : 'no change found'}`; };
    function drawBars() {
      fill(bars, frames.map((f, i) => { const r = result(i), st = r ? strongest(r.items) : 0; return h('button', { class: `${i === 0 ? 'ref' : st ? 'hit' : !r || r.picture || r.thin ? 'wait' : ''}${f === cur ? ' cur' : ''}`, style: { '--h': barHeight(st).toFixed(3) }, 'aria-label': tip(i), title: tip(i), tabindex: f === cur ? '0' : '-1', onclick: () => { halt(); show(i); bars.children[i]?.focus(); } }, h('i')); }));
      const hits = frames.filter((_, i) => result(i)?.items.length).length; prevB.disabled = nextB.disabled = !hits;
      barNote.textContent = frames.length < 2 ? '' : `One bar per frame: the taller the bar, the stronger the strongest possible change in that frame, compared with ${s.view === 'prev' ? 'the frame before it' : `the first image (${when(frames[0].e)})`}. ${!an[which()]?.done ? '' : hits ? `${plural(hits, 'frame has', 'frames have')} one.` : 'No frame has one.'}`;
    }
    // --- playing ---
    // While it plays nothing is read out; step by hand and a screen reader hears the date and what was found.
    const halt = () => { stop(); btn.textContent = 'Play'; head1.setAttribute('aria-live', 'polite'); };
    const start = () => { stop(); if (frames.length < 2) return; s.playing = true; btn.textContent = 'Pause'; head1.setAttribute('aria-live', 'off'); const step = () => { timer = setTimeout(() => { show((index() + 1) % frames.length); step(); }, s.speed); }; step(); };
    function keys(e) {
      const t = e.target, d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]; if (t.tagName === 'SELECT' || (t.tagName === 'INPUT' && t.type !== 'range') || e.altKey || e.ctrlKey || e.metaKey) return;
      if (d && e.shiftKey) { e.preventDefault(); const p = spot || { x: N / 2, y: N / 2 }; return aim(p.x + d[0], p.y + d[1], false); }
      if (d && d[0]) { e.preventDefault(); halt(); const i = Math.max(0, Math.min(frames.length - 1, index() + d[0])); show(i); if (bars.contains(t)) bars.children[i]?.focus(); }
      else if (e.key === ' ' && t.tagName !== 'BUTTON') { e.preventDefault(); if (s.playing) halt(); else start(); }
    }
    player = { paint: () => { paintNow(); } };

    // --- the list beside the picture: what changed in this frame ---
    function drawSide(i) {
      const f = frames[i], r = result(i), ref = against(i), items = r?.items || [];
      const hits = r?.hits ? `${plural(r.hits, 'cosmic-ray hit')} on the detector ${r.hits === 1 ? 'was' : 'were'} set aside: sharper than any star in the frame. ` : '';
      const why = i === 0 || !ref ? 'This is the first image. The frames after it are compared with ' + (s.view === 'prev' ? 'the one before each.' : 'it.') : !ready || !r ? 'Still fetching and lining up the frames.' : r.picture ? 'This frame or the one it is compared with is a processed picture, not a raw measurement, so Deepfield does not judge changes in it. Compare by eye.' : r.thin ? 'These two images share too few stars for an automatic check. Judge by eye.' : !items.length ? `Nothing bright changed between ${tell(ref.e, f.e)} and ${tell(f.e, ref.e)}. ${hits}` : null;
      fill(found, h('h2', null, items.length ? plural(items.length, 'possible change') : i === 0 || !r ? when(f.e) : r.picture || r.thin ? 'Compare by eye' : 'No change found'), why && h('p', null, why),
        items.length > 0 && changeList(ref.e, f.e, items, (it) => h('button', { class: 'link', onclick: () => aim(it.x, it.y, false) }, 'Measure brightness')),
        items.length > 0 && h('p', { class: 'dim' }, `Compared with ${when(ref.e)}${s.view === 'prev' ? ', the frame before' : ', the first image'}. ${hits}Check each one by eye: image flaws, cosmic-ray hits, asteroids and satellites can look like changes.`));
    }

    // --- fetch the frames, a few at a time, showing each as it lands ---
    const progress = () => { frames.sort((x, y) => mid(x.e) - mid(y.e)); slide.max = String(Math.max(0, frames.length - 1)); state.textContent = `Fetching frame ${Math.min(done + 1, set.length)} of ${set.length}…`; drawBars(); if (!cur || !s.playing) show(cur ? index() : 0); };
    function drawNotes() {
      const skipped = lost.length + thin.length, names = (l) => l.map((e) => when(e)).join(', ');
      fill(notes, skipped > 0 && h('p', { class: 'warn' }, `${plural(skipped, 'frame')} skipped. `, lost.length > 0 && `${n(lost.length)} did not arrive, because the archive was slow or refused (${names(lost)}). `, thin.length > 0 && `${n(thin.length)} ${thin.length === 1 ? 'covers' : 'cover'} too little of this field (${names(thin)}). `, lost.length > 0 && h('button', { class: 'link', id: 'tpr', onclick: () => play() }, 'Try the missing ones again')),
        left.length > 0 && h('p', { class: 'warn' }, `Playing ${n(set.length)} of ${n(chosen.length)} frames, spread evenly across the dates, to keep this quick. Left out: ${names(left)}. Narrow the dates above to play them.`));
    }
    state.textContent = `Fetching ${plural(set.length, 'frame')}…`; drawNotes();
    const queue = [...set], worker = async () => {
      for (let e; (e = queue.shift());) {
        try { const f = await load(e); if (!alive()) return; const z = normalise(resample(f.img, ...place)); if (!z || z.filled < 0.3) thin.push(e); else frames.push({ ...z, e, f, w: Math.max(1, e.res / px) }); } catch (x) { if (x.name === 'AbortError' || !alive()) return; lost.push(e); }
        done++; progress(); drawNotes(); await rest(); if (!alive()) return;
        // Six failures and nothing to show for it: the archive is down, and waiting out every other frame would take minutes.
        if (!frames.length && lost.length >= 6) lost.push(...queue.splice(0));
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]); if (!alive()) return;
    // Archives shed load with brief refusals, so ask once more, gently, for the few that did not come.
    if (frames.length && lost.length && lost.length <= Math.max(3, set.length / 3)) { queue.push(...lost.splice(0)); done -= queue.length; state.textContent = `Asking again for ${plural(queue.length, 'frame')} that did not arrive…`; await Promise.all([worker(), worker()]); if (!alive()) return; }
    if (!frames.length) { fill(stage, h('div', { class: 'lab' }, chooser, failure(lost.length ? 'None of these images arrived: the archive was slow or refused. Try again in a minute.' : 'None of these images covers enough of this field to play.', lost.length ? () => play() : null))); return fill(found); }

    // --- line every frame up on the first, to a fraction of a pixel ---
    frames[0].src = sources(frames[0].z, N);
    for (let i = 1; i < frames.length; i++) {
      const f = frames[i], seen = sources(f.z, N), o = offset(frames[0].src, seen), z = o && normalise(resample(f.f.img, ...place, [-o.dx, -o.dy]));
      if (z) { Object.assign(f, z, { shift: o, src: seen.map((q) => ({ ...q, x: q.x - o.dx, y: q.y - o.dy })), fz: null }); if (f === cur) paintNow(); } else f.src = seen;
      state.textContent = `Lining up frame ${i + 1} of ${frames.length}…`; await rest(); if (!alive()) return;
    }
    // Each frame's own pixels, reached through its own map of the sky: measuring there avoids the few per cent that resampling to the common grid costs.
    for (const f of frames) { const toPix = project(f.f.img.wcs), dx = f.shift?.dx || 0, dy = f.shift?.dy || 0; f.to = (x, y) => toPix(...gridSky(s.t.ra, s.t.dec, fov(), N, x + dx, y + dy)); }
    ready = true; show(index()); if (frames.length > 1 && !matchMedia('(prefers-reduced-motion: reduce)').matches) start();

    // --- look for changes in every frame, against the first or against the one before ---
    async function analyse() {
      const m = which(); if (an[m] || frames.length < 2) return; const out = an[m] = [null];
      for (let i = 1; i < frames.length; i++) {
        const a = frames[m === 'prev' ? i - 1 : 0], b = frames[i];
        // Processed pictures hide faint light and burn out bright stars, so nothing is judged automatically from them.
        out[i] = a.f.picture || b.f.picture ? { picture: true, items: [] } : pairUp(a.z, b.z, N, { wa: a.w, wb: b.w, linear: a.f.linear && b.f.linear, merged: a.f.merged || b.f.merged });
        // A cosmic ray striking the detector leaves a mark sharper than any star. Something that appears or vanishes and is that sharp is set aside, and counted.
        const hit = (it) => { const f = it.kind === 'new' ? b : it.kind === 'gone' ? a : null; if (!f || !f.f.linear || f.f.merged) return false; const im = f.f.img; f.psf ??= starWidth(im.data, im.w, f.src.filter((q) => q.snr > 30).slice(0, 40).map((q) => f.to(q.x, q.y)), im.h, Number(im.header?.SATURATE) || 0); return tooSharp(widthAt(im.data, im.w, ...f.to(it.x, it.y), im.h), f.psf); };
        const kept = out[i].items.filter((it) => !hit(it)); out[i].hits = out[i].items.length - kept.length; out[i].items = kept;
        if (which() === m) { state.textContent = `Looking for changes: frame ${i + 1} of ${frames.length}…`; if (b === cur) show(i); if (i % 4 === 0) drawBars(); }
        await rest(); if (!alive()) return;
      }
      out.done = true; if (an[which()]?.done) { finish(); drawBars(); show(index()); }
    }
    const finish = () => { const a = frames[0].e, b = frames.at(-1).e, span = `${a.date ? when(a) : a.from} to ${b.date ? when(b) : Math.min(b.to, Math.floor(NOW))}`; state.textContent = frames.length > 1 ? `${plural(frames.length, 'frame')}, ${span}.` : 'Only one frame here, so there is nothing to play. Widen the dates or choose another telescope.'; };
    finish(); await analyse(); if (!alive()) return;
    // Start measuring at the strongest possible change, or at the centre of the field when there is none.
    if (!picked) { let best = null; for (const r of an[which()] || []) for (const it of r?.items || []) if (!best || it.snr > best.snr) best = it; spot = best ? { x: best.x, y: best.y } : { x: N / 2 - 0.5, y: N / 2 - 0.5 }; drawMarks(); }
    await measure();

    // --- brightness over time at one spot ---
    function aim(x, y, snap) {
      let p = { x: Math.max(0, Math.min(N - 1, x)), y: Math.max(0, Math.min(N - 1, y)) };
      // Pressing near a star means that star: take the best-seen source within a few pixels, from whichever frame shows it.
      if (snap) { let best = null; for (const f of frames) for (const q of f.src || []) if (Math.hypot(q.x - p.x, q.y - p.y) < 3.5 && (!best || q.snr > best.snr)) best = q; if (best) p = { x: best.x, y: best.y }; }
      spot = p; picked = true; drawMarks(); if (ready) measure();
    }
    function usable() { return frames.filter((f) => f.f.linear && !f.f.picture); }
    async function measure() {
      const mineM = ++turn, use = usable(); if (!spot) return;
      if (use.length < 2) { curve = null; return drawCurve(use); }
      if (!ap) { const nat = (f) => Math.sqrt(Math.abs(f.f.img.wcs.cd[0] * f.f.img.wcs.cd[3] - f.f.img.wcs.cd[1] * f.f.img.wcs.cd[2])) * 3600; ap = Math.min(12 * px, Math.max(1.25 * Math.max(...use.map((f) => f.e.res)), 3 * Math.max(...use.map(nat))));
        for (const f of use) { const im = f.f.img, hd = im.header || {}; f.phot = { z: im.data, W: im.w, H: im.h, r: ap / nat(f), to: f.to, src: f.src, zp: Number(hd.MAGZP) || NaN, sat: Number(hd.SATURATE) || 0 }; } }
      let k = 0; for (const f of use) if (f.phot.sky === undefined) { if (!k) fill(curveBox, h('h2', null, 'Brightness over time'), loading('Measuring every frame…')); f.phot.sky = skyNoise(f.phot.z, f.phot.W, f.phot.r, f.phot.H); if (++k % 3 === 0) { await rest(); if (!alive() || mineM !== turn) return; } }
      curve = lightCurve(use.map((f) => f.phot), N, spot, { radius: ap / px, memo }); drawCurve(use); drawMarks();
    }
    function drawCurve(use) {
      const [ra, dec] = gridSky(s.t.ra, s.t.dec, fov(), N, spot.x, spot.y), out = frames.length - use.length, plates = frames.filter((f) => !f.f.linear && !f.f.picture).length, pics = frames.filter((f) => f.f.picture).length;
      const cant = out > 0 && h('p', { class: 'warn' }, `${plural(out, 'frame')} cannot be measured: ${[plates && `${plural(plates, 'photographic plate')}`, pics && `${plural(pics, 'processed picture')}`].filter(Boolean).join(' and ')}. Only images that record true brightness can be, and ${out === 1 ? 'this one does' : 'these do'} not.`);
      const top = [h('h2', null, 'Brightness over time'), h('p', null, 'At ', h('span', { class: 'num' }, `${hms(ra)} ${dms(dec)}`), ', the spot under the green cross. Press anywhere on the picture to measure there instead.')];
      if (!curve || curve.few) return fill(curveBox, top, cant, h('p', { class: 'note' }, use.length < 2 ? 'Brightness over time needs at least two frames that record true brightness.' : 'Too few steady stars appear in these frames to measure against. Try a wider field of view.'));
      const rows = use.map((f, i) => ({ f, p: curve.points[i], x: dayNumber(f.e) })), seen = rows.filter((r) => !r.p.gap && !r.p.limit && !r.p.sat), lim = rows.filter((r) => r.p.limit), sat = rows.filter((r) => r.p.sat), gaps = rows.filter((r) => r.p.gap), drawn = [...seen, ...lim, ...sat];
      const xs = rows.map((r) => r.x), x0 = Math.min(...xs), x1 = Math.max(...xs), padX = Math.max(1, (x1 - x0) * 0.04), ms = drawn.flatMap((r) => [r.p.mag - (r.p.magErr || 0), r.p.mag + (r.p.magErr || 0)]), m0 = Math.min(...ms), m1 = Math.max(...ms), spanY = Math.max(0.2, m1 - m0), ay = spanY * 0.09, sorted = [...new Set(xs)].sort((a, b) => a - b), gap = Math.min(...sorted.slice(1).map((v, i) => v - sorted[i]), Infinity), full = x1 - x0 + 2 * padX,
        // Arrowheads narrow where nights crowd together, so that neighbours do not run into one zigzag.
        ax = Math.max(full * 0.004, Math.min(full * 0.006, gap * 0.38));
      const name = (r) => `${when(r.f.e)}, ${r.f.e.telescope}`, mag = (v) => v.toFixed(2), unit = curve.calibrated ? 'magnitude' : 'magnitudes against the comparison stars';
      // An arrow instead of a point: down for "fainter than this", up for "at least this bright". Drawn as a short line so that it cannot be read as a measurement.
      const arrow = (r, d, colour) => ({ color: colour, kind: 'line', quiet: true, pts: [[r.x, r.p.mag], [r.x, r.p.mag + d * ay], [r.x - ax, r.p.mag + d * ay * 0.45], [r.x, r.p.mag + d * ay], [r.x + ax, r.p.mag + d * ay * 0.45]] });
      const hover = (list, label, colour, say) => list.map((r, k) => ({ name: k ? '' : label, color: colour, kind: 'line', pts: [[r.x, r.p.mag, 0, frames.indexOf(r.f)]], tip: () => [say(r), name(r)] }));
      const series = [{ name: 'Measured', color: INK.a, kind: 'dot', pts: seen.map((r) => [r.x, r.p.mag, r.p.magErr, frames.indexOf(r.f)]), tip: (p) => [`${mag(p[1])} ± ${Math.max(0.01, p[2]).toFixed(2)}`, name(seen.find((r) => frames.indexOf(r.f) === p[3]))] },
        ...lim.map((r) => arrow(r, 1, INK.b)), ...hover(lim, 'Not detected: fainter than the arrow’s top', INK.b, (r) => `Fainter than ${mag(r.p.mag)}`),
        ...sat.map((r) => arrow(r, -1, INK.c)), ...hover(sat, 'Too bright for the camera: at least this bright', INK.c, (r) => `${mag(r.p.mag)} or brighter`)];
      const note = (r) => (r.p.gap ? 'Could not be measured here' : r.p.limit ? 'Not detected' : r.p.sat ? 'Too bright for the camera' : ''), value = (r) => (r.p.gap ? '' : r.p.limit ? `fainter than ${mag(r.p.mag)}` : r.p.sat ? `${mag(r.p.mag)} or brighter` : mag(r.p.mag));
      const csv = () => save(`brightness-${s.t.name.replace(/[^\w]+/g, '-').slice(0, 40)}.csv`, 'text/csv', toCsv(['date', 'telescope', 'filter', curve.calibrated ? 'magnitude' : 'relative_magnitude', 'error', 'kind', 'signal_to_noise', 'comparison_stars'], rows.map((r) => [r.f.e.date || `${r.f.e.from}-${r.f.e.to}`, r.f.e.telescope, r.f.e.filter, r.p.gap ? '' : mag(r.p.mag), r.p.gap || r.p.limit || r.p.sat ? '' : r.p.magErr.toFixed(3), r.p.gap ? 'not_measured' : r.p.limit ? 'upper_limit' : r.p.sat ? 'saturated_lower_limit' : 'measured', r.p.gap ? '' : r.p.snr.toFixed(1), r.p.n])));
      const lost2 = curve.stars.length - curve.used, steady = seen.length > 2 && !lim.length && !sat.length ? (() => { const v = seen.map((r) => r.p.mag).sort((a, b) => a - b), md = v[v.length >> 1], dev = v.map((x) => Math.abs(x - md)).sort((a, b) => a - b); return 1.4826 * dev[dev.length >> 1]; })() : null;
      fill(curveBox, top, cant,
        drawn.length ? plot({ title: `Brightness over time, in ${unit}`, height: 250, left: 62, series, pick: (p) => { if (p[3] >= 0) { halt(); show(p[3]); } },
          x: { label: `Date${new Date(x0 * 864e5).getUTCFullYear() === new Date(x1 * 864e5).getUTCFullYear() && x1 - x0 <= 70 ? ` (${new Date(x0 * 864e5).getUTCFullYear()})` : ''}`, domain: [x0 - padX, x1 + padX], ticks: dateTicks(x0 - padX, x1 + padX, 5) },
          y: { label: curve.calibrated ? 'Magnitude (brighter is up)' : 'Magnitudes fainter than comparison stars', invert: true, domain: [m0 - spanY * 0.12 - (sat.length ? ay : 0), m1 + spanY * 0.12 + (lim.length ? ay : 0)], format: (v) => v.toFixed(spanY < 1 ? 2 : 1) } })
          : h('p', { class: 'note' }, 'This spot could not be measured in any frame: it is too close to the edge or sits in a gap.'),
        table(['Date', 'Telescope', 'Filter', curve.calibrated ? 'Magnitude' : 'Relative magnitude', 'Uncertainty', 'Note', 'Comparison stars'], rows.map((r) => [when(r.f.e), r.f.e.telescope, r.f.e.filter, value(r), r.p.gap || r.p.limit || r.p.sat ? '' : `± ${Math.max(0.01, r.p.magErr).toFixed(2)}`, note(r), r.p.gap ? '' : String(r.p.n)])),
        h('div', { class: 'row' }, h('button', { class: 'btn', id: 'tpc', onclick: csv }, 'Download as CSV'), h('label', { class: 'chk' }, h('input', { type: 'checkbox', id: 'tpk', checked: stars, onchange: (e) => { stars = e.target.checked; drawMarks(); } }), 'Show the comparison stars on the picture')),
        h('p', { class: 'dim' }, `Measured against ${plural(curve.used, 'steady star')} that ${curve.used === 1 ? 'appears' : 'appear'} in these frames${lost2 > 0 ? `; ${plural(lost2, 'other was', 'others were')} left out because ${lost2 === 1 ? 'its' : 'their'} own brightness wanders` : ''}. `,
          curve.calibrated ? 'Magnitudes use the survey’s own calibration and are good to about a tenth of a magnitude. A smaller magnitude is brighter: five magnitudes is a factor of 100. ' : 'No calibration came with these images, so brightness is given against the typical comparison star: 0 is as bright as it, 1 is two and a half times fainter. ',
          steady !== null && `These measurements scatter by ${steady < 0.005 ? 'less than 0.01' : steady.toFixed(2)} of a magnitude. `, lim.length > 0 && `In ${plural(lim.length, 'frame')} nothing was detected at this spot: the arrow shows the faintest it could have been and still been seen. `,
          sat.length > 0 && `In ${plural(sat.length, 'frame')} the spot was too bright for the camera to count fully, so it was at least as bright as shown. `, gaps.length > 0 && `${plural(gaps.length, 'frame')} could not be measured at this spot (an edge, a gap or too few comparison stars). `,
          new Set(use.map((f) => f.e.telescope)).size > 1 && 'Different telescopes use slightly different filters, so expect small steps between them. ', 'A measurement here is a starting point for a closer look, not a finished result.'));
    }
  }
  // One list of possible changes between two dated images. extra(item) may add a control to each row.
  function changeList(a, b, items, extra, max = 12) {
    const years = mid(b) - mid(a), px = (fov() * 3600) / N;
    const say = (i) => (i.kind === 'moved' ? `${n(i.px * px, i.px * px < 10 ? 1 : 0)}″ ${compass(i.x - i.from.x, i.y - i.from.y)}${years > 0.5 ? `, or ${((i.px * px) / years).toFixed(2)}″ a year` : ''}` : i.kind === 'new' ? `Not there ${inOn(a, b)}` : i.kind === 'gone' ? `Not there ${inOn(b, a)}` : `By a factor of ${(10 ** (i.mag / 2.5)).toFixed(1)}`);
    return h('ol', null, items.slice(0, max).map((it, i) => { const [ra, dec] = gridSky(s.t.ra, s.t.dec, fov(), N, it.x, it.y), hot = (v) => { s.hot = v; for (const m of stage.querySelectorAll('.marks')) [...m.querySelectorAll('.mkc')].forEach((g, k) => g.setAttribute('class', v < 0 || v === k ? 'mkc' : 'mkc off')); }; return h('li', { onmouseenter: () => hot(i), onmouseleave: () => hot(-1) }, h('b', null, VERB[it.kind]), h('span', null, say(it)), h('small', { class: 'num' }, `${hms(ra)}  ${dms(dec)}`), h('div', { class: 'row' }, h('a', { class: 'link', href: `#/sky?${new URLSearchParams({ t: `${VERB[it.kind]} source`, ra: ra.toFixed(5), dec: dec.toFixed(5), fov: Math.min(0.1, fov()), k: `${tell(a, b)} to ${tell(b, a)}` })}` }, 'See in the sky'), h('button', { class: 'link', onclick: (e) => { tags.add({ name: `${VERB[it.kind]} ${tell(a, b)} to ${tell(b, a)}`, ra, dec, labels: ['change', it.kind], note: `${say(it)}. ${a.telescope} against ${b.telescope}.` }); e.target.textContent = 'Tagged'; e.target.disabled = true; } }, 'Tag'), extra?.(it))); }));
  }
  function drawFound() {
    if (s.mode === 'play') return; found.setAttribute('aria-live', 'polite'); if (!res) return; const { A, B, items } = res, max = 12;
    const quietNote = res.picture ? `${[A, B].find((x) => x.e.telescope === 'Hubble') ? 'Hubble’s' : 'These'} images arrive here as processed pictures, not raw measurements, so Deepfield does not judge changes in them. Blink, swipe or play them and compare by eye.` : res.thin ? 'The two images share too few sources for an automatic check. Blink or swipe between them and judge by eye.' : !items.length ? `Nothing bright changed between ${tell(A.e, B.e)} and ${tell(B.e, A.e)}.` : null;
    fill(found, h('h2', null, res.picture ? 'Compare by eye' : res.thin ? 'What changed' : items.length ? `${n(items.length)} possible ${items.length === 1 ? 'change' : 'changes'}` : 'No change found'), quietNote && h('p', null, quietNote),
      items.length > 0 && changeList(A.e, B.e, items, null, max),
      items.length > max && h('p', { class: 'dim' }, `The strongest ${max} are marked. So many usually means the images differ in depth or colour.`),
      h('p', { class: 'dim' }, [!res.thin && !res.picture && `${n(res.pairs)} sources match in both${res.shift ? `, lined up to ${res.shift.arcsec < 0.05 ? 'better than 0.05' : res.shift.arcsec.toFixed(2)}″ before correction` : ''}. `, A.e.family !== B.e.family ? 'These two were taken in different colours, so expect differences. ' : '', [A, B].filter((x) => x.filled < 0.9).map((x) => `The ${tell(x.e, x === A ? B.e : A.e)} image covers only ${Math.round(x.filled * 100)}% of this field. `), items.length ? 'Check each one by eye: image flaws, asteroids and satellites can look like changes.' : '']));
  }

  // ---------- Pick dates ----------
  function drawStrip() {
    const c = {}; for (const e of list) if (!e.none && inWidth(e)) c[e.family] = (c[e.family] || 0) + 1; const fams = Object.entries(c).filter(([f, k]) => k > 1 || f === s.fam).sort((x, y) => y[1] - x[1]), set = fam().filter(inWidth), wide = list.filter((e) => e.family === s.fam && !inWidth(e)).length;
    fill(strip, h('div', { class: 'split' }, h('h2', null, 'Images to compare'), h('p', { class: 'dim', role: 'status' }, waiting ? `${waiting} ${waiting === 1 ? 'archive' : 'archives'} still answering` : missing.length ? `No answer from ${missing.join(', ')}` : '')), h('label', { class: 'famsel' }, 'Colour of light ', h('select', { id: 'tf', onchange: (e) => { s.fam = e.target.value; s.a = s.b = ''; s.only = { tel: '', from: '', to: '' }; choose(); drawStrip(); drawChart(); compare(); } }, fams.map(([f, k]) => h('option', { value: f, selected: f === s.fam }, `${famName(f, names)} (${k})`)))),
      set.length ? h('div', { class: 'epochs' }, set.map((e) => h('div', { class: e.id === s.a || e.id === s.b ? 'ep on' : 'ep' }, h('b', null, when(e)), h('span', null, e.telescope), h('small', null, `${e.filter}${e.partial ? `, covers ${Math.round(e.partial * 100)}% of the field` : e.of > 1 ? `, best of ${n(e.of)} that year` : ''}`), h('div', { class: 'row' }, [['a', 'Before'], ['b', 'After']].map(([k, t]) => h('button', { 'aria-pressed': String(s[k] === e.id), onclick: () => { const o = k === 'a' ? 'b' : 'a'; if (s[o] === e.id) s[o] = s[k]; s[k] = e.id; s.auto[k] = false; drawStrip(); drawChart(); compare(); } }, t))), e.of > 1 && /^(ztf|ptf|ps1|skym|hla):/.test(e.id) && h('button', { class: 'link', onclick: (x) => more(e, x.target) }, `All of ${Math.floor(e.from)}`)))) : h('p', { class: 'note' }, waiting ? 'Looking…' : 'No images in this colour here.'),
      wide > 0 && h('p', { class: 'dim' }, `${n(wide)} more ${wide === 1 ? 'image needs' : 'images need'} a narrower field of view.`),
      (s.only.tel || s.only.from || s.only.to) && h('p', { class: 'dim', role: 'status' }, `Play all is set to show ${s.only.tel ? `only ${s.only.tel}` : 'every telescope'}${s.only.from || s.only.to ? `, ${s.only.from ? `from ${day(s.only.from)} ` : ''}${s.only.to ? `to ${day(s.only.to)}` : ''}` : ''}. You can change that under “Frames to play”.`));
  }
  async function more(e, btn) {
    const src = { ztf: 'ztf', ptf: 'ptf', ps1: 'ps1', skym: 'skymapper', hla: 'hubble' }[e.id.split(':')[0]]; if (btn) { btn.textContent = 'Loading…'; btn.disabled = true; }
    try { const d = await api('epochs', { source: src, ra: s.t.ra, dec: s.t.dec, year: Math.floor(e.from) }, ctl.signal); const have = new Set(list.map((x) => x.id)); for (const x of list) if (x.telescope === e.telescope && Math.floor(x.from) === Math.floor(e.from)) x.of = 1; list.push(...d.items.filter((x) => !have.has(x.id)));
      // Every night of one year from one telescope is what the time-lapse is for, so point it there.
      const y = Math.floor(e.from), tel = e.telescope || d.items[0]?.telescope || ''; if (d.items.length) s.only = { tel, from: `${y}-01-01`, to: `${y}-12-31` };
      drawStrip(); drawChart(); if ((btn || player) && s.mode === 'play' && !gone) play(); } catch (x) { if (btn && x.name !== 'AbortError') { btn.textContent = 'Failed, try again'; btn.disabled = false; } }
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
    ctl?.abort(); ctl = new AbortController(); stop(); run++; playRun++; player = null; s.only = { tel: '', from: '', to: '' }; const { signal } = ctl; list = []; records = []; missing = []; cache = new Map(); res = null; s.lo = 1949; s.hi = Math.ceil(NOW); s.shown = 40; width.value = String(WIDTHS.reduce((p, q) => (Math.abs(Math.log(q[0] / s.w)) < Math.abs(Math.log(p[0] / s.w)) ? q : p))[0]);
    const { ra, dec } = s.t, want = [s.a, s.b].filter(Boolean); q.value = ''; q.placeholder = s.t.name; fill(head, h('div', { class: 'where' }, h('h2', null, s.t.name), h('p', { class: 'dim' }, `${hms(ra)}, ${dms(dec)}`), h('a', { class: 'link', href: `#/sky?${new URLSearchParams({ t: s.t.name, ra, dec, fov: Math.max(0.02, fov()) })}` }, 'See it in the sky')));
    waiting = SOURCES.length; drawBar(); drawFilters(); drawStrip(); fill(stage, loading('Finding dated images of this place…')); fill(found);
    // Start when every archive has answered, or sooner once the images asked for by name are in. One slow archive must not hold things up.
    let started = false; const go1 = () => { if (started || gone || signal.aborted) return; started = true; choose(); drawStrip(); drawChart(); compare(); }, have = () => want.every((id) => get(id)), first = () => { if (!waiting || (want.length === 2 && have())) go1(); };
    const year = Number(s.y) || 0; if (year) more({ id: want[1] || want[0] || 'ztf:', from: year, telescope: '' }, null).then(first);
    for (const src of SOURCES) api('epochs', { source: src, ra, dec, fov: fov() }, signal).then((d) => { const seen = new Set(list.map((e) => e.id)); list.push(...d.items.filter((e) => !seen.has(e.id))); }, (e) => { if (e.name !== 'AbortError') missing.push(SOURCE_NAMES[src]); }).then(() => { if (signal.aborted || gone) return; waiting--; if (started) { drawStrip(); drawChart(); } first(); });
    setTimeout(() => { if (list.length > 1 && have()) go1(); }, 12000); setTimeout(() => { if (list.length > 1) go1(); }, 26000);
    drawChart(); fill(recs); const archives = await api('archives').catch(() => []); recWait = archives.length; let soon = 0;
    for (const a of archives) api('observe', { archive: a.id, ra, dec, r: Math.min(0.2, Math.max(0.005, fov() / 2)) }, signal).then((d) => records.push(...d.rows), () => {}).then(() => { if (signal.aborted || gone) return; recWait--; if (!soon) soon = setTimeout(() => { soon = 0; if (!gone && !signal.aborted) { drawChart(); if (!recs.contains(document.activeElement)) drawRecords(); } }, 300); });
  }
  function read(p) {
    const ra = Number(p.get('ra')), dec = Number(p.get('dec')), ok = p.has('ra') && ra >= 0 && ra < 360 && Math.abs(dec) <= 90, [, t, r0, d0, w0, f0, a0, b0, y0] = EXAMPLES[0];
    s.t = ok ? { name: p.get('t') || `${ra}, ${dec}`, ra, dec } : { name: t, ra: r0, dec: d0 }; s.w = ok ? Math.max(0.2, Math.min(60, Number(p.get('w')) || 10)) : w0; s.fam = ok ? p.get('f') || '' : f0; s.a = ok ? p.get('a') || '' : a0; s.b = ok ? p.get('b') || '' : b0; s.auto = { a: !s.a, b: !s.b }; s.y = ok ? p.get('y') || '' : y0;
  }
  names = await api('families').catch(() => ({})); read(params); begin();
  let wide = 0; const ro = new ResizeObserver(() => { if (Math.abs(chart.clientWidth - wide) > 4) { wide = chart.clientWidth; drawChart(); } }); ro.observe(chart);
  return { update(p) { read(p); begin(); }, leave() { gone = true; playRun++; ctl?.abort(); stop(); cancelAnimationFrame(due); ro.disconnect(); } };
}
