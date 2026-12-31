// The Hunt hub: where the discovery tools start, and the row of links their pages share.
import { h, n, ext, store } from './dom.js';

export const HUNTS = [
  ['hunt', 'Start here'], ['movers', 'Moving objects'], ['planets', 'Planets'], ['watch', 'Watch list'], ['check', 'Check a spot'],
];
/** The row of links at the top of every Hunt page. current: 'hunt', 'movers', 'planets' or 'watch'. */
export const subnav = (current) => h('div', { class: 'tabs huntnav', role: 'navigation', 'aria-label': 'Hunt tools' }, HUNTS.map(([id, t]) => h('a', { href: `#/${id}`, 'aria-current': id === current ? 'page' : null }, t)));

// What each tool can turn up, what it asks of you, and one case with a known answer to learn on.
const WAYS = [
  ['movers', 'Worlds beyond Neptune', 'Add hundreds of TESS images together along every likely path, until something too faint for any one of them shows up.', '1 to 5 minutes a patch, and a download of 100 to 250 MB', ['Find Sedna yourself', '#/movers?ra=56.9959&dec=7.6249&sector=5&size=99&name=Sedna%2C+November+2018&go=1']],
  ['planets', 'Planets of other stars', 'Search a star’s brightness for a small dip that repeats. Work through a patch of ordinary stars, or test one of 5,000 candidates that nobody has settled.', '5 to 20 seconds a star', ['Find the planet of Pi Mensae', '#/planets?q=Pi+Mensae&go=1']],
  ['timeline', 'Something that changed', 'Lay images of the same place from 1950 to last week on top of each other. New stars, vanished ones, movers and flares are marked.', 'About a minute a place', ['See a supernova appear', '#/timeline']],
  ['watch', 'Something new tonight', 'Keep a list of places. Each time you open the app it looks for new alerts and images there, and compares the newest image with an older one.', 'Runs by itself while the app is open', null],
];
const STEPS = [
  ['Notice', 'A tool marks something. At this point it is most likely noise, a flaw in the image, or a star behaving normally.'],
  ['Check', 'See whether it is already known. The page for one spot asks a dozen catalogues, and says which did not answer.'],
  ['See it again', 'Find it in other images, from another night or another telescope. One sighting is never enough.'],
  ['Report', 'Supernovae, variable stars, planets and asteroids each go to a different office, with its own rules. Deepfield tells you which, and writes a summary to send. It never sends anything itself.'],
];

export function show(root) {
  const list = (v) => (v && typeof v === 'object' ? Object.values(v).filter((x) => x && typeof x === 'object') : []), stars = list(store.get('planethunt', {})), patches = list(store.get('patches', [])), hits = stars.filter((x) => x.grade === 'signal').length + patches.filter((x) => x.best).length;
  root.append(h('section', { class: 'page hunt' }, h('h1', null, 'Hunt'), subnav('hunt'),
    h('p', { class: 'lede' }, 'Space telescopes publish far more than astronomers have time to look at. In 2026 a new dwarf planet candidate turned up in images that had been public for years. These tools let you look through the same data yourself.'),
    h('ul', { class: 'ways' }, WAYS.map(([id, t, what, time, first]) => h('li', null, h('h2', null, h('a', { href: `#/${id}` }, t)), h('p', null, what), h('p', { class: 'dim' }, time), first && h('p', null, h('a', { href: first[1] }, first[0]))))),
    (stars.length > 0 || patches.length > 0) && h('p', { class: 'tally' }, `So far you have searched ${n(stars.length)} ${stars.length === 1 ? 'star' : 'stars'} and ${n(patches.length)} ${patches.length === 1 ? 'patch' : 'patches'} of sky. ${hits ? `${n(hits)} gave something worth a second look.` : 'Nothing stood out yet, which is normal.'}`),
    h('h2', null, 'From a mark on the screen to a discovery'), h('ol', { class: 'steps' }, STEPS.map(([t, x]) => h('li', null, h('b', null, t), h('span', null, x)))),
    h('p', { class: 'dim' }, 'Everything here is arithmetic you can check: no AI decides what is interesting. ', ext('https://www.anthropic.com/research/new-dwarf-planet-hidden-in-public-data', 'How the 2026 dwarf planet candidate was found'), '.')));
  return {};
}
