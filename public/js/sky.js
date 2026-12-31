// The atlas: a live sky, a wavelength tuner, and every archive's holdings at the chosen position.
import { h, fill, api, store, BANDS, swatch, n, day, expo, img, ext, failure, loading } from './dom.js';
import { STOPS, PARTIAL, PLACES, RADIO_STOPS, RADIO_BANDS, RADIO_PLACES, layer, measured, useCopies } from './surveys.js';
import { dossier } from './object.js';
import { mount, lookup as labelled } from './tools.js';
import { connection, heldAt, bestAt, covered, workOffline } from './offline-boot.js';
import { separation } from './astro.js';
import * as tags from './tags.js';

const RADII = [[0.0167, '1′'], [0.05, '3′'], [0.1667, '10′'], [0.5, '30′'], [1, '1°']];
const AGENCIES = ['NASA', 'ISRO', 'ESA', 'JAXA', 'ESO', 'CSA / NRC'];
const SORT = { pic: ['Pictures first', (a, b) => pictured(b) - pictured(a) || (b.start || '').localeCompare(a.start || '')], new: ['Newest first', (a, b) => (b.start || '').localeCompare(a.start || '')], old: ['Oldest first', (a, b) => (a.start || '9').localeCompare(b.start || '9')], long: ['Longest exposure', (a, b) => (b.exposure || 0) - (a.exposure || 0)], near: ['Closest', (a, b) => (a.sep ?? 9) - (b.sep ?? 9)] };

// A preview exists and the observing team's private period is over.
const pictured = (r) => (r.preview && !(r.release && r.release > new Date().toISOString()) ? 1 : 0);

