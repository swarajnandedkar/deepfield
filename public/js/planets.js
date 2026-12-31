// Planet hunt: fetch a star's TESS light curves, search them for a repeating dip, check the usual impostors, and say what is already known.
import { h, fill, api, store, failure, loading, n, tabs, ext, day } from './dom.js';
import { plot, table, save, toCsv, INK } from './charts.js';
import { subnav } from './hunt.js';
import { share } from './transit/bls.js';
import { GRADE, match, suspects, world, size, checks, headline, average, fold, peaks, runs } from './transit/report.js';

const REAL = new Set(['signal', 'flagged', 'few', 'weak']);

const EXAMPLES = [['Pi Mensae', 'a small planet, 0.03% deep'], ['WASP-18', 'a giant planet, every 23 hours'], ['L 98-59', 'three planets in one search'], ['CM Draconis', 'two stars, not a planet'], ['TIC 345996087', 'a false alarm from a neighbour']];
const MOST = 6;   // sectors in one search: each is a 2 MB download and lengthens the search
const deg = (v) => `${n(v)}°`, pct = (v) => `${+v.toPrecision(3)}%`;
const sectors = (files) => (files.length === 1 ? `Sector ${files[0].sector}` : `Sectors ${files[0].sector} to ${files.at(-1).sector}`);
const date = (mjd) => new Date((mjd - 40587) * 864e5).toISOString().slice(0, 10);
// TESS counts days from Julian Date 2457000.
const tessDay = (t) => new Date((t + 2457000 - 2440587.5) * 864e5).toISOString();

/** Download the files, four at a time. onFile(done, of) reports progress. */
async function download(files, signal, onFile) {
  const out = new Array(files.length); let next = 0, done = 0;
  await Promise.all(Array.from({ length: Math.min(4, files.length) }, async () => {
    while (next < files.length) {
      const i = next++, r = await fetch(`/api/tessfile?${new URLSearchParams({ uri: files[i].uri })}`, { signal });
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.error || `sector ${files[i].sector} did not arrive`);
      out[i] = await r.arrayBuffer(); onFile?.(++done, files.length);
    }
  }));
  return out;
}
/** Run the search in a worker. Resolves with hunt()'s result (public/js/transit/hunt.js). */
const search = (files, star, options, signal, onProgress) => new Promise((ok, fail) => {
  const w = new Worker(new URL('./transit/worker.js', import.meta.url), { type: 'module' }), stop = () => { w.terminate(); signal?.removeEventListener('abort', quit); }, quit = () => { stop(); fail(new DOMException('stopped', 'AbortError')); };
  signal?.addEventListener('abort', quit);
  w.onmessage = ({ data }) => { if (data.progress) return onProgress?.(data.progress); stop(); if (data.error) fail(new Error(data.error)); else ok(data.result); };
  w.onerror = () => { stop(); fail(new Error('this browser could not run the search')); };
  w.postMessage({ files, star: { rho: star.rho, radius: star.radius, tmag: star.tmag, teff: star.teff, neighbours: star.neighbours }, options }, files);
});
/** Stars searched so far, by catalogue number. Entries that something else has damaged are left out. */
export const searched = () => { const b = store.get('planethunt', {}); return b && typeof b === 'object' && !Array.isArray(b) ? Object.fromEntries(Object.entries(b).filter(([k, x]) => /^\d+$/.test(k) && x && typeof x === 'object' && GRADE[x.grade] && Number.isFinite(x.ra) && Number.isFinite(x.dec) && typeof x.at === 'string')) : {}; };
const notebook = { all: searched, add(star, r) { const b = searched(), best = r.signals.find((s) => s.grade !== 'leftover') || r.signals[0]; b[star.tic] = { at: new Date().toISOString().slice(0, 10), grade: best?.grade || 'none', period: best?.period, depth: best?.depth, name: star.name, ra: star.ra, dec: star.dec }; const k = Object.keys(b); if (k.length > 3000) delete b[k[0]]; store.set('planethunt', b); return best; } };

