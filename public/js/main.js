import { h, fill, api, failure } from './dom.js';

const view = document.getElementById('view');
const load = {
  sky: () => import('./sky.js'), missions: () => import('./missions.js'), frames: () => import('./frames.js'),
  gallery: () => import('./gallery.js'), exoplanets: () => import('./exoplanets.js'), sources: () => import('./sources.js'), alerts: () => import('./alerts.js'), timeline: () => import('./timeline.js'), query: () => import('./query.js'), planner: () => import('./planner.js'),
  hunt: () => import('./hunt.js'), planets: () => import('./planets.js'), movers: () => import('./movers.js'), watch: () => import('./watch.js'), offline: () => import('./offline.js'),
};
const titles = { sky: 'Sky', missions: 'Missions', frames: 'Raw frames', gallery: 'Gallery', exoplanets: 'Exoplanets', sources: 'Sources', alerts: 'Alerts', timeline: 'Timeline', query: 'Query', planner: 'Planner', hunt: 'Hunt', planets: 'Planet hunt', movers: 'Moving objects', watch: 'Watch list', offline: 'Offline' };
// Pages that live under another page's entry in the navigation.
const UNDER = { planets: 'hunt', movers: 'hunt', watch: 'hunt' };
let leave = null, current = null, turn = 0;

export function parse() {
  const [path, query = ''] = location.hash.replace(/^#\/?/, '').split('?');
  return { name: load[path] ? path : 'sky', params: new URLSearchParams(query) };
}
async function route() {
  const { name, params } = parse(), mine = ++turn;
  if (current?.name === name && current.update) return current.update(params);
  leave?.(); leave = null; current = null;
  document.body.dataset.view = name;
  document.title = name === 'sky' ? 'Deepfield' : `${titles[name]} · Deepfield`;
  for (const a of document.querySelectorAll('nav a')) { const on = a.hash === `#/${UNDER[name] || name}`; a.toggleAttribute('aria-current', on); if (on) a.parentNode.scrollLeft = a.offsetLeft - a.parentNode.offsetLeft - 60; }
  fill(view);
  try {
    const mod = await load[name]();
    if (mine !== turn) return;
    const page = await mod.show(view, params);
    if (mine !== turn) return page?.leave?.();
    leave = page?.leave; current = { name, update: page?.update };
  } catch (e) {
    console.error(e);
    if (mine === turn) fill(view, failure(`This section could not be opened: ${e.message}`, route));
  }
}
addEventListener('hashchange', route);
route();
// Offline support starts itself; the app works without it.
import('./offline-boot.js').then((o) => o.boot?.()).catch(() => {});

const live = document.getElementById('live');
async function pulse() {
  try {
    const d = await api('dsn');
    const craft = new Set(d.dishes.flatMap((x) => x.signals.map((s) => s.craft)));
    if (craft.size) { fill(live, h('i'), `${craft.size} spacecraft in contact`); live.hidden = false; }
  } catch { live.hidden = true; }
}
pulse();
setInterval(() => { if (!document.hidden) pulse(); }, 60000);
