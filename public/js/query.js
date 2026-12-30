// Catalogue queries in ADQL, the astronomers' SQL, sent straight to each archive's own service.
import { h, fill, api, store, n, failure, loading } from './dom.js';
import { plot, save, toCsv, INK } from './charts.js';

const EXAMPLES = [
  ['Pulsars within 1 kiloparsec', 'heasarc', 'select name, ra, dec, dm, "distance", assoc_object\nfrom atnfpulsar\nwhere "distance" < 1 and dm > 0', 'dm', 'distance'],
  ['Bright GMRT sources near Cygnus', 'heasarc', 'select top 500 name, ra, dec, int_flux_150_mhz, major_axis\nfrom gmrtas150m\nwhere ra between 295 and 305 and dec between 35 and 45\n  and int_flux_150_mhz > 500', 'ra', 'dec'],
  ['ASKAP sources around Centaurus A', 'casda', "select top 1000 name, ra, dec, total_flux, peak_flux\nfrom AS110.racs_mid_sources_v01\nwhere 1 = contains(point('ICRS', ra, dec), circle('ICRS', 201.365, -43.019, 1.5))", 'peak_flux', 'total_flux'],
  ['LOFAR sources in the Lockman Hole', 'astron', "select top 1000 source_name, ra, \"dec\", total_flux, maj\nfrom lotss_dr3.main_sources\nwhere 1 = contains(point('ICRS', ra, \"dec\"), circle('ICRS', 161.75, 58.08, 0.6))", 'maj', 'total_flux'],
  ['Planets with measured size and mass', 'exoplanets', 'select pl_name, ra, dec, pl_rade, pl_bmasse, pl_eqt, disc_facility\nfrom pscomppars\nwhere pl_rade is not null and pl_bmasse is not null and sy_dist < 200', 'pl_bmasse', 'pl_rade'],
  ['Newest Webb images', 'esasky', 'select top 200 target_name, ra_deg, dec_deg, instrument, filter, start_time\nfrom observations.mv_v_v_esasky_jwst_images_fdw_fdw\norder by start_time desc', 'ra_deg', 'dec_deg'],
];
const RA = /^_?(ra|raj2000|ra_deg|s_ra|ra_j2000|raj_deg)$/i, DEC = /^_?(dec|dej2000|dec_deg|s_dec|dec_j2000|de|decj_deg)$/i, NAME = /name|^id$|target|source_id|^uid$/i;

