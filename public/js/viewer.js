// Full-screen image viewer shared by the gallery and raw frames.
import { h, fill, img, ext, api, day, expo } from './dom.js';

const box = document.getElementById('box');
let list = [], at = 0, source = null;

export function open(items, index, src = null) { list = items; at = index; source = src; draw(); if (!box.open) box.showModal(); }

function draw() {
  const x = list[at];
  const text = h('p', { class: 'cap' }, x.text || '');
  const credit = h('p', { class: 'dim' }, x.credit ? `Credit: ${x.credit}` : '');
  const pic = img(x.large || x.thumb, x.title);
  if (pic && x.thumb && x.large !== x.thumb) pic.addEventListener('error', () => { if (pic.src !== x.thumb) { pic.classList.remove('gone'); pic.src = x.thumb; } }, { once: true });
  pic?.removeAttribute('loading');
  fill(box, h('div', { class: 'viewer' },
    h('div', { class: 'stage pic' }, pic, h('span', { class: 'fallback' }, 'This picture could not be loaded from the archive.')),
    h('div', { class: 'side' },
      h('div', { class: 'row' },
        h('button', { class: 'btn', disabled: at === 0, onclick: () => go(-1) }, 'Previous'),
        h('button', { class: 'btn', disabled: at === list.length - 1, onclick: () => go(1) }, 'Next'),
        h('button', { class: 'btn', onclick: () => box.close() }, 'Close')),
      h('h2', null, x.title),
      h('dl', { class: 'facts' }, [['Set', x.set], ['Instrument', x.instrument], ['Date', x.date && (/^\d{4}-/.test(x.date) ? day(x.date) : x.date)], ['Exposure', expo(x.exposure)], ['Size', x.width && `${x.width} × ${x.height} px`]]
        .filter(([, v]) => v).map(([k, v]) => [h('dt', null, k), h('dd', null, v)])),
      text, credit,
      h('div', { class: 'row' }, ext(x.full, 'Full size', 'btn'), ext(x.page, 'Agency page', 'btn'), ext(x.download, 'Download data', 'btn')))));
  if (source && !x.text && !x.asked) {
    x.asked = true;
    api('caption', { source, id: x.id }).then((c) => { x.text = c.text; if (c.credit) x.credit = c.credit; if (list[at] === x && box.open) { text.textContent = x.text || ''; credit.textContent = x.credit ? `Credit: ${x.credit}` : ''; } }).catch(() => { x.asked = false; });
  }
}
const go = (d) => { const k = at + d; if (k >= 0 && k < list.length) { at = k; draw(); } };
box.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft') go(-1); if (e.key === 'ArrowRight') go(1); });
box.addEventListener('click', (e) => { if (e.target === box) box.close(); });

export const grid = (items, src) => h('div', { class: 'grid' }, items.map((x, i) => h('button', { class: 'tile pic', onclick: () => open(items, i, src), 'aria-label': `Open ${x.title}` },
  img(x.thumb, ''), h('span', null, h('b', null, x.title), x.date && h('small', null, /^\d{4}-/.test(x.date) ? day(x.date) : x.date)))));
