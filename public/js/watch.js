import { h } from './dom.js';
import { subnav } from './hunt.js';

export function show(root) {
  root.append(h('section', { class: 'page' }, h('h1', null, 'Watch list'), subnav('watch'), h('p', { class: 'lede' }, 'Being built.')));
  return {};
}
