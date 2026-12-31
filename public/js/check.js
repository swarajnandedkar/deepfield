// "Check a spot": what is already known about one place on the sky, how bright it has been, and what to do about something new there.
import { h, fill, api, n, day, ext, failure, loading, tabs } from './dom.js';
import { subnav } from './hunt.js';
import { check, verdict, span, snWords, atSpot } from './known.js';
import { changes, tooBright, findPeriodAway, fold, quantile } from './variability.js';
import { plot, table, save, toCsv, INK } from './charts.js';
import { hms, dms, galactic } from './astro.js';
import { dateTicks } from './timeline.js';
import { pictures } from './stamps.js';
import { watchButton } from './watch.js';

const EXAMPLES = [['A supernova', 'SN 2023ixf', 210.9107, 54.3117, '2023-06-01T06:30', 'I41'], ['A star that pulses', 'CSS_J131648.1+391618', 199.20069, 39.2717], ['A star that moved away', 'Where Barnard’s Star was in 2000', 269.4521, 4.6934, '2024-06-01'], ['A dwarf planet passing by', 'Eris on 15 October 2019', 26.13701, -1.94912, '2019-10-15T05:00', 'W84'], ['The heart of a quasar', '3C 273', 187.2779, 2.0524], ['An empty spot', 'An empty spot', 200, 40]];
const EXACT = [[2, '2″, measured on a sharp image'], [5, '5″, a survey or a good telescope'], [10, '10″, a small telescope'], [20, '20″, read off a chart'], [42, '42″, two TESS pixels'], [90, '90″, a rough guess']];
const HISTORY = ['ztf', 'alerce', 'gaia', 'ps1', 'dasch'], FILTER = { g: 'green light (g)', r: 'red light (r)', i: 'near infrared (i)', z: 'near infrared (z)', y: 'near infrared (y)', G: 'Gaia’s wide filter (G)', blue: 'blue plates' };
const ORDER = 'blue G g r i z y'.split(' '), LIKED = { blue: INK.a, G: INK.a, g: INK.a, r: INK.b, i: INK.c, z: INK.c, y: INK.b };
/** One colour for each filter, the same in every chart of a survey: { g: ink, ... }. bands: the ones that are drawn first. A filter whose usual colour is taken gets a free one. */
export function tints(bands) { const out = {}, free = new Set([INK.a, INK.b, INK.c]); for (const b of [...new Set(bands)]) { const c = free.has(LIKED[b]) ? LIKED[b] : [...free][0] || LIKED[b] || INK.a; out[b] = c; free.delete(c); } return out; }
const cap = (t) => t[0].toUpperCase() + t.slice(1), mjdDay = (t) => t - 40587, iso = (t) => new Date((t - 40587) * 864e5).toISOString().slice(0, 16).replace('T', ' ');
const pos = (p) => `${hms(p.ra, 2)} ${dms(p.dec, 1)}`, deg = (p) => `${p.ra.toFixed(5)}, ${p.dec >= 0 ? '+' : ''}${p.dec.toFixed(5)}`;
/** A length of time in the unit an amateur would use beside the exact figure in days. */
export const lasts = (d) => { const m = d * 1440; return m < 90 ? `${m.toFixed(1)} minutes` : d < 2 ? `${Math.floor(m / 60)} h ${Math.round(m % 60)} min` : `${d.toFixed(1)} days`; };

/**
 * How a period found here sits with one from a catalogue: 'same', 'half' (the catalogue counts two dips to a turn), 'double', 'daily' (they differ by whole turns
 * a day, which measurements made once a night cannot tell apart), or 'other'.
 */
