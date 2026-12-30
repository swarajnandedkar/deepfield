import { h, fill, api, failure, loading, n, dur, day, ext } from './dom.js';
import { planets, len } from './orbits.js';

const AU = 149597870.7, C = 299792.458;
const PLANETS = { Mercury: '#a89f91', Venus: '#e3c98f', Earth: '#7fb4e8', Mars: '#e07b53', Jupiter: '#d9b48c', Saturn: '#dcc68f', Uranus: '#9fd6d9', Neptune: '#7d9de8' };

export async function show(root) {
  const map = h('div', { class: 'map' }), near = h('div', { class: 'near' }), card = h('div', { class: 'card', 'aria-live': 'polite' }), rows = h('div', { class: 'craft' }), net = h('div');
  const page = h('section', { class: 'page wide' }, h('h1', null, 'Missions'), loading('Asking JPL Horizons where everything is…'));
  root.append(page);
  let d, link = null, pick, agency = '', timer, poll, gone = false;
  const now = () => (Date.now() - d.epoch) / 864e5;
  // Step each state vector forward from the epoch; over half an hour the error is negligible at this scale.
  const pos = (o) => o.r.map((x, i) => x + o.v[i] * now());
  const sub = (a, b) => a.map((x, i) => x - b[i]);
  const range = (m) => len(sub(pos(m), pos(d.earth)));

  async function start() {
    try { d = await api('missions'); } catch (e) { return fill(page, h('h1', null, 'Missions'), failure(`No positions arrived: ${e.message}.`, start)); }
    if (gone) return;
    pick = d.missions[0];
    const tracked = d.missions.filter((m) => m.r).length;
    fill(page, h('h1', null, 'Missions'), h('p', { class: 'lede' }, `Where ${tracked} deep-space craft are right now, from JPL Horizons. Distance from the Sun is on a logarithmic scale, so Mercury and Voyager fit on one map.`),
      h('div', { class: 'top' }, map, h('div', { class: 'col' }, card, near)), h('h2', null, 'All craft'), rows, h('h2', null, 'Deep Space Network'), net);
    draw(); listen();
    timer = setInterval(tick, 1000); poll = setInterval(() => { if (!document.hidden) listen(); }, 10000);
    ro.observe(map);
  }
  const contact = (m) => link?.dishes.filter((x) => x.signals.length && x.targets.some((t) => t.id === m.id)) || [];

  function draw() { drawMap(); drawNear(); drawCard(); drawRows(); }
  const choose = (m) => { pick = m; draw(); };

  function drawMap() {
    const W = Math.max(300, map.clientWidth), R = W / 2, max = 230, min = 0.2, k = (R - 14) / Math.log10(max / min);
    const at = ([x, y]) => { const r = Math.hypot(x, y), q = Math.max(0, Math.log10(Math.max(r, min) / min)) * k; return [R + (x / r) * q, R - (y / r) * q]; };
    const s = (t, p, ...c) => h(`svg:${t}`, p, ...c), P = planets(Date.now()), els = [], boxes = [];
    for (const name of Object.keys(PLANETS)) els.push(s('circle', { cx: R, cy: R, r: Math.log10(len(P[name].slice(0, 2)) / min) * k, class: 'orbit' }));
    for (const au of [100]) { const r = Math.log10(au / min) * k; els.push(s('circle', { cx: R, cy: R, r, class: 'ring' }), s('text', { x: R, y: R - r - 5, class: 'scale', 'text-anchor': 'middle' }, `${au} au`)); }
    els.push(s('circle', { cx: R, cy: R, r: 5, fill: '#ffe9b0' }));
    // Craft that share a pixel (Mars orbiters, everything around Earth) become one marker.
    const groups = [];
    for (const m of d.missions.filter((x) => x.r)) {
      const p = at(pos(m)), g = groups.find((x) => Math.hypot(x.p[0] - p[0], x.p[1] - p[1]) < 9);
      if (g) g.list.push(m); else groups.push({ p, list: [m] });
    }
    for (const g of groups) boxes.push([g.p[0] - 6, g.p[1] - 6, 12, 12]);
    const clash = (b) => b[0] < 2 || b[0] + b[2] > W - 2 || b[1] < 2 || b[1] + b[3] > W - 2 || boxes.some((o) => b[0] < o[0] + o[2] && b[0] + b[2] > o[0] && b[1] < o[1] + o[3] && b[1] + b[3] > o[1]);
    const label = (text, [x, y], cls, size, force) => {
      const w = text.length * size * 0.54, t = size * 1.15;
      const spots = [[9, -t / 2], [-9 - w, -t / 2], [-w / 2, 8], [-w / 2, -8 - t], [9, 5], [9, -t - 5], [-9 - w, 5], [-9 - w, -t - 5], [-w / 2, 20], [-w / 2, -20 - t], [22, 16], [22, -16 - t], [-22 - w, 16], [-22 - w, -16 - t]];
      const b = spots.map(([dx, dy]) => [x + dx, y + dy, w, t]).find((q) => !clash(q)) || (force ? [Math.min(x + 9, W - w - 4), y - t / 2, w, t] : null);
      if (!b) return null;
      boxes.push(b);
      return s('text', { x: b[0], y: b[1] + size * 0.92, class: cls, 'font-size': size }, text);
    };
    const marks = [], labels = [];
    for (const [name, c] of Object.entries(PLANETS)) { const p = at(P[name]); marks.push(s('circle', { cx: p[0], cy: p[1], r: name === 'Jupiter' || name === 'Saturn' ? 6 : 4, fill: c }, s('title', null, name))); }
    groups.sort((a, b) => b.list.includes(pick) - a.list.includes(pick) || a.list.length - b.list.length);
    for (const g of groups) {
      const on = g.list.includes(pick), spot = g.list.some((m) => m.near) ? 'near Earth' : g.list.every((m) => m.at === 'Mars orbit') ? 'at Mars' : 'close together', text = on ? pick.name : g.list.length > 1 ? `${g.list.length} craft ${spot}` : g.list[0].name;
      const next = () => choose(g.list[(g.list.indexOf(pick) + 1) % g.list.length]);
      marks.push(s('g', { class: on ? 'mk on' : 'mk', role: 'button', tabindex: '0', 'aria-label': g.list.map((m) => m.name).join(', '), onclick: next, onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); next(); } } },
        s('title', null, g.list.map((m) => m.name).join(', ')), s('circle', { cx: g.p[0], cy: g.p[1], r: 14, fill: 'transparent' }), s('circle', { cx: g.p[0], cy: g.p[1], r: on ? 5.5 : 3.5 })));
      labels.push(label(text, g.p, on ? 'lab on' : 'lab', on ? 15 : 13, on));
    }
    for (const name of Object.keys(PLANETS)) if (!['Mercury', 'Venus'].includes(name)) labels.push(label(name, at(P[name]), 'pl', 13));
    fill(map, s('svg', { viewBox: `0 0 ${W} ${W}`, width: W, height: W, role: 'group', 'aria-label': 'Map of spacecraft around the Sun' }, els, marks, labels.filter(Boolean)));
  }

  function drawNear() {
    // Earth at the centre, the Sun off to the left, linear scale.
    const W = Math.max(280, near.clientWidth || 380), half = 2e6, u = W / 2 / half, H = Math.round(Math.min(300, Math.max(210, 2.3e6 * u))), s = (t, p, ...c) => h(`svg:${t}`, p, ...c), e = pos(d.earth), er = len(e.slice(0, 2)), ux = e[0] / er, uy = e[1] / er;
    const at = (v) => { const g = sub(v, e).map((x) => x * AU); return [W / 2 + (g[0] * ux + g[1] * uy) * u, Math.min(H - 14, Math.max(14, H / 2 - (-g[0] * uy + g[1] * ux) * u))]; };
    const L = (sign, t) => { const x = W / 2 + sign * 1.5e6 * u; return [s('path', { d: `M${x - 5} ${H / 2}h10M${x} ${H / 2 - 5}v10`, class: 'cross' }), s('text', { x: x + 9, y: H / 2 + 5, class: 'scale' }, t)]; };
    const spots = [];
    for (const m of d.missions.filter((x) => x.near && x.r)) { const p = at(pos(m)), g = spots.find((x) => Math.hypot(x.p[0] - p[0], x.p[1] - p[1]) < 12); if (g) g.list.push(m); else spots.push({ p, list: [m] }); }
    const used = [[W / 2 - 1.5e6 * u, H / 2 + 5], [W / 2 + 1.5e6 * u, H / 2 + 5]], moon = at(pos(d.moon));
    const mk = spots.map(({ p, list }) => {
      const on = list.includes(pick), name = list.map((m) => m.name.replace(' orbiter', '')).join(', '), wide = name.length * 3.6, x = Math.min(W - wide, Math.max(wide, p[0]));
      const y = [p[1] - 9, p[1] + 20, p[1] - 25, p[1] + 36].find((v) => v > 12 && v < H - 3 && !used.some((q) => Math.abs(q[1] - v) < 15 && Math.abs(q[0] - x) < wide + 34)) ?? p[1] + 20;
      used.push([x, y]);
      const next = () => choose(list[(list.indexOf(pick) + 1) % list.length]);
      return s('g', { class: on ? 'mk on' : 'mk', role: 'button', tabindex: '0', 'aria-label': name, onclick: next, onkeydown: (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); next(); } } }, s('circle', { cx: p[0], cy: p[1], r: 14, fill: 'transparent' }), s('circle', { cx: p[0], cy: p[1], r: on ? 5 : 3.5 }), s('text', { x, y, class: on ? 'lab on' : 'lab', 'font-size': 13, 'text-anchor': 'middle' }, name));
    });
    fill(near, h('h3', null, 'Close to Earth'), h('p', { class: 'dim' }, 'To scale, four million kilometres across. The Sun is to the left.'), s('svg', { viewBox: `0 0 ${W} ${H}`, width: '100%', role: 'group', 'aria-label': 'Craft within two million kilometres of Earth' },
      s('circle', { cx: W / 2, cy: H / 2, r: 384400 * u, class: 'orbit' }), L(-1, 'L1'), L(1, 'L2'), s('circle', { cx: W / 2, cy: H / 2, r: 5, fill: PLANETS.Earth }), s('text', { x: W / 2, y: H / 2 + 20, class: 'pl', 'font-size': 13, 'text-anchor': 'middle' }, 'Earth'), s('circle', { cx: moon[0], cy: moon[1], r: 2.5, fill: '#cfc8ba' }), mk));
  }

  function drawCard() {
    const m = pick, on = contact(m), live = !!m.r;
    fill(card, h('h2', null, m.name), h('p', { class: 'dim' }, [m.agency + (m.partners ? ` with ${m.partners}` : ''), `launched ${day(m.launch)}`, m.at].join(', ')), h('p', { class: 'body' }, m.about),
      live ? h('dl', { class: 'big' }, h('div', null, h('dt', null, 'From Earth'), h('dd', { id: 'km' })), h('div', null, h('dt', null, 'Signal takes'), h('dd', { id: 'lt' })), h('div', null, h('dt', null, 'From the Sun'), h('dd', { id: 'su' })), h('div', null, h('dt', null, 'Speed relative to the Sun'), h('dd', null, `${n((len(m.v) * AU) / 86400, 1)} km/s`)))
        : h('p', { class: 'note' }, m.ended ? `JPL publishes no position after ${m.ended}.` : `Position unavailable${m.failed ? `: ${m.failed}` : ''}.`),
      on.map((x) => h('p', { class: 'talk' }, h('i'), `In contact through ${x.dish} at ${x.station}`)),
      h('div', { class: 'row' }, m.opus && h('a', { class: 'btn', href: `#/frames?${new URLSearchParams({ mission: m.opus })}` }, 'Raw frames'), m.gallery && h('a', { class: 'btn', href: `#/gallery?source=isro&set=${m.gallery}` }, 'Pictures'), m.archive && h('a', { class: 'btn', href: `#/sky?by=${m.archive}` }, 'Recent observations'), ext(m.url, 'Mission page', 'btn')));
    tick();
  }
  function tick() {
    const km = document.getElementById('km');
    if (!km || !pick.r) return;
    const r = range(pick), k = r * AU;
    km.textContent = `${n(Math.round(k))} km`; document.getElementById('lt').textContent = dur(k / C); document.getElementById('su').textContent = `${n(len(pos(pick)), 2)} au`;
  }
  function drawRows() {
    const agencies = [...new Set(d.missions.map((m) => m.agency))], list = d.missions.filter((m) => !agency || m.agency === agency).sort((a, b) => (b.r ? range(b) : -1) - (a.r ? range(a) : -1));
    fill(rows, h('div', { class: 'tabs', role: 'group', 'aria-label': 'Agency' }, ['', ...agencies].map((a) => h('button', { 'aria-pressed': String(a === agency), onclick: () => { agency = a; drawRows(); } }, a || 'All', h('small', null, a ? d.missions.filter((m) => m.agency === a).length : d.missions.length)))),
      h('ul', null, list.map((m) => h('li', null, h('button', { class: m === pick ? 'on' : null, onclick: () => { choose(m); card.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); } },
        h('b', null, m.name), h('span', null, m.agency), h('span', null, m.at), h('span', { class: 'num' }, m.r ? (range(m) < 0.05 ? `${n(Math.round((range(m) * AU) / 1000) * 1000)} km` : `${n(range(m), 2)} au`) : '–'), h('span', { class: 'talk' }, contact(m).length ? [h('i'), 'In contact'] : ''))))));
  }
  async function listen() {
    try {
      link = await api('dsn');
      if (gone) return;
      const rate = (b) => (b >= 1e6 ? `${n(b / 1e6, 1)} Mb/s` : b >= 1e3 ? `${n(b / 1e3, 1)} kb/s` : b > 0 ? `${n(b)} b/s` : null);
      const busy = link.dishes.filter((x) => x.targets.length);
      fill(net, h('p', { class: 'dim' }, `NASA’s three antenna sites, as of ${new Date(link.time).toLocaleTimeString('en', { hour: '2-digit', minute: '2-digit', second: '2-digit' })} your time. Updates every 10 seconds.`),
        h('ul', { class: 'net' }, busy.map((x) => { const down = x.signals.filter((s) => s.dir === 'down'), up = x.signals.some((s) => s.dir === 'up'), best = Math.max(0, ...down.map((s) => s.rate));
          return h('li', null, h('b', null, x.targets.map((t) => t.name).join(', ')), h('span', null, `${x.dish}, ${x.station}`), h('span', null, [down.length && `receiving${rate(best) ? ` ${rate(best)}` : ''}`, up && 'sending'].filter(Boolean).join(' and ') || 'pointed, no signal'), h('span', { class: 'dim' }, x.activity)); })), !busy.length && h('p', { class: 'note' }, 'No antenna reports a target at this moment.'));
      drawCard(); if (!rows.contains(document.activeElement)) drawRows();
    } catch (e) { if (!gone && !link) fill(net, failure(`The network feed did not answer: ${e.message}.`, listen)); }
  }
  let width = 0;
  const ro = new ResizeObserver(() => { if (map.clientWidth !== width) { width = map.clientWidth; drawMap(); drawNear(); } });
  await start();
  return { leave() { gone = true; clearInterval(timer); clearInterval(poll); ro.disconnect(); } };
}
