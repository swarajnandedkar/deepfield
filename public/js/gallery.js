import { h, fill, api, tabs, failure, loading, n } from './dom.js';
import { grid } from './viewer.js';

const SOURCES = [['webb', 'Webb'], ['hubble', 'Hubble'], ['isro', 'ISRO'], ['nasa', 'NASA library'], ['eso', 'ESO']];
const IDEAS = { webb: ['deep field', 'nebula', 'galaxy', 'exoplanet', 'Jupiter'], hubble: ['deep field', 'black hole', 'nebula', 'cluster', 'Saturn'], nasa: ['deep space', 'Voyager', 'Cassini', 'black hole', 'Chandra', 'Chandrayaan'], eso: ['nebula', 'black hole', 'Milky Way', 'galaxy'], isro: [] };
const SETS = [['', 'All'], ['chandrayaan3', 'Chandrayaan-3'], ['suit', 'Sun by SUIT'], ['aditya', 'Aditya-L1'], ['xposat', 'XPoSat'], ['astrosat', 'AstroSat']];

export function show(root, params) {
  let s = { source: params.get('source') || 'webb', q: params.get('q') || '', set: params.get('set') || '' }, items = [], page = 1, more = false, total = null, turn = 0;
  const input = h('input', { type: 'search', id: 'gq', placeholder: 'Search pictures', 'aria-label': 'Search pictures', value: s.q });
  const top = h('div'), out = h('div', { class: 'out' });
  root.append(h('section', { class: 'page' }, h('h1', null, 'Gallery'), h('p', { class: 'lede' }, 'Processed pictures, straight from each agency’s own library.'), top, out));
  const go = (next) => { const p = new URLSearchParams(Object.entries({ ...s, ...next }).filter(([, v]) => v)); location.hash = `#/gallery?${p}`; };

  async function run(fresh) {
    const mine = ++turn;
    if (fresh) { items = []; page = 1; more = false; total = null; fill(out, loading('Asking the archive for pictures…')); }
    try {
      const d = await api('images', { source: s.source, q: s.q, page, set: s.source === 'isro' ? s.set : '' });
      if (mine !== turn) return;
      items = items.concat(d.items); more = d.more; total = d.total ?? null;
      draw();
    } catch (e) { if (mine === turn) fill(out, items.length ? grid(items, s.source) : null, failure(`No pictures arrived: ${e.message}.`, () => run(!items.length))); }
  }
  function draw() {
    const src = ['webb', 'hubble', 'eso'].includes(s.source) ? s.source : null;
    if (!items.length) return fill(out, h('p', { class: 'note' }, `Nothing matches “${s.q}” in this library. Try a broader word.`));
    fill(out, h('p', { class: 'dim' }, total ? `${n(items.length)} of ${n(total)} pictures` : `${n(items.length)} pictures`), grid(items, src),
      more && h('button', { class: 'btn wide', onclick: (e) => { e.target.disabled = true; e.target.textContent = 'Loading…'; page++; run(false); } }, 'Show more'));
  }
  function head() {
    input.value = s.q;
    fill(top, tabs(SOURCES, s.source, (source) => go({ source, set: '' }), 'Library'),
      h('form', { class: 'find', onsubmit: (e) => { e.preventDefault(); go({ q: input.value.trim() }); } }, input, h('button', { class: 'btn' }, 'Search')),
      s.source === 'isro' ? tabs(SETS, s.set, (set) => go({ set }), 'Mission') : h('div', { class: 'ideas' }, IDEAS[s.source]?.map((q) => h('button', { onclick: () => go({ q }) }, q))));
  }
  head(); run(true);
  return { update(p) { s = { source: p.get('source') || 'webb', q: p.get('q') || '', set: p.get('set') || '' }; head(); run(true); } };
}