export function against(period, listed) {
  if (!(period > 0) || !(listed > 0)) return null; const near = (a) => Math.abs(a - 1) < 0.002, f = 1 / period, slips = [1 / listed, 2 / listed].some((g) => [1, 2, 3].some((k) => [Math.abs(f - g), f + g].some((d) => d > k - 0.003 && d < k * 1.0027379 + 0.003)));
  return near(period / listed) ? 'same' : near((2 * period) / listed) ? 'half' : near(period / (2 * listed)) ? 'double' : slips ? 'daily' : 'other';
}
/** The date in a link, or an empty string when there is no such day or the server would refuse it: "2023-06-01", or with a time, "2023-06-01T07:34". */
export function dateOf(v) {
  const m = String(v || '').trim().match(/^(\d{4})-(\d\d)-(\d\d)(?:[T ](\d\d:\d\d(?::\d\d)?)(?:\.\d+)?)?Z?$/), day0 = m && `${m[1]}-${m[2]}-${m[3]}`, t = m ? Date.parse(`${day0}T${m[4] || '12:00'}Z`) : NaN;
  // Browsers read 31 February as 3 March, so compare the day.
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === day0 && +m[1] >= 1850 && +m[1] <= 2100 ? `${day0}${m[4] ? `T${m[4]}` : ''}` : '';
}
/** A position from a link: { ra, dec }, or null. An empty value is missing, not zero. */
export function placeOf(p) { const [ra, dec] = ['ra', 'dec'].map((k) => (p.get(k)?.trim() ? Number(p.get(k)) : NaN)); return ra >= 0 && ra < 360 && Math.abs(dec) <= 90 ? { ra, dec } : null; }
const either = (l, word) => (l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} ${word} ${l.at(-1)}`);

/** A tidy text record of a check, for a person's own notes or report. Nothing is sent anywhere. */
export function summary({ place, at, observer, radius, result, judged, series = [], period, made = new Date() }) {
  const L = [], add = (k, v) => { if (v) L.push(`${k}: ${v}`); }, near = [...result.transients, ...result.movers, ...result.variables, ...result.objects, ...result.stars].sort((a, b) => a.sep - b.sep);
  L.push('Check of a spot on the sky, made with Deepfield', '');
  add('Name', place.name); add('Position (J2000)', `${pos(place)}  (${deg(place)} degrees)`); add('Time of the image (UTC)', at?.replace('T', ' ')); add('Telescope', at && observer); add('Search radius', span(radius)); add('Checked on', `${made.toISOString().slice(0, 16).replace('T', ' ')} UTC`);
  L.push('', `Result: ${judged.text}.`, ...judged.lines.map((x) => `- ${x}`), ...judged.cautions.map((x) => `- Note: ${x}`));
  L.push('', near.length ? `Catalogued within ${span(radius)}:` : result.checked.length ? `Nothing is catalogued within ${span(radius)} by the services that answered.` : 'No service answered, so what is catalogued here is not known.', ...near.slice(0, 15).map((x) => `- ${x.name}, ${x.type || x.kind}, ${span(x.sep)} away (${x.source})`)); if (near.length > 15) L.push(`- and ${near.length - 15} more`);
  L.push(''); add('Answered', result.checked.join(', ')); add('Did not answer', result.failed.join(', ')); add('Cannot see this part of the sky', result.blind.map((b) => b.name).join(', ')); add('Not checked', result.unchecked.map((u) => u.name).join('; '));
  if (series.length) { L.push('', 'Public brightness measurements:'); for (const s of series) { const m = s.points.map((p) => p[1]); L.push(`- ${s.source}, ${s.band}: ${m.length} from ${iso(s.points[0][0]).slice(0, 10)} to ${iso(s.points.at(-1)[0]).slice(0, 10)}, median magnitude ${quantile(m, 0.5).toFixed(2)}, brightest ${Math.min(...m).toFixed(2)}, faintest ${Math.max(...m).toFixed(2)}${s.hot?.all ? ' (too bright for this survey, so not reliable)' : ''}`); } }
  if (period) L.push('', period.convincing ? `Period: ${period.period.toFixed(period.digits)} days, from ${period.n} measurements (${period.source}), explaining ${Math.round(period.r2 * 100)}% of the changes.${period.rivals?.length ? ` ${either(period.rivals.map((q) => q.period.toFixed(period.digits)), 'and')} days fit nearly as well, and measurements made once a night cannot tell them apart.` : ''}` : `Period: none that is convincing (${period.source}).`);
  L.push('', 'This is a check of public lists, not a confirmation. Look at a second image before reporting anything.');
  return L.join('\n');
}

// ---------- What to do with it ----------

const RULE_OUT = [
  ['An asteroid or comet', 'Asteroids move by about half an arcminute an hour, so a second image an hour later, or on the next night, will show nothing at the same spot. Deepfield checks the known ones when you give the time of the image. A faint one can still be missing from the lists.'],
  ['A satellite or aircraft', 'These leave a streak in a long exposure, or a single flash. They are in one image and never at the same spot in the next one.'],
  ['A cosmic ray', 'A particle hitting the camera lights up one or a few pixels with hard edges. Compare its shape with the stars around it: real light is blurred by the air into the same soft disc as every star.'],
  ['A flaw in the image', 'Look for a bright star nearby. Its light can bounce inside the telescope and leave rings, spikes and ghosts. Check whether the mark sits at the same place on the camera, not the same place on the sky, in other images.'],
  ['A star that was always there', 'Compare with a deep image of the same spot, in the same colour of light. A star near the limit of one image can be missing from another one that is not as deep.'],
];
/** Where each kind of find goes. from: the page a quote stands on, when it is not the one linked first. */
export const REPORTS = {
  tns: { name: 'A new star-like light on or beside a galaxy', who: 'Transient Name Server', url: 'https://www.wis-tns.org/content/tns-getting-started', nights: 'At least two detections. Two nights are much more convincing than one.',
    text: 'The official place for supernova candidates since 2016. You need a free account, which is open to amateurs. Give the position, the brightness and time of every detection, and the last date on which it was not there.', quote: 'only secure extragalactic transient candidates, based on at least two detections', also: 'It does not want variable stars, or novae in our own galaxy.' },
  cbat: { name: 'A new star in the Milky Way (a possible nova)', who: 'Central Bureau for Astronomical Telegrams', url: 'https://www.cbat.eps.harvard.edu/HowToReportDiscovery.html', nights: 'At least two images, better on two nights. Report soon after that, because novae fade.',
    text: 'Send the position, brightness with the filter used, the time to a hundredth of a day, how you checked that it is new, and the dates of older images that do not show it.', quote: 'It is imperative to have more than one CCD or photographic image of a suspect, as it may be a defect or flaw of some sort.', from: 'https://www.cbat.eps.harvard.edu/DiscoveryInfo.html' },
  aavso: { name: 'A star that changes and is not in the index', who: 'AAVSO, the Variable Star Index', url: 'https://vsx.aavso.org/index.php?view=about.notice', nights: 'Enough nights to show the change repeating: usually weeks, or the public measurements above.',
    text: 'You need a free account. For a star that repeats, include its period and a plot folded on it. For one that does not, include its brightness over time. Public survey measurements may be used if you name the survey and check that no neighbour is mixed in. Five submissions a week are reviewed for each person.', quote: 'Variability must be determined beyond a shadow of a doubt.' },
  mpc: { name: 'Something that moves', who: 'Minor Planet Center', url: 'https://docs.minorplanetcenter.net/mpc-ops-docs/astrometry/reporting-observations/', nights: 'At least three positions on each of two or more nights.',
    text: 'Measure its position against Gaia stars in each image, with the time of the middle of the exposure. If you found it in a public archive, the Center has asked since 11 December 2026 that it verifies you first.', more: ['How to send in positions from an archive', 'https://docs.minorplanetcenter.net/mpc-ops-docs/archival-submissions/how-to-submit-archival-observations/'],
    quote: 'New designations are not assigned to objects observed on only one night, although you may receive designations if such objects can be identified with already-known objects.', from: 'https://docs.minorplanetcenter.net/mpc-ops-docs/astrometry/mpc-processing/' },
};
/** Which report fits best: the first in the list is what this spot suggests. */
export function reportOrder({ level, inGalaxy, latitude }) { const first = level === 'mover' ? 'mpc' : ['variable', 'suspected', 'star'].includes(level) ? 'aavso' : inGalaxy || Math.abs(latitude) > 15 ? 'tns' : 'cbat'; return [first, ...['tns', 'cbat', 'aavso', 'mpc'].filter((k) => k !== first)]; }

export async function show(root, params) {
  const s = { place: null, at: '', bad: '', r: 5, o: '500' }; let ctl = null, gone = false, run = 0, result = null, judged = null, hist = {}, tab = '', chosen = false, period = null, all = false, observers = [], asked = false;
  const q = h('input', { type: 'search', id: 'cq', placeholder: 'Object name or coordinates', autocomplete: 'off' }), msg = h('p', { class: 'err', role: 'alert' }), dateIn = h('input', { type: 'date', id: 'cd', min: '1850-01-01', max: '2099-12-31' }), timeIn = h('input', { type: 'time', id: 'ct' });
  const exact = h('select', { id: 'cr' }, EXACT.map(([v, t]) => h('option', { value: String(v), selected: v === 5 }, t))), scope = h('select', { id: 'co' }, h('option', { value: '500' }, 'Not sure')), out = h('div', { class: 'checkout' });
  const form = h('form', { class: 'find checkform', onsubmit: async (e) => {
    e.preventDefault(); const v = q.value.trim(); if (!v && !s.place) return q.focus(); msg.textContent = '';
    try { const t = v ? await api('resolve', { q: v }) : s.place; go({ name: v && t.type !== 'Position' ? v : v ? '' : s.place.name, ra: t.ra, dec: t.dec, at: dateIn.value ? `${dateIn.value}${timeIn.value ? `T${timeIn.value.slice(0, 5)}` : ''}` : '', r: +exact.value, o: scope.value }); } catch (x) { msg.textContent = `${x.message}.`.replace(/\.\.$/, '.'); }
  } }, h('label', { class: 'wide1' }, 'Place', q), h('label', null, 'Date of the image', dateIn), h('label', null, 'Time (UTC), if you know it', timeIn), h('label', null, 'Taken by', scope), h('label', null, 'How exact is the position', exact), h('button', { class: 'btn main' }, 'Check'));
  root.append(h('section', { class: 'page' }, h('h1', null, 'Check a spot'), subnav('check'), h('p', { class: 'lede' }, 'Seen something in an image? Find out what is already catalogued there, how bright the spot has been over the years, and what to do if nobody has it on a list.'), form, msg,
    h('div', { class: 'ideas tall' }, EXAMPLES.map(([t, name, ra, dec, at, o]) => h('button', { title: name, onclick: () => go({ name, ra, dec, at: at || '', r: 5, o: o || '500' }) }, t))), out));
  const nav = root.querySelector('.huntnav'), on = nav?.querySelector('[aria-current]'); if (on) nav.scrollLeft = on.offsetLeft - nav.offsetLeft - 60;   // on a phone the row is wider than the screen
  const go = (x) => { const next = `#/check?${new URLSearchParams(Object.entries({ ra: +(+x.ra).toFixed(6), dec: +(+x.dec).toFixed(6), name: x.name, at: x.at, r: x.r === 5 ? '' : x.r, o: x.o === '500' ? '' : x.o }).filter(([, v]) => v !== '' && v !== null && v !== undefined))}`; if (location.hash === next) begin(); else location.hash = next; };
  api('observers').then((d) => { observers = d; if (gone) return; fill(scope, d.map((x) => h('option', { value: x.code, selected: x.code === s.o }, x.code === '500' ? 'Not sure' : x.name))); }, () => {});

  // ---------- Page parts ----------
  const box = { head: h('div'), say: h('section', { class: 'verdict sayit', 'aria-live': 'polite' }), pics: h('div', { class: 'two spotpics' }), what: h('section', { class: 'part' }), who: h('section', { class: 'part' }), bright: h('section', { class: 'part' }), next: h('section', { class: 'part' }), note: h('section', { class: 'part' }) };
  function drawHead() {
    const p = s.place, sky = new URLSearchParams({ t: p.name || deg(p), ra: p.ra, dec: p.dec, fov: 0.05 }), tl = new URLSearchParams({ t: p.name || deg(p), ra: p.ra, dec: p.dec, w: 10 });
    fill(box.head, h('div', { class: 'where' }, h('h2', null, p.name || 'This spot'), h('p', { class: 'num dim' }, `${pos(p)}  (${deg(p)})`)), s.at && h('p', { class: 'dim' }, `Image from ${day(s.at)}${s.at.length > 10 ? `, ${s.at.slice(11, 16)} UTC` : ''}${s.o !== '500' ? `, ${observers.find((x) => x.code === s.o)?.name || ''}` : ''}`),
      s.bad && h('p', { class: 'warn', role: 'alert' }, `The date in this link, “${s.bad}”, is not one that Deepfield can use, so this check goes without a date. Set the date of your image above to include asteroids and comets.`),
      h('div', { class: 'row' }, h('a', { class: 'btn', href: `#/sky?${sky}` }, 'See it in the sky'), h('a', { class: 'btn', href: `#/timeline?${tl}` }, 'Open in the Timeline'), watchButton({ name: p.name || `Spot at ${deg(p)}`, ra: p.ra, dec: p.dec, width: 6, star: ['variable', 'star', 'suspected', 'active', 'neighbour', 'seen'].includes(judged?.level) })));
  }
  function drawVerdict() {
    const v = judged, wait = result.waiting; if (!v) return;
    const early = !result.done && !result.checked.length, none = result.done && !result.checked.length;
    fill(box.say, h('h2', null, early ? 'Asking the catalogues…' : `${v.text}.`), !early && v.lines.length > 0 && h('ul', { class: 'says' }, v.lines.map((t) => h('li', null, t))), !early && v.cautions.length > 0 && h('ul', { class: 'says careful' }, v.cautions.map((t) => h('li', null, t))),
      none && h('button', { class: 'btn', onclick: begin }, 'Ask again'), wait.length > 0 && h('p', { class: 'dim busy' }, `Still waiting for ${wait.join(', ')}`));
  }
  const link = (x) => (x.url ? ext(x.url, x.name) : x.name);
  function drawWhat() {
    const on = atSpot(s.r), rows = [...result.transients, ...result.movers.map((x) => ({ ...x, kind: 'mover' })), ...result.variables, ...result.objects, ...result.stars, ...result.alerts].sort((a, b) => a.sep - b.sep), max = all ? 400 : 10, far = (result.nearby || []).filter((x) => x.sep > s.r);
    const say = (x) => [/super/.test(x.kind) || x.kind === 'transient' ? (x.kind === 'transient' && !x.type ? 'unclassified candidate' : snWords(x.type, x.kind)) : x.type || x.kind, x.gmag ? `magnitude ${x.gmag}` : x.mag ? `magnitude ${x.mag}` : x.vmag ? `magnitude ${x.vmag}` : null].filter(Boolean).join(', ');
    fill(box.what, h('h2', null, `What is within ${span(s.r)}`), rows.length ? h('div', { class: 'scroll' }, h('table', { class: 'res near1' }, h('thead', null, h('tr', null, ['Name', 'What it is', 'Distance', 'Listed by'].map((t) => h('th', null, t)))), h('tbody', null, rows.slice(0, max).map((x) => h('tr', { class: x.sep <= on ? null : 'away' }, h('td', null, link(x)), h('td', null, say(x)), h('td', { class: 'num' }, span(x.sep), x.sep > on && h('small', null, ' neighbour')), h('td', null, x.source)))))) : h('p', { class: 'dim' }, !result.done ? 'Nothing yet.' : result.checked.length ? 'No catalogue that answered lists anything here.' : 'No catalogue answered.'),
      rows.length > max && h('button', { class: 'btn', onclick: () => { all = true; drawWhat(); } }, `Show all ${n(rows.length)}`), rows.length > 0 && h('p', { class: 'dim' }, `The same object often appears once for each catalogue. Only entries within ${span(on)} count as being at the spot. The rest are neighbours.`),
      far.length > 0 && h('details', { class: 'data' }, h('summary', null, `${n(far.length)} known ${far.length === 1 ? 'asteroid or comet' : 'asteroids and comets'} within ${span(result.within)}${s.at.length > 10 ? ' at that time' : ' that day'}`), h('div', { class: 'scroll' }, h('table', null, h('thead', null, h('tr', null, ['Name', 'Kind', 'Distance', 'Magnitude', 'Motion an hour', 'Orbit'].map((t) => h('th', null, t)))), h('tbody', null, far.map((x) => h('tr', null, [link(x), x.type, span(x.sep), x.mag ?? '–', x.motion === null ? '–' : span(x.motion), x.loose ? 'Poorly known' : 'Well known'].map((c) => h('td', null, c)))))))));
  }
  function drawWho() {
    const by = (st) => result.services.filter((x) => x.state === st), row = (x, t) => h('li', null, h('b', null, x.name), h('span', null, t));
    fill(box.who, h('h2', null, 'Who was asked'), h('div', { class: 'asked' },
      h('div', null, h('h3', null, 'Answered'), by('ok').length ? h('ul', null, by('ok').map((x) => row(x, `${cap(x.covers)}. ${x.found ? `${n(x.found)} found` : 'Nothing found'}${x.note ? `. ${x.note}` : ''}`))) : h('p', { class: 'dim' }, result.done ? 'Nobody.' : 'Nobody yet.')),
      by('failed').length > 0 && h('div', { class: 'bad' }, h('h3', null, 'Did not answer'), h('ul', null, by('failed').map((x) => row(x, `${x.covers ? `${cap(x.covers)}. ` : ''}Not checked: ${x.why}`))), h('button', { class: 'btn', onclick: begin }, 'Ask again')),
      by('blind').length > 0 && h('div', null, h('h3', null, 'Cannot see this part of the sky'), h('ul', null, by('blind').map((x) => row(x, `${x.why}.`)))),
      h('div', null, h('h3', null, 'Not checked automatically'), h('ul', null, result.unchecked.map((x) => h('li', null, h('b', null, x.name), h('span', null, x.why), x.url && ext(x.url, x.link)))))));
  }

  // ---------- Brightness history ----------
  const usable = () => Object.values(hist).flatMap((d) => (d.series || []).map((x) => ({ ...x, id: d.id, name: d.name, hot: tooBright(x, d.star?.gmag ?? result?.gmag) })));
  const files = (x) => `${(s.place.name || deg(s.place)).replace(/[^\w.+-]+/g, '-').slice(0, 40)}-${x}`;
  function drawBright() {
    const waiting = HISTORY.filter((id) => !hist[id]), series = usable(), ids = HISTORY.filter((id) => series.some((x) => x.id === id)); if (!chosen || !ids.includes(tab)) tab = ids.toSorted((a, b) => { const k = (id) => { const l = series.filter((x) => x.id === id); return (l.every((x) => x.hot.all) ? 0 : 1e6) + (id === 'dasch' ? 0 : 1e5) + l.reduce((t, x) => t + x.points.length, 0); }; return k(b) - k(a); })[0] || '';
    const states = Object.values(hist), failed = states.filter((d) => d.state === 'failed'), blind = states.filter((d) => d.state === 'blind'), none = states.filter((d) => d.state === 'ok' && !d.series.length), notes = [waiting.length > 0 && h('p', { class: 'dim busy', role: 'status' }, 'Asking the surveys for their measurements'), failed.length > 0 && h('p', { class: 'warn' }, `${failed.map((d) => d.name).join(' and ')} did not answer, so ${failed.length === 1 ? 'its' : 'their'} measurements are missing. `, h('button', { class: 'link', onclick: () => { for (const d of failed) delete hist[d.id]; brightness(failed.map((d) => d.id)); } }, 'Ask again')), !waiting.length && none.length + blind.length > 0 && h('p', { class: 'dim' }, ids.length > 0 && none.length > 0 && `No measurements of this spot from ${none.map((d) => d.name).join(', ')}. `, blind.map((d) => `${d.name}: ${d.why}. `))];
    if (!ids.length) return fill(box.bright, h('h2', null, 'How bright it has been'), notes, !waiting.length && !failed.length && h('p', { class: 'dim' }, `None of the surveys that answered (${none.map((d) => d.name).join(', ')}) has measured anything at this spot. For something new, that is what to expect.`));
    const mine = series.filter((x) => x.id === tab).sort((a, b) => b.points.length - a.points.length), shown = mine.slice(0, 3).sort((a, b) => ORDER.indexOf(a.band) - ORDER.indexOf(b.band)), ink = tints([...shown, ...mine].map((x) => x.band)), about = hist[tab], t = shown.flatMap((x) => x.points.map((p) => mjdDay(p[0]))), lo = Math.min(...t), hi = Math.max(...t), pad = Math.max(2, (hi - lo) * 0.03);
    fill(box.bright, h('h2', null, 'How bright it has been'), notes, tabs(ids.map((id) => [id, hist[id].name, n(series.filter((x) => x.id === id).reduce((k, x) => k + x.points.length, 0))]), tab, (id) => { tab = id; chosen = true; period = null; drawBright(); seek(); }, 'Survey'),
      h('p', { class: 'dim' }, `${about.name}: ${about.by}. Up is brighter, and a smaller magnitude is brighter.`), mine.some((x) => x.hot.all) ? h('p', { class: 'warn' }, `This star is too bright for this survey, whose camera burns out at about magnitude ${mine.find((x) => x.hot.all).hot.limit}. The numbers below are not to be trusted.`) : mine.some((x) => x.hot.points) && h('p', { class: 'warn' }, `${n(mine.reduce((k, x) => k + x.hot.points, 0))} measurements are brighter than magnitude ${mine.find((x) => x.hot.points).hot.limit}, where the camera starts to burn out. The true brightness was probably higher.`),
      about.series[0]?.added && h('p', { class: 'dim' }, 'These are alerts: how much light was added since the survey’s older reference image, on nights when something had changed.', about.series[0].unseen && ` It was last looked for and not seen on ${day(iso(about.series[0].unseen.mjd))}, when anything brighter than magnitude ${about.series[0].unseen.mag} would have shown.`),
      h('div', { class: 'panels' }, shown.map((x) => { const m = x.points.map((p) => p[1]), c = changes(x.points); return plot({ title: `Brightness of this spot in ${FILTER[x.band] || x.band}, ${about.name}`, height: 190, left: 54, caption: `${cap(FILTER[x.band] || x.band)}: ${n(m.length)} measurements, middle magnitude ${quantile(m, 0.5).toFixed(2)}, ${c.varies ? `moving over ${c.spread.toFixed(2)} magnitudes` : 'steady within the measuring errors'}`, series: [{ name: FILTER[x.band], color: ink[x.band], kind: 'dot', pts: x.points.map((p) => [mjdDay(p[0]), p[1], x.points.length < 400 ? p[2] : null, p[2]]), tip: (p) => [`${p[1].toFixed(3)}${p[3] ? ` ± ${p[3].toFixed(3)}` : ''}`, iso(p[0] + 40587)] }], x: { label: 'Date', domain: [lo - pad, hi + pad], ticks: dateTicks(lo - pad, hi + pad, innerWidth < 600 ? 4 : 7) }, y: { label: 'Magnitude', invert: true, format: (v) => v.toFixed(quantile(m, 1) - quantile(m, 0) < 1.5 ? 2 : 1) } }); })),
      mine.length > 3 && h('p', { class: 'dim' }, `Drawn: the three filters with the most measurements. ${mine.slice(3).map((x) => cap(FILTER[x.band] || x.band)).join(' and ')} ${mine.length === 4 ? 'is' : 'are'} in the table and the file.`),
      h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => save(files('brightness.csv'), 'text/csv', toCsv(['time_utc', 'mjd', 'survey', 'filter', 'magnitude', 'error', 'note'], usable().flatMap((x) => x.points.map((p) => [iso(p[0]), p[0], x.name, x.band, p[1], p[2], x.hot.all || (x.hot.limit && p[1] < x.hot.limit) ? 'too bright for this camera' : ''])))) }, 'Download all as CSV')),
      (() => { const rows = mine.flatMap((x) => x.points.map((p) => [p[0], x.band, p[1], p[2]])).sort((a, b) => b[0] - a[0]); return table(['Time (UTC)', 'Filter', 'Magnitude', 'Error'], rows.slice(0, 300).map((r) => [iso(r[0]), r[1], r[2].toFixed(3), r[3] ? `± ${r[3].toFixed(3)}` : null]), rows.length > 300 ? `Show as a table (the newest 300 of ${n(rows.length)}; the CSV has all)` : 'Show as a table'); })(),
      periodBox); drawPeriod();
  }
  const periodBox = h('div', { class: 'part inner' }); let hunt = null, looking = false;
  async function seek(force = false) {
    hunt?.abort(); hunt = new AbortController(); const mine = hunt, list = usable().filter((x) => x.id === tab && !x.hot.all && !x.added), name = hist[tab]?.name; period = null; looking = false;
    if (!list.length || list.reduce((k, x) => k + x.points.length, 0) < 20 || (!force && !list.some((x) => changes(x.points).varies))) return drawPeriod();
    looking = true; drawPeriod();
    try { const r = await findPeriodAway(list.map(({ source, band, points }) => ({ source, band, points })), {}, mine.signal); if (mine !== hunt || gone) return; period = r ? { ...r, source: name } : null; } catch (e) { if (e.name === 'AbortError') return; period = { failed: e.message }; }
    looking = false; drawPeriod(); drawNote();
  }
  function drawPeriod() {
    const list = usable().filter((x) => x.id === tab), good = list.filter((x) => !x.hot.all && !x.added), total = good.reduce((k, x) => k + x.points.length, 0), title = h('h3', null, 'Does it repeat?');
    if (looking) return fill(periodBox, title, loading('Trying a few hundred thousand periods…'));
    if (period?.failed) return fill(periodBox, title, failure(`The search stopped: ${period.failed}.`, () => seek(true)));
    if (!good.length) return fill(periodBox, title, h('p', { class: 'dim' }, list.some((x) => x.added) ? 'Alerts show only the nights on which something changed, so they are not searched for a period.' : 'These measurements are not reliable enough to search.'));
    if (!period) return fill(periodBox, title, h('p', { class: 'dim' }, total < 20 ? `There are only ${total} measurements here, too few to look for a period.` : 'The brightness here stays within what measuring errors explain, so there is nothing to look for. '), total >= 20 && h('button', { class: 'btn', onclick: () => seek(true) }, 'Search anyway'));
    if (!period.convincing) return fill(periodBox, title, h('p', null, `No convincing period was found in ${n(period.n)} measurements. The best attempt, ${period.period.toFixed(period.digits)} days, was set aside because ${period.why}.`), h('p', { class: 'dim' }, 'Many stars change without repeating, and quasars never repeat. More measurements, or another survey above, may show more.'));
    const v = result?.variables.find((x) => x.period && x.sep <= Math.max(2, atSpot(s.r))), wide = good.toSorted((a, b) => b.points.length - a.points.length).slice(0, 2), days = (p) => p.toFixed(period.digits), P = days(period.period), rivals = period.rivals || [], every = [period, ...rivals], fits = (q) => /same|half|double/.test(v && against(q.period, v.period)), hit = every.find(fits), same = v && against((hit || period).period, v.period), H = hit && days(hit.period);
    const bySize = [...list].sort((a, b) => b.points.length - a.points.length), ink = tints([...bySize.slice(0, 3).sort((a, b) => ORDER.indexOf(a.band) - ORDER.indexOf(b.band)), ...bySize].map((x) => x.band));
    fill(periodBox, title, h('p', { class: 'big1' }, h('b', null, rivals.length ? `${either(every.map((q) => days(q.period)), 'or')} days` : `Every ${P} days`), !rivals.length && h('span', null, `, or ${lasts(period.period)}`)),
      rivals.length > 0 && h('p', { class: 'warn' }, `These ${every.length} periods differ by whole turns a day. A survey that looks once a night, at nearly the same hour, cannot tell them apart. Measurements spread over several hours of one night would settle it.`),
      h('p', null, `${rivals.length ? `The one that fits best, ${P} days,` : 'This period'} explains ${Math.round(period.r2 * 100)}% of the changes in ${n(period.n)} measurements, and predicts ${Math.round(period.held * 100)}% of the changes in measurements that were kept aside to test it.${rivals.length ? ` The ${rivals.length > 1 ? 'others explain' : 'other explains'} ${either(rivals.map((q) => `${Math.round(q.r2 * 100)}%`), 'and')}.` : ''} The brightness swings by about ${period.amplitude.toFixed(2)} magnitudes.`),
      same === 'same' ? h('p', null, `AAVSO’s index gives ${v.period} days for ${v.name}: ${rivals.length ? `that agrees with ${H} days` : 'the same'}.`) : same === 'half' ? h('p', null, `AAVSO’s index gives ${v.period} days for ${v.name}, exactly twice ${rivals.length ? `${H} days` : 'this'}. ${/^E/.test(v.code || '') ? 'It is a pair of stars passing in front of each other, and each turn shows two dips.' : 'That is usual for two stars passing in front of each other, where each turn shows two dips.'}`) : same === 'double' ? h('p', null, `AAVSO’s index gives ${v.period} days for ${v.name}, half of ${rivals.length ? `${H} days` : 'this'}.`)
        : same === 'daily' ? h('p', { class: 'warn' }, `AAVSO’s index gives ${v.period} days for ${v.name}. The two differ by whole turns a day, which measurements made once a night cannot tell apart, so the listed one may well be right.`) : same === 'other' ? h('p', { class: 'warn' }, `AAVSO’s index gives ${v.period} days for ${v.name}, which does not match. One of the two may be wrong.`) : h('p', { class: 'dim' }, `If this is a pair of stars passing in front of each other, each turn shows two dips and the true period is ${rivals.length ? 'twice one of these' : `${days(period.period * 2)} days`}.`),
      h('div', { class: 'panels two1' }, wide.map((x) => { const pts = fold(x.points, period.period, period.epoch); return plot({ title: `Brightness folded on ${P} days, ${FILTER[x.band]}`, height: 220, left: 54, caption: `${cap(FILTER[x.band] || x.band)}, folded: every measurement placed by where it falls in the cycle, drawn twice over`, series: [{ name: FILTER[x.band], color: ink[x.band], kind: 'dot', pts: pts.map((p) => [p[0], p[1], null, p[3]]), tip: (p) => [p[1].toFixed(3), `${iso(p[3])}, ${Math.round((p[0] % 1) * 100)}% through`] }], x: { label: 'Turns since brightest', domain: [0, 2] }, y: { label: 'Magnitude', invert: true, format: (y) => y.toFixed(2) } }); })),
      h('p', { class: 'dim' }, 'A smooth, narrow curve is what a real period looks like. If the points fill the panel evenly, the period is wrong.'));
  }
  async function brightness(ids = HISTORY) {
    const mine = run, { signal } = ctl, star = result.stars.concat(result.variables).filter((x) => x.source === 'Gaia DR3' && x.sep <= atSpot(s.r)).sort((a, b) => a.sep - b.sep)[0]; result.gmag = star?.gmag ?? null;
    // A star that moves has to be looked for where each survey saw it. Its Gaia position is for the year the match was made.
    const where = star && star.pmra !== null ? { ra: star.ra, dec: star.dec, pmra: star.pmra, pmdec: star.pmdec, epoch: star.year } : { ra: s.place.ra, dec: s.place.dec }; drawBright();
    await Promise.all(ids.map((id) => api('history', { ...where, source: id }, signal).then((d) => { hist[id] = d; }, (e) => { if (e.name === 'AbortError') throw e; hist[id] = { id, name: { ztf: 'ZTF data releases', alerce: 'ZTF alerts', gaia: 'Gaia DR3', ps1: 'Pan-STARRS DR2', dasch: 'Harvard plates' }[id], state: 'failed', why: e.message, series: [] }; }).then(() => { if (mine === run && !gone) drawBright(); }))).catch(() => {});
    if (mine !== run || gone || signal.aborted) return; drawBright(); drawNote(); seek();
  }

  // ---------- What to do, and the note to keep ----------
  function drawNext() {
    const inGalaxy = result.galaxies.some((g) => g.depth <= 1), order = reportOrder({ level: judged.level === 'neighbour' && /variable/.test(judged.item.kind) ? 'variable' : judged.level, inGalaxy, latitude: galactic(s.place.ra, s.place.dec)[1] }), known = ['transient', 'mover', 'variable', 'active', 'gone'].includes(judged.level);
    fill(box.next, h('h2', null, 'What to do with it'), known && h('p', null, judged.level === 'mover' ? 'This one is on the lists already, so there is nothing to report. Your measurement of its position can still be useful to the Minor Planet Center.' : judged.level === 'variable' ? 'This star is on the lists already. A change far outside its usual range is still worth reporting to the AAVSO.' : 'This is on the lists already, so there is nothing new to report. The steps below are for the next one.'),
      h('h3', null, 'First, rule out the ordinary'), h('dl', { class: 'ruleout' }, RULE_OUT.map(([t, d]) => h('div', null, h('dt', null, t), h('dd', null, d)))),
      h('h3', null, 'Then see it again, and report it to the right place'), h('div', { class: 'reports' }, order.map((k, i) => { const x = REPORTS[k]; return h('article', { class: !i && !known ? 'likely' : null }, !i && !known && h('small', { class: 'chip' }, 'Fits this spot best'), h('h4', null, x.name), h('p', null, ext(x.url, x.who)), h('p', null, h('b', null, 'How many nights: '), x.nights), h('p', null, x.text), x.more && h('p', null, ext(x.more[1], x.more[0])), h('blockquote', null, `“${x.quote}”`, h('small', null, x.from ? ext(x.from, `${x.who}, on this page`) : `${x.who}, on the page linked above`)), x.also && h('p', null, x.also)); })),
      h('p', { class: 'dim' }, 'Deepfield never sends a report for you. Every report goes out under your own name, from your own account, after you have checked it.'));
  }
  let noteText = '';
  function drawNote() {
    if (!result?.done || !judged) return; noteText = summary({ place: s.place, at: s.at, observer: s.o === '500' ? null : observers.find((x) => x.code === s.o)?.name, radius: s.r, result, judged, series: usable(), period: period?.failed ? null : period });
    const area = h('textarea', { id: 'cn', rows: '12', readonly: true, 'aria-label': 'Summary of this check' }), done = h('span', { class: 'dim', role: 'status' }); area.value = noteText;
    fill(box.note, h('h2', null, 'Summary for your notes'), h('p', { class: 'dim' }, 'Plain text, for your own log or report. It stays on this device.'), area, h('div', { class: 'row' }, h('button', { class: 'btn', onclick: async () => { try { await navigator.clipboard.writeText(noteText); } catch { area.select(); document.execCommand('copy'); } done.textContent = 'Copied.'; } }, 'Copy'), h('button', { class: 'btn', onclick: () => save(files('check.txt'), 'text/plain', noteText) }, 'Save as a file'), done));
  }

  // ---------- Start ----------
  async function begin() {
    ctl?.abort(); hunt?.abort(); ctl = new AbortController(); const mine = ++run, { signal } = ctl; result = judged = period = null; hist = {}; tab = ''; chosen = false; all = false; looking = false; msg.textContent = '';
    if (!s.place) return fill(out, h('p', { class: 'note' }, asked ? 'This link has no usable position. Type a name or a position above, or start with one of the examples.' : 'Type a name or a position above, or start with one of the examples.'));
    q.value = ''; q.placeholder = s.place.name || deg(s.place); dateIn.value = s.at.slice(0, 10); timeIn.value = s.at.slice(11, 16); exact.value = String(EXACT.reduce((a, b) => (Math.abs(b[0] - s.r) < Math.abs(a[0] - s.r) ? b : a))[0]); scope.value = s.o;
    for (const el of Object.values(box)) fill(el);
    fill(out, box.head, h('div', { class: 'checktop' }, box.say, box.pics), box.what, box.bright, box.next, box.who, box.note); drawHead(); fill(box.say, loading('Asking the catalogues…'));
    pictures(box.pics, s.place, { at: s.at, ring: s.r, signal }).catch(() => {});
    let started = false; const draw = (r) => { if (mine !== run || gone) return; result = r; judged = verdict(r); drawVerdict(); drawWhat(); drawWho(); drawHead(); if (!started && r.services.some((x) => x.name === 'Gaia DR3')) { started = true; brightness(); } };
    try { const r = await check(s.place, { radius: s.r, at: s.at || undefined, observer: s.o, near: 600, signal, onPart: draw }); draw(r); if (mine === run && !gone) { drawNext(); drawNote(); } } catch (e) { if (e.name !== 'AbortError' && mine === run) fill(box.say, failure(`The check did not finish: ${e.message}.`, begin)); }
  }
  function read(p) {
    asked = p.has('ra') || p.has('dec'); const where = placeOf(p), at = p.get('at') || ''; s.place = where && { name: (p.get('name') || '').slice(0, 80), ...where }; s.at = dateOf(at); s.bad = at && !s.at ? at.slice(0, 30) : ''; s.r = Math.max(0.5, Math.min(120, Number(p.get('r')) || 5)); s.o = /^\w{3}$/.test(p.get('o') || '') ? p.get('o') : '500';
  }
  read(params); begin();
  return { update(p) { read(p); begin(); }, leave() { gone = true; run++; ctl?.abort(); hunt?.abort(); } };
}
