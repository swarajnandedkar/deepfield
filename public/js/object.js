// The object dossier: what professionals pull from SIMBAD, NED, a cutout server and arXiv, on one page.
import { watchButton } from './watch.js';
import { h, fill, api, n, day, ext, failure, loading, BANDS } from './dom.js';
import { hms, dms, galactic, cosmology, powerLaw, angle } from './astro.js';
import { plot, table, INK } from './charts.js';

const CUTOUTS = [
  ['xray', 'Chandra', 'cxc.harvard.edu/P/cda/hips/allsky/rgb'], ['uv', 'GALEX', 'CDS/P/GALEXGR6_7/color', 'CDS/P/GALEXGR6_7/NUV'], ['optical', 'DSS', 'CDS/P/DSS2/color', 'CDS/P/DSS2/red'], ['infrared', '2MASS', 'CDS/P/2MASS/color', 'CDS/P/2MASS/K'], ['infrared', 'WISE', 'CDS/P/allWISE/color', 'CDS/P/allWISE/W3'],
  ['radio', 'VLASS 3 GHz', 'NRAO/P/VLASS-Quicklook-MedianStack', 'NRAO/P/VLASS-Quicklook-MedianStack', [-40, 90]], ['radio', 'LOFAR 144 MHz', 'astron.nl/P/lotss_dr3_high', 'astron.nl/P/lotss_dr3_high', [0, 90]], ['radio', 'RACS 888 MHz', 'CSIRO/P/RACS/low/I', 'CSIRO/P/RACS/low/I', [-90, 41]], ['radio', 'NVSS 1.4 GHz', 'CDS/P/NVSS', 'CDS/P/NVSS', [-40, 90]], ['radio', 'GMRT 150 MHz', 'astron.nl/P/tgssadr', 'astron.nl/P/tgssadr', [-53, 90]],
];
const RADIO_LOOK = { cmap: 'inferno', stretch: 'asinh', min_cut: '50%', max_cut: '99.8%' };
const cut = (id, t, fov, size, format, look = {}) => `https://alasky.cds.unistra.fr/hips-image-services/hips2fits?${new URLSearchParams({ hips: id, width: size, height: size, fov, projection: 'TAN', coordsys: 'icrs', ra: t.ra, dec: t.dec, format, ...look })}`;
const FREQ = [{ from: 1e7, to: 3e11, label: 'Radio' }, { from: 3e11, to: 4e14, label: 'Infrared' }, { from: 4e14, to: 7.9e14, label: '' }, { from: 7.9e14, to: 3e16, label: 'UV' }, { from: 3e16, to: 3e19, label: 'X-ray' }, { from: 3e19, to: 1e28, label: 'Gamma' }];
const hz = (f) => (f >= 1e12 ? `${(f / 1e12).toPrecision(3)} THz` : f >= 1e9 ? `${+(f / 1e9).toPrecision(3)} GHz` : `${+(f / 1e6).toPrecision(4)} MHz`);
export const mjy = (v) => (v >= 1000 ? `${+(v / 1000).toPrecision(3)} Jy` : `${+v.toPrecision(3)} mJy`);
/** Sharp telescopes list one object as several pieces, so add up everything within 30 arcseconds to compare like with like. */
export function gather(sources, radius = 30) {
  const near = sources.filter((x) => x.sep * 3600 <= radius);
  if (!near.length) return null;
  const top = near.reduce((a, b) => (b.flux > a.flux ? b : a));
  return { flux: near.reduce((a, b) => a + b.flux, 0), sep: top.sep, parts: near.length };
}
/** A cutout. Where a survey has no data the server sends one flat colour, so check for that and say so. */
function stamp(src, alt) {
  const el = h('img', { alt, loading: 'lazy', decoding: 'async', crossorigin: 'anonymous' }), none = (why) => { const box = el.closest('.pic'); el.classList.add('gone'); if (box) { box.classList.add('nopic'); box.querySelector('.fallback').textContent = why; } };
  el.addEventListener('error', () => none('Server not answering'));
  el.addEventListener('load', () => {
    const c = h('canvas', { width: '16', height: '16' }).getContext('2d', { willReadFrequently: true });
    try { c.drawImage(el, 0, 0, 16, 16); const d = c.getImageData(0, 0, 16, 16).data; let flat = true; for (let i = 4; i < d.length && flat; i++) if (i % 4 !== 3 && Math.abs(d[i] - d[i % 4]) > 3) flat = false; if (flat) none('Not mapped here'); } catch { /* cannot read it, so leave it */ }
  });
  el.src = src;
  return el;
}
const section = (title, ...kids) => { const body = h('div'); fill(body, ...kids); const el = h('section', { class: 'sec' }, h('h3', null, title), body); el.body = body; return el; };

