// Map tools: a second image layer, colour scaling, object labels, radio sources, grid, readout and ruler.
import { h, fill, api, store, n } from './dom.js';
import { STOPS, RADIO_STOPS, KINDS, KIND, layer, measured } from './surveys.js';
import { hms, dms, galactic, separation, positionAngle, angle } from './astro.js';
import { INK } from './charts.js';
import * as tags from './tags.js';

const MAPS = ['native', 'grayscale', 'magma', 'inferno', 'viridis', 'cubehelix', 'redtemperature', 'rainbow'];
const STRETCH = [['linear', 'Linear'], ['sqrt', 'Square root'], ['asinh', 'Asinh'], ['log', 'Logarithmic'], ['pow2', 'Squared']];
const LOOK = { gal: ['circle', INK.a], clu: ['square', INK.a], neb: ['square', INK.b], pn: ['circle', INK.b], snr: ['triangle', INK.b], psr: ['cross', INK.b], open: ['plus', INK.c], glob: ['circle', INK.c] };

const labelled = async () => (await fetch('/data/objects.json')).json();
/** Find a name in the bundled list of labelled objects, for when the name services cannot be reached. */
export async function lookup(name) {
  const tidy = (x) => String(x || '').toLowerCase().replace(/^messier\s*/, 'm').replace(/[\s’']/g, ''), want = tidy(name), o = want && (await labelled()).find((x) => tidy(x[0]) === want || String(x[6] || '').split(/[,;]/).some((y) => tidy(y) === want));
  return o ? { name: o[0], ra: o[2], dec: o[3], type: KIND[o[1]] } : null;
}
/** Sorted finite pixel values from a simple 2-D FITS image. */
export function fitsPixels(buf) {
  const head = {}, d = new DataView(buf); let o = 0, end = false;
  while (!end && o < buf.byteLength) { const block = new TextDecoder('ascii').decode(new Uint8Array(buf, o, 2880)); o += 2880; for (let i = 0; i < 36; i++) { const c = block.slice(i * 80, i * 80 + 80), k = c.slice(0, 8).trim(); if (k === 'END') { end = true; break; } if (c[8] === '=') head[k] = c.slice(10).split('/')[0].trim(); } }
  const bits = +head.BITPIX, n = +head.NAXIS1 * +head.NAXIS2, size = Math.abs(bits) / 8, scale = head.BSCALE ? +head.BSCALE : 1, zero = head.BZERO ? +head.BZERO : 0, blank = head.BLANK === undefined ? null : +head.BLANK, out = [];
  const get = { '-32': (p) => d.getFloat32(p), '-64': (p) => d.getFloat64(p), 8: (p) => d.getUint8(p), 16: (p) => d.getInt16(p), 32: (p) => d.getInt32(p) }[bits];
  for (let i = 0; get && i < n && o + (i + 1) * size <= buf.byteLength; i++) { const v = get(o + i * size); if (Number.isFinite(v) && v !== blank) out.push(v * scale + zero); }
  return out.sort((a, b) => a - b);
}

/**
 * ctx: { A, al, say(text), blank(survey), only() }: blank is called when a map has no pixels in view;
 * only returns the maps that can be shown without a connection, or null when every map can.
 */
export function mount({ A, al, say, blank, only = () => null }) {
  const s = { over: '', opacity: 0.5, ...store.get('tools', {}), measure: false }, plain = { map: 'native', stretch: 'linear', bright: 0, contrast: 0, invert: false, auto: true, lo: null, hi: null }, raw = { ...plain, map: 'inferno', stretch: 'asinh' }, look = { base: { ...plain }, over: { ...plain } }, map = { base: null, over: null };
  s.kinds ||= { gal: true, neb: true, pn: true, snr: true, open: true, glob: true, psr: false, clu: false }; s.labels ??= true; s.mine ??= true; s.gmrt ??= false; s.grid ??= false;
  const keep = () => store.set('tools', { kinds: s.kinds, labels: s.labels, mine: s.mine, gmrt: s.gmrt, grid: s.grid });
  const panel = h('div', { class: 'layers', hidden: true }), readout = h('div', { class: 'readout', 'aria-hidden': 'true' });
  let objects = null, cats = {}, mine = null, radio = null, ruler = null, from = null, over = null, visible = [], extra = [], timer = 0, lastRadio = '', gone = false;

  // ---------- Image layers ----------
  /** Read the pixels in view and set the scale from them: background to the brightest quarter percent, much like DS9. */
  async function autoscale(which) {
    const m = map[which], k = look[which]; if (!measured(m) || !k.auto) return;
    const [ra, dec] = al.getRaDec(), fov = Math.min(150, al.getFov()[0]), at = `${m.id}|${ra.toFixed(2)}|${dec.toFixed(2)}|${fov.toPrecision(2)}`;
    if (k.at === at) return; k.at = at;
    try {
      const r = await fetch(`https://alasky.cds.unistra.fr/hips-image-services/hips2fits?${new URLSearchParams({ hips: m.id, width: 160, height: 120, fov, projection: fov > 60 ? 'AIT' : 'TAN', coordsys: 'icrs', ra, dec, format: 'fits' })}`);
      if (!r.ok || gone || k.at !== at || map[which] !== m) return;
      const v = fitsPixels(await r.arrayBuffer()); if (v.length < 50) { if (which === 'base') blank(m); return; }
      // Noise from the faint side only, so bright sources in view do not inflate it.
      const q = (f) => v[Math.min(v.length - 1, Math.floor(f * v.length))], mid = q(0.5), noise = mid - q(0.16);
      k.lo = mid + noise; k.hi = Math.max(q(0.998), mid + noise * 14, k.lo + 1e-9);
      // The viewer resets the scale when a map finishes loading, so set it again until it has.
      for (const wait of [0, 400, 1200, 2500, 5000]) setTimeout(() => { if (!gone && k.at === at && map[which] === m) paint(which); }, wait);
      if (!panel.hidden) draw();
    } catch { /* keep the published scale */ }
  }
  function paint(which) {
    const l = which === 'over' ? over : al.getBaseImageLayer?.(), k = look[which]; if (!l) return;
    try { l.setColormap(k.map, { stretch: k.stretch, reversed: k.invert }); if (measured(map[which]) && k.lo !== null) l.setCuts(k.lo, k.hi); l.setBrightness?.(k.bright); l.setContrast?.(k.contrast); } catch (e) { console.warn('colour scaling', e); }
  }
  function setOver(id) {
    s.over = id; over = null; map.over = [...(only() || []), ...RADIO_STOPS, ...STOPS].find((x) => x.id === id) || null; look.over = { ...(measured(map.over) ? raw : plain) };
    try { al.removeImageLayer('overlay'); } catch { /* none yet */ }
    if (id) { over = al.setOverlayImageLayer(layer(A, map.over), 'overlay') || al.getOverlayImageLayer('overlay'); over?.setOpacity(s.opacity); setTimeout(() => paint('over'), 200); autoscale('over'); }
    draw();
  }
  const scale = (which) => { const k = look[which], set = (p, v) => { k[p] = v; paint(which); }, id = (x) => `l${which}${x}`;
    return h('div', { class: 'scale' }, h('label', null, 'Colours', h('select', { id: id('m'), onchange: (e) => set('map', e.target.value) }, MAPS.map((m) => h('option', { value: m, selected: m === k.map }, m === 'native' ? 'As published' : m[0].toUpperCase() + m.slice(1))))), h('label', null, 'Stretch', h('select', { id: id('s'), onchange: (e) => set('stretch', e.target.value) }, STRETCH.map(([v, t]) => h('option', { value: v, selected: v === k.stretch }, t)))),
      [['bright', 'Brightness'], ['contrast', 'Contrast']].map(([p, t]) => h('label', null, t, h('input', { type: 'range', id: id(p), min: '-1', max: '1', step: '0.05', value: String(k[p]), oninput: (e) => set(p, +e.target.value) }))), h('label', { class: 'chk' }, h('input', { type: 'checkbox', id: id('i'), checked: k.invert, onchange: (e) => set('invert', e.target.checked) }), 'Invert'),
      measured(map[which]) && [h('label', { class: 'chk' }, h('input', { type: 'checkbox', id: id('a'), checked: k.auto, onchange: (e) => { k.auto = e.target.checked; k.at = null; if (k.auto) autoscale(which); } }), 'Scale to what is in view'),
        ...[['lo', 'Black level'], ['hi', 'White level']].map(([p, t]) => h('label', null, t, h('input', { type: 'text', inputmode: 'decimal', id: id(p), value: k[p] === null ? '' : String(+k[p].toPrecision(4)), onchange: (e) => { const v = parseFloat(e.target.value); if (Number.isFinite(v)) { k[p] = v; k.auto = false; paint(which); draw(); } } })))]); };
  function draw() {
    const opt = (x) => h('option', { value: x.id, selected: x.id === s.over }, `${x.name}${x.freq ? `, ${x.freq}` : ''}`), held = only();
    fill(panel, h('div', { class: 'split' }, h('h3', null, 'Layers'), h('button', { class: 'link', onclick: () => toggle(false) }, 'Close')),
      h('h4', null, 'This map'), scale('base'),
      h('h4', null, 'Map on top'), h('div', { class: 'scale' }, h('label', { class: 'grow' }, 'Survey', h('select', { id: 'lov', onchange: (e) => setOver(e.target.value) }, h('option', { value: '' }, 'None'), held ? h('optgroup', { label: 'Saved in this browser' }, held.map(opt)) : [h('optgroup', { label: 'Radio' }, RADIO_STOPS.map(opt)), h('optgroup', { label: 'Other wavelengths' }, STOPS.filter((x) => x.band !== 'radio').map(opt))])), s.over && h('label', { class: 'grow' }, 'Opacity', h('input', { type: 'range', id: 'lop', min: '0', max: '1', step: '0.02', value: String(s.opacity), oninput: (e) => { s.opacity = +e.target.value; over?.setOpacity(s.opacity); } }))), s.over && scale('over'),
      h('h4', null, 'Object labels'), h('div', { class: 'checks' }, Object.entries(KINDS).map(([k, t]) => h('label', { class: 'chk' }, h('input', { type: 'checkbox', id: `lk${k}`, checked: s.labels && s.kinds[k], onchange: (e) => { if (!s.labels) { s.labels = true; for (const x in s.kinds) s.kinds[x] = false; } s.kinds[k] = e.target.checked; keep(); label(); draw(); } }), t)),
        h('label', { class: 'chk' }, h('input', { type: 'checkbox', id: 'lmine', checked: s.mine, onchange: (e) => { s.mine = e.target.checked; keep(); drawMine(); } }), 'My tags'), h('label', { class: 'chk' }, h('input', { type: 'checkbox', id: 'lgmrt', checked: s.gmrt, onchange: (e) => { s.gmrt = e.target.checked; keep(); sources(); } }), 'GMRT radio sources'), h('label', { class: 'chk' }, h('input', { type: 'checkbox', id: 'lgrid', checked: s.grid, onchange: (e) => { s.grid = e.target.checked; keep(); grid(); } }), 'Coordinate grid')));
  }
  const toggle = (on = panel.hidden) => { panel.hidden = !on; if (on) draw(); buttons.layers.setAttribute('aria-expanded', String(on)); };
  const grid = () => { try { al.setCooGrid({ enabled: s.grid, color: '#8f8779', opacity: 0.6, labelSize: 12 }); } catch (e) { console.warn(e); } };

  // ---------- Labels ----------
  const stage = () => document.getElementById('atlas');
  async function label() {
    for (const c of Object.values(cats)) c.removeAll();
    visible = [];
    if (!s.labels) return;
    try { objects ||= await labelled(); } catch { return; }
    if (gone) return;
    const [ra, dec] = al.getRaDec(), fov = Math.min(180, al.getFov()[0]), c = { ra, dec }, lim = fov > 60 ? -2 : fov > 25 ? 3 : 99, seen = {}, got = [];
    // The list runs from most to least prominent, so the first ones in view are the ones worth naming.
    for (const o of objects) { if (o[4] > lim || got.length >= 90) break; if (!s.kinds[o[1]] || Math.abs(o[3] - dec) > fov * 0.7 || separation(c, { ra: o[2], dec: o[3] }) > fov * 0.7) continue; got.push(o); }
    // Name an object only if its label will not run into one already placed; the marker still shows and can be pressed.
    const placed = [], cd = Math.cos((dec * Math.PI) / 180), px = (stage()?.clientWidth || 900) / fov;
    visible = got.map((o) => ({ name: o[0], ra: o[2], dec: o[3], type: KIND[o[1]], info: o[5] }));
    for (const o of got) {
      const x = -((((o[2] - ra + 540) % 360) - 180) * cd) * px, y = -o[3] * px, w = o[0].length * 7.2 + 14, free = !placed.some((p) => x < p[0] + p[2] && x + w > p[0] && Math.abs(y - p[1]) < 15);
      if (free) placed.push([x, y, w]);
      (seen[o[1]] ||= []).push(A.source(o[2], o[3], { label: free ? o[0] : '', name: o[0], kind: o[1], info: o[5], alt: o[6] }));
    }
    for (const [k, list] of Object.entries(seen)) { if (!cats[k]) { cats[k] = A.catalog({ name: KINDS[k], shape: LOOK[k][0], color: LOOK[k][1], sourceSize: 11, displayLabel: true, labelColumn: 'label', labelColor: '#f3eee3', labelFont: '13px Archivo, Arial, sans-serif', onClick: null }); al.addCatalog(cats[k]); } cats[k].addSources(list); }
  }
  function drawMine() {
    if (!mine) { mine = A.catalog({ name: 'My tags', shape: 'rhomb', color: '#ff5a47', sourceSize: 14, displayLabel: true, labelColumn: 'name', labelColor: '#ffb3a9', labelFont: '600 13px Archivo, Arial, sans-serif', onClick: null }); al.addCatalog(mine); }
    mine.removeAll(); if (s.mine) mine.addSources(tags.all().map((t) => A.source(t.ra, t.dec, { name: t.name, info: [t.labels.join(', '), t.note].filter(Boolean).join('. '), tag: true })));
  }
  async function sources() {
    if (!radio) { radio = A.graphicOverlay({ color: INK.c, lineWidth: 1.5 }); al.addOverlay(radio); }
    const fov = al.getFov()[0], [ra, dec] = al.getRaDec();
    if (!s.gmrt || fov > 4) { radio.removeAll(); lastRadio = ''; if (s.gmrt && fov > 4) say('Zoom in below 4° to see GMRT sources.'); return; }
    const k = `${ra.toFixed(2)}|${dec.toFixed(2)}|${fov.toFixed(1)}`; if (k === lastRadio) return; lastRadio = k;
    try { const d = await api('radio', { survey: 'tgss', ra: ra.toFixed(5), dec: dec.toFixed(5), r: Math.min(1, Math.max(0.02, fov * 0.6)).toFixed(4) }); if (gone || k !== lastRadio) return; radio.removeAll(); for (const x of d.sources) radio.add(A.circle(x.ra, x.dec, Math.min(0.03, 0.005 + 0.004 * Math.log10(x.flux / 20 + 1)) * Math.min(1, fov), { color: INK.c })); say(d.outside ? 'GMRT’s survey stops at declination −53°.' : `${n(d.sources.length)} GMRT sources at 150 MHz in view.`); } catch (e) { say(`GMRT sources did not load: ${e.message}.`); }
  }

  // ---------- Ruler ----------
  function measure(on) { s.measure = on; from = null; buttons.measure.setAttribute('aria-pressed', String(on)); ruler?.removeAll(); say(on ? 'Press two points on the sky to measure between them.' : null); }
  function point(p) {
    if (!ruler) { ruler = A.graphicOverlay({ color: '#ff5a47', lineWidth: 2 }); al.addOverlay(ruler); }
    if (!from) { from = p; ruler.removeAll(); ruler.add(A.circle(p.ra, p.dec, al.getFov()[0] * 0.006, { color: '#ff5a47' })); return say('Now press the second point.'); }
    ruler.add(A.polyline([[from.ra, from.dec], [p.ra, p.dec]], { color: '#ff5a47', lineWidth: 2 })); ruler.add(A.circle(p.ra, p.dec, al.getFov()[0] * 0.006, { color: '#ff5a47' }));
    say(`${angle(separation(from, p))} apart, position angle ${positionAngle(from, p).toFixed(1)}° east of north. Press again to start over.`); from = null;
  }

  const buttons = {
    layers: h('button', { 'aria-expanded': 'false', onclick: () => toggle() }, 'Layers'),
    labels: h('button', { 'aria-pressed': String(s.labels), onclick: () => { s.labels = !s.labels; buttons.labels.setAttribute('aria-pressed', String(s.labels)); keep(); label(); if (!panel.hidden) draw(); } }, 'Labels'),
    measure: h('button', { 'aria-pressed': 'false', onclick: () => measure(!s.measure) }, 'Measure'),
  };
  const moved = () => { clearTimeout(timer); timer = setTimeout(() => { if (gone) return; label(); if (s.gmrt) sources(); autoscale('base'); if (over) autoscale('over'); show(); }, 260); };
  const show = (p) => { const [ra, dec] = p ? [p.ra, p.dec] : al.getRaDec(); if (!Number.isFinite(ra)) return; const [l, b] = galactic(ra, dec); readout.textContent = `${hms(ra)}  ${dms(dec)}   l ${l.toFixed(2)}° b ${b.toFixed(2)}°   ${angle(al.getFov()[0])} wide`; };
  al.on('positionChanged', moved); al.on('zoomChanged', moved); al.on('mouseMove', (p) => p && show(p));
  /** The labelled object under a press, with a finger-sized target. */
  const hit = (p) => {
    const reach = (al.getFov()[0] / (stage()?.clientWidth || 900)) * 18, mineList = s.mine ? tags.all().map((x) => ({ name: x.name, ra: x.ra, dec: x.dec, type: 'My tag', info: [x.labels.join(', '), x.note].filter(Boolean).join('. ') })) : [];
    let best = null, d = reach; for (const o of [...mineList, ...extra, ...visible]) { const q = separation(p, o); if (q < d) { d = q; best = o; } } return best;
  };
  const off = tags.onChange(drawMine);
  label(); drawMine(); if (s.grid) grid(); if (s.gmrt) sources(); show();
  return { panel, readout, buttons, moved, measuring: () => s.measure, point, hit, setExtra: (list) => { extra = list; }, based: (m) => { map.base = m; look.base = { ...(measured(m) ? raw : plain) }; if (!panel.hidden) draw(); autoscale('base'); }, overlay: setOver, leave() { gone = true; clearTimeout(timer); off(); } };
}
