// One small SVG plotter for spectra, light curves, altitude curves and query results.
import { h, fill } from './dom.js';

export const INK = { a: '#338ced', b: '#e76624', c: '#00a888' };   // validated for colour-blind readers on this surface
const SUP = { '-': '⁻', 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹' };
export const power = (e) => (e === 0 ? '1' : `10${String(e).replace(/./g, (c) => SUP[c])}`);
const short = (v) => (v === 0 ? '0' : Math.abs(v) >= 1e6 || Math.abs(v) < 1e-3 ? v.toExponential(1) : Math.abs(v) >= 1e4 ? `${+(v / 1e3).toPrecision(3)}K` : String(+v.toPrecision(4)));

const logText = (v, span) => (span < 2.2 ? short(+(10 ** v).toPrecision(2)) : power(Math.round(v)));

function ticks(lo, hi, log, count) {
  if (log && hi - lo < 2.2) return Array.from({ length: Math.ceil(hi) - Math.floor(lo) + 1 }, (_, i) => Math.floor(lo) + i).flatMap((e) => (hi - lo < 1.3 ? [1, 2, 5] : [1, 3]).map((m) => e + Math.log10(m))).filter((v) => v >= lo && v <= hi);
  if (log) { const a = Math.ceil(lo - 1e-9), b = Math.floor(hi + 1e-9), s = Math.max(1, Math.ceil((b - a + 1) / count)); return Array.from({ length: Math.max(0, Math.floor((b - a) / s) + 1) }, (_, i) => a + i * s); }
  const raw = (hi - lo) / count, m = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 5, 10].find((k) => k * m >= raw) * m;
  const out = []; for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-6; v += step) out.push(Math.abs(v) < step * 1e-6 ? 0 : v); return out;
}
/**
 * series: [{ name, color, kind: 'dot' | 'line', pts: [[x, y, err?]], tip(point) -> [value, label] }]
 * x, y: { label, log, invert, domain: [lo, hi], ticks: [[value, text]], format }
 * shade: [{ from, to, opacity }] along x; bands: [{ from, to, label }] named x ranges; refs: [{ y, label }]
 */
