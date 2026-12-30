// The user's own tags: named positions with labels and notes, kept in this browser and exportable to DS9, TOPCAT or a file.
import { h, fill, store, n } from './dom.js';
import { hms, dms } from './astro.js';
import { save, toCsv } from './charts.js';

const listeners = new Set();
export const all = () => store.get('tags', []);
const put = (list) => { store.set('tags', list); listeners.forEach((f) => f(list)); };
export const onChange = (f) => { listeners.add(f); return () => listeners.delete(f); };
export const labelsOf = (s) => [...new Set(String(s || '').split(/[,;]/).map((x) => x.trim().toLowerCase()).filter(Boolean))].slice(0, 12);
export const add = (t) => put([{ id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, name: String(t.name).slice(0, 80), ra: +t.ra, dec: +t.dec, labels: t.labels || [], note: String(t.note || '').slice(0, 1000), made: new Date().toISOString() }, ...all()]);

export const toRegions = (list) => ['# Region file format: DS9 version 4.1', 'global color=red width=1', 'fk5', ...list.map((t) => `point(${t.ra.toFixed(6)},${t.dec.toFixed(6)}) # point=circle text={${t.name.replace(/[{}]/g, '')}}${t.labels.map((l) => ` tag={${l.replace(/[{}]/g, '')}}`).join('')}`)].join('\n');
export const csvRows = (list) => toCsv(['name', 'ra', 'dec', 'labels', 'note', 'made'], list.map((t) => [t.name, t.ra, t.dec, t.labels.join('; '), t.note, t.made]));
/** Accepts this app's own export, or any CSV with ra and dec columns in degrees. */
export function parseImport(text) {
  const ok = (t) => Number.isFinite(t.ra) && Number.isFinite(t.dec) && t.ra >= 0 && t.ra <= 360 && Math.abs(t.dec) <= 90;
  if (/^\s*\[/.test(text)) return JSON.parse(text).map((t) => ({ ...t, ra: Number(t.ra), dec: Number(t.dec), labels: Array.isArray(t.labels) ? t.labels.map(String) : labelsOf(t.labels) })).filter(ok);
  const rows = []; let row = [], c = '', q = false;
  for (const x of `${text}\n`) { if (q) { if (x === '"') q = false; else c += x; } else if (x === '"') { q = true; if (c) c += '"'; } else if (x === ',') { row.push(c); c = ''; } else if (x === '\n') { row.push(c.replace(/\r$/, '')); if (row.some(Boolean)) rows.push(row); row = []; c = ''; } else c += x; }
  const head = (rows.shift() || []).map((x) => x.trim().toLowerCase()), at = (...k) => head.findIndex((x) => k.includes(x)), [ra, dec, name, lab, note] = [at('ra', 'raj2000', '_ra', 'ra_deg'), at('dec', 'dej2000', 'de', '_de', 'dec_deg'), at('name', 'id', 'main_id', 'object', 'target'), at('labels', 'tags', 'label'), at('note', 'notes', 'comment')];
  if (ra < 0 || dec < 0) throw new Error('The file needs columns called ra and dec, in degrees');
  return rows.map((r, i) => ({ name: r[name] || `Row ${i + 1}`, ra: r[ra] === '' ? NaN : Number(r[ra]), dec: r[dec] === '' ? NaN : Number(r[dec]), labels: labelsOf(r[lab]), note: r[note] || '' })).filter(ok);
}

/** ctx: { spot() -> { name, ra, dec }, go(tag) } */
export function pane(host, ctx, draft) {
  let label = '', undo = null;
  const form = h('form', { class: 'tagform', onsubmit: (e) => { e.preventDefault(); const f = e.target.elements; if (!f.tn.value.trim()) return f.tn.focus(); add({ ...at, name: f.tn.value.trim(), labels: labelsOf(f.tl.value), note: f.tt.value.trim() }); f.tn.value = f.tl.value = f.tt.value = ''; msg.textContent = 'Tag saved.'; draw(); } });
  const list = h('div'), msg = h('p', { class: 'dim', role: 'status' }), file = h('input', { type: 'file', id: 'ti', accept: '.csv,.json,text/csv,application/json', class: 'vh', onchange: async (e) => { try { const got = parseImport(await e.target.files[0].text()); put([...got.map((t, i) => ({ id: `${Date.now().toString(36)}${i}`, made: new Date().toISOString(), note: '', ...t, labels: t.labels || [] })), ...all()]); msg.textContent = `${n(got.length)} tags imported.`; } catch (x) { msg.textContent = `Import failed: ${x.message}.`; } e.target.value = ''; draw(); } });
  let at = draft || ctx.spot();
  const known = () => { const c = {}; for (const t of all()) for (const l of t.labels) c[l] = (c[l] || 0) + 1; return Object.entries(c).sort((a, b) => b[1] - a[1]); };
  function draw() {
    const tags = all(), show = tags.filter((t) => !label || t.labels.includes(label)), labels = known();
    fill(list, tags.length > 0 && [h('div', { class: 'tabs small', role: 'group', 'aria-label': 'Filter by label' }, [['', tags.length], ...labels].map(([l, c]) => h('button', { 'aria-pressed': String(l === label), onclick: () => { label = l; draw(); } }, l || 'All', h('small', null, n(c))))),
      h('div', { class: 'row pad0' }, h('button', { class: 'btn', onclick: () => save('deepfield-tags.csv', 'text/csv', csvRows(show)) }, 'CSV'), h('button', { class: 'btn', onclick: () => save('deepfield-tags.reg', 'text/plain', toRegions(show)) }, 'DS9 regions'), h('button', { class: 'btn', onclick: () => save('deepfield-tags.json', 'application/json', JSON.stringify(show, null, 1)) }, 'JSON'))],
    undo && h('p', { class: 'dim' }, `${undo.name} deleted. `, h('button', { class: 'link', onclick: () => { put([undo, ...all()]); undo = null; draw(); } }, 'Undo')),
    show.map((t) => h('article', { class: 'tag' }, h('button', { class: 'tx', onclick: () => ctx.go(t) }, h('b', null, t.name), h('span', { class: 'num' }, `${hms(t.ra)}  ${dms(t.dec)}`), t.note && h('small', null, t.note)), t.labels.length > 0 && h('div', { class: 'labels' }, t.labels.map((l) => h('button', { onclick: () => { label = l; draw(); } }, l))),
      h('button', { class: 'link', 'aria-label': `Delete ${t.name}`, onclick: () => { undo = t; put(all().filter((x) => x.id !== t.id)); draw(); } }, 'Delete'))),
    !tags.length && h('p', { class: 'note' }, 'No tags yet. Name this position above, or press “Tag” on any object or observation.'));
  }
  fill(form, h('p', { class: 'dim' }, `New tag at ${hms(at.ra)}, ${dms(at.dec)}`), h('label', null, 'Name', h('input', { type: 'text', id: 'tn', value: at.name || '', maxlength: '80' })), h('label', null, 'Labels, separated by commas', h('input', { type: 'text', id: 'tl', placeholder: 'radio galaxy, follow up', value: (at.labels || []).join(', ') })), h('label', null, 'Note', h('textarea', { id: 'tt', rows: '2' }, at.note || '')),
    h('div', { class: 'row' }, h('button', { class: 'btn main' }, 'Save tag'), h('label', { class: 'btn', for: 'ti' }, 'Import a file'), file));
  fill(host, h('div', { class: 'sec' }, form, msg), h('div', { class: 'sec' }, list), h('p', { class: 'dim pad' }, 'Tags are stored in this browser only. Export them to keep a copy or use them in DS9 or TOPCAT.'));
  draw();
}
