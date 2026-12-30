// Small helpers: build DOM without innerHTML, call the API, format numbers.
export function h(tag, props, ...kids) {
  const svg = tag.startsWith('svg:');
  const el = svg ? document.createElementNS('http://www.w3.org/2000/svg', tag.slice(4)) : document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') for (const [p, x] of Object.entries(v)) el.style.setProperty(p, x);
    else if (!svg && k in el && k !== 'list' && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  add(el, kids);
  return el;
}
export function add(el, kids) {
  for (const k of [].concat(kids).flat(Infinity)) if (k !== null && k !== undefined && k !== false) el.append(k.nodeType ? k : String(k));
  return el;
}
export const fill = (el, ...kids) => { el.replaceChildren(); return add(el, kids); };

export async function api(name, params = {}, signal) {
  const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== null && v !== undefined && v !== ''));
  let r;
  try { r = await fetch(`/api/${name}?${q}`, { signal }); } catch (e) { if (e.name === 'AbortError') throw e; throw new Error('Could not reach the server'); }
  const d = await r.json().catch(() => null);
  if (!r.ok || !d) throw Object.assign(new Error(d?.error || `The server answered with ${r.status}`), { status: r.status });
  return d;
}

export const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(`deepfield:${k}`)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(`deepfield:${k}`, JSON.stringify(v)); } catch { /* private mode */ } },
};

export const BANDS = {
  gamma: ['Gamma ray', '#c792ff'], xray: ['X-ray', '#86a8ff'], uv: ['Ultraviolet', '#5fcdf5'], optical: ['Visible', '#f0df9b'],
  infrared: ['Infrared', '#ff9c6b'], submm: ['Microwave', '#ee7f9b'], radio: ['Radio', '#c99a6c'],
};
export const swatch = (b) => h('i', { class: 'sw', style: { '--c': BANDS[b]?.[1] || '#777' }, title: BANDS[b]?.[0] || 'Unknown wavelength' });

export const n = (v, d = 0) => (v === null || v === undefined ? '–' : Number(v).toLocaleString('en', { maximumFractionDigits: d }));
export const day = (s) => { if (!s) return null; const d = new Date(`${s.slice(0, 10)}T00:00:00`); return Number.isNaN(+d) ? s : d.toLocaleDateString('en', { day: 'numeric', month: 'short', year: 'numeric' }); };
export const expo = (s) => (s === null || s === undefined || s <= 0 ? null : s < 1 ? `${(s * 1000).toPrecision(3)} ms` : s < 100 ? `${+s.toPrecision(3)} s` : s < 7200 ? `${n(s / 60)} min` : `${n(s / 3600, 1)} h`);
export const dur = (s) => (s < 60 ? `${s.toFixed(1)} s` : s < 3600 ? `${Math.floor(s / 60)} min ${Math.round(s % 60)} s` : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`);
export const safeUrl = (u) => (typeof u === 'string' && /^https:\/\//.test(u) ? u : null);
export const ext = (href, text, cls) => (safeUrl(href) ? h('a', { href, target: '_blank', rel: 'noopener', class: cls }, text) : null);

export function img(src, alt, cls) {
  if (!safeUrl(src)) return null;
  const el = h('img', { alt: alt || '', class: cls, loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer' });
  el.addEventListener('error', () => { el.classList.add('gone'); el.closest('.pic')?.classList.add('nopic'); });
  el.src = src;
  return el;
}
export const failure = (msg, retry) => h('div', { class: 'note', role: 'alert' }, h('p', null, msg), retry && h('button', { class: 'btn', onclick: retry }, 'Try again'));
export const loading = (t) => h('p', { class: 'note busy', role: 'status' }, t);

export function tabs(items, current, pick, label) {
  return h('div', { class: 'tabs', role: 'group', 'aria-label': label }, items.map(([id, name, extra]) =>
    h('button', { 'aria-pressed': String(id === current), onclick: () => pick(id) }, name, extra !== undefined && extra !== null && h('small', null, extra))));
}
