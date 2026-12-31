// The Hunt hub: where the discovery tools start, and the row of links their pages share.
import { h } from './dom.js';

export const HUNTS = [
  ['hunt', 'Start here'], ['movers', 'Moving objects'], ['planets', 'Planets'], ['watch', 'Watch list'], ['check', 'Check a spot'],
];
/** The row of links at the top of every Hunt page. current: 'hunt', 'movers', 'planets' or 'watch'. */
export const subnav = (current) => h('div', { class: 'tabs huntnav', role: 'navigation', 'aria-label': 'Hunt tools' }, HUNTS.map(([id, t]) => h('a', { href: `#/${id}`, 'aria-current': id === current ? 'page' : null }, t)));

export function show(root) {
  root.append(h('section', { class: 'page' }, h('h1', null, 'Hunt'), subnav('hunt'), h('p', { class: 'lede' }, 'Being built.')));
  return {};
}
