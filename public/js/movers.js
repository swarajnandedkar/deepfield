import { h } from './dom.js';
import { subnav } from './hunt.js';

export function show(root) {
  root.append(h('section', { class: 'page' }, h('h1', null, 'Moving objects'), subnav('movers'), h('p', { class: 'lede' }, 'Being built.')));
  return {};
}
