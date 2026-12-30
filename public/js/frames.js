import { h, fill, api, tabs, failure, loading, n } from './dom.js';
import { grid } from './viewer.js';

const MISSIONS = [
  ['New Horizons', { planet: 'Pluto', target: 'Pluto', instrument: 'New Horizons LORRI', from: '2015-07-13', to: '2015-07-15' }, 'The only close look at Pluto, plus Jupiter on the way.', [
    ['Pluto flyby, July 2015', { planet: 'Pluto', target: 'Pluto', instrument: 'New Horizons LORRI', from: '2015-07-13', to: '2015-07-15' }], ['Charon', { planet: 'Pluto', target: 'Charon', instrument: 'New Horizons LORRI', from: '2015-07-13', to: '2015-07-15' }], ['Jupiter, 2007', { planet: 'Jupiter', target: 'Jupiter' }], ['Io', { planet: 'Jupiter', target: 'Io' }]]],
  ['Voyager', { planet: 'Jupiter', target: 'Jupiter', from: '1979-03-01', to: '1979-03-06' }, 'Camera frames from the 1979 to 1989 encounters with the four giant planets.', [
    ['Jupiter, March 1979', { planet: 'Jupiter', target: 'Jupiter', from: '1979-03-01', to: '1979-03-06' }], ['Io’s volcanoes', { planet: 'Jupiter', target: 'Io', from: '1979-03-04', to: '1979-03-06' }], ['Saturn, November 1980', { planet: 'Saturn', target: 'Saturn', from: '1980-11-01', to: '1980-11-13' }], ['Miranda', { planet: 'Uranus', target: 'Miranda' }], ['Neptune, August 1989', { planet: 'Neptune', target: 'Neptune', from: '1989-08-20', to: '1989-08-25' }], ['Triton', { planet: 'Neptune', target: 'Triton', from: '1989-08-24', to: '1989-08-26' }]]],
  ['Cassini', { planet: 'Saturn', target: 'Enceladus', instrument: 'Cassini ISS' }, 'Thirteen years in orbit around Saturn, from 2004 to 2017.', [
    ['Enceladus', { planet: 'Saturn', target: 'Enceladus', instrument: 'Cassini ISS' }], ['Saturn’s rings', { planet: 'Saturn', target: 'Saturn Rings', instrument: 'Cassini ISS' }], ['Titan', { planet: 'Saturn', target: 'Titan', instrument: 'Cassini ISS' }], ['Hyperion', { planet: 'Saturn', target: 'Hyperion', instrument: 'Cassini ISS' }], ['Final weeks', { planet: 'Saturn', instrument: 'Cassini ISS', from: '2017-08-25', to: '2017-09-15' }]]],
  ['Galileo', { planet: 'Jupiter', target: 'Europa' }, 'Eight years in orbit around Jupiter and its moons.', [['Europa', { planet: 'Jupiter', target: 'Europa' }], ['Io', { planet: 'Jupiter', target: 'Io' }], ['Ganymede', { planet: 'Jupiter', target: 'Ganymede' }], ['Callisto', { planet: 'Jupiter', target: 'Callisto' }]]],
  ['Perseverance', null, 'The newest frames from Jezero Crater, as they reach Earth.'], ['Curiosity', null, 'The newest frames from Gale Crater, as they reach Earth.'],
];
const KEYS = ['planet', 'target', 'instrument', 'from', 'to'];
export function show(root, params) {
  let s, turn = 0;
  const top = h('div'), out = h('div', { class: 'out' });
  root.append(h('section', { class: 'page' }, h('h1', null, 'Raw frames'), h('p', { class: 'lede' }, 'Unprocessed camera frames, as the spacecraft sent them. Noise, gaps and calibration shots included.'), top, out));
  const read = (p) => { const mission = MISSIONS.some((m) => m[0] === p.get('mission')) ? p.get('mission') : 'New Horizons'; const def = MISSIONS.find((m) => m[0] === mission)[1], own = KEYS.some((k) => p.has(k)); s = { mission, page: Math.max(1, Number(p.get('page')) || 1) }; for (const k of KEYS) s[k] = (own ? p.get(k) : def?.[k]) || ''; };
  const none = Object.fromEntries(KEYS.map((k) => [k, '']));
  const go = (next) => { const q = { ...s, page: 1, ...next }; location.hash = `#/frames?${new URLSearchParams(Object.entries(q).filter(([k, v]) => v || k === 'planet'))}`; };

  async function run() {
    const mine = ++turn, def = MISSIONS.find((m) => m[0] === s.mission), rover = !def[1];
    const sel = h('div', { class: 'find' });
    fill(top, tabs(MISSIONS.map((m) => [m[0], m[0]]), s.mission, (mission) => go({ mission, ...none, ...MISSIONS.find((m) => m[0] === mission)[1] }), 'Mission'), h('p', { class: 'dim' }, def[2]),
      def[3] && h('div', { class: 'ideas' }, def[3].map(([t, f]) => h('button', { 'aria-pressed': String(KEYS.every((k) => (f[k] || '') === s[k])), onclick: () => go({ ...none, ...f }) }, t))), sel);
    fill(out, loading('Fetching frames…'));
    if (!rover) api('facets', { mission: s.mission, planet: s.planet }).then((f) => {
      if (mine !== turn) return;
      const pick = (id, label, all, list, cur, on) => h('label', null, label, h('select', { id, onchange: (e) => on(e.target.value) }, h('option', { value: '' }, all), list.map((x) => h('option', { value: x.name, selected: x.name === cur }, `${x.name} (${n(x.n)})`))));
      fill(sel, pick('fp', 'Encounter', 'All encounters', f.planets, s.planet, (planet) => go({ planet, target: '' })), pick('ft', 'Pointed at', 'Anything', f.targets, s.target, (target) => go({ target })), pick('fi', 'Instrument', 'Any instrument', f.instruments, s.instrument, (instrument) => go({ instrument })),
        [['from', 'From'], ['to', 'Until']].map(([k, t]) => h('label', null, t, h('input', { type: 'date', id: `f${k}`, value: s[k], onchange: (e) => go({ [k]: e.target.value }) }))),
        KEYS.some((k) => s[k]) && h('button', { class: 'btn', onclick: () => go(none) }, 'Clear filters'));
    }).catch(() => fill(sel, h('p', { class: 'dim' }, 'Filters are unavailable right now.')));
    try {
      const d = await api('frames', s);
      if (mine !== turn) return;
      if (!d.items.length) return fill(out, h('p', { class: 'note' }, 'No frames match these filters.'));
      const last = d.total ? Math.ceil(d.total / 48) : null;
      const pager = () => h('div', { class: 'pager' }, h('button', { class: 'btn', disabled: s.page <= 1, onclick: () => go({ page: s.page - 1 }) }, 'Previous'),
        h('label', null, 'Page ', h('input', { type: 'number', min: '1', max: last ? String(last) : undefined, value: String(s.page), 'aria-label': 'Page number', onchange: (e) => go({ page: Math.min(last || 1e6, Math.max(1, Math.round(+e.target.value) || 1)) }) }), last ? ` of ${n(last)}` : ''),
        h('button', { class: 'btn', disabled: last ? s.page >= last : d.items.length < 40, onclick: () => go({ page: s.page + 1 }) }, 'Next'));
      fill(out, h('div', { class: 'split' }, h('p', { class: 'dim' }, d.total ? `${n(d.total)} frames` : ''), pager()), grid(d.items), pager());
    } catch (e) { if (mine === turn) fill(out, failure(`No frames arrived: ${e.message}.`, run)); }
  }
  read(params); run();
  return { update(p) { read(p); run(); scrollTo(0, 0); } };
}