export function plot(o) {
  const tip = h('div', { class: 'tip', role: 'status', hidden: true }), svgBox = h('div', { class: 'plotbox', tabindex: '0', role: 'img', 'aria-label': o.title }), many = o.series.filter((s) => s.name && !s.quiet).length > 1;
  const el = h('figure', { class: 'plot' }, o.caption && h('figcaption', null, o.caption), many && h('div', { class: 'key' }, o.series.filter((s) => s.name && !s.quiet).map((s) => h('span', null, h('i', { class: s.kind, style: { '--c': s.color, ...(s.dash ? { 'border-top-style': 'dashed' } : {}) } }), s.name))), svgBox, tip);
  const X = o.x, Y = o.y, tx = (v) => (X.log ? Math.log10(v) : v), ty = (v) => (Y.log ? Math.log10(v) : v), H = o.height || 230;
  const all = o.series.flatMap((s) => s.pts), xs = all.map((p) => tx(p[0])), ys = all.map((p) => ty(p[1]));
  const span = (d, v, t) => { if (d) return d.map(t); let a = Infinity, b = -Infinity; for (const x of v) { if (x < a) a = x; if (x > b) b = x; } const m = (b - a) * 0.06 || 0.5; return [a - m, b + m]; };
  const [x0, x1] = span(X.domain, xs, tx), [y0, y1] = span(Y.domain, ys, ty);
  let spots = [], at = -1, W = 0;
  function draw() {
    W = svgBox.clientWidth; if (!W) return;
    const L = o.left || 46, R = 10, T = o.bands ? 22 : 10, B = 38, s = (t, p, ...c) => h(`svg:${t}`, p, ...c);
    const px = (v) => L + ((v - x0) / (x1 - x0)) * (W - L - R), py = (v) => { const q = (v - y0) / (y1 - y0); return T + (Y.invert ? q : 1 - q) * (H - T - B); };
    const xt = X.ticks ? X.ticks.map(([v, t]) => [tx(v), t]) : ticks(x0, x1, X.log, Math.max(3, Math.floor(W / 85))).map((v) => [v, X.log ? logText(v, x1 - x0) : (X.format || short)(v)]);
    const yt = Y.ticks ? Y.ticks.map(([v, t]) => [ty(v), t]) : ticks(y0, y1, Y.log, 5).map((v) => [v, Y.log ? logText(v, y1 - y0) : (Y.format || short)(v)]);
    spots = [];
    const id = `c${Math.random().toString(36).slice(2, 8)}`;
    const marks = o.series.map((q) => {
      const P = q.pts.map((p) => [px(tx(p[0])), py(ty(p[1])), p]);
      if (!q.quiet) for (const p of P) if (p[0] >= L - 1 && p[0] <= W - R + 1) spots.push([...p, q]);
      if (q.kind === 'line') return s('polyline', { points: P.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' '), fill: 'none', stroke: q.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round', ...(q.dash ? { 'stroke-dasharray': '6 4' } : {}) });
      const r = P.length > 150 ? 2.5 : 4;
      return s('g', null, P.map((p) => [p[2][2] && s('line', { x1: p[0], x2: p[0], y1: py(ty(p[2][1] - p[2][2])), y2: py(ty(p[2][1] + p[2][2])), stroke: q.color, 'stroke-width': 1 }), s('circle', { cx: p[0].toFixed(1), cy: p[1].toFixed(1), r, fill: q.color, stroke: '#0f0d0b', 'stroke-width': P.length > 150 ? 0.5 : 2, 'paint-order': 'stroke' })]));
    });
    fill(svgBox, s('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, 'aria-hidden': 'true' },
      s('clipPath', { id }, s('rect', { x: L, y: T, width: W - L - R, height: H - T - B })),
      (o.shade || []).map((q) => s('rect', { x: px(q.from), y: T, width: Math.max(0, px(q.to) - px(q.from)), height: H - T - B, fill: '#fff', opacity: q.opacity })),
      yt.map(([v, t]) => [s('line', { x1: L, x2: W - R, y1: py(v), y2: py(v), class: 'gl' }), s('text', { x: L - 7, y: py(v) + 4, class: 'ax', 'text-anchor': 'end' }, t)]),
      xt.map(([v, t]) => s('text', { x: px(v), y: H - B + 17, class: 'ax', 'text-anchor': 'middle' }, t)),
      (o.bands || []).map((b) => { const a = Math.max(L, px(tx(b.from))), z = Math.min(W - R, px(tx(b.to))); return z - a > 4 && [s('line', { x1: a, x2: a, y1: 6, y2: H - B, class: 'gl' }), z - a > b.label.length * 6.4 + 6 && s('text', { x: (a + z) / 2, y: 14, class: 'ax', 'text-anchor': 'middle' }, b.label)]; }),
      s('g', { 'clip-path': `url(#${id})` }, marks),
      (o.refs || []).map((q) => [s('line', { x1: L, x2: W - R, y1: py(ty(q.y)), y2: py(ty(q.y)), class: 'ref' }), s('text', { x: W - R - 2, y: py(ty(q.y)) - 5, class: 'ax', 'text-anchor': 'end' }, q.label)]),
      s('g', { class: 'cur' }),
      s('text', { x: L + (W - L - R) / 2, y: H - 4, class: 'ax', 'text-anchor': 'middle' }, X.label), s('text', { x: 11, y: T + (H - T - B) / 2, class: 'ax', 'text-anchor': 'middle', transform: `rotate(-90 11 ${T + (H - T - B) / 2})` }, Y.label)));
    if (!o.cross) spots.sort((a, b) => a[0] - b[0]);
  }
  function show(i) {
    at = i; const p = spots[i], cur = svgBox.querySelector('.cur'); if (!p || !cur) return;
    const rows = o.cross ? o.series.filter((q) => !q.quiet).map((q) => { const m = q.pts.reduce((a, b) => (Math.abs(b[0] - p[2][0]) < Math.abs(a[0] - p[2][0]) ? b : a)); return [q, ...q.tip(m)]; }) : [[p[3], ...p[3].tip(p[2])]];
    const s = (t, a) => h(`svg:${t}`, a); fill(cur, o.cross && s('line', { x1: p[0], x2: p[0], y1: 10, y2: H - 38, class: 'hair' }), s('circle', { cx: p[0], cy: p[1], r: 6, fill: 'none', stroke: '#f3eee3', 'stroke-width': 2 }));
    fill(tip, o.cross && h('small', null, o.x.tip ? o.x.tip(p[2][0]) : ''), rows.map(([q, v, l]) => h('div', null, h('i', { style: { '--c': q.color } }), h('b', null, v), h('span', null, l)))); tip.hidden = false;
    const w = tip.offsetWidth; tip.style.left = `${Math.max(0, Math.min(W - w, p[0] > W / 2 ? p[0] - w - 14 : p[0] + 14))}px`; tip.style.top = `${svgBox.offsetTop + Math.max(0, Math.min(H - tip.offsetHeight - 6, p[1] - 20))}px`;
  }
  const hide = () => { tip.hidden = true; at = -1; const c = svgBox.querySelector('.cur'); if (c) fill(c); };
  const nearest = (e) => { const b = svgBox.getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top; let k = -1, d = o.cross ? 1e9 : 1600; spots.forEach((p, i) => { const q = o.cross ? Math.abs(p[0] - x) : (p[0] - x) ** 2 + (p[1] - y) ** 2; if (q < d) { d = q; k = i; } }); return k; };
  svgBox.addEventListener('pointermove', (e) => { const k = nearest(e); if (k < 0) hide(); else show(k); });
  svgBox.addEventListener('pointerleave', hide); svgBox.addEventListener('blur', hide);
  svgBox.addEventListener('click', (e) => { const k = nearest(e); if (k >= 0 && o.pick) o.pick(spots[k][2]); });
  svgBox.addEventListener('keydown', (e) => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (d && spots.length) { e.preventDefault(); e.stopPropagation(); show(Math.max(0, Math.min(spots.length - 1, at + d))); } });
  const watch = new ResizeObserver(() => { if (svgBox.clientWidth !== W) draw(); }); watch.observe(svgBox);
  return el;
}
export const table = (heads, rows, label) => h('details', { class: 'data' }, h('summary', null, label || 'Show as a table'), h('div', { class: 'scroll' }, h('table', null, h('thead', null, h('tr', null, heads.map((t) => h('th', null, t)))), h('tbody', null, rows.map((r) => h('tr', null, r.map((c) => h('td', null, c ?? '–'))))))));
export function save(name, type, text) { const url = URL.createObjectURL(new Blob([text], { type })), a = h('a', { href: url, download: name }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000); }
export const toCsv = (cols, rows) => [cols, ...rows].map((r) => r.map((c) => (c === null || c === undefined ? '' : /[",\n]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : c)).join(',')).join('\n');
