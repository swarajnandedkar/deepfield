import { h, fill, api, n, day, ext, failure, loading } from './dom.js';
import { plot, table, INK } from './charts.js';

export function show(root) {
  const sn = h('div'), gw = h('div');
  root.append(h('section', { class: 'page' }, h('h1', null, 'Alerts'), h('p', { class: 'lede' }, 'Things changing in the sky: possible supernovae from the nightly Zwicky survey, and gravitational waves from LIGO, Virgo and KAGRA.'), h('h2', null, 'Supernova candidates'), sn, h('h2', null, 'Gravitational waves'), gw));
  const ago = (t) => { const d = (Date.now() - Date.parse(`${t}Z`)) / 864e5; return d < 1 ? `${Math.max(1, Math.round(d * 24))} hours ago` : `${Math.round(d)} ${Math.round(d) === 1 ? 'day' : 'days'} ago`; };
  async function stars() {
    fill(sn, loading('Asking the ALeRCE broker…'));
    try {
      const d = await api('alerts', { kind: 'sn' }); let open = null;
      if (!d.length) return fill(sn, h('p', { class: 'note' }, 'No candidates with repeat detections in the last three weeks.'));
      const list = h('ul', { class: 'alerts' });
      const draw = () => fill(list, d.map((x) => h('li', { class: open === x.id ? 'on' : null }, h('button', { 'aria-expanded': String(open === x.id), onclick: () => { open = open === x.id ? null : x.id; draw(); if (open) curve(x); } }, h('b', null, x.id), h('span', null, `first seen ${ago(x.first)}`), h('span', null, `${n(x.n)} detections`), h('span', null, `${Math.round(x.p * 100)}% likely`)), open === x.id && h('div', { class: 'lc', id: `lc-${x.id}` }))));
      const curve = async (x) => { const el = document.getElementById(`lc-${x.id}`); if (!el) return; fill(el, loading('Fetching its light curve…')); try { const p = await api('lightcurve', { id: x.id }); const t0 = p[0]?.[0] ?? 0, by = (b) => p.filter((q) => q[1] === b).map((q) => [q[0] - t0, q[2], q[3]]);
        fill(el, p.length ? plot({ title: `Light curve of ${x.id}`, height: 240, left: 58, caption: 'Brightness since the first detection. Up is brighter.', x: { label: 'Days since first detection' }, y: { label: 'Magnitude', invert: true }, series: [['g', 'Green filter', INK.c], ['r', 'Red filter', INK.b]].map(([b, name, color]) => ({ name, color, kind: 'dot', pts: by(b), tip: (q) => [`magnitude ${q[1].toFixed(2)}`, `${name}, day ${q[0].toFixed(1)}`] })).filter((q) => q.pts.length) }) : h('p', { class: 'dim' }, 'No light curve yet.'), p.length > 0 && table(['MJD', 'Filter', 'Magnitude', 'Error'], p.map((q) => [q[0].toFixed(4), q[1], q[2], q[3]])), h('div', { class: 'row' }, h('a', { class: 'btn', href: `#/sky?${new URLSearchParams({ t: x.id, ra: x.ra, dec: x.dec, fov: 0.05, k: 'Supernova candidate' })}` }, 'See it in the sky'), h('a', { class: 'btn', href: `#/planner?${new URLSearchParams({ t: x.id, ra: x.ra, dec: x.dec })}` }, 'Plan observing'), h('a', { class: 'btn', href: `#/check?${new URLSearchParams({ ra: x.ra, dec: x.dec, name: x.id, at: x.last.slice(0, 16), o: 'I41' })}` }, 'Check this spot'), ext(x.page, 'ALeRCE page', 'btn'))); } catch (e) { fill(el, failure(`No light curve arrived: ${e.message}.`, () => curve(x))); } };
      draw(); fill(sn, h('p', { class: 'dim' }, `${n(d.length)} candidates found in the last three weeks, most recently updated first. A machine classifier picked them, so none is confirmed.`), list);
    } catch (e) { fill(sn, failure(`No candidates arrived: ${e.message}.`, stars)); }
  }
  async function waves() {
    fill(gw, loading('Asking GraceDB…'));
    const every = (hz) => { const y = 1 / hz / 31557600; return y >= 1e6 ? `${n(+(y / 1e6).toPrecision(2))} million years` : y >= 2 ? `${n(+y.toPrecision(2))} years` : `${n(y * 365.25)} days`; };
    try {
      const d = await api('alerts', { kind: 'gw' }); let shown = 20; if (!d.length) return fill(gw, h('p', { class: 'note' }, 'No events listed.'));
      const draw = () => fill(gw, h('p', { class: 'dim' }, `The ${n(d.length)} most recent significant detections. The latest was on ${day(d[0].when)}.${Date.now() - Date.parse(d[0].when) > 60 * 864e5 ? ' The detectors have published none since.' : ''}`), h('ul', { class: 'alerts wave' }, d.slice(0, shown).map((x) => h('li', null, h('div', null, ext(x.page, x.name || x.id), h('span', null, day(x.when)), h('span', null, x.retracted ? 'Retracted: not astrophysical' : `Noise would do this once in ${every(x.far)}`))))), d.length > shown && h('button', { class: 'btn wide', onclick: () => { shown += 60; draw(); } }, 'Show more')); draw();
    } catch (e) { fill(gw, failure(`No events arrived: ${e.message}.`, waves)); }
  }
  stars(); waves();
  return {};
}