export function show(root) {
  const last = store.get('query', null), s = { service: last?.service || EXAMPLES[1][1], res: null, x: '', y: '', sort: -1, dir: 1, shown: 100, lx: false, ly: false };
  const box = h('textarea', { id: 'adql', rows: '8', spellcheck: 'false', 'aria-label': 'ADQL query' }), pick = h('select', { id: 'qs', onchange: () => { s.service = pick.value; browse(); } }), out = h('div', { class: 'out' }), side = h('aside', { class: 'schema', 'aria-label': 'Tables' }), run = h('button', { class: 'btn main', onclick: () => go() }, 'Run query'), holds = h('p', { class: 'dim' });
  box.value = last?.q || EXAMPLES[1][2]; let services = [], ctl = null;
  box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); go(); } });
  root.append(h('section', { class: 'page' }, h('h1', null, 'Query'), h('p', { class: 'lede' }, 'Ask the archives’ catalogues directly in ADQL, the astronomers’ version of SQL. Plot the answer, put it on the sky, or save it for TOPCAT.'),
    h('div', { class: 'ideas' }, EXAMPLES.map(([t, sv, q, x, y]) => h('button', { onclick: () => { s.service = sv; box.value = q; pick.value = sv; browse(); go(x, y); } }, t))),
    h('div', { class: 'console' }, h('div', { class: 'edit' }, h('div', { class: 'find' }, h('label', null, 'Archive', pick)), holds, box, h('div', { class: 'row' }, run, h('span', { class: 'dim' }, 'Ctrl or ⌘ + Enter. Up to 5,000 rows come back.'))), side), out));
  api('services').then((d) => { services = d; fill(pick, d.map((x) => h('option', { value: x.id, selected: x.id === s.service }, x.name))); browse(); }).catch((e) => fill(side, failure(e.message)));

  async function browse() {
    const id = s.service, info = services.find((x) => x.id === id); holds.textContent = info ? `${info.holds}.` : ''; fill(side, loading('Loading tables…'));
    let list; try { list = await api('tables', { service: id }); } catch (e) { if (id === s.service) fill(side, failure(`The table list did not load: ${e.message}.`, browse)); return; }
    if (id !== s.service) return;
    const ul = h('ul'), f = h('input', { type: 'search', id: 'qf', placeholder: `Search ${n(list.length)} tables`, 'aria-label': 'Search tables', oninput: () => draw() });
    const quote = (t) => (/^[a-z_][\w.]*$/i.test(t) && !/^(first|order|table)$/i.test(t) ? t : `"${t}"`);
    const draw = () => { const q = f.value.toLowerCase(), m = list.filter((t) => !q || `${t.name} ${t.about || ''}`.toLowerCase().includes(q)); fill(ul, m.slice(0, 80).map((t) => h('li', null, h('details', { ontoggle: async (e) => { const d = e.target, c = d.querySelector('div'); if (!d.open || c.dataset.done) return; c.dataset.done = 1; fill(c, loading('Loading columns…')); try { const cols = await api('columns', { service: id, table: t.name }); fill(c, h('button', { class: 'link', onclick: () => { box.value = `select top 100 *\nfrom ${quote(t.name)}`; box.focus(); } }, 'Start a query'), h('dl', null, cols.map((x) => [h('dt', null, h('button', { onclick: () => { box.setRangeText(` ${x.name}`, box.selectionStart, box.selectionEnd, 'end'); box.focus(); } }, x.name), x.unit && h('small', null, ` ${x.unit}`)), h('dd', null, x.about || '')]))); } catch (x) { delete c.dataset.done; fill(c, h('p', { class: 'dim' }, x.message)); } } }, h('summary', null, h('b', null, t.name), t.about && h('small', null, t.about)), h('div')))), m.length > 80 && h('li', { class: 'dim' }, `${n(m.length - 80)} more. Type to narrow the list.`), !m.length && h('li', { class: 'dim' }, 'No table matches.')); };
    fill(side, f, ul); draw();
  }
  async function go(x, y) {
    ctl?.abort(); ctl = new AbortController(); store.set('query', { service: s.service, q: box.value }); run.disabled = true; run.textContent = 'Running…'; fill(out, loading(`Asking ${services.find((k) => k.id === s.service)?.name || 'the archive'}…`)); const t = Date.now();
    try {
      const d = await api('query', { service: s.service, q: box.value }, ctl.signal); s.res = d; s.sort = -1; s.shown = 100;
      const nums = d.columns.filter((c, i) => d.rows.slice(0, 50).some((r) => typeof r[i] === 'number')); s.x = nums.includes(x) ? x : nums.find((c) => RA.test(c)) || nums[0] || ''; s.y = nums.includes(y) ? y : nums.find((c) => DEC.test(c)) || nums[1] || ''; s.nums = nums; s.lx = s.ly = false; s.took = (Date.now() - t) / 1000; for (const [a, k] of [[s.x, 'lx'], [s.y, 'ly']]) { const v = d.rows.map((r) => r[d.columns.indexOf(a)]).filter((q) => typeof q === 'number'); s[k] = v.length > 3 && !RA.test(a) && !DEC.test(a) && Math.min(...v) > 0 && Math.max(...v) / Math.min(...v) > 100; }
      draw();
    } catch (e) { if (e.name !== 'AbortError') fill(out, h('div', { class: 'note', role: 'alert' }, h('p', null, e.status === 422 ? 'The archive could not run this query. It said:' : `No answer: ${e.message}.`), e.status === 422 && h('pre', null, e.message))); }
    run.disabled = false; run.textContent = 'Run query';
  }
  function draw() {
    const { columns: C, rows, capped } = s.res, ix = C.indexOf(s.x), iy = C.indexOf(s.y), ra = C.findIndex((c) => RA.test(c)), dec = C.findIndex((c) => DEC.test(c)), nm = C.findIndex((c) => NAME.test(c));
    if (!rows.length) return fill(out, h('p', { class: 'note' }, 'The query ran and matched no rows.'));
    const pts = rows.filter((r) => typeof r[ix] === 'number' && typeof r[iy] === 'number' && (!s.lx || r[ix] > 0) && (!s.ly || r[iy] > 0)), sorted = s.sort < 0 ? rows : [...rows].sort((a, b) => { const p = a[s.sort], q = b[s.sort]; if (p === null || q === null) return (p === null) - (q === null); return (typeof p === 'number' && typeof q === 'number' ? p - q : String(p).localeCompare(String(q))) * s.dir; });
    const sel = (id, v, on) => h('select', { id, onchange: (e) => { on(e.target.value); draw(); } }, s.nums.map((c) => h('option', { value: c, selected: c === v }, c)));
    const pos = ra >= 0 && dec >= 0 ? rows.filter((r) => typeof r[ra] === 'number' && typeof r[dec] === 'number') : [];
    fill(out, h('div', { class: 'split' }, h('p', { class: 'dim', role: 'status' }, `${n(rows.length)} rows in ${s.took.toFixed(1)} s${capped ? ', the most one query returns' : ''}`), h('div', { class: 'row' }, pos.length > 0 && h('button', { class: 'btn', onclick: () => { try { sessionStorage.setItem('deepfield:plot', JSON.stringify(pos.slice(0, 3000).map((r) => [nm >= 0 ? String(r[nm]) : '', r[ra], r[dec]]))); location.hash = '#/sky?plot=1'; } catch { /* storage off */ } } }, 'Show on the sky'), h('button', { class: 'btn', onclick: () => save('deepfield-query.csv', 'text/csv', toCsv(C, sorted)) }, 'Save CSV'))),
      s.nums.length > 1 && h('div', { class: 'scatter' }, h('div', { class: 'find' }, h('label', null, 'Across', sel('qx', s.x, (v) => { s.x = v; })), h('label', null, 'Up', sel('qy', s.y, (v) => { s.y = v; })), h('label', { class: 'chk' }, h('input', { type: 'checkbox', id: 'qlx', checked: s.lx, onchange: (e) => { s.lx = e.target.checked; draw(); } }), 'Log across'), h('label', { class: 'chk' }, h('input', { type: 'checkbox', id: 'qly', checked: s.ly, onchange: (e) => { s.ly = e.target.checked; draw(); } }), 'Log up')),
        pts.length ? plot({ title: `${s.y} against ${s.x}`, height: 380, left: 58, x: { label: s.x, log: s.lx }, y: { label: s.y, log: s.ly }, series: [{ name: s.y, color: INK.a, kind: 'dot', pts: pts.map((r) => [r[ix], r[iy], null, r]), tip: (p) => [`${p[0]}, ${p[1]}`, nm >= 0 ? String(p[3][nm]) : `${s.x}, ${s.y}`] }] }) : h('p', { class: 'dim' }, 'Nothing to plot for these columns.')),
      h('div', { class: 'scroll', tabindex: '0', role: 'region', 'aria-label': 'Results' }, h('table', { class: 'res' }, h('thead', null, h('tr', null, C.map((c, i) => h('th', { 'aria-sort': s.sort === i ? (s.dir > 0 ? 'ascending' : 'descending') : 'none' }, h('button', { onclick: () => { s.dir = s.sort === i ? -s.dir : 1; s.sort = i; draw(); } }, c))))), h('tbody', null, sorted.slice(0, s.shown).map((r) => h('tr', null, r.map((v) => h('td', { class: typeof v === 'number' && 'num' }, v === null || v === '' ? '–' : String(v).slice(0, 80)))))))),
      sorted.length > s.shown && h('button', { class: 'btn wide', onclick: () => { s.shown += 300; draw(); } }, 'Show more rows'));
  }
  if (!last) go(EXAMPLES[1][3], EXAMPLES[1][4]);
  return { leave() { ctl?.abort(); } };
}