export function show(root, params) {
  let ctl = new AbortController(), gone = false;
  const body = h('div', { class: 'ph' }), bar = h('div');
  const input = h('input', { type: 'search', id: 'phq', placeholder: 'Star name, TIC number or coordinates', 'aria-label': 'Star to search', autocomplete: 'off' });
  root.append(h('section', { class: 'page' }, h('h1', null, 'Planet hunt'), subnav('planets'),
    h('p', { class: 'lede' }, 'NASA’s TESS satellite measures the brightness of a star every few minutes for weeks. A planet that crosses in front of its star dims it a little, again and again. This page fetches those measurements and looks for dips that repeat.'), bar, body));
  const go = (o) => { location.hash = `#/planets?${new URLSearchParams(o)}`; };
  const fresh = () => { ctl.abort(); ctl = new AbortController(); return ctl.signal; };

  function route(p) {
    const signal = fresh(); bar.className = 'phmode'; const mode = p.has('patch') ? 'patch' : p.has('list') ? 'list' : 'star';
    fill(bar, tabs([['star', 'One star'], ['patch', 'A patch of sky'], ['list', 'Unconfirmed candidates']], mode, (id) => go(id === 'star' ? {} : id === 'list' ? { list: 1 } : { patch: p.get('ra') ? `${p.get('ra')},${p.get('dec')}` : '' }), 'What to search'));
    ({ star: starPage, patch: patchPage, list: listPage })[mode](p, signal);
  }

  // ---------- One star ----------

  function starPage(p, signal) {
    const out = h('div'), q = p.get('q') || '';
    input.value = q || (p.get('tic') ? `TIC ${p.get('tic')}` : '');
    fill(body, h('form', { class: 'find', onsubmit: (e) => { e.preventDefault(); if (input.value.trim()) go({ q: input.value.trim(), go: 1 }); } }, input, h('button', { class: 'btn' }, 'Find the star')), out);
    if (!q && !p.get('tic') && !p.get('ra')) return fill(out, h('h2', null, 'Try one with a known answer'), h('ul', { class: 'cards' }, EXAMPLES.map(([name, what]) => h('li', null, h('a', { href: `#/planets?${new URLSearchParams({ q: name, go: 1 })}` }, h('b', null, name), h('span', null, what))))), history(), explain());
    open(p, out, signal);
  }
  function history() {
    const b = Object.entries(notebook.all()).reverse(); if (!b.length) return null;
    return h('details', { class: 'data' }, h('summary', null, `Stars you have searched (${n(b.length)})`), h('div', { class: 'scroll' }, h('table', null, h('thead', null, h('tr', null, ['Star', 'Searched', 'Result', 'Period (days)'].map((t) => h('th', null, t)))), h('tbody', null, b.slice(0, 200).map(([tic, x]) => h('tr', null, h('td', null, h('a', { href: `#/planets?${new URLSearchParams({ tic, ra: x.ra, dec: x.dec, q: x.name || `TIC ${tic}` })}` }, x.name || `TIC ${tic}`)), h('td', null, day(x.at)), h('td', null, GRADE[x.grade]?.[0]), h('td', { class: 'num' }, x.grade === 'none' || !(x.period > 0) ? '–' : n(x.period, 4))))))));
  }
  const explain = () => h('details', { class: 'data' }, h('summary', null, 'How the search works, and what it can miss'), h('div', { class: 'prose' },
    h('p', null, 'The star’s own slow changes are taken out first. Then thousands of possible periods are tried: for each one, all orbits are laid on top of each other, and the search looks for a box-shaped dip. Astronomers call this Box Least Squares. The strongest dip is measured, checked, cut out, and the search runs again on what is left.'),
    h('p', null, 'How strongly a dip stands out is given as a score. In 49 trial searches on data with no planet in them, noise reached 7.4 at most, so 8 is the mark for taking a dip seriously.'),
    h('p', null, 'It needs at least three dips to be sure of a period, so planets with long years show up as one or two dips at best. So are very small planets, and planets whose orbit never passes in front of their star, which is most of them.')));

  async function open(p, out, signal) {
    fill(out, loading('Finding the star…'));
    let star, curves;
    try {
      let at = p.has('ra') ? { ra: Number(p.get('ra')), dec: Number(p.get('dec') || NaN), name: p.get('q') } : null;
      if (at && !(at.ra >= 0 && at.ra < 360 && Math.abs(at.dec) <= 90)) return fill(out, h('p', { class: 'note' }, 'This address does not hold a place on the sky. Search for a star above instead.'));
      if (!at) { const f = await api('resolve', { q: p.get('q') || `TIC ${p.get('tic')}` }, signal); at = f; }
      if (!at || at.ra === undefined) throw Object.assign(new Error('no catalogue knows this name'), { status: 404 });
      const tic = p.get('tic') || String(p.get('q') || '').match(/^\s*TIC\s*(\d+)\s*$/i)?.[1];
      star = await api('tessstar', { ra: at.ra, dec: at.dec, tic }, signal); // What the person typed is a better title than a catalogue's spelling of it, such as "* pi. Men".
      const typed = (p.get('q') || '').trim(); star.name = typed && at.type !== 'Position' && !/^TIC/i.test(typed) && !/^[\d\s.:+-]+$/.test(typed) ? typed : `TIC ${star.tic}`; star.far = !tic && star.sep > 10 ? star.sep : null;
      fill(out, card(star), loading('Listing its light curves…'));
      curves = await api('tesscurves', { tic: star.tic }, signal);
    } catch (e) { if (e.name === 'AbortError') return; return fill(out, star && card(star), failure(e.status === 404 ? `Star not found: ${e.message}.` : `The archive did not answer: ${e.message}.`, () => route(p))); }
    const list = runs(curves.items);
    if (!list.length) return fill(out, card(star), h('p', { class: 'note' }, 'TESS has no light curve of this star that this page can read. Most stars brighter than magnitude 13.5 have one; try another star.'));
    choose(star, list, curves.projects, out, signal, p.get('go'));
  }
  const card = (s) => h('div', { class: 'starcard' }, h('h2', null, s.name), h('dl', { class: 'facts' }, [
    ['Catalogue number', `TIC ${s.tic}`], ['Brightness', s.tmag !== null && `magnitude ${s.tmag.toFixed(1)}`], ['Width', s.radius && `${+s.radius.toPrecision(2)} times the Sun${s.giant ? ' (a giant)' : ''}`], ['Temperature', s.teff && `${n(s.teff)} K`], ['Other stars that share its light', s.neighbours && n(s.neighbours.length)],
  ].filter(([, v]) => v).map(([k, v]) => h('div', null, h('dt', null, k), h('dd', null, v)))), s.far && h('p', { class: 'warn' }, `The TESS catalogue has no star within 10″ of the place you gave. This is the nearest one, ${s.far.toFixed(0)}″ away.`), s.giant && h('p', { class: 'warn' }, 'A planet’s dip is very hard to see on a giant star, because the star is so wide.'),
  h('p', { class: 'links' }, h('a', { href: `#/sky?${new URLSearchParams({ t: s.name, ra: s.ra, dec: s.dec, fov: 0.2 })}` }, 'See it in the sky'), ', ', ext(`https://exofop.ipac.caltech.edu/tess/target.php?id=${s.tic}`, 'observers’ notes on ExoFOP')));

  function choose(star, list, projects, out, signal, now) {
    // The most trusted project first, and within it the longest stretch.
    const best = list.filter((r) => r.project === list[0].project).reduce((a, b) => (b.files.length > a.files.length ? b : a));
    const s = { run: best, from: 0, to: Math.min(best.files.length, 2) - 1, window: 0.75, pmin: 0.5 }, form = h('div', { class: 'choose' }), result = h('div');
    fill(out, card(star), form, result);
    const draw = () => {
      const f = s.run.files, sel = (id, label, opts, val, set) => h('label', { for: id }, label, h('select', { id, onchange: (e) => { set(Number(e.target.value)); draw(); document.getElementById(id)?.focus(); } }, opts.map(([v, t]) => h('option', { value: v, selected: v === val }, t))));
      const chosen = f.slice(s.from, s.to + 1), span = chosen.at(-1).end - chosen[0].start;
      fill(form, h('div', { class: 'row' },
        sel('phr', 'Measurements', list.map((r, i) => [i, `${projects[r.project]?.[0] || r.project}: ${sectors(r.files).toLowerCase()}, ${date(r.files[0].start).slice(0, 4)}`]), list.indexOf(s.run), (i) => { s.run = list[i]; s.from = 0; s.to = Math.min(s.run.files.length, 2) - 1; }),
        f.length > 1 && sel('pha', 'From sector', f.map((x, i) => [i, `${x.sector} (${day(date(x.start))})`]), s.from, (i) => { s.from = i; s.to = Math.max(i, Math.min(s.to, i + MOST - 1)); }),
        f.length > 1 && sel('phb', 'to sector', f.map((x, i) => [i, `${x.sector}`]).filter(([i]) => i >= s.from && i < s.from + MOST), s.to, (i) => { s.to = i; }),
        h('button', { class: 'btn main', id: 'phgo', onclick: () => start() }, 'Search for dips')),
      h('p', { class: 'dim' }, `${n(span)} days of data. A planet that comes round every ${n(Math.min(span / 3, 60))} days or faster shows at least three dips, enough to be sure of its period. Slower ones may show one or two${span < 100 ? '; more sectors help' : ''}.`),
      h('details', { class: 'data' }, h('summary', null, 'Settings'), h('div', { class: 'row' },
        h('label', { for: 'phw' }, 'Smooth out changes slower than', h('select', { id: 'phw', onchange: (e) => { s.window = +e.target.value; } }, [[0.5, '12 hours'], [0.75, '18 hours'], [1.25, '30 hours'], [2, '2 days']].map(([v, t]) => h('option', { value: v, selected: v === s.window }, t)))),
        h('label', { for: 'phm' }, 'Shortest period to try', h('select', { id: 'phm', onchange: (e) => { s.pmin = +e.target.value; } }, [[0.3, '7 hours'], [0.5, '12 hours'], [1, '1 day'], [3, '3 days']].map(([v, t]) => h('option', { value: v, selected: v === s.pmin }, t))))),
      h('p', { class: 'dim' }, 'Take three times the longest dip you hope to keep. A shorter setting removes more of the star’s own flicker, but starts to erase long dips.')));
    };
    // Each search has its own stop switch and its own copy of what was chosen, so that changing the form cannot mix up two of them.
    let run = null;
    const start = async () => {
      run?.abort(); const mine = run = new AbortController(), quit = () => mine.abort(); signal.addEventListener('abort', quit);
      const files = s.run.files.slice(s.from, s.to + 1), project = projects[s.run.project]?.[0] || s.run.project, options = { window: s.window, pmin: s.pmin }, live = () => !gone && !mine.signal.aborted && !signal.aborted;
      const say = h('p', { role: 'status' }, 'Fetching the measurements…'), halt = h('button', { class: 'btn', onclick: () => { mine.abort(); fill(result, h('p', { class: 'note' }, 'Stopped.')); } }, 'Stop'); fill(result, h('div', { class: 'note working' }, say, halt));
      try {
        const known = api('tesssignals', { tic: star.tic, ra: star.ra, dec: star.dec }, mine.signal).catch((e) => { if (e.name === 'AbortError') throw e; return { items: [], checked: [], failed: ['every catalogue of known planets'] }; }); known.catch(() => {});
        const bufs = await download(files, mine.signal, (a, b) => { say.textContent = `Fetching the measurements: ${a} of ${b} ${b === 1 ? 'sector' : 'sectors'}…`; }); if (!live()) return;
        say.textContent = `Searching. This takes ${files.length > 2 ? 'half a minute or more' : 'a few seconds per sector'}…`;
        let found = 0; const r = await search(bufs, star, options, mine.signal, (x) => { found++; say.textContent = `Searching. Pass ${found} found ${x.sde >= 8 ? `a dip every ${x.period.toFixed(3)} days` : 'nothing strong'}; checking…`; });
        if (!live()) return;
        notebook.add(star, r); report(result, star, r, known, files, project, mine.signal);
      } catch (e) { if (e.name !== 'AbortError' && live()) fill(result, failure(`The search stopped: ${e.message}.`, start)); } finally { signal.removeEventListener('abort', quit); }
    };
    draw(); if (now) start();
  }

  function report(out, star, r, knownLater, files, project, signal) {
    const shown = r.signals.filter((x) => REAL.has(x.grade)), list = shown.length ? shown : r.signals.slice(0, 1); let known = null, at = 0;
    const heads = h('div'), detail = h('div', { class: 'phres' });
    fill(out, h('h2', null, shown.length ? `${shown.length === 1 ? 'One dip' : `${shown.length} different dips`} to look at` : 'Nothing convincing'), heads, detail);
    const draw = () => {
      const x = list[at]; if (!x) return fill(detail, h('p', { class: 'note' }, 'The file holds too little usable data to search.'));
      fill(heads, list.length > 1 && tabs(list.map((q, i) => [i, `${q.period.toFixed(2)} days`, GRADE[q.grade][0]]), at, (i) => { at = i; draw(); heads.querySelector('[aria-pressed=true]')?.focus(); }, 'Dips found'));
      const m = known ? match(x, known.items) : [], w = world(x, star), near = suspects(x.depth, star.tmag, star.neighbours), real = x.grade !== 'none', planetish = x.grade !== 'flagged' && !x.flags.some((q) => q.bad), sure = x.transits >= 3;
      const lc = r.lc, wide = Math.max(1, Math.ceil(lc.time.length / 4000)), pts = []; for (let i = 0; i < lc.time.length; i += wide) { let a = 0, b = 0, c = 0; for (let j = i; j < Math.min(lc.time.length, i + wide); j++) { a += lc.time[j]; b += lc.flux[j]; c++; } pts.push([a / c, (b / c - 1) * 100]); }
      const low = Math.min(...pts.map((q) => q[1])), dips = (x.events || []).map((e) => [e.time, low]);
      const f = fold(lc.native.time, lc.native.flux, x), bins = average(f, (x.duration * 24) / 8), half = (x.duration * 24) / 2, edge = Math.max(...f.map((q) => Math.abs(q[0])), half);
      const spec = r.signals[0]?.spectrum, sp = at === 0 && spec ? peaks(spec.periods, spec.power) : null, top = sp && Math.max(...sp.map((q) => q[1]));
      fill(detail,
        h('p', { class: `verdict ${x.grade}`, role: 'status' }, h('b', null, GRADE[x.grade][0]), h('span', null, headline(x, m))),
        !known && h('p', { class: 'dim busy' }, 'Checking whether this is already known…'),
        known?.failed.length > 0 && h('p', { class: 'warn' }, `Not checked, because the service did not answer: ${known.failed.join(', ')}.`),
        known && real && sure && !m.length && h('p', null, `No signal with this period is listed by ${known.checked.join(', ')}.`),
        real && h('dl', { class: 'facts' }, [sure ? ['Repeats every', `${x.period.toFixed(5)} days`] : x.transits === 2 && ['Time between the two dips', `${x.period.toFixed(4)} days`], ['Depth', share(x.depth)], ['Lasts', `${(x.duration * 24).toFixed(1)} hours`], ['Dips seen', n(x.transits)], ['Stands out of the noise', `${n(x.snr, x.snr < 20 ? 1 : 0)} times`], sure && ['Score of the period', `${x.sde.toFixed(1)} (8 or more is taken seriously)`], ['Middle of the first dip', `${tessDay(x.epoch).slice(0, 16).replace('T', ' ')} (at the Sun)`],
          w.radius && planetish && ['If it is a planet of this star', `${w.radius.toFixed(1)} times the Earth’s width, ${size(w.radius)}`], sure && w.temp && planetish && ['Temperature there', `roughly ${n(w.temp - 273)} °C`]].filter(Boolean).map(([k, v]) => h('div', null, h('dt', null, k), h('dd', null, v)))),
        h('div', { class: 'charts' },
          plot({ title: 'Brightness around the dip, with every orbit laid on top of the others', caption: 'All dips laid on top of each other', height: 260, left: 56,
            x: { label: 'Hours from the middle of the dip' }, y: { label: 'Brightness change (%)' },
            series: [{ name: 'Average brightness', color: INK.a, kind: 'dot', pts: bins, tip: (q) => [pct(q[1]), `${q[0].toFixed(1)} h from the middle`] }, { name: 'Dip found by the search', color: INK.b, kind: 'line', pts: [[-edge, 0], [-half, 0], [-half, -x.depth * 100], [half, -x.depth * 100], [half, 0], [edge, 0]], tip: (q) => [pct(q[1]), 'box fitted by the search'] }] }),
          plot({ title: 'Brightness of the star over time, slow changes removed', caption: 'The whole light curve, slow changes removed', height: 260, left: 56,
            x: { label: 'Days since 8 December 2014 (TESS time)' }, y: { label: 'Brightness change (%)' },
            series: [{ name: 'Brightness', color: INK.a, kind: 'dot', pts, tip: (q) => [pct(q[1]), tessDay(q[0]).slice(0, 16).replace('T', ' ')] }, ...(real && dips.length ? [{ name: 'Dips', color: INK.b, kind: 'dot', pts: dips, tip: (q) => ['Dip', tessDay(q[0]).slice(0, 16).replace('T', ' ')] }] : [])] }),
          sp && plot({ title: 'How well a dip fits at each period tried', caption: 'How well a dip fits at each period tried', height: 210, left: 56, cross: true, x: { label: 'Period (days)', log: true, tip: (v) => `${v.toFixed(4)} days` }, y: { label: 'Fit (best = 100)' }, series: [{ name: 'Fit', color: INK.a, kind: 'line', pts: sp.map(([q, v]) => [q, (v / top) * 100]), tip: (q) => [q[1].toFixed(0), 'strength of the fit, best = 100'] }] })),
        real && h('div', { class: 'two' }, h('section', null, h('h3', null, 'Checks'), h('ul', { class: 'checks' }, checks(x, star).map((c) => h('li', { class: c.ok === true ? 'ok' : c.ok === false ? 'no' : 'na' }, h('b', null, c.ok === true ? 'Passed' : c.ok === false ? 'Failed' : 'Open'), h('span', null, c.text))))),
          h('section', null, near.length > 0 && [h('h3', null, 'Stars that could be the real source'), h('p', null, `TESS pixels are 21″ wide, so light from neighbours is mixed in. ${near.length === 1 ? 'This one is' : `These ${near.length} are`} bright enough to cause the whole dip if something eclipsed them: `, near.slice(0, 6).map((q, i) => [i ? ', ' : '', `TIC ${q.tic} (${q.sep}″ away, magnitude ${q.tmag.toFixed(1)})`]), near.length > 6 ? ' and others.' : '.')],
            m.length > 0 && [h('h3', null, 'Already catalogued with this period'), h('ul', { class: 'plain' }, m.map((k) => h('li', null, h('b', null, k.name), `: ${k.status}, ${n(k.period, 5)} days`, !k.same && ` (this dip has ${k.relation})`, k.sep > 5 && `, a star ${n(k.sep)}″ away`)))])),
        real && next(star, x, m),
        table(['Dip', 'Middle (UTC, at the Sun)', 'Depth'], (x.events || []).map((e, i) => [i + 1, tessDay(e.time).slice(0, 16).replace('T', ' '), `${share(e.depth)} ± ${share(e.err)}`]), 'Every dip on its own'),
        h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => save(`tic-${star.tic}-lightcurve.csv`, 'text/csv', toCsv(['days_since_BJD_2457000', 'relative_brightness'], Array.from(lc.time, (t, i) => [t.toFixed(6), lc.flux[i].toFixed(7)]))) }, 'Download the light curve (CSV)'), real && h('button', { class: 'btn', onclick: () => save(`tic-${star.tic}-dip.txt`, 'text/plain', summary(star, x, m, near, files, project)) }, 'Save a summary (text)')),
        h('p', { class: 'dim' }, `${project}, ${sectors(files).toLowerCase()}. ${n(r.lc.sectors.reduce((a, q) => a + q.kept, 0))} measurements used, ${n(r.lc.sectors.reduce((a, q) => a + q.flagged, 0))} dropped because the mission marked them as bad. The depth is an average over the box, usually 85 to 110% of the published value, and the time is a little shorter than first to last contact.`));
    };
    draw(); knownLater.then((k) => { if (gone || signal.aborted) return; known = k; draw(); }, () => {});
  }
  const next = (star, x, m) => h('section', { class: 'next' }, h('h3', null, m.length ? 'What to try next' : 'Before you believe it'), h('ol', null,
    h('li', null, 'Search other sectors of this star, a different year if there is one. A real planet comes back at the same period.'),
    !m.length && h('li', null, 'Read the observers’ notes on ', ext(`https://exofop.ipac.caltech.edu/tess/target.php?id=${star.tic}`, 'ExoFOP'), ', where professionals write down why a signal was thrown out.'),
    !m.length && h('li', null, h('a', { href: `#/sky?${new URLSearchParams({ t: star.name, ra: star.ra, dec: star.dec, fov: 0.05 })}` }, 'Look at the star up close'), ' for a second star within 21″.'),
    x.grade === 'signal' && !m.length && h('li', null, 'If it holds up, talk it over with other hunters at ', ext('https://www.zooniverse.org/projects/nora-dot-eisner/planet-hunters-tess/talk', 'Planet Hunters TESS'), '. With a free ExoFOP account you can report it yourself as a community candidate.'),
    m.length > 0 && h('li', null, h('a', { href: '#/planets?list=1' }, 'Work on a candidate nobody has confirmed yet'), ', or ', h('a', { href: `#/planets?patch=${star.ra.toFixed(3)},${star.dec.toFixed(3)}` }, 'search the stars around this one'), '.')));
  const summary = (star, x, m, near, files, project) => [`${star.name} (TIC ${star.tic})`, `RA ${star.ra.toFixed(5)}, Dec ${star.dec.toFixed(5)}, TESS magnitude ${star.tmag?.toFixed(2)}`, '', headline(x, m), '', `Period: ${x.period.toFixed(6)} days`, `Middle of first dip: BJD ${(x.epoch + 2457000).toFixed(5)}`, `Duration: ${(x.duration * 24).toFixed(2)} hours`, `Depth: ${Math.round(x.depth * 1e6)} parts per million`, `Dips seen: ${x.transits}`, `Score (signal detection efficiency): ${x.sde.toFixed(1)}`, `Signal to noise: ${x.snr.toFixed(1)}`, '', 'Checks', ...checks(x, star).map((c) => `${c.ok === true ? 'passed' : c.ok === false ? 'FAILED' : 'open  '}  ${c.text}`), '', `Neighbours bright enough to cause it: ${near.map((q) => `TIC ${q.tic} (${q.sep}")`).join(', ') || 'none'}`, `Already catalogued with this period: ${m.map((k) => k.name).join(', ') || 'none found'}`, '', `Data: ${project}, ${sectors(files).toLowerCase()}, from the MAST archive. Files:`, ...files.map((f) => f.uri), '', `Made with Deepfield on ${new Date().toISOString().slice(0, 10)}. A repeating dip is a candidate, not a planet.`].join('\n');

  // ---------- A patch of sky ----------

  function patchPage(p, signal) {
    const [ra, dec] = (p.get('patch') || '').split(',').map(Number), out = h('div'), where = h('input', { type: 'search', id: 'php', placeholder: 'Object, star or coordinates', 'aria-label': 'Middle of the patch', value: Number.isFinite(dec) ? `${ra} ${dec}` : '' }), msg = h('p', { class: 'warn', role: 'status' });
    fill(body, h('p', null, 'Search the measured stars of a small patch one after another. Stars nobody looks at twice are where a hunt starts to be a hunt.'),
      h('form', { class: 'find', onsubmit: async (e) => { e.preventDefault(); const q = where.value.trim(); if (!q) return; msg.textContent = ''; try { const f = await api('resolve', { q }, signal); go({ patch: `${f.ra.toFixed(4)},${f.dec.toFixed(4)}` }); } catch (x) { if (x.name !== 'AbortError') msg.textContent = x.status === 404 ? 'No catalogue knows this name.' : `Name lookup did not answer: ${x.message}.`; } } }, where, h('button', { class: 'btn' }, 'List its stars')), msg, out);
    if (!Number.isFinite(dec)) return;
    const load = async () => {
      fill(out, loading('Listing the stars TESS measured here. The archive can take up to 45 seconds…'));
      let d; try { d = await api('tesspatch', { ra, dec, r: 0.2 }, signal); } catch (e) { if (e.name !== 'AbortError') fill(out, failure(`The list did not arrive: ${e.message}.`, load)); return; }
      if (!d.stars.length) return fill(out, h('p', { class: 'note' }, 'TESS has no light curves in this patch. Try another place.'));
      const rows = new Map(), head = h('div', { class: 'row' }), status = h('p', { class: 'dim', role: 'status' }), t = h('tbody'); let busy = false, stop = null, only = true;
      const good = () => d.stars.filter((s) => !only || (s.giant !== true && (s.mag ?? 99) < 13.5));
      const cell = (s, book) => { const x = rows.get(s.tic) || book[s.tic]; return x ? (x.busy ? x.busy : x.error ? `Not searched: ${x.error}` : [GRADE[x.grade]?.[0], x.grade !== 'none' && x.period ? `, every ${n(x.period, 4)} days, ${share(x.depth)}` : '', x.known ? ` (${x.known})` : '']) : '–'; };
      const draw = () => {
        const held = head.contains(document.activeElement) && document.activeElement.tagName; queueMicrotask(() => { if (held) head.querySelector(held === 'INPUT' ? 'input' : 'button')?.focus(); });
        const book = notebook.all(), left = good().filter((s) => !(rows.has(s.tic) && !rows.get(s.tic).error) && !book[s.tic]);
        fill(head, busy ? h('button', { class: 'btn', onclick: () => stop?.abort() }, 'Stop') : h('button', { class: 'btn main', disabled: !left.length, onclick: () => work(left.slice(0, 10)) }, left.length ? `Search the next ${Math.min(10, left.length)} stars` : 'Every star here is searched'), h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: only, onchange: (e) => { only = e.target.checked; draw(); } }), 'Only stars where a planet could show (not giants, brighter than magnitude 13.5)'));
        fill(t, good().map((s) => h('tr', null, h('td', null, h('a', { href: `#/planets?${new URLSearchParams({ tic: s.tic, ra: s.ra, dec: s.dec })}` }, `TIC ${s.tic}`)), h('td', { class: 'num' }, s.mag ?? '–'), h('td', { class: 'num' }, s.sectors), h('td', null, s.toi ? 'Listed as a TESS candidate' : '–'), h('td', null, cell(s, book)))));
      };
      async function work(stars) {
        busy = true; stop = new AbortController(); const both = AbortSignal.any ? AbortSignal.any([signal, stop.signal]) : stop.signal; let done = 0; draw();
        for (const s of stars) {
          if (both.aborted || gone) break;
          const note = (x) => { rows.set(s.tic, x); if (!gone && !signal.aborted) draw(); };
          status.textContent = `Star ${++done} of ${stars.length}: TIC ${s.tic}`; note({ busy: 'Fetching…' });
          try {
            const [star, curves] = await Promise.all([api('tessstar', { ra: s.ra, dec: s.dec, tic: s.tic }, both), api('tesscurves', { tic: s.tic }, both)]), list = runs(curves.items), run = list.filter((q) => q.project === list[0]?.project).reduce((a, b) => (b.files.length > (a?.files.length || 0) ? b : a), null);
            if (!run) throw new Error('no readable light curve');
            star.name = `TIC ${s.tic}`; const bufs = await download(run.files.slice(0, 2), both); note({ busy: 'Searching…' });
            const r = await search(bufs, star, {}, both), best = notebook.add(star, r); let k = null;
            if (best && best.grade !== 'none') { const sig = await api('tesssignals', { tic: s.tic, ra: star.ra, dec: star.dec }, both).catch(() => null), hit = sig && match(best, sig.items)[0]; k = hit ? `known: ${hit.name}` : sig && !sig.failed.length ? 'not catalogued' : 'could not check whether it is known'; }
            note({ grade: best?.grade || 'none', period: best?.period, depth: best?.depth, known: k });
          } catch (e) { if (e.name === 'AbortError') { rows.delete(s.tic); break; } note({ error: e.message }); }
        }
        busy = false; if (gone || signal.aborted) return; const got = stars.map((s) => rows.get(s.tic)).filter(Boolean), ok = got.filter((x) => x.grade).length, bad = got.filter((x) => x.error).length, hits = got.filter((x) => ['signal', 'flagged', 'few'].includes(x.grade)).length;
        status.textContent = [ok ? `${ok} searched, ${hits ? `${hits} with a clear dip. Open ${hits === 1 ? 'it' : 'them'} to see the checks.` : 'none with a clear dip. That is the usual result; keep going.'}` : '', bad ? `${bad} could not be searched, because the archive did not deliver. They stay on the list, so you can try again.` : ''].filter(Boolean).join(' ') || 'Stopped.'; draw(); head.querySelector('button')?.focus();
      }
      fill(out, h('p', null, `${n(d.of)} stars with TESS light curves within 0.2° of ${ra.toFixed(3)}, ${dec.toFixed(3)}${d.of > d.stars.length ? `; the brightest ${n(d.stars.length)} are listed` : ''}. Each takes 5 to 20 seconds. The first two sectors of the longest run are used.`), d.unchecked?.length > 0 && h('p', { class: 'warn' }, `No answer from ${d.unchecked.join(' and ')}, so that column is empty.`), head, status,
        h('div', { class: 'scroll', tabindex: '0', role: 'region', 'aria-label': 'Stars in this patch' }, h('table', null, h('thead', null, h('tr', null, [['Star'], ['Magnitude', 1], ['Sectors', 1], ['Known to NASA'], ['Your search']].map(([x, c]) => h('th', { class: c && 'num' }, x)))), t)));
      draw();
    };
    load();
  }

  // ---------- Candidates nobody has settled ----------

  async function listPage(p, signal) {
    const load = async () => {
      fill(body, loading('Fetching NASA’s list of unconfirmed candidates…'));
      let d; try { d = await api('tesscandidates', {}, signal); } catch (e) { if (e.name !== 'AbortError') fill(body, failure(`The list did not arrive: ${e.message}.`, load)); return; }
      const all = d.rows.map((r) => Object.fromEntries(d.columns.map((c, i) => [c, r[i]]))), s = { sort: 'tmag', dir: 1, small: false, shown: 60 }, t = h('div');
      const draw = () => {
        const rows = all.filter((x) => !s.small || (x.radius && x.radius < 4)).sort((a, b) => ((a[s.sort] ?? 1e9) - (b[s.sort] ?? 1e9)) * s.dir), COLS = [['toi', 'Candidate'], ['tmag', 'Magnitude', 1], ['period', 'Period (days)', 1], ['ppm', 'Depth', 1], ['radius', 'Width (Earths)', 1], ['since', 'Listed since']];
        fill(t, h('p', { class: 'dim', role: 'status' }, `${n(rows.length)} candidates`), h('div', { class: 'scroll', tabindex: '0', role: 'region', 'aria-label': 'Unconfirmed candidates' }, h('table', null, h('thead', null, h('tr', null, COLS.map(([k, text, num]) => h('th', { class: num && 'num', 'aria-sort': s.sort === k ? (s.dir > 0 ? 'ascending' : 'descending') : 'none' }, num ? h('button', { onclick: () => { s.dir = s.sort === k ? -s.dir : 1; s.sort = k; draw(); t.querySelector(`[data-k=${k}]`)?.focus(); }, 'data-k': k }, text) : text)))),
          h('tbody', null, rows.slice(0, s.shown).map((x) => h('tr', null, h('td', null, h('a', { href: `#/planets?${new URLSearchParams({ tic: x.tic, ra: x.ra, dec: x.dec, q: `TOI-${String(x.toi).split('.')[0]}`, go: 1 })}` }, `TOI-${x.toi}`)), h('td', { class: 'num' }, n(x.tmag, 1)), h('td', { class: 'num' }, n(x.period, 4)), h('td', { class: 'num' }, share(x.ppm / 1e6)), h('td', { class: 'num' }, n(x.radius, 1)), h('td', null, day(x.since))))))), rows.length > s.shown && h('button', { class: 'btn wide', onclick: () => { s.shown += 200; draw(); } }, 'Show more'));
      };
      fill(body, h('p', null, 'The TESS team flagged these stars, and nobody has settled yet whether the dip is a planet. Open one to search its light curves yourself and see which checks it passes.'), h('label', { class: 'chk' }, h('input', { type: 'checkbox', onchange: (e) => { s.small = e.target.checked; s.shown = 60; draw(); } }), 'Only small ones, under four times the Earth’s width'), t);
      draw();
    };
    load();
  }

  route(params);
  return { update: route, leave() { gone = true; ctl.abort(); } };
}