/** ctx: { tag(t), tune(id), fov() , signal } */
export function dossier(host, t, ctx) {
  const { signal } = ctx, named = t.type !== 'Position' && !/^\d+\.\d+, [+-]/.test(t.name), [l, b] = galactic(t.ra, t.dec), q = encodeURIComponent(named ? t.name : `${t.ra} ${t.dec}`);
  const dl = h('dl', { class: 'facts' }), row = (k, v) => v && dl.append(h('dt', null, k), h('dd', null, v));
  row('Right ascension', hms(t.ra, 2)); row('Declination', dms(t.dec, 1)); row('Degrees', `${t.ra.toFixed(6)}, ${t.dec >= 0 ? '+' : ''}${t.dec.toFixed(6)}`); row('Galactic', `l ${l.toFixed(4)}°, b ${b >= 0 ? '+' : ''}${b.toFixed(4)}°`);
  if (t.info) row('Catalogue', t.info);
  const about = section('Position and distance', dl, h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => ctx.tag(t) }, 'Tag'), h('a', { class: 'btn', href: `#/check?${new URLSearchParams({ ra: t.ra, dec: t.dec, name: t.name })}` }, 'Check this spot'), watchButton({ name: t.name, ra: t.ra, dec: t.dec }), h('a', { class: 'btn', href: `#/planner?${new URLSearchParams({ t: t.name, ra: t.ra, dec: t.dec })}` }, 'Plan observing'), h('a', { class: 'btn', href: `#/timeline?${new URLSearchParams({ t: t.name, ra: t.ra, dec: t.dec, w: 10 })}` }, 'Then and now'),
    // A planet can only be searched for around a star, so this is offered for stars and for things of no known kind.
    (!t.type || /star|binary|dwarf|planet|position|variable/i.test(t.type)) && !/cluster|galaxy|nebula/i.test(t.type || '') && h('a', { class: 'btn', href: `#/planets?${new URLSearchParams({ q: t.name, ra: t.ra, dec: t.dec })}` }, 'Search for planets')),
    h('p', { class: 'links' }, 'Look up in ', [['SIMBAD', named ? `https://simbad.idia.ac.za/simbad/sim-id?Ident=${q}` : `https://simbad.idia.ac.za/simbad/sim-coo?Coord=${q}&Radius=1&Radius.unit=arcmin`], ['NED', named ? `https://ned.ipac.caltech.edu/byname?objname=${q}` : `https://ned.ipac.caltech.edu/conesearch?search_type=Near%20Position%20Search&coordinates=${encodeURIComponent(`${t.ra}d ${t.dec}d`)}&radius=1`], ['VizieR', `https://vizier.idia.ac.za/viz-bin/VizieR?-c=${encodeURIComponent(`${t.ra} ${t.dec}`)}&-c.rm=1`], ['ADS', named ? `https://ui.adsabs.harvard.edu/search/q=${encodeURIComponent(`object:"${t.name}"`)}&sort=date%20desc` : null], ['ESASky', `https://sky.esa.int/?target=${encodeURIComponent(`${t.ra} ${t.dec}`)}&fov=0.3`]].filter(([, u]) => u).map(([k, u], i) => [i ? ', ' : '', ext(u, k)])));
  if (named) api('facts', { name: t.name }, signal).then((f) => {
    if (f.z === null) return;
    const c = f.z > 0.002 ? cosmology(f.z) : null;
    row('Redshift', `${f.z.toPrecision(4)} (NED)`); if (c) { row('Distance', `${n(c.comoving, c.comoving < 100 ? 1 : 0)} Mpc comoving`); row('Light left', `${c.lookback < 1 ? `${n(c.lookback * 1000)} million` : `${c.lookback.toFixed(2)} billion`} years ago`); row('Scale', `${c.scale.toPrecision(3)} kpc per arcsecond`); }
  }).catch(() => {});

  // Postage stamps, the first thing anyone checks about a new source.
  const fov = Math.min(3, Math.max(0.03, ctx.fov() * 0.6)), stamps = CUTOUTS.filter((c) => !c[4] || (t.dec >= c[4][0] && t.dec <= c[4][1]));
  const looks = section('Same spot, every wavelength', h('div', { class: 'stamps' }, stamps.map(([band, name, id, fits]) => h('div', null, h('button', { class: 'pic', title: `Show ${name} on the sky`, onclick: () => ctx.tune(id) }, stamp(cut(id, t, fov, 180, 'jpg', band === 'radio' ? RADIO_LOOK : {}), `${name} image`), h('span', { class: 'fallback' })), h('span', null, h('i', { class: 'sw', style: { '--c': BANDS[band][1] } }), name), fits && ext(cut(fits, t, fov, 600, 'fits'), 'FITS')))), h('p', { class: 'dim' }, `Each is ${angle(fov)} wide. Press one to show it on the sky; FITS opens in DS9 or Python.`));

  const radio = section('Radio spectrum', loading('Asking six radio surveys…')), sed = named && section('Full spectrum', loading('Fetching photometry from NED…')), lit = named && section('Latest papers', loading('Searching arXiv…'));
  fill(host, about, looks, radio, sed, lit);
  spectrum(radio.body); if (sed) full(sed.body); if (lit) read(lit.body, 'date');

  async function spectrum(el) {
    let list; try { list = await api('radio', {}, signal); } catch (e) { if (e.name !== 'AbortError') fill(el, failure('The list of surveys did not load.', () => spectrum(el))); return; }
    const got = await Promise.all(list.map((s) => api('radio', { survey: s.id, ra: t.ra, dec: t.dec, r: 0.05 }, signal).then((d) => ({ ...s, ...d, best: gather(d.sources) }), (e) => ({ ...s, error: e.message, gone: e.name === 'AbortError' }))));
    if (got.some((g) => g.gone)) return;
    const hit = got.filter((g) => g.best).sort((a, b) => a.mhz - b.mhz), pts = hit.map((g) => [g.mhz * 1e6, g.best.flux / 1000, null, g]), fit = powerLaw(pts), agree = !fit || fit.scatter < 0.12, say = (g) => (g.best ? mjy(g.best.flux) : g.outside ? 'outside its sky' : g.error ? 'no answer' : 'not detected');
    const f0 = 1e8, f1 = 4e9, kind = fit && (fit.alpha < -0.5 ? 'Steep: typical of synchrotron emission from old electrons, as in radio lobes and supernova remnants.' : fit.alpha < 0.3 ? 'Flat: typical of compact jets, cores, or thermal gas.' : 'Rising: typical of a young or self-absorbed source.');
    fill(el, hit.length ? [fit && !agree && h('p', null, h('b', null, 'The surveys disagree, '), h('span', { class: 'dim' }, 'so one spectral index would mislead. The source may vary, or be larger than some beams.')), fit && agree && h('p', null, h('b', null, `Spectral index ${fit.alpha.toFixed(2).replace('-', '−')}`), fit.err !== null ? ` ± ${fit.err.toFixed(2)}. ` : '. ', h('span', { class: 'dim' }, kind)),
      plot({ title: `Radio spectrum of ${t.name}`, height: 220, left: 50, x: { log: true, domain: [f0, f1], label: 'Frequency', ticks: [[1.5e8, '150 MHz'], [5e8, '500 MHz'], [1.4e9, '1.4 GHz'], [3e9, '3 GHz']] }, y: { log: true, label: 'Flux (Jy)', format: (v) => v }, series: [fit && agree && { name: 'Power-law fit', color: INK.b, kind: 'line', quiet: true, pts: [[f0, fit.at(f0)], [f1, fit.at(f1)]] }, { name: 'Survey fluxes', color: INK.a, kind: 'dot', pts, tip: ([f, s, , g]) => [mjy(s * 1000), `${g.name} (${g.scope}), ${hz(f)}`] }].filter(Boolean) })]
      : h('p', { class: 'dim' }, got.every((g) => g.error) ? 'The radio surveys did not answer.' : 'No radio source within 30″ of this position.'),
    table(['Survey', 'Telescope', 'Frequency', 'Flux', 'Pieces', 'Offset'], [...got].sort((a, b) => a.mhz - b.mhz).map((g) => [g.name, `${g.scope}, ${g.where}`, `${g.mhz} MHz`, say(g), g.best?.parts, g.best ? `${(g.best.sep * 3600).toFixed(1)}″` : null]), 'Survey by survey'),
    hit.length > 1 && h('p', { class: 'dim' }, 'Fluxes add up every catalogued piece within 30″. Sources larger than that will read low.'), got.some((g) => g.error) && h('button', { class: 'link', onclick: () => { fill(el, loading('Asking again…')); spectrum(el); } }, 'Ask the missing surveys again'));
  }
  async function full(el) {
    try {
      const d = await api('sed', { name: t.name }, signal);
      if (!d.points.length) return fill(el, h('p', { class: 'dim' }, 'NED lists no photometry for this object.'));
      fill(el, plot({ title: `Spectral energy distribution of ${t.name}`, height: 250, left: 50, bands: FREQ, x: { log: true, label: 'Frequency (Hz)' }, y: { log: true, label: 'Flux (Jy)' }, series: [{ name: 'NED photometry', color: INK.a, kind: 'dot', pts: d.points.map(([f, s, band, ref]) => [f, s, null, band, ref]), tip: ([f, s, , band, ref]) => [`${+s.toPrecision(3)} Jy`, `${band || hz(f)}, ${ref}`] }], pick: (p) => window.open(`https://ui.adsabs.harvard.edu/abs/${encodeURIComponent(p[4])}/abstract`, '_blank', 'noopener') }),
        h('p', { class: 'dim' }, `${n(d.total)} published measurements${d.total > d.points.length ? `, ${n(d.points.length)} drawn` : ''}. Press a point to open its paper.`), table(['Band', 'Frequency (Hz)', 'Flux (Jy)', 'Reference'], d.points.map(([f, s, band, ref]) => [band, f.toExponential(3), s.toPrecision(4), ref])));
    } catch (e) { if (e.name !== 'AbortError') fill(el, failure(`No photometry arrived: ${e.message}.`, () => { fill(el, loading('Fetching photometry from NED…')); full(el); })); }
  }
  async function read(el, sort) {
    try {
      const names = [...new Set([t.name, ...String(t.type || '').match(/^(M|NGC|IC|3C|Abell) ?\d+/)?.slice(0, 1) || []])], u = new URLSearchParams([...names.map((x) => ['name', x]), ['sort', sort]]);
      const r = await fetch(`/api/papers?${u}`, { signal }), d = await r.json(); if (!r.ok) throw new Error(d.error);
      fill(el, d.items.length ? [h('div', { class: 'tabs small', role: 'group', 'aria-label': 'Sort papers' }, [['date', 'Newest'], ['relevance', 'Most relevant']].map(([k, x]) => h('button', { 'aria-pressed': String(k === sort), onclick: () => read(el, k) }, x))),
        h('ul', { class: 'papers' }, d.items.map((p) => h('li', null, ext(p.url, p.title), h('small', null, `${p.authors[0] || ''}${p.authors.length > 1 ? ` and ${n(p.authors.length - 1)} more` : ''}, ${day(p.date)}`)))), h('p', { class: 'dim' }, `${n(d.total)} astrophysics papers on arXiv mention it.`)] : h('p', { class: 'dim' }, 'No arXiv abstract mentions this name.'));
    } catch (e) { if (e.name !== 'AbortError') fill(el, failure(`arXiv did not answer: ${e.message}.`, () => read(el, sort))); }
  }
}
