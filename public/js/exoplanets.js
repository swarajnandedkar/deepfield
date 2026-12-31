import { h, fill, api, failure, loading, n } from './dom.js';

const COLS = [['name', 'Planet'], ['host', 'Star'], ['year', 'Found'], ['facility', 'Found with'], ['method', 'Method'], ['radius', 'Radius (Earths)', 2], ['mass', 'Mass (Earths)', 1], ['period', 'Year (days)', 2], ['temp', 'Temperature (K)', 0], ['dist', 'Distance (parsecs)', 1]];
const PRESETS = {
  all: ['All planets', () => true], small: ['Earth-sized', (p) => p.radius >= 0.8 && p.radius <= 1.25], temperate: ['Small and temperate', (p) => p.radius <= 2 && p.radius > 0 && p.temp >= 180 && p.temp <= 310],
  near: ['Within 10 parsecs', (p) => p.dist !== null && p.dist <= 10], giant: ['Hot Jupiters', (p) => p.radius >= 8 && p.period !== null && p.period <= 10], recent: ['Found this year or last', (p) => p.year >= new Date().getFullYear() - 1],
};
export async function show(root) {
  const out = h('div', { class: 'out' });
  root.append(h('section', { class: 'page' }, h('h1', null, 'Exoplanets'), h('p', { class: 'lede' }, 'Every confirmed planet in the NASA Exoplanet Archive, from Kepler, TESS, Gaia and ground-based observatories. ', h('a', { href: '#/planets' }, 'Search for one yourself'), '.'), out));
  let all, s = { q: '', preset: 'all', method: '', sort: 'dist', dir: 1, shown: 100 };
  async function start() {
    fill(out, loading('Fetching the planet table…'));
    try { const d = await api('exoplanets'); all = d.rows.map((r) => Object.fromEntries(d.columns.map((c, i) => [c, r[i]]))); } catch (e) { return fill(out, failure(`The planet table did not arrive: ${e.message}.`, start)); }
    const count = h('p', { class: 'dim', role: 'status' }), body = h('div'), chips = h('div');
    const methods = Object.entries(Object.groupBy ? Object.groupBy(all, (p) => p.method) : all.reduce((o, p) => ((o[p.method] ||= []).push(p), o), {})).sort((a, b) => b[1].length - a[1].length);
    fill(out, chips, h('div', { class: 'find' },
      h('input', { type: 'search', id: 'pq', placeholder: 'Planet, star or observatory', 'aria-label': 'Filter planets', oninput: (e) => { s.q = e.target.value.toLowerCase(); s.shown = 100; draw(); } }),
      h('select', { id: 'pm', 'aria-label': 'Discovery method', onchange: (e) => { s.method = e.target.value; s.shown = 100; draw(); } }, h('option', { value: '' }, 'Any method'), methods.map(([m, l]) => h('option', { value: m }, `${m} (${n(l.length)})`)))), count, body);
    function draw() {
      fill(chips, h('div', { class: 'tabs', role: 'group', 'aria-label': 'Quick filters' }, Object.entries(PRESETS).map(([k, [t]]) => h('button', { 'aria-pressed': String(k === s.preset), onclick: () => { s.preset = k; s.shown = 100; draw(); } }, t))));
      const rows = all.filter((p) => PRESETS[s.preset][1](p) && (!s.method || p.method === s.method) && (!s.q || `${p.name} ${p.host} ${p.facility}`.toLowerCase().includes(s.q)));
      rows.sort((a, b) => { const x = a[s.sort], y = b[s.sort]; if (x === null || y === null) return (x === null) - (y === null); return (typeof x === 'string' ? x.localeCompare(y, 'en', { numeric: true }) : x - y) * s.dir; });
      count.textContent = `${n(rows.length)} of ${n(all.length)} planets`;
      fill(body, h('div', { class: 'scroll', tabindex: '0', role: 'region', 'aria-label': 'Planet table' }, h('table', null,
        h('thead', null, h('tr', null, COLS.map(([k, t, d]) => h('th', { class: d !== undefined && 'num', 'aria-sort': s.sort === k ? (s.dir > 0 ? 'ascending' : 'descending') : 'none' }, h('button', { onclick: () => { s.dir = s.sort === k ? -s.dir : 1; s.sort = k; draw(); } }, t))))),
        h('tbody', null, rows.slice(0, s.shown).map((p) => h('tr', null, COLS.map(([k, , d]) => h('td', { class: d !== undefined && 'num' },
          k === 'name' ? h('a', { href: `#/sky?${new URLSearchParams({ t: p.host, ra: p.ra, dec: p.dec, fov: 0.3 })}` }, p.name) : d !== undefined ? n(p[k], d) : p[k] ?? '–'))))))),
      rows.length > s.shown && h('button', { class: 'btn wide', onclick: () => { s.shown += 200; draw(); } }, 'Show more'), !rows.length && h('p', { class: 'note' }, 'No planet matches. Clear a filter to widen the search.'));
    }
    draw();
  }
  start();
  return {};
}
