import { h } from './dom.js';

export function show(root) {
  root.append(h('section', { class: 'page' }, h('h1', null, 'Offline'), h('p', { class: 'lede' }, 'Being built.')));
  return {};
}
