// Moving objects: add hundreds of TESS images together along every likely path, so that something far too faint for one image rises out of the noise.
import { h, fill, api, store, failure, loading, n, day, ext } from './dom.js';
import { plot, table, save, INK } from './charts.js';
import { subnav } from './hunt.js';

// A body 50 times as far as the Sun crosses 27′ in one sector, so a small patch loses it half-way.
const SIZES = [[45, 'Small, 16′ across, for slow and very distant bodies'], [70, 'Medium, 25′ across'], [99, 'Large, 35′ across']];
const PATHS = {
  drift: ['The way distant worlds drift', { within: 20, min: 0.4, max: 5 }, 'About 1,300 paths: within 20° of the direction in which the Earth’s own motion makes distant bodies slide.'],
  all: ['Every direction', { within: 180, min: 0.4, max: 6 }, 'About 17,000 paths. Slower, but catches bodies on steep orbits seen away from their usual drift.'],
};
const EXAMPLES = [
  ['Find Sedna', { ra: 56.9959, dec: 7.6249, sector: 5, size: 99, name: 'Sedna, November 2018' }, 'A dwarf planet 84 times as far as the Sun, too faint for any single TESS image. 235 MB.'],
  ['Find Makemake', { ra: 196.97, dec: 23.905, sector: 23, size: 70, bright: 1, name: 'Makemake, March 2020' }, 'A brighter dwarf planet, for a quick first try. 122 MB.'],
];
const GRADE = { strong: ['Strong candidate', 'Stands clear of anything left-over starlight has produced in tests. It still has to be found again in other images.'], possible: ['Possible', 'Noise and left-over starlight reach this level now and then. It needs a second look in another sector.'], doubtful: ['Doubtful', 'Something about it points to a star, a flash or another object’s track.'] };
const MB = (b) => (b > 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`);
const size = (s, px) => 28900 + s.pictures * (66 + 20 * px * px);
const month = (ym) => new Date(`${ym}-15T00:00:00Z`).toLocaleDateString('en', { month: 'long', year: 'numeric' });
const pad = (v, k) => String(v).padStart(k, '0');
export function sexa(ra, dec) { const s = Math.round((((ra % 360) + 360) % 360) * 2400) / 10, d = Math.round(Math.abs(dec) * 3600); return `${pad(Math.floor(s / 3600) % 24, 2)}h ${pad(Math.floor(s / 60) % 60, 2)}m ${pad((s % 60).toFixed(1), 4)}s, ${dec < 0 ? '−' : '+'}${pad(Math.floor(d / 3600), 2)}° ${pad(Math.floor(d / 60) % 60, 2)}′ ${pad(d % 60, 2)}″`; }
const times = (v) => (v >= 100 ? n(v) : v.toFixed(1));
export const compass = (a) => ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'][Math.round(a / 45) % 8];

/** Patches searched so far; anything that something else has damaged is left out. */
export const patches = () => { const l = store.get('patches', []); return Array.isArray(l) ? l.filter((x) => x && Number.isFinite(x.ra) && Number.isFinite(x.dec) && Number.isFinite(x.sector) && Number.isFinite(x.size) && typeof x.at === 'string') : []; };
/** Where a candidate should be in another sector, following its path in a straight line. Sectors follow each other every 27.3 days. */
export function ahead(c, sectors) { const hours = sectors * 27.3 * 24, k = Math.cos((c.dec * Math.PI) / 180); return { ra: ((((c.ra + (c.rate[0] * hours) / 3600 / k) % 360) + 360) % 360), dec: Math.max(-90, Math.min(90, c.dec + (c.rate[1] * hours) / 3600)) }; }

/** A place to try that is worth trying: 7 to 25 degrees from the ecliptic, where TESS looked early and distant worlds pass, and away from the crowded Milky Way. */
export function anywhere(random = Math.random) {
  const D = Math.PI / 180, e = 23.4393 * D;
  for (let i = 0; i < 200; i++) {
    const l = random() * 2 * Math.PI, b = (7 + random() * 18) * (random() < 0.5 ? -1 : 1) * D, dec = Math.asin(Math.sin(b) * Math.cos(e) + Math.cos(b) * Math.sin(e) * Math.sin(l)), ra = Math.atan2(Math.sin(l) * Math.cos(e) - Math.tan(b) * Math.sin(e), Math.cos(l));
    const gal = Math.asin(Math.sin(dec) * Math.sin(27.13 * D) + Math.cos(dec) * Math.cos(27.13 * D) * Math.cos(ra - 192.86 * D)) / D;
    if (Math.abs(gal) > 30) return { ra: +(((ra / D) + 360) % 360).toFixed(4), dec: +(dec / D).toFixed(4) };
  }
  return { ra: 30, dec: -5 };
}

/** Paint a grid of numbers. north up is not promised: the picture keeps the camera's own axes. */
function paint(data, nx, ny, { lo, hi, root = false }) {
  const c = h('canvas', { width: nx, height: ny, 'aria-hidden': 'true' }), g = c.getContext('2d'), im = g.createImageData(nx, ny);
  for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) { let v = Math.min(1, Math.max(0, (data[y * nx + x] - lo) / (hi - lo || 1))); if (root) v = Math.sqrt(v); const o = ((ny - 1 - y) * nx + x) * 4, k = Math.round(v * 255); im.data[o] = im.data[o + 1] = im.data[o + 2] = k; im.data[o + 3] = 255; }
  g.putImageData(im, 0, 0); return c;
}
const rank = (a, q) => { const s = Float32Array.from(a).filter((v) => Number.isFinite(v)).sort(); return s[Math.min(s.length - 1, Math.floor(s.length * q))]; };

export function show(root, params) {
  let worker = null, gone = false, ctl = new AbortController(), wake = null;
  const body = h('div', { class: 'mv' });
  root.append(h('section', { class: 'page' }, h('h1', null, 'Moving objects'), subnav('movers'),
    h('p', { class: 'lede' }, 'Worlds beyond Neptune are too faint to show in one image, and they move, so adding images together smears them out. This page shifts the images along a guessed path before adding them, and tries thousands of paths. If the guess is right, a faint point of light appears.'), body));
  const quit = () => { worker?.terminate(); worker = null; }, stop = () => { ctl.abort(); ctl = new AbortController(); quit(); return ctl.signal; };
  const go = (o) => { location.hash = `#/movers?${new URLSearchParams(o)}`; };
  const past = patches, remember = (p) => { const l = past().filter((x) => !(x.sector === p.sector && Math.abs(x.ra - p.ra) < 0.01 && Math.abs(x.dec - p.dec) < 0.01)); store.set('patches', [p, ...l].slice(0, 500)); };

  function route(p) {
    const signal = stop(), out = h('div'), msg = h('p', { class: 'warn', role: 'status' }), ra = Number(p.get('ra')), dec = Number(p.get('dec')), asked = p.has('ra') || p.has('dec'), has = asked && p.get('ra') !== '' && p.has('dec') && ra >= 0 && ra < 360 && Math.abs(dec) <= 90;
    const input = h('input', { type: 'search', id: 'mvq', placeholder: 'Object, star or coordinates', 'aria-label': 'Place to search', value: has ? `${ra} ${dec}` : '' });
    fill(body, h('form', { class: 'find', onsubmit: async (e) => { e.preventDefault(); const q = input.value.trim(); if (!q) return; msg.textContent = ''; try { const f = await api('resolve', { q }, signal); go({ ra: f.ra.toFixed(4), dec: f.dec.toFixed(4) }); } catch (x) { if (x.name !== 'AbortError') msg.textContent = x.status === 404 ? 'No catalogue knows this name.' : `Name lookup did not answer: ${x.message}.`; } } },
      input, h('button', { class: 'btn' }, 'Search here'), h('button', { class: 'btn', type: 'button', onclick: () => go(anywhere()) }, 'Pick a patch for me')), msg, out);
    if (asked && !has) msg.textContent = 'This address does not hold a place on the sky. Search for one above, or let the page pick a patch.';
    if (!has) return fill(out, h('h2', null, 'Start with one that has an answer'), h('ul', { class: 'cards' }, EXAMPLES.map(([t, o, what]) => h('li', null, h('a', { href: `#/movers?${new URLSearchParams({ ...o, go: 1 })}` }, h('b', null, t), h('span', null, what))))), history(), explain());
    place({ ra, dec, name: p.get('name'), sector: Number(p.get('sector')) || 0, size: Number(p.get('size')) || 0, bright: p.get('bright') === '1', go: p.get('go') === '1' }, out, signal);
  }
  function history() {
    const l = past(); if (!l.length) return null;
    return h('details', { class: 'data' }, h('summary', null, `Patches you have searched (${n(l.length)})`), h('div', { class: 'scroll' }, h('table', null, h('thead', null, h('tr', null, ['Place', 'Sector', 'Width', 'Searched', 'Result'].map((t) => h('th', null, t)))), h('tbody', null, l.slice(0, 100).map((x) => h('tr', null, h('td', null, h('a', { href: `#/movers?${new URLSearchParams({ ra: x.ra, dec: x.dec, sector: x.sector, size: x.size })}` }, x.name || `${x.ra.toFixed(3)}, ${x.dec.toFixed(3)}`)), h('td', null, x.sector), h('td', null, `${Math.round((x.size * 21) / 60)}′`), h('td', null, day(x.at)), h('td', null, GRADE[x.best] ? `${GRADE[x.best][0]}, ${times(x.snr)} times the noise` : x.doubtful ? 'Only doubtful marks' : 'Nothing stood out')))))));
  }
  const explain = () => h('details', { class: 'data' }, h('summary', null, 'How it works, and what it can miss'), h('div', { class: 'prose' },
    h('p', null, 'TESS stared at each part of the sky for 27 days and took a picture every 30 minutes or faster. This page takes one patch of those pictures, removes everything that stands still, and gives noisy pictures less say. Then it slides the pictures along a straight path and adds them up, for every likely speed and direction. In 2026 this method turned up a new dwarf planet candidate in the same public images.'),
    h('p', null, 'In tests with made-up objects, one early sector finds everything down to about magnitude 20.5 and some of what is at 21. Every patch differs, so each result has a button that tests its own. Bodies beyond about 150 times the Earth’s distance from the Sun move too little to tell from left-over starlight. Crowded fields in the Milky Way are harder.'),
    h('p', null, 'Asteroids closer in move ten times faster than anything searched for here, so they blur away.')));

  async function place(p, out, signal) {
    fill(out, loading('Asking which sectors saw this place…'));
    let list; try { list = await api('skysectors', { ra: p.ra, dec: p.dec }, signal); } catch (e) { if (e.name !== 'AbortError') fill(out, failure(`The archive did not answer: ${e.message}.`, () => place(p, out, signal))); return; }
    if (!list.length) return fill(out, h('p', { class: 'note' }, 'TESS has not looked at this place. Try another, or let the page pick one.'));
    // Early sectors hold the fewest pictures for the same depth, so they are the smallest download.
    const wrong = p.sector > 0 && !list.some((x) => x.sector === p.sector), s = { sector: list.find((x) => x.sector === p.sector) || list[0], size: p.size || 70, paths: 'drift', bright: p.bright };
    const form = h('div', { class: 'choose' }), res = h('div', { class: 'mvres' }); fill(out, h('h2', null, p.name || `${p.ra.toFixed(4)}, ${p.dec >= 0 ? '+' : ''}${p.dec.toFixed(4)}`), h('p', { class: 'links' }, h('a', { href: `#/sky?${new URLSearchParams({ ra: p.ra, dec: p.dec, fov: 0.7, ...(p.name ? { t: p.name } : {}) })}` }, 'See this patch in the sky')), wrong && h('p', { class: 'warn' }, `Sector ${p.sector} did not see this place. Sector ${list[0].sector} is chosen instead.`), form, res);
    const too = (x, px) => size(x, px) > 1.1e9;
    const draw = () => {
      if (too(s.sector, s.size)) s.size = SIZES.filter(([px]) => !too(s.sector, px)).at(-1)[0];
      const b = size(s.sector, s.size), sel = (id, label, opts, val, set) => h('label', { for: id }, label, h('select', { id, onchange: (e) => { set(e.target.value); draw(); document.getElementById(id)?.focus(); } }, opts.map(([v, t, off]) => h('option', { value: v, selected: String(v) === String(val), disabled: off }, t))));
      fill(form, h('div', { class: 'row' },
        sel('mvs', 'Sector', list.map((x) => [x.sector, `${x.sector}, about ${month(x.about)} (a picture ${x.minutes < 5 ? 'every 200 seconds' : `every ${x.minutes} minutes`})`]), s.sector.sector, (v) => { s.sector = list.find((x) => x.sector === +v); }),
        sel('mvw', 'Patch', SIZES.map(([px, t]) => [px, `${t} (${MB(size(s.sector, px))})`, too(s.sector, px)]), s.size, (v) => { s.size = +v; }),
        sel('mvp', 'Paths to try', Object.entries(PATHS).map(([k, [t]]) => [k, t]), s.paths, (v) => { s.paths = v; }),
        h('button', { class: 'btn main', id: 'mvgo', onclick: () => begin() }, `Download ${MB(b)} and search`)),
      h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: s.bright, onchange: (e) => { s.bright = e.target.checked; } }), 'Also keep things bright enough to show in one image (more false tracks)'),
      h('p', { class: 'dim' }, `${PATHS[s.paths][2]} The images come straight from NASA’s public storage to your browser and are not kept.`));
    };
    // Every run has its own stop switch, so that a late answer to an earlier one cannot stop or overwrite this one.
    let run = null;
    const begin = () => {
      quit(); run?.abort(); const mine = run = new AbortController(), live = () => !gone && !mine.signal.aborted && !signal.aborted, go2 = (on) => { const b = document.getElementById('mvgo'); if (b) b.disabled = !on; }, options = { ...PATHS[s.paths][1], bright: s.bright }, chosen = { sector: s.sector.sector, size: s.size };
      signal.addEventListener('abort', () => mine.abort(), { signal: mine.signal }); go2(false);
      const t = h('p', { role: 'status' }, 'The archive is cutting out the patch. This takes 5 to 40 seconds…'), bar = h('progress', { max: 100, 'aria-label': 'Progress' }), halt = h('button', { class: 'btn', onclick: () => { mine.abort(); quit(); go2(true); fill(res, h('p', { class: 'note' }, 'Stopped.')); } }, 'Stop'); fill(res, h('div', { class: 'note busybox' }, t, bar, halt));
      const fail = (m) => { if (!live()) return; mine.abort(); quit(); go2(true); fill(res, failure(m, begin)); };
      api('skycut', { ra: p.ra, dec: p.dec, sector: chosen.sector, nx: chosen.size, ny: chosen.size }, mine.signal).then((d) => {
        if (!live()) return;
        const w = worker = new Worker(new URL('./stack/worker.js', import.meta.url), { type: 'module' }); let info = null;
        w.onerror = () => fail('This browser could not run the search.');
        w.onmessage = ({ data: m }) => {
          if (!live() || worker !== w) return;
          if (m.error) return fail(`The search stopped: ${m.error}.`);
          if (m.bytes) { t.textContent = `Downloading: ${MB(m.bytes)}${m.total ? ` of ${MB(m.total)}` : ''}`; if (m.total) bar.value = (m.bytes / m.total) * 100; }
          if (m.stage) { t.textContent = m.stage === 'clean' ? 'Removing the stars, and weighing each picture by its noise…' : 'Judging what stood out…'; bar.removeAttribute('value'); }
          if (m.loaded) { info = m.loaded; t.textContent = 'Trying paths…'; w.postMessage({ search: options }); }
          if (m.tried) { t.textContent = `${m.again ? 'Something bright is here. Hiding it and trying again' : 'Trying paths'}: ${n(m.tried)} of ${n(m.of)}`; bar.value = (m.tried / m.of) * 100; }
          if (m.found) { go2(true); const best = m.found.list.find((x) => x.grade !== 'doubtful'); remember({ ra: p.ra, dec: p.dec, name: p.name || null, sector: info.sector, size: chosen.size, at: new Date().toISOString().slice(0, 10), best: best?.grade || null, snr: best?.snr || null, doubtful: m.found.list.length > 0 && !best }); results(res, info, m.found, p, list, { ...options, bright: m.found.bright }); }
          if (m.tested) wake?.(m.tested);
        };
        w.postMessage({ load: { url: d.url, bin: Math.max(1, Math.round(60 / d.minutes)) } });
      }, (e) => { if (e.name !== 'AbortError') fail(`The archive did not cut the patch: ${e.message}.`); });
    };
    draw(); if (p.go && !wrong) begin();
  }

  // ---------- What was found ----------

  function results(out, info, found, p, sectors, options) {
    const { nx, ny } = info, list = found.list; let at = 0;
    const good = list.filter((x) => x.grade !== 'doubtful').length, head = good ? `${good === 1 ? 'One candidate' : `${good} candidates`}${list.length > good ? `, and ${list.length - good} doubtful` : ''}` : list.length ? 'Only doubtful ones' : 'Nothing stood out';
    const map = h('div', { class: 'mvmap' }), detail = h('div', { class: 'mvdet' }), tests = h('div');
    const legend = (x) => h('p', { class: 'dim' }, x);
    fill(out, h('h3', { class: 'big', role: 'status' }, head), h('p', { class: 'dim' }, `${n(found.paths)} paths tried over ${n(info.days)} days, from ${day(info.from)} to ${day(info.to)}, with ${n(info.n)} hourly images; ${n(info.dropped.quality + info.dropped.spike)} were left out as spoiled. ${found.usual < 8 ? `Noise in this patch reaches about ${found.usual.toFixed(1)}, so nothing` : 'Nothing'} under 8 times the noise is listed.${found.switched ? ' Something here is bright enough to show in single images, so bright things were kept for this search.' : ''}`), list.length ? h('div', { class: 'mvgrid' }, map, detail) : h('p', null, 'That is what most patches give. It means nothing here is both brighter than the limit and moving the way that was tried. Test the search below to see how faint it reached.'), tests);
    const drawMap = () => {
      const scale = 100, base = paint(info.mean, nx, ny, { lo: 0, hi: rank(info.mean, 0.995), root: true }), S = (t, a, ...k) => h(`svg:${t}`, a, ...k), X = (x) => ((x + 0.5) / nx) * scale, Y = (y) => (1 - (y + 0.5) / ny) * scale;
      fill(map, h('figure', null, h('div', { class: 'pic' }, base, S('svg', { viewBox: `0 0 ${scale} ${scale}`, role: 'group', 'aria-label': 'Paths found, drawn over the stars' }, list.map((c, i) => { const a = c.track[0], b = c.track.at(-1), on = i === at; return S('g', { class: `trk${on ? ' on' : ''}`, tabindex: '0', role: 'button', 'aria-label': `Candidate ${i + 1}`, 'aria-pressed': String(on), onclick: () => { at = i; draw(); map.querySelector('.trk.on')?.focus(); }, onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); at = i; draw(); map.querySelector('.trk.on')?.focus(); } } }, S('line', { x1: X(a.x), y1: Y(a.y), x2: X(b.x), y2: Y(b.y), class: 'hit' }), S('line', { x1: X(a.x), y1: Y(a.y), x2: X(b.x), y2: Y(b.y) }), S('circle', { cx: X(b.x), cy: Y(b.y), r: 1.1 }), S('text', { x: X(c.x) + 1.5, y: Y(c.y) - 1.8 }, String(i + 1))); }))), h('figcaption', null, 'The stars of this patch, with the path of each candidate. The dot marks where it was at the end. The picture keeps the camera’s own axes, so north is not up.')));
    };
    const drawOne = () => {
      const c = list[at], [name, what] = GRADE[c.grade], R = 9, cut = (d, lo, hi, cap, root) => { const o = new Float32Array((2 * R + 1) ** 2).fill(lo); for (let j = -R; j <= R; j++) for (let i = -R; i <= R; i++) { const x = Math.round(c.x) + i, y = Math.round(c.y) + j; if (x >= 0 && y >= 0 && x < nx && y < ny) o[(j + R) * (2 * R + 1) + i + R] = d[y * nx + x]; } return h('figure', { class: 'stampfig' }, h('div', { class: 'pic' }, paint(o, 2 * R + 1, 2 * R + 1, { lo, hi, root })), h('figcaption', null, cap)); };
      fill(detail, list.length > 1 && h('div', { class: 'tabs', role: 'group', 'aria-label': 'Candidates' }, list.map((x, i) => h('button', { 'aria-pressed': String(i === at), onclick: () => { at = i; draw(); detail.querySelector('.tabs [aria-pressed=true]')?.focus(); } }, `${i + 1}`, h('small', null, GRADE[x.grade][0])))),
        h('div', { class: `verdict ${c.grade}` }, h('b', null, name), h('span', null, `${times(c.snr)} times the noise. ${what}`), c.why.map((w) => h('span', null, w))),
        h('dl', { class: 'facts' }, [['Where, half-way through', sexa(c.ra, c.dec)], ['When', `${info.mid.replace('T', ' ').slice(0, 16)} UTC`], ['Speed', `${c.speed.toFixed(2)}″ an hour, towards the ${compass(c.towards)}`], c.distance && ['Distance that speed suggests', `roughly ${n(c.distance)} times the Earth’s distance from the Sun`]].filter(Boolean).map(([k, v]) => h('div', null, h('dt', null, k), h('dd', null, v)))),
        h('div', { class: 'stamps' }, cut(c.stamp, -2, Math.max(8, c.snr * 0.9), 'Images added along its path'), cut(info.mean, 0, rank(info.mean, 0.985), 'The same spot with nothing shifted: only stars', true)),
        known(c),
        plot({ title: 'Signal in eight equal parts of the observation', caption: 'Is it there the whole time? Each point is an eighth of the observation.', height: 200, left: 50, x: { label: 'Days from the middle' }, y: { label: 'Times the noise' }, refs: [{ y: 0, label: '' }], series: [{ name: 'Signal', color: INK.a, kind: 'dot', pts: c.slices.filter((q) => q.snr !== null).map((q) => [q.t, q.snr]), tip: (q) => [q[1].toFixed(1), `day ${q[0].toFixed(1)}`] }] }),
        plot({ title: 'Signal when the assumed speed is changed', caption: 'Does it fade at the wrong speed? A moving object does. Left-over starlight hardly changes.', height: 200, left: 50, x: { label: 'Speed added or taken away (″ an hour)' }, y: { label: 'Times the noise', domain: [0, Math.max(...c.focus.map((q) => q[1])) * 1.1] }, series: [{ name: 'Signal', color: INK.a, kind: 'line', pts: c.focus, tip: (q) => [q[1].toFixed(1), `${q[0] >= 0 ? '+' : ''}${q[0].toFixed(2)}″ an hour`] }] }),
        table(['Time (UTC)', 'Position (J2000)', 'RA (°)', 'Dec (°)'], c.track.map((q) => [q.at.replace('T', ' ').slice(0, 16), sexa(q.ra, q.dec), q.ra.toFixed(5), q.dec.toFixed(5)]), 'Its path as positions and times'),
        next(c), h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => save(`candidate-${info.sector}-${c.ra.toFixed(3)}-${c.dec.toFixed(3)}.txt`, 'text/plain', summary(c)) }, 'Save a summary (text)')));
    };
    const cache = new Map();
    /** Is it a known body? Asked for the middle of the observation, seen from the spacecraft. */
    function known(c) {
      const box = h('p', { class: 'known busy', role: 'status' }, 'Checking the known solar system bodies…'), key = `${c.ra.toFixed(5)}:${c.dec.toFixed(5)}`;
      const say = (r) => { box.className = 'known'; const near = [...(r.movers || []), ...(r.nearby || [])].filter((m) => m.sep < 120).sort((a, b) => a.sep - b.sep), hit = near.filter((m) => m.motion === undefined || m.motion === null || Math.abs(m.motion - c.speed) < 0.5 + 0.2 * c.speed)[0];
        fill(box, hit ? [h('b', null, `Known: ${hit.name}`), `${hit.type ? `, ${hit.type}` : ''}, listed ${Math.round(hit.sep)}″ from this spot at that time${hit.motion ? `, moving ${hit.motion.toFixed(2)}″ an hour` : ''}. (${hit.source})`] : r.failed?.length ? `Not fully checked: ${r.failed.join(', ')} did not answer.` : ['No known body with this speed is listed within 2′ of this spot at that time. ', near.length ? `${near.length} faster ones pass by.` : '', ' Checked: ', (r.checked || []).join(', ') || 'nothing', '.']); };
      if (cache.has(key)) say(cache.get(key));
      else api('bodies', { ra: c.ra.toFixed(6), dec: c.dec.toFixed(6), r: 60, near: 600, at: info.mid, observer: 'C57' }, ctl.signal).then((d) => { const r = { movers: d.movers, nearby: d.nearby, checked: d.services.filter((x) => x.state === 'ok').map((x) => x.name), failed: d.services.filter((x) => x.state === 'failed').map((x) => x.name) }; if (!r.failed.length) cache.set(key, r); say(r); }, (e) => { if (e.name === 'AbortError') return; box.className = 'known'; fill(box, 'Not checked against known bodies: the service did not answer. ', h('button', { class: 'link', onclick: () => box.replaceWith(known(c)) }, 'Try again')); });
      return box;
    }
    function next(c) {
      const mine = sectors.findIndex((x) => x.sector === info.sector), near = sectors.filter((x) => Math.abs(x.sector - info.sector) === 1);
      const jump = (x) => { const q = ahead(c, x.sector - info.sector); return new URLSearchParams({ ra: q.ra.toFixed(4), dec: q.dec.toFixed(4), sector: x.sector, size: 70, name: `Where candidate ${c.ra.toFixed(3)}, ${c.dec.toFixed(3)} should be in sector ${x.sector}` }); };
      return h('section', { class: 'next' }, h('h4', null, 'Before you believe it'), h('ol', null,
        near.length ? h('li', null, 'Look for it in the next stretch of images, at the place its path leads to: ', near.map((x, i) => [i ? ', ' : '', h('a', { href: `#/movers?${jump(x)}` }, `sector ${x.sector}`)]), '. Something real is there, at nearly the same speed.') : h('li', null, `No neighbouring sector covers this place${sectors.length > 1 ? `, and in the ${sectors.length - 1} other ${sectors.length === 2 ? 'sector' : 'sectors'} it has moved on. A year later it is about ${n((360 * 60) / Math.max(1, (c.distance || 40) ** 1.5))}′ away along its orbit` : ''}. Without a second sighting it stays a maybe.`),
        h('li', null, 'Search the same patch with “Every direction”, or a larger patch around it. A real object comes back at the same place.'),
        h('li', null, 'A new distant world has to be measured on at least three nights before the Minor Planet Center can link the sightings. Since 11 December 2026 it takes measurements from public archives only from people it has verified: ', ext('https://docs.minorplanetcenter.net/mpc-ops-docs/archival-submissions/how-to-submit-archival-observations/', 'its rules'), '. Nothing is sent from here.')));
    }
    const summary = (c) => [`Moving-object candidate, TESS sector ${info.sector}, camera ${info.camera}, CCD ${info.ccd}`, '', `${GRADE[c.grade][0]}: ${c.snr.toFixed(1)} times the noise (first half ${c.halves[0].snr.toFixed(1)}, second half ${c.halves[1].snr.toFixed(1)})`, ...c.why, '', `Position at ${info.mid} UTC: RA ${c.ra.toFixed(5)}, Dec ${c.dec.toFixed(5)} (${sexa(c.ra, c.dec)})`, `Motion: ${c.speed.toFixed(3)} arcsec/hour (RA x cos Dec ${c.rate[0].toFixed(3)}, Dec ${c.rate[1].toFixed(3)})`, c.distance ? `Distance suggested by the speed: about ${n(c.distance)} au (rough)` : '', '', 'Path (UTC, RA, Dec in degrees, as seen from the spacecraft)', ...c.track.map((q) => `${q.at}  ${q.ra.toFixed(5)}  ${q.dec.toFixed(5)}`), '', `Method: ${n(info.n)} hourly averages from ${info.from} to ${info.to} UTC, stars removed with a 4-day running median that leaves out the day on either side, added along ${n(found.paths)} straight paths.`, 'These positions come from a stack of images. The Minor Planet Center asks for stacked measurements to be marked as such, and for at least two independent stacks.', '', `Made with Deepfield on ${new Date().toISOString().slice(0, 10)}. A candidate is a pattern in the noise until it is seen again somewhere else.`].filter((x) => x !== null).join('\n');
    // The honest way to know what a search can find: hide things in the images and look for them with the same rules.
    function testBox() {
      const title = h('h3', null, 'How faint could it see?');
      fill(tests, h('section', { class: 'mvtest' }, title, h('p', null, 'Hide made-up objects in these same images, search again with the same rules, and count how many come back. This is how astronomers find out what a search would have missed.'), h('button', { class: 'btn', onclick: (e) => {
        e.target.disabled = true; const line = h('p', { class: 'dim', role: 'status' }, 'Hiding and searching, four rounds of about ten seconds…'), w = worker, old = w?.onmessage; tests.append(line); if (!w) { line.textContent = 'Search the patch again first; its images are no longer loaded.'; return; }
        wake = (r) => { wake = null; w.onmessage = old; if (!tests.isConnected) return; const of = r[0].of, ok = (x) => x.strong + x.possible, all = r.filter((x) => ok(x) === of), some = r.filter((x) => ok(x) > 0), deep = (l) => Math.max(...l.map((x) => x.mag)).toFixed(1);
          fill(tests, h('section', { class: 'mvtest' }, title, h('p', { role: 'status' }, all.length ? `All ${of} hidden objects came back as candidates down to magnitude ${deep(all)}${deep(some) > deep(all) ? `, and some down to ${deep(some)}` : ''}. Anything fainter could be here unseen.` : some.length ? `Only some of the ${of} hidden objects came back as candidates, down to magnitude ${deep(some)}. This is a hard patch.` : 'None came back as a candidate. This patch is too crowded or too noisy for the search.', of < 6 ? ` Only ${of} fit into a patch this small without crossing each other.` : ''),
            h('div', { class: 'scroll' }, h('table', null, h('thead', null, h('tr', null, ['Magnitude hidden', 'Strong', 'Possible', 'Doubtful', 'Not listed', 'Typical signal'].map((x) => h('th', { class: 'num' }, x)))), h('tbody', null, r.map((x) => h('tr', null, [x.mag.toFixed(1), x.strong, x.possible, x.doubtful, x.of - x.strong - x.possible - x.doubtful, x.snr ? x.snr.toFixed(1) : '–'].map((v) => h('td', { class: 'num' }, v))))))), legend('Magnitudes are on the TESS scale, in red light. The hidden objects move at 1.5 to 3.5″ an hour, like bodies 35 to 90 times as far as the Sun, in the direction distant worlds drift.'))); };
        w.onmessage = (ev) => { if (ev.data.tried) line.textContent = `Hiding and searching: ${Math.round((ev.data.tried / ev.data.of) * 100)}%`; else if (ev.data.error) { line.textContent = `The test stopped: ${ev.data.error}.`; e.target.disabled = false; w.onmessage = old; } else old(ev); };
        w.postMessage({ test: { mags: [19.5, 20.2, 20.6, 21], slow: 1.5, fast: 3.5, search: options } });
      } }, 'Test the search')));
    }
    const draw = () => { drawMap(); drawOne(); };
    if (list.length) draw(); testBox();
  }

  route(params);
  return { update: route, leave() { gone = true; stop(); } };
}