export async function show(root, params) {
  let A, al, outlines, spot, moc = null, archives = [], ctl = null, gone = false, registry = null, chosen = null, shown = 60, offset = 0;
  const st = { mode: 'here', target: null, r: store.get('r', 0.05), survey: [...STOPS, ...RADIO_STOPS].find((s) => s.id === store.get('survey')) || STOPS.find((s) => s.name === 'DSS'), agency: '', band: '', text: '', sort: 'pic', by: 'jwst', all: false, radio: store.get('radio', false), fresh: false };
  const lookup = (id) => (st.radio ? [...RADIO_STOPS, ...STOPS] : [...STOPS, ...RADIO_STOPS]).find((x) => x.id === id);
  const infos = new Map();   // catalogue notes for objects opened from a label
  let tools = null, draft = null, paneCtl = null, results = null;
  const got = new Map();
  let off = null;   // set while there is no connection: { why, maps, stops }, and only those saved maps can be shown

  const stage = h('div', { id: 'atlas', class: 'atlas' }), what = h('div', { class: 'what' }), tuner = h('div', { class: 'tuner' }), panel = h('aside', { class: 'panel', 'aria-label': 'Observations' }), hint = h('div', { class: 'hint', role: 'status' }), copy = h('div', { class: 'copy', role: 'status' });
  const q = h('input', { type: 'search', id: 'sq', placeholder: 'Object name or coordinates', 'aria-label': 'Go to an object', autocomplete: 'off' }), msg = h('p', { class: 'err', role: 'alert' });
  const goBtn = h('button', { class: 'btn' }, 'Go');
  const form = h('form', { class: 'go', onsubmit: (e) => { e.preventDefault(); find(q.value.trim()); } }, q, goBtn);
  const places = h('div', { class: 'places' }), drawPlaces = () => fill(places, (savedPlaces() || (st.radio ? RADIO_PLACES : PLACES)).map((p) => h('button', { onclick: () => aim(p) }, p.name)));
  root.append(h('div', { class: 'sky' }, h('div', { class: 'left' }, stage, h('div', { class: 'dock' }), h('div', { class: 'over' }, form, msg, places, what, copy), hint, tuner), panel));

  // ---------- Where ----------
  const link = (t, survey = st.survey) => `#/sky?${new URLSearchParams({ t: t.name, ra: +t.ra.toFixed(5), dec: +t.dec.toFixed(5), fov: +(t.fov || 0.5).toFixed(4), ...(t.type ? { k: t.type } : {}), ...(survey ? { s: survey.id } : {}) })}`;
  const aim = (t) => { const next = link(t); if (location.hash === next) apply(new URLSearchParams(next.split('?')[1])); else location.hash = next; };
  async function find(text) {
    if (!text) return;
    msg.textContent = ''; form.classList.add('busy'); goBtn.textContent = 'Finding…';
    const known = [...PLACES, ...RADIO_PLACES].find((p) => p.name.toLowerCase().replace('’', "'") === text.toLowerCase().replace('’', "'"));
    try { const t = known || (off ? await findSaved(text) : await api('resolve', { q: text })); aim({ ...t, name: known || t.type === 'Position' ? t.name : text, type: t.type && t.name.toLowerCase().replace(/ /g, '') !== text.toLowerCase().replace(/ /g, '') && !known && t.type !== 'Position' ? `${t.name}, ${t.type.toLowerCase()}` : t.type, fov: t.fov || (t.size ? Math.min(8, Math.max(0.05, t.size * 3)) : 0.4) }); q.blur(); } catch (e) { msg.textContent = `${e.message}.`.replace(/\.\.$/, '.'); }
    form.classList.remove('busy'); goBtn.textContent = 'Go';
  }
  /** Without a connection: coordinates, saved places and the bundled list of objects. */
  async function findSaved(text) {
    const c = text.match(/^(\d{1,3}(?:\.\d+)?)°?[\s,]+([+-]?\d{1,2}(?:\.\d+)?)°?$/), mine = savedPlaces()?.find((p) => p.name.toLowerCase() === text.toLowerCase());
    if (c && +c[1] < 360 && Math.abs(+c[2]) <= 90) return { name: `${+c[1]}, ${+c[2]}`, ra: +c[1], dec: +c[2], type: 'Position' };
    const o = mine || await labelled(text).catch(() => null); if (o) return o;
    try { return await api('resolve', { q: text }); } catch { throw new Error(`“${text}” is not in the list of objects that comes with Deepfield, and the name services cannot be reached without a connection`); }
  }
  function apply(p) {
    const ra = Number(p.get('ra')), dec = Number(p.get('dec')), good = p.has('ra') && p.has('dec') && ra >= 0 && ra < 360 && Math.abs(dec) <= 90;
    const by = p.get('by');
    const t = good ? { name: p.get('t') || `${ra}, ${dec}`, ra, dec, fov: Math.min(60, Math.max(0.01, Number(p.get('fov')) || 0.5)), type: p.get('k') } : st.target || PLACES[0];
    const s = p.get('s');
    const moved = !st.target || st.target.ra !== t.ra || st.target.dec !== t.dec;
    st.target = t; q.value = ''; store.set('spot', { name: t.name, ra: t.ra, dec: t.dec, fov: t.fov });
    if (!off && s && RADIO_STOPS.some((x) => x.id === s) !== STOPS.some((x) => x.id === s)) setRadio(RADIO_STOPS.some((x) => x.id === s), false);
    if (s && s !== st.survey.id) tune(lookup(s) || registry?.find((x) => x.id === s) || { id: s, name: s.split('/').slice(2).join(' '), agency: s.split('/')[0], range: '', custom: true }, false);
    else patchy();
    title(t);
    if (al) { al.gotoRaDec(t.ra, t.dec); al.setFoV(t.fov); mark(); tools?.moved(); }   // the viewer reports only moves made by hand
    note();
    if (by && archives.some((a) => a.id === by)) { st.mode = 'by'; st.by = by; return recent(true); }
    if (moved) { st.fresh = false; chosen = null; }
    if (p.has('plot')) plotted();
    if (st.mode === 'here') { if (st.fresh) draw(); else search(); } else if (st.mode === 'object' && moved) openPane('object');
    else if (st.mode === 'tags' && moved) openPane('tags');
  }
  const title = (t) => fill(what, h('h1', null, t.name), h('p', null, [t.type, t.ra !== undefined && t.ra !== null && `${t.ra.toFixed(3)}°, ${t.dec >= 0 ? '+' : ''}${t.dec.toFixed(3)}°`].filter(Boolean).join(', ')));
  function mark() { if (!spot) return; spot.removeAll(); if (st.mode !== 'by') spot.add(A.circle(st.target.ra, st.target.dec, st.r, { color: '#f3eee3', lineWidth: 1 })); }

  // ---------- Wavelength ----------
  function tune(s, push = true) {
    if (off && !off.maps[s.id]) return missing(s);
    st.survey = s; if (!off) store.set('survey', s.id);
    if (al) { al.setBaseImageLayer(layer(A, s)); tools?.based(s); }
    drawTuner();
    patchy(); health(s); note();
    if (push && st.target) history.replaceState(null, '', link({ ...st.target, fov: al ? al.getFov()[0] : st.target.fov }));
  }
  // Tile servers go down for maintenance; say so instead of showing an empty sky.
  async function health(s) {
    if (off) return;
    try {
      const d = await api('mapstatus', { id: s.id }); if (d.ok || gone || st.survey.id !== s.id) return;
      const dec = st.target?.dec ?? 0, other = st.radio ? RADIO_STOPS.find((x) => x.name === (dec <= 45 ? 'RACS mid' : 'NVSS')) : STOPS.find((x) => x.name === 'DSS');
      fill(hint, h('span', null, `${s.name}’s own server is not answering, so its map cannot load right now. `), other.id !== s.id && h('button', { onclick: () => tune(other) }, `Use ${other.name}${other.freq ? `, ${other.freq}` : ''}`));
    } catch { /* the check itself is optional */ }
  }
  function setRadio(on, retune = true) {
    st.radio = on; store.set('radio', on); drawPlaces();
    if (!retune) return drawTuner();
    const dec = st.target?.dec ?? 0;
    tune(on ? RADIO_STOPS.find((x) => x.name === (dec <= 45 ? 'RACS mid' : 'NVSS')) : STOPS.find((x) => x.name === 'DSS'));
  }
  // Some telescopes have mapped only part of the sky; say so and offer something that works.
  function patchy() {
    if (off) return fill(hint);
    const at = PLACES.find((p) => p.name === PARTIAL[st.survey.id]), t = st.target, d = st.survey.dec;
    if (t && d && (t.dec < d[0] || t.dec > d[1])) {
      const other = ['RACS mid', 'NVSS', 'TGSS'].map((x) => RADIO_STOPS.find((y) => y.name === x)).find((x) => t.dec >= x.dec[0] && t.dec <= x.dec[1]);
      return fill(hint, h('span', null, `${st.survey.name} did not reach this far ${t.dec < d[0] ? 'south' : 'north'}. `), h('button', { onclick: () => tune(other) }, `Use ${other.name}, ${other.freq}`));
    }
    const there = at && t && Math.hypot((at.ra - t.ra) * Math.cos((t.dec * Math.PI) / 180), at.dec - t.dec) < 1;
    fill(hint, at && t && !there ? [h('span', null, `${st.survey.name} has mapped only small patches of sky. `), h('button', { onclick: () => aim(at) }, `See it at ${at.name}`)] : null);
  }
  function drawTuner() {
    const cur = st.survey, stops = off ? off.stops : st.radio ? RADIO_STOPS : STOPS, idx = stops.findIndex((s) => s.id === cur.id), home = st.radio ? 'NVSS' : 'DSS', wide = off || st.radio;
    const step = (d) => { if (!stops.length) return; const k = Math.min(stops.length - 1, Math.max(0, (idx < 0 ? stops.findIndex((s) => s.name === home) : idx) + d)); tune(stops[k]); tuner.querySelector('[aria-checked=true]')?.focus(); };
    const was = tuner.querySelector('.spec')?.scrollLeft || 0;
    fill(tuner, h('div', { class: 'now' }, h('b', null, cur.name), h('span', null, [cur.agency, cur.range].filter(Boolean).join(', ')),
      !off && h('div', { class: 'swap', role: 'group', 'aria-label': 'Tuner range' }, [[false, 'Full spectrum'], [true, 'Radio']].map(([v, t]) => h('button', { 'aria-pressed': String(st.radio === v), onclick: () => st.radio !== v && setRadio(v) }, t))),
      h('div', { class: 'acts' }, tools && [tools.buttons.layers, tools.buttons.labels, tools.buttons.measure], off ? h('button', { onclick: () => { location.hash = '#/offline'; } }, 'Saved maps') : [h('button', { onclick: browse }, 'All sky maps'), h('button', { onclick: saveHere }, 'Save offline')])),
      h('div', { class: wide ? 'spec radio' : 'spec', role: 'radiogroup', 'aria-label': off ? 'Saved maps' : st.radio ? 'Radio frequency' : 'Wavelength', onkeydown: (e) => { const d = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key]; if (d) { e.preventDefault(); step(d); } } },
        Object.entries(!off && st.radio ? RADIO_BANDS : BANDS).map(([b, [name, c]]) => { const list = stops.filter((s) => s.band === b); return (list.length > 0 || !off) && h('div', { class: `seg ${b}`, style: { '--c': c, '--n': list.length } }, h('div', { class: 'stops' }, list.map((s) => h('button', { role: 'radio', 'aria-checked': String(s.id === cur.id), tabindex: s.id === cur.id || (idx < 0 && s.name === home) ? '0' : '-1', title: `${s.name}, ${s.agency}, ${s.range}`, onclick: () => tune(s) }, s.name, wide && h('small', null, off ? s.range : s.freq)))), h('span', { class: 'strip' }), h('span', { class: 'nm' }, b === 'gamma' ? 'Gamma' : name)); })));
    const on = tuner.querySelector('[aria-checked=true]'), sc = tuner.querySelector('.spec');
    sc.scrollLeft = was;
    if (on && (on.offsetLeft < sc.scrollLeft || on.offsetLeft + on.offsetWidth > sc.scrollLeft + sc.clientWidth)) sc.scrollLeft = on.offsetLeft - sc.clientWidth / 2;
  }
  /** Take what is on screen to the Offline page, ready to be saved. */
  function saveHere() {
    const [ra, dec] = al ? al.getRaDec() : [st.target.ra, st.target.dec], fov = al ? al.getFov()[0] : st.target.fov, near = separation(st.target, { ra, dec }) < fov / 4;
    const p = near ? st.target : { name: `${ra.toFixed(3)}, ${dec >= 0 ? '+' : ''}${dec.toFixed(3)}`, ra, dec };
    location.hash = `#/offline?${new URLSearchParams({ t: p.name, ra: +p.ra.toFixed(5), dec: +p.dec.toFixed(5), w: +Math.min(10, fov).toFixed(3), s: st.survey.id })}`;
  }

  // ---------- Without a connection ----------
  /** Places saved in full detail, to jump to; null when there are none, or when there is a connection. */
  const savedPlaces = () => { const all = off ? Object.values(off.maps).flatMap((x) => x.areas).filter((a) => a.radius < 180) : []; return all.length ? [...new Map(all.map((a) => [a.name, { name: a.name, ra: a.ra, dec: a.dec, fov: a.radius * 2, type: 'Saved place' }])).values()] : null; };
  /** From here on only saved copies are shown. want: the map that was asked for. */
  async function disconnect(now, want, t) {
    const spectrum = Object.keys(BANDS), asked = lookup(want), kind = asked && ({ metre: 'radio', decimetre: 'radio', centimetre: 'radio', millimetre: 'submm' }[asked.band] || asked.band);
    const id = now.maps[want] ? want : (await bestAt(now.maps, t.ra, t.dec, kind))?.id; if (gone) return;
    off = { why: now.why, maps: now.maps, stops: Object.entries(now.maps).map(([id, x]) => ({ id, name: x.name, agency: x.agency, range: x.range, band: x.kind })).sort((a, b) => spectrum.indexOf(a.band) - spectrum.indexOf(b.band)) };
    useCopies(true);
    st.survey = off.stops.find((x) => x.id === id) || { id: '', name: 'No saved maps', agency: '', range: '' };
    drawPlaces(); drawTuner();
  }
  const missing = (s) => say(`${s.name} is not saved in this browser, so it cannot be shown without a connection.${st.survey.id ? ` Showing ${st.survey.name} instead.` : ''}`);
  let told = '', noting = 0;
  /** Say that this is a saved copy, and how much of it is saved at the place on screen. */
  async function note() {
    if (!off) return; const mine = ++noting;
    const x = off.maps[st.survey.id], lead = off.why === 'switch' ? '“Work offline” is on. ' : 'No connection. ', [ra, dec] = al ? al.getRaDec() : [st.target?.ra ?? 0, st.target?.dec ?? 0], fov = al ? al.getFov()[0] : 1;
    // A map can be saved and still have nothing here, because its telescope never looked. Its own coverage file says so.
    const bare = Boolean(x) && await covered(st.survey.id, ra, dec, Math.min(90, fov / 2)) === false; if (gone || !off || mine !== noting) return;
    const nearest = () => x.areas.filter((a) => a.radius < 180 && a.depth >= 0).sort((a, b) => separation(a, { ra, dec }) - separation(b, { ra, dec }))[0] || null;
    let text, go = null;
    if (!x) text = `${lead}No sky maps are saved in this browser, so the sky stays dark. Labels and your tags still work.`;
    else if (bare) { text = `${lead}${x.name} is saved, but it does not cover this part of the sky, so there is nothing to show here.`; go = nearest(); }
    else {
      // The viewer asks for finer tiles as you zoom in; past what is saved it silently enlarges the coarse ones, so say so.
      const got = heldAt(x, ra, dec), need = Math.min(x.order, Math.ceil(Math.log2((58.63 * stage.clientWidth) / (512 * fov)))), short = got.level === null || need > got.depth, edge = got.level === 'area' && fov / 2 > got.area.radius && need > (x.overview?.depth ?? -1), whole = x.overview?.depth >= 0;
      text = `${lead}This is your saved copy of ${x.name}, from ${day(got.area?.at || x.overview?.at || x.areas[0]?.at)}.${!short ? (edge ? (whole ? ' Around the saved place you see the overview.' : ' Around the saved place nothing is saved.') : '') : got.level === 'area' ? ' You have zoomed in past the detail that was saved.' : got.level === 'overview' ? (whole ? ' Only the overview is saved here.' : ' Only part of the overview is saved.') : ' This part of the sky is not saved.'}`;
      if (short && got.level !== 'area') go = nearest();
    }
    if (told === text + go?.name) return; told = text + go?.name;   // screen readers should hear it once, not at every move
    fill(copy, h('span', null, text), go && h('button', { onclick: () => aim({ name: go.name, ra: go.ra, dec: go.dec, fov: go.radius * 2, type: 'Saved place' }) }, `Go to ${go.name}`),
      off.why === 'switch' ? h('button', { onclick: async () => { await workOffline(false); location.reload(); } }, 'Go back online') : !x && h('a', { href: '#/offline' }, 'How to save maps'));
  }
  let settle = 0;
  const moved = () => { if (off) { clearTimeout(settle); settle = setTimeout(() => { if (!gone) note(); }, 250); } };
  /** The connection went while the page was open. */
  async function useSaved() {
    const now = await connection(); if (gone || !now.offline) return fill(copy);
    await disconnect(now, st.survey.id, st.target || PLACES[0]); if (gone) return; fill(hint);
    if (al && st.survey.id) { al.setBaseImageLayer(layer(A, st.survey)); tools?.based(st.survey); }
    note(); if (st.mode === 'here' || st.mode === 'by') draw();
  }
  const dropped = () => { if (!off) fill(copy, h('span', null, 'The connection has gone. What is on screen stays, but nothing new will load. '), h('button', { onclick: useSaved }, 'Show saved maps')); };
  const returned = () => { if (off?.why === 'switch') return; told = ''; if (off) fill(copy, h('span', null, 'The connection is back. '), h('button', { onclick: () => location.reload() }, 'Load every map again')); else fill(copy); };
  addEventListener('offline', dropped); addEventListener('online', returned);
  // Keep messages clear of the tuner and the readout above it: the tuner's height depends on the maps listed and on the width of the page.
  const fit = new ResizeObserver(() => { hint.style.bottom = `${tuner.offsetHeight + 36}px`; }); fit.observe(tuner);

  async function browse() {
    const box = document.getElementById('box'), out = h('div', { class: 'maps' }), f = { q: '', band: '', agency: '' };
    fill(box, h('div', { class: 'sheet' }, h('div', { class: 'split' }, h('h2', null, 'All sky maps'), h('button', { class: 'btn', onclick: () => box.close() }, 'Close')), out)); box.showModal();
    fill(out, loading('Fetching the survey registry…'));
    try { registry ||= await api('surveys'); } catch (e) { return fill(out, failure(`The registry did not answer: ${e.message}.`, () => { box.close(); browse(); })); }
    const list = h('ul'), count = h('p', { class: 'dim', role: 'status' }), agencies = [...new Set(registry.map((s) => s.agency))].sort();
    const go = () => {
      const m = registry.filter((s) => (!f.band || s.band === f.band) && (!f.agency || s.agency === f.agency) && (!f.q || `${s.title} ${s.id} ${s.about}`.toLowerCase().includes(f.q))).sort((a, b) => (b.sky || 0) - (a.sky || 0));
      count.textContent = `${n(m.length)} of ${n(registry.length)} maps${m.length > 150 ? ', widest 150 shown' : ''}`;
      fill(list, m.slice(0, 150).map((s) => h('li', null, h('button', { onclick: () => { box.close(); tune(lookup(s.id) || { id: s.id, name: s.title, agency: s.agency, range: s.sky ? `${s.sky >= 0.01 ? n(s.sky * 100) : '<1'}% of the sky` : '', custom: true }); } }, swatch(s.band), h('span', null, h('b', null, s.title), h('small', null, s.about || s.id)), h('span', { class: 'num' }, s.sky ? `${s.sky >= 0.01 ? n(s.sky * 100) : '<1'}%` : '')))));
    };
    fill(out, h('div', { class: 'find' }, h('input', { type: 'search', id: 'mq', placeholder: 'Telescope, survey or filter', 'aria-label': 'Filter maps', oninput: (e) => { f.q = e.target.value.toLowerCase(); go(); } }),
      h('select', { id: 'mb', 'aria-label': 'Wavelength', onchange: (e) => { f.band = e.target.value; go(); } }, h('option', { value: '' }, 'Any wavelength'), Object.entries(BANDS).map(([k, [t]]) => h('option', { value: k }, t))),
      h('select', { id: 'ma', 'aria-label': 'Agency', onchange: (e) => { f.agency = e.target.value; go(); } }, h('option', { value: '' }, 'Any agency'), agencies.map((a) => h('option', { value: a }, a)))), count, list);
    go();
  }

  // ---------- Observations ----------
  function search() {
    ctl?.abort(); ctl = new AbortController(); got.clear(); shown = 60; st.fresh = true; mark();
    const { ra, dec } = st.target, signal = ctl.signal;
    for (const a of archives) {
      got.set(a.id, { wait: true, rows: [] });
      api('observe', { archive: a.id, ra, dec, r: st.r }, signal).then((d) => got.set(a.id, { rows: d.rows, capped: d.capped }), (e) => { if (e.name !== 'AbortError') got.set(a.id, { rows: [], error: e.message }); }).then(() => { if (!signal.aborted && st.mode === 'here') later(); });
    }
    draw();
  }
  let due = 0;
  const later = () => { if (!due) due = setTimeout(() => { due = 0; if (!gone) draw(); }, 120); };
  // ---------- Panel tabs ----------
  const modes = () => h('div', { class: 'modes', role: 'group', 'aria-label': 'Panel' }, [['object', 'Object'], ['here', 'Observations'], ['by', 'Telescopes'], ['tags', 'My tags']].map(([m, t]) => h('button', { 'aria-pressed': String(st.mode === m), onclick: () => st.mode !== m && setMode(m) }, t, m === 'tags' && tags.all().length > 0 && h('small', null, n(tags.all().length)))));
  function setMode(m) {
    const was = st.mode; st.mode = m; paneCtl?.abort(); if (m !== 'tags') draft = null;
    if (was === 'by') { st.fresh = false; chosen = null; title(st.target); }
    if (m === 'by') { st.agency = st.band = ''; st.fresh = false; return recent(true); }
    if (m === 'here') { mark(); return st.fresh ? draw() : search(); }
    openPane(m);
  }
  function openPane(m) {
    st.mode = m; paneCtl?.abort(); paneCtl = new AbortController(); outlines?.removeAll(); mark();
    const host = h('div', { class: 'list pane' }); fill(panel, modes(), host);
    if (m === 'object') dossier(host, { ...st.target, info: infos.get(st.target.name) }, { signal: paneCtl.signal, fov: () => (al ? al.getFov()[0] : st.target.fov), tune: (id) => tune(lookup(id) || registry?.find((x) => x.id === id) || { id, name: id.split('/').slice(2).join(' '), agency: id.split('/')[0], range: '', custom: true }), tag });
    else tags.pane(host, { spot: () => st.target, go: (t) => { st.mode = 'object'; if (t.note || t.labels.length) infos.set(t.name, [t.labels.join(', '), t.note].filter(Boolean).join('. ')); aim({ name: t.name, ra: t.ra, dec: t.dec, type: 'My tag', fov: al ? Math.min(2, al.getFov()[0]) : 0.4 }); } }, draft);
  }
  const tag = (t) => { draft = { name: t.name && t.type !== 'Position' ? t.name : '', ra: t.ra, dec: t.dec, labels: t.labels || [], note: t.note || '' }; openPane('tags'); panel.querySelector('#tn')?.focus(); };
  async function open(t) {
    fill(hint, h('span', null, `Opening ${t.name}…`));
    // The Messier and NGC lists are only good to about an arcminute, so fetch the exact position before measuring anything.
    if (/^(M|NGC|IC|Abell) ?\d/.test(t.name)) try { const x = await api('resolve', { q: t.name }); if (Math.hypot((((x.ra - t.ra + 540) % 360) - 180) * Math.cos((t.dec * Math.PI) / 180), x.dec - t.dec) < 0.2) t = { ...t, ra: x.ra, dec: x.dec }; } catch { /* the catalogue position will do */ }
    if (gone) return;
    if (t.info) infos.set(t.name, t.info);
    fill(hint); st.mode = 'object'; st.fresh = false;
    const same = st.target?.name === t.name; aim({ ...t, fov: al.getFov()[0] }); if (same) openPane('object');
  }
  const say = (text) => fill(hint, text && h('span', null, text));
  // Rows sent over from the Query page.
  function plotted() {
    let rows; try { rows = JSON.parse(sessionStorage.getItem('deepfield:plot') || '[]'); } catch { rows = []; }
    if (!rows.length || !al) return;
    results?.removeAll(); if (!results) { results = A.catalog({ name: 'Query results', shape: 'circle', color: '#00a888', sourceSize: 9, onClick: null }); al.addCatalog(results); }
    results.addSources(rows.map(([name, ra, dec], i) => A.source(ra, dec, { name: name || `Row ${i + 1}`, info: 'From your query' })));
    tools?.setExtra(rows.map(([name, ra, dec], i) => ({ name: name || `Row ${i + 1}`, ra, dec, type: 'From your query' })));
    const m = (i) => rows.reduce((a, x) => a + x[i], 0) / rows.length, k = Math.PI / 180, vx = rows.reduce((a, x) => a + Math.cos(x[1] * k), 0), vy = rows.reduce((a, x) => a + Math.sin(x[1] * k), 0), ra = ((Math.atan2(vy, vx) / k) + 360) % 360, dec = m(2);
    const span = Math.max(0.05, ...rows.map((x) => Math.hypot((((x[1] - ra + 540) % 360) - 180) * Math.cos(dec * k), x[2] - dec)));
    al.gotoRaDec(ra, dec); al.setFoV(Math.min(180, span * 2.4)); st.target = { name: 'Query results', ra, dec, fov: Math.min(60, span * 2.4), type: `${n(rows.length)} positions` }; st.fresh = false; title(st.target);
    fill(hint, h('span', null, `${n(rows.length)} rows from your query. `), h('button', { onclick: () => { results.removeAll(); tools?.setExtra([]); sessionStorage.removeItem('deepfield:plot'); fill(hint); } }, 'Clear them'), h('button', { onclick: () => { location.hash = '#/query'; } }, 'Back to the query'));
  }

  async function recent(fresh) {
    ctl?.abort(); ctl = new AbortController();
    const signal = ctl.signal, id = st.by;
    if (fresh) { got.clear(); offset = 0; shown = 60; chosen = null; title(named()); }
    mark(); const prev = got.get(id)?.rows || [];
    got.set(id, { wait: true, rows: prev }); draw();
    try { const d = await api('latest', { archive: id, offset }, signal); const seen = new Set(prev.map((r) => `${r.id}|${r.filter}`)); const add = d.rows.filter((r) => !seen.has(`${r.id}|${r.filter}`)); got.set(id, { rows: prev.concat(add), dated: d.dated, end: !add.length }); offset += d.read || 60; } catch (e) { if (e.name === 'AbortError') return; got.set(id, { rows: prev, error: e.message }); }
    if (!gone) { shown = 1e4; draw(); }
  }
  const named = () => { const a = archives.find((x) => x.id === st.by); return { name: a?.name || '', type: `${a?.agency}${a?.partners ? `, ${a.partners}` : ''}. Pick an entry to go there` }; };
  const key = (r) => `${r.archive}|${r.id}|${r.filter || ''}|${r.start || ''}`;
  function select(r) {
    chosen = chosen === key(r) ? null : key(r);
    if (st.mode === 'by') title(chosen ? { name: r.target || r.id, type: r.mission, ra: r.ra, dec: r.dec } : named());
    if (chosen && r.ra !== null && al) { if (st.mode === 'by') { al.gotoRaDec(r.ra, r.dec); al.setFoV(size(r)); } else { const [w] = al.getFov(); if (w < size(r) / 2) al.setFoV(size(r)); } }
    draw();
  }
  const size = (r) => { const p = r.region?.find((x) => x.polygon)?.polygon; if (r.region?.[0]?.circle) return Math.max(0.05, r.region[0].circle[2] * 4); if (!p) return 0.4; const d = p.map((x) => x[1]); return Math.min(40, Math.max(0.02, (Math.max(...d) - Math.min(...d)) * 3)); };
  function shapes(r, o) {
    if (r.region) for (const s of r.region) outlines.add(s.polygon ? A.polygon(s.polygon, o) : A.circle(...s.circle, o));
    else if (r.ra !== null) outlines.add(A.circle(r.ra, r.dec, r.kind === 'source' ? 0.0012 : 0.004, o));
  }
  let hover = null;
  function outline(rows) {
    if (!outlines) return;
    outlines.removeAll();
    if (st.all) for (const r of rows.slice(0, 250)) shapes(r, { color: BANDS[r.band]?.[1] || '#999', lineWidth: 1 });
    const r = hover || rows.find((x) => key(x) === chosen);
    if (r) shapes(r, { color: '#ff5a47', lineWidth: 2.5 });
  }

  function draw() {
    if (gone || st.mode === 'object' || st.mode === 'tags') return;
    if (off && !archives.length) return fill(panel, modes(), h('p', { class: 'note' }, 'Without a connection the archives cannot be searched.'));
    const here = st.mode === 'here', every = [...got.values()].flatMap((g) => g.rows), waiting = [...got.values()].filter((g) => g.wait).length, failed = [...got].filter(([, g]) => g.error);
    const pass = (r, skip) => (skip === 'agency' || !st.agency || r.agency === st.agency) && (skip === 'band' || !st.band || r.band === st.band) && (!st.text || `${r.target} ${r.mission} ${r.instrument} ${r.filter} ${r.id}`.toLowerCase().includes(st.text));
    const rows = every.filter((r) => pass(r)), bands = Object.keys(BANDS).filter((b) => every.some((r) => r.band === b));
    if (here) rows.sort(SORT[st.sort][1]);
    outline(rows);
    const keep = document.activeElement?.id, scroll = panel.querySelector('.list')?.scrollTop || 0, caret = document.activeElement?.selectionStart;
    const agencyRow = here && h('div', { class: 'tabs small', role: 'group', 'aria-label': 'Agency' }, ['', ...AGENCIES].map((a) => { const c = every.filter((r) => pass(r, 'agency') && (!a || r.agency === a)).length, w = archives.some((x) => (!a || x.agency === a) && got.get(x.id)?.wait); return h('button', { 'aria-pressed': String(st.agency === a), class: w ? 'wait' : null, onclick: () => { st.agency = a; shown = 60; draw(); } }, a || 'All', h('small', null, n(c))); }));
    const tools = h('div', { class: 'tools' }, here ? [h('label', null, 'Within ', h('select', { id: 'sr', onchange: (e) => { st.r = Number(e.target.value); store.set('r', st.r); search(); } }, RADII.map(([v, t]) => h('option', { value: String(v), selected: v === st.r }, t)))), h('label', null, h('span', { class: 'vh' }, 'Sort'), h('select', { id: 'so', onchange: (e) => { st.sort = e.target.value; draw(); } }, Object.entries(SORT).map(([k, [t]]) => h('option', { value: k, selected: k === st.sort }, t)))), h('label', null, h('span', { class: 'vh' }, 'Wavelength'), h('select', { id: 'sb', onchange: (e) => { st.band = e.target.value; shown = 60; draw(); } }, h('option', { value: '' }, 'Any wavelength'), bands.map((b) => h('option', { value: b, selected: b === st.band }, BANDS[b][0]))))]
      : h('label', { class: 'grow' }, h('span', { class: 'vh' }, 'Telescope'), h('select', { id: 'sy', onchange: (e) => { st.by = e.target.value; recent(true); } }, AGENCIES.map((a) => h('optgroup', { label: a }, archives.filter((x) => x.agency === a).map((x) => h('option', { value: x.id, selected: x.id === st.by }, x.name)))))),
    h('input', { type: 'search', id: 'sf', placeholder: 'Filter by target, instrument…', 'aria-label': 'Filter results', value: st.raw || '', oninput: (e) => { st.raw = e.target.value; st.text = st.raw.toLowerCase(); shown = 60; draw(); } }),
    h('label', { class: 'chk' }, h('input', { type: 'checkbox', id: 'sa', checked: st.all, onchange: (e) => { st.all = e.target.checked; draw(); } }), 'Outline all on the sky'),
    st.agency === 'ISRO' || (!here && st.by === 'astrosat') ? h('label', { class: 'chk' }, h('input', { type: 'checkbox', id: 'sm', checked: !!moc, onchange: (e) => coverage(e.target.checked) }), 'Show every AstroSat field') : null);
    const g = got.get(st.by), a = archives.find((x) => x.id === st.by), capped = here && [...got].filter(([id, x]) => x.capped && (!st.agency || archives.find((y) => y.id === id).agency === st.agency)).map(([id]) => archives.find((y) => y.id === id).name);
    const status = off && !rows.length && !waiting ? null : here ? h('p', { class: 'dim', role: 'status' }, waiting ? `${n(rows.length)} so far, ${waiting} ${waiting === 1 ? 'archive' : 'archives'} still answering` : ((k) => `${n(rows.length)} ${rows.length === 1 ? 'record' : 'records'} from ${k} ${k === 1 ? 'archive' : 'archives'}${off && off.why !== 'archives' ? ', saved earlier' : ''}`)(new Set(rows.map((r) => r.archive)).size))
      : h('p', { class: 'dim', role: 'status' }, g?.wait ? 'Asking the archive…' : st.by === 'astrosat' ? `${n(rows.length)} sky fields imaged by AstroSat, richest first` : `${n(rows.length)} ${g?.dated ? 'recent observations' : 'observations'}, via ${a?.via}`);
    const list = h('div', { class: 'list' }, rows.slice(0, shown).map(item), rows.length > shown && h('button', { class: 'btn wide', onclick: () => { shown += 100; draw(); } }, 'Show more'),
      !here && g && !g.wait && !g.end && !g.error && rows.length > 0 && h('button', { class: 'btn wide', onclick: () => recent(false) }, 'Load more'),
      !rows.length && !waiting && !failed.length && h('p', { class: 'note' }, every.length ? 'Nothing matches these filters.' : st.agency === 'ISRO' ? 'AstroSat’s published catalogues have no source here.' : 'No archive has data here. Try a wider radius.'),
      !rows.length && waiting > 0 && loading(here ? 'Asking 19 archives…' : 'Asking the archive…'),
      st.agency === 'ISRO' && here && !waiting && !rows.length && h('button', { class: 'btn wide', onclick: () => { st.mode = 'by'; st.by = 'astrosat'; st.agency = ''; recent(true); } }, 'See where AstroSat has looked'),
      !waiting && capped?.length > 0 && rows.length <= shown && h('p', { class: 'dim pad' }, `Only the first results are shown for ${capped.join(', ')}. Narrow the radius to see the rest.`),
      off && failed.length > 0 && !waiting && h('p', { class: 'dim pad' }, rows.length ? `${n(failed.length)} of ${n(got.size)} archives could not be asked, because there is no connection.` : 'Without a connection the archives cannot be searched.'),
      !off && failed.map(([id, x]) => h('p', { class: 'dim pad' }, `${archives.find((y) => y.id === id)?.name}: ${x.error}. `, h('button', { class: 'link', onclick: () => (here ? retry(id) : recent(!g.rows.length)) }, 'Try again'))));
    fill(panel, modes(), agencyRow, tools, status, list);
    list.scrollTop = scroll;
    if (keep) { const el = panel.querySelector(`#${CSS.escape(keep)}`); if (el) { el.focus({ preventScroll: true }); if (caret !== null && caret !== undefined && el.setSelectionRange && el.type === 'search') el.setSelectionRange(caret, caret); } }
  }
  function retry(id) { got.set(id, { wait: true, rows: [] }); draw(); const { ra, dec } = st.target; api('observe', { archive: id, ra, dec, r: st.r }, ctl.signal).then((d) => got.set(id, { rows: d.rows, capped: d.capped }), (e) => got.set(id, { rows: [], error: e.message })).then(draw); }

  function item(r) {
    const on = key(r) === chosen, line = [r.mission, r.instrument, r.filter].filter(Boolean).join(', ');
    const facts = [day(r.start), expo(r.exposure), r.count > 1 && `${n(r.count)} exposures`, r.mag !== null && r.mag !== undefined && `magnitude ${r.mag}`, r.rows && `${n(r.rows)} ultraviolet detections`].filter(Boolean).join(' · ');
    const el = h('article', { class: on ? 'ob on' : 'ob', onmouseenter: () => { hover = r; paint(); }, onmouseleave: () => { hover = null; paint(); } },
      h('button', { class: 'head', 'aria-expanded': String(on), onclick: () => select(r) }, h('span', { class: 'pic th' }, !on && img(r.preview, ''), swatch(r.band)), h('span', { class: 'tx' }, h('b', null, r.target || r.id), h('span', null, line), h('small', null, facts))),
      on && h('div', { class: 'more' }, r.preview && h('div', { class: 'pic lg' }, img(r.preview, `Preview of ${r.target || r.id}`), h('span', { class: 'fallback' }, r.release && r.release > new Date().toISOString() ? `Private to the observing team until ${day(r.release)}.` : 'The archive has no public preview for this one yet.')),
        h('dl', { class: 'facts' }, [['Record', r.id], ['Agency', [r.agency, archives.find((a) => a.id === r.archive)?.partners].filter(Boolean).join(', ')], ['Position', r.ra !== null && `${r.ra.toFixed(4)}°, ${r.dec.toFixed(4)}°`], ['Note', r.note]].filter(([, v]) => v).map(([k, v]) => [h('dt', null, k), h('dd', null, v)])),
        h('div', { class: 'row' }, ext(r.page, r.kind === 'field' || r.kind === 'source' ? 'Read the paper' : 'Open in archive', 'btn'), !(r.release && r.release > new Date().toISOString()) && ext(r.product, r.product?.endsWith('/') ? 'Data folder' : 'Download data', 'btn'), r.ra !== null && st.mode === 'by' && h('button', { class: 'btn', onclick: () => { st.mode = 'here'; st.fresh = false; chosen = null; aim({ name: r.target || r.id, ra: r.ra, dec: r.dec, fov: size(r) }); } }, 'Everything here'), r.ra !== null && h('button', { class: 'btn', onclick: () => tag({ name: r.target || r.id, ra: r.ra, dec: r.dec, labels: [r.mission.toLowerCase()], note: `${r.mission} record ${r.id}` }) }, 'Tag'))));
    return el;
  }
  const paint = () => { const every = [...got.values()].flatMap((g) => g.rows); outline(st.all ? every.filter((r) => (!st.agency || r.agency === st.agency) && (!st.band || r.band === st.band)) : every); };
  async function coverage(on) {
    if (!on) { moc?.removeAll(); moc = null; return draw(); }
    if (!al) return draw();
    try {
      const fields = await api('coverage');
      moc = A.graphicOverlay({ color: BANDS.uv[1], lineWidth: 2 }); al.addOverlay(moc);
      for (const [ra, dec, r] of fields) moc.add(A.circle(ra, dec, r));
      al.setFoV(90);
    } catch (e) { moc = null; msg.textContent = `The AstroSat coverage did not load: ${e.message}.`; }
    draw();
  }

  // ---------- Start ----------
  drawPlaces(); drawTuner();
  const now = connection();
  const [list] = await Promise.all([api('archives').catch(() => []), (async () => {
    try {
      A = (await import('/vendor/aladin/aladin.js')).default; await A.init;
      // Starting the viewer takes about as long as finding out whether there is a connection. If that is slow, carry on and correct it later.
      const net = await Promise.race([now, new Promise((ok) => { setTimeout(ok, 1200, null); })]);
      if (gone) return;
      const ra = Number(params.get('ra')), dec = Number(params.get('dec'));
      if (net?.offline) { await disconnect(net, params.get('s') || st.survey.id, params.has('ra') && Number.isFinite(ra) && Number.isFinite(dec) ? { ra, dec } : PLACES[0]); if (gone) return; }
      else { useCopies(false); if (!net) now.then((x) => { if (!gone && x.offline) useSaved(); }); }
      al = A.aladin('#atlas', { survey: off ? layer(A, st.survey) : params.get('s') || st.survey.id, log: false, fov: 2.6, target: '10.6847 41.2688', cooFrame: 'ICRSd', showReticle: false, showLayersControl: false, showGotoControl: false, showFrame: false, showFullscreenControl: false, showCooLocation: false, showFov: false, showProjectionControl: false, showZoomControl: false, showStatusBar: false, showContextMenu: false, showSettingsControl: false, showShareControl: false, showSimbadPointerControl: false, showColorPickerControl: false, backgroundColor: '#000' });
      outlines = A.graphicOverlay({ color: '#ff5a47', lineWidth: 2 }); spot = A.graphicOverlay({ color: '#f3eee3', lineWidth: 1 }); al.addOverlay(spot); al.addOverlay(outlines);
      tools = mount({ A, al, say, only: () => off?.stops || null, blank: (m) => { if (hint.textContent || st.survey.id !== m.id) return; const dec = al.getRaDec()[1], other = ['RACS mid', 'NVSS', 'TGSS'].map((x) => RADIO_STOPS.find((y) => y.name === x)).find((x) => x.id !== m.id && dec >= x.dec[0] && dec <= x.dec[1]); fill(hint, h('span', null, `${m.name} has not mapped this part of the sky. `), other && h('button', { onclick: () => tune(other) }, `Use ${other.name}, ${other.freq}`)); } });
      stage.parentNode.querySelector('.dock').append(tools.panel, tools.readout); drawTuner();
      // When the address names another map than the last one used, apply() switches to it in a moment; loading the old one first would be wasted.
      if (off || !params.get('s') || params.get('s') === st.survey.id) { if (measured(st.survey) || st.survey.as) al.setBaseImageLayer(layer(A, st.survey)); if (st.survey.id) tools.based(st.survey); }
      al.on('positionChanged', moved); al.on('zoomChanged', moved); note();
      al.on('click', async (o) => {
        if (!o || o.isDragging || !Number.isFinite(o.ra)) return;
        if (tools.measuring()) return tools.point(o);
        const known = tools.hit(o); if (known) return open(known);
        const r = Math.min(1, Math.max(0.0005, al.getFov()[0] / 40));
        fill(hint, h('span', null, 'Looking up this spot…'));
        const here = { name: `${o.ra.toFixed(4)}, ${o.dec >= 0 ? '+' : ''}${o.dec.toFixed(4)}`, ra: o.ra, dec: o.dec, type: 'Position', fov: al.getFov()[0] };
        const btn = (t, x) => h('button', { onclick: () => { fill(hint); if (st.mode !== 'here') st.mode = 'object'; aim(x); } }, t), pin = () => h('button', { onclick: () => { fill(hint); tag(here); } }, 'Tag this spot');
        try { const f = await api('identify', { ra: o.ra.toFixed(5), dec: o.dec.toFixed(5), r: r.toFixed(5) }); fill(hint, f.length ? [h('span', null, 'Near this spot: '), f.slice(0, 3).map((x) => btn(x.name, { ...x, fov: here.fov }))] : h('span', null, 'No catalogued object here. '), btn('Open this position', here), pin()); } catch { fill(hint, h('span', null, off ? 'Without a connection the object catalogues cannot be asked. ' : 'The object catalogues did not answer. '), btn('Open this position', here), pin()); }
      });
    } catch (e) { console.error(e); fill(stage, h('p', { class: 'note' }, 'The sky viewer needs WebGL 2, which this browser has turned off. Archive search still works.')); }
  })()]);
  archives = list;
  if (!gone) { if (!archives.length && !off) fill(panel, failure('The list of archives did not load.', () => location.reload())); else apply(params); }
  return { update: apply, leave() { gone = true; clearTimeout(settle); fit.disconnect(); removeEventListener('offline', dropped); removeEventListener('online', returned); ctl?.abort(); paneCtl?.abort(); tools?.leave(); fill(stage); } };
}
