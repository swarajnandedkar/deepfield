// The watch list: places the person keeps an eye on, and the checks that run on them while the app is open.
// The top half is the engine, which main.js starts once and which works on whatever page is showing; the bottom half is the page.
import { h, fill, api, store, n, day, ext } from './dom.js';
import { subnav } from './hunt.js';
import { listEpochs, listYear, SOURCE_NAMES } from './epochs.js';
import { check, verdict, timeOf } from './known.js';
import { newestAgainstUsual } from './variability.js';
import { comparePlaceAway, apart, WIDEST } from './watch-worker.js';
import { hms, dms } from './astro.js';
import { save } from './charts.js';

export const WIDTHS = [[3, '3′, one object'], [6, '6′'], [12, '12′, a galaxy'], [20, '20′'], [40, '40′'], [60, '1°']];
const EVERY = [[6, 'Every 6 hours'], [24, 'Every day'], [72, 'Every 3 days'], [168, 'Every week'], [0, 'Only when I press the button']];
/** Good places to begin. Supernova counts were checked against SIMBAD in December 2026. */
export const STARTERS = [
  { name: 'NGC 6946', ra: 308.718, dec: 60.1539, width: 12, why: 'The Fireworks Galaxy: at least nine supernovae since 1917' }, { name: 'M 61', ra: 185.4789, dec: 4.4736, width: 12, why: 'At least eight supernovae since 1926' }, { name: 'M 101', ra: 210.8023, dec: 54.349, width: 20, why: 'SN 2011fe and SN 2023ixf were both here' },
  { name: 'M 100', ra: 185.7288, dec: 15.8223, width: 12, why: 'At least seven supernovae since 1901' }, { name: 'M 51', ra: 202.4696, dec: 47.1952, width: 12, why: 'Three supernovae between 1994 and 2011' }, { name: 'M 74', ra: 24.174, dec: 15.7836, width: 12, why: 'Three supernovae between 2002 and 2013' }, { name: 'Arp 299', ra: 172.134, dec: 58.562, width: 6, why: 'Two galaxies colliding, with frequent supernovae' },
  { name: 'BL Lacertae', ra: 330.6804, dec: 42.2778, width: 3, star: true, why: 'A black hole that flares without warning, bright enough to follow' },
];
const MOST = 60, KEEP = 200, DAY = 864e5;
const LISTED = 8, HELD = 60;   // new alerts told in one check, and how many more are remembered for the next ones

// ---------- Small pure helpers (tested in test/watch.test.mjs) ----------

const id = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
/** Places from storage or a file, with anything unusable dropped and every value brought into range. */
export function tidyPlaces(list) {
  const out = [], said = (r) => (r && Array.isArray(r.lines) && Number.isFinite(Date.parse(r.at)) ? { at: r.at, seconds: Number(r.seconds) || 0, lines: r.lines.filter((x) => x && typeof x.text === 'string').map(({ k, bad, text }) => ({ k: String(k || ''), text, ...(bad ? { bad: true } : {}) })) } : null);
  for (const p of Array.isArray(list) ? list : []) {
    const ra = Number(p?.ra), dec = Number(p?.dec), last = (v) => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : null); if (p?.ra === null || p?.ra === '' || !Number.isFinite(ra) || !Number.isFinite(dec) || ra < 0 || ra > 360 || Math.abs(dec) > 90) continue;
    const q = { id: typeof p.id === 'string' && /^\w{4,20}$/.test(p.id) ? p.id : id(), name: String(p.name || `${ra.toFixed(4)}, ${dec.toFixed(4)}`).slice(0, 80), ra: ra % 360, dec, width: Math.max(1, Math.min(60, Number(p.width) || 12)), star: Boolean(p.star), added: last(p.added) || new Date().toISOString(), last: last(p.last), marks: p.marks && typeof p.marks === 'object' && !Array.isArray(p.marks) ? p.marks : {}, report: said(p.report) };
    if (!out.some((x) => x.id === q.id || same(x, q))) out.push(q);
  }
  return out.slice(0, MOST);
}
/** Two entries for one place: centres within a tenth of the width of each other, and widths alike. */
export const same = (a, b) => apart(a, b) < Math.max(5, Math.min(a.width, b.width) * 6) && Math.max(a.width, b.width) / Math.min(a.width, b.width) < 1.3;
/** Read an exported file. When a place was last checked is the business of the browser that checked it, so that is not taken over. */
export function parseImport(text) { let d; try { d = JSON.parse(text); } catch { throw new Error('This is not a watch list file'); } const list = tidyPlaces(d?.places || d); if (!list.length) throw new Error('No places were found in this file'); return list.map((p) => ({ ...p, last: null, marks: {}, report: null })); }
/** Put imported places after the person's own, up to the limit. Returns { list, added, had, left }: left counts those that did not fit. */
export function mergePlaces(own, got) { const list = [...own]; let added = 0, had = 0, left = 0; for (const p of got) { if (list.some((x) => same(x, p))) had++; else if (list.length >= MOST) left++; else { list.push(list.some((x) => x.id === p.id) ? { ...p, id: id() } : p); added++; } } return { list, added, had, left }; }
/** A stored time, unless it lies in the future because a clock was wrong when it was written. */
const past = (t, now) => { const v = typeof t === 'string' ? Date.parse(t) : NaN; return Number.isFinite(v) && v <= now + 6e4 ? v : null; };
/** Which places are due: never checked, or last checked longer ago than the chosen number of hours. Oldest first. */
export const due = (places, hours, now = Date.now()) => (hours > 0 ? places.map((p) => [p, past(p.last, now)]).filter(([, t]) => t === null || now - t > hours * 3600e3).sort((a, b) => (a[1] || 0) - (b[1] || 0)).map(([p]) => p) : []);
/** Dated images taken after `since` and up to `until` (days as YYYY-MM-DD). */
export const inWindow = (list, since, until) => list.filter((e) => e.date && (!since || e.date > since) && (!until || e.date <= until));
/**
 * Which images to compare. fresh: the new images; yearly: the sharpest image of each year; since: the day of the last check, or null the first time.
 * Takes the colour with the newest night (red when two are equal), and older images from before the last check and at least three weeks before the newest one.
 * Returns { family, fresh, older } or null when there is no pair to compare.
 */
export function choosePair(fresh, yearly, since = null) {
  const by = {}; for (const e of fresh) if (['red', 'blue', 'nir'].includes(e.family) && !(e.res > 5)) (by[e.family] ||= []).push(e);
  const order = Object.entries(by).map(([family, l]) => ({ family, l: l.sort((a, b) => b.date.localeCompare(a.date) || a.res - b.res) })).sort((a, b) => b.l[0].date.localeCompare(a.l[0].date) || ['red', 'blue', 'nir'].indexOf(a.family) - ['red', 'blue', 'nir'].indexOf(b.family));
  for (const { family, l } of order) {
    const cut = new Date(Date.parse(l[0].date) - 21 * DAY).toISOString().slice(0, 10), before = since && since < cut ? since : cut, older = yearly.filter((e) => e.family === family && e.date && e.date <= before).sort((a, b) => b.date.localeCompare(a.date));
    // A blurred newest night hides faint things. Put a sharper one from the week before it first, if there is one.
    const sharp = l[0].res > 3 && l.find((e) => e.res < 2.6 && Date.parse(l[0].date) - Date.parse(e.date) < 8 * DAY); if (older.length) return { family, fresh: sharp ? [sharp, ...l.filter((e) => e !== sharp)] : l, older };
  }
  return null;
}
/**
 * What to make of the comparison's candidates: { keep, aside }. aside counts what was dropped and why: `sharp`, camera hits narrower than any star, and
 * `once`, changes that a second night does not show. A new light seen on one night only is kept, marked by nights: 1, because the newest night is where a real one starts.
 */
export function sift(items) {
  const keep = [], aside = { sharp: 0, once: 0 }; for (const i of items) { if (i.kind === 'new' && i.sharp && i.nights !== 2) aside.sharp++; else if (i.kind !== 'new' && i.nights !== 2) aside.once++; else keep.push(i); }
  return { keep: keep.sort((a, b) => (b.nights || 0) - (a.nights || 0) || b.snr - a.snr), aside };
}
const JUNK = /^(bogus|asteroid|satellite)$/i;
const utc = (t) => Date.parse(/Z$/.test(t || '') ? t : `${t}Z`);
/**
 * From when an object counts as new, by its distance from the centre. rings: [[radius in arcseconds, ISO time], ...] from the inside out. A place that was made
 * wider has been watched for less long in its outer part. Returns { bounds, grown }: the rings for a radius of r, with one that starts
 * at `start` added when the place has grown.
 */
export function rings(old, r, start, now = Date.now()) {
  const list = (Array.isArray(old) ? old : []).filter((x) => Array.isArray(x) && x[0] > 0 && past(x[1], now) !== null), reach = list.find(([x]) => x >= r);
  return { bounds: [...list.filter(([x]) => x < r), [r, reach ? reach[1] : start]], grown: list.length > 0 && !reach };
}
/**
 * Sort survey alerts. An object is new when it was first seen after the watch on that part of the sky began and has not been told yet, however old it is by now: the
 * classifier often takes the first alerts of a real supernova for an asteroid or a flaw, so what was set aside is judged again each time it is seen.
 * bounds: from rings(); told: identifiers told before. Returns { tell, junk, unsure, active, again }: junk was seen only once or twice and looks like an asteroid, a
 * satellite or a flaw; unsure was seen only once or twice and could not be judged; active was there before the watch began; again was told before.
 */
export function siftAlerts(items, { bounds = [], told = new Set() } = {}) {
  const born = (x) => Date.parse((bounds.find(([r]) => !(x.sep > r)) || bounds.at(-1) || [0, 0])[1]) || 0, out = { tell: [], junk: [], unsure: [], active: [], again: [] };
  for (const x of items) (told.has(x.id) ? out.again : !(utc(x.first) >= born(x)) ? out.active : x.detections < 3 && JUNK.test(x.class || '') ? out.junk : x.detections < 3 && x.unjudged ? out.unsure : out.tell).push(x);
  return out;
}
/**
 * Add new findings to the list. A finding with the same id, or a change at the same spot, replaces the old one but keeps its first date;
 * one that was dismissed stays away. dismissed: [{ id, place, kind, ra, dec }]. Returns { list, added }.
 */
export function mergeFinds(list, fresh, dismissed = []) {
  const match = (a, b) => a.id === b.id || (a.place === b.place && a.kind === b.kind && a.kind === 'change' && apart(a, b) < 4), out = [...list], added = [];
  for (const f of fresh) { const k = out.findIndex((x) => match(x, f)); if (k >= 0) {
      // News adds up from check to check, but a check that is repeated from the same starting point counts the same things again.
      const old = out[k], before = f.news ? (old.from && old.from === f.since ? old.before || 0 : old.count || 0) : 0; out[k] = { ...f, found: old.found, since: old.since || f.since, ...(f.news ? { count: before + (f.count || 0), before, from: f.since } : {}) }; if (f.news) out[k].text = newsText(out[k]);
    } else if (f.news || !dismissed.some((d) => match(d, f))) { out.push(f.news ? { ...f, before: 0, from: f.since } : f); added.push(f); } }
  return { list: out.sort((a, b) => b.found.localeCompare(a.found)).slice(0, KEEP), added };
}
/** News items (new images, new observations) are counts that grow until dismissed. */
export const newsText = (f) => `${n(f.count)} ${f.kind === 'images' ? (f.count === 1 ? 'new image' : 'new images') : f.count === 1 ? 'new observation' : 'new observations'}${f.by ? ` from ${f.by}` : ''}${f.newest ? `, the newest from ${day(f.newest)}` : ''}`;
/** Findings at one spot belong together: an alert and a change in the images are two signs of one thing. Returns lists, newest first. */
export function groupFinds(list) { const out = []; for (const f of list) { const g = !f.news && f.kind !== 'star' && out.find((q) => q[0].place === f.place && !q[0].news && q[0].kind !== 'star' && apart(q[0], f) < 5); if (g) g.push(f); else out.push([f]); } return out; }
/** What the nav shows: findings worth a look, counted once for each spot. New data is news, not a finding. */
export const counted = (list) => groupFinds(list.filter((f) => !f.news)).length;
/** A short stamp of an identifier, so that a place can remember thousands of them. */
export const mark = (s) => { let x = 2166136261; for (let i = 0; i < s.length; i++) { x ^= s.charCodeAt(i); x = Math.imul(x, 16777619); } return (x >>> 0).toString(36); };

// ALeRCE's class codes in words.
const CLASS = { SN: 'a supernova', SNIa: 'a Type Ia supernova', SNIbc: 'a Type Ib or Ic supernova', SNII: 'a Type II supernova', SNIIn: 'a Type IIn supernova', SNIIb: 'a Type IIb supernova', SLSN: 'a superluminous supernova', TDE: 'a star torn apart by a black hole', AGN: 'an active galaxy', QSO: 'a quasar', Blazar: 'a blazar', VS: 'a variable star', 'CV/Nova': 'a nova or a similar outburst', YSO: 'a young star', LPV: 'a slowly changing giant star', EA: 'an eclipsing pair of stars', 'EB/EW': 'an eclipsing pair of stars', RRLab: 'an RR Lyrae star', RRLc: 'an RR Lyrae star', CEP: 'a Cepheid star', DSCT: 'a delta Scuti star', RSCVn: 'a spotted star', 'Periodic-Other': 'a star that repeats', Microlensing: 'a microlensing event', bogus: 'a camera flaw', asteroid: 'an asteroid', satellite: 'a satellite' };
export const classWords = (x) => (x.class ? `ALeRCE’s classifier, a computer program, thinks it is most like ${CLASS[x.class] || x.class}, ${x.probability < 0.5 ? 'though it is only' : 'and is'} ${Math.round(x.probability * 100)}% sure` : x.unjudged ? 'ALeRCE’s classifier did not answer' : 'ALeRCE’s classifier has not settled on a class');
const plural = (k, one, many = `${one}s`) => `${n(k)} ${k === 1 ? one : many}`;
const VERB = { new: 'A new light', gone: 'Something vanished', moved: 'Something moved', brighter: 'Something brightened', fainter: 'Something faded' };

// ---------- One check of one place ----------

const rest = (ms) => new Promise((ok) => { setTimeout(ok, ms); });
const attempt = async (lines, k, fn) => { try { return await fn(); } catch (e) { if (e.name === 'AbortError') throw e; lines.push({ k, bad: true, text: e.message }); return null; } };
/**
 * Look for what is new at a place. since, until: ISO times, to rehearse an old date; without them, since is what the place remembers from its last check and until is
 * now (clock, in milliseconds).
 * compare: the image comparison (a worker in the browser). parts: which of alerts, images, star and observations to do.
 * Returns { finds, lines, marks, until }: lines are one-sentence reports, those with bad: true for what could not be checked; marks is what to remember for next time.
 */
// The Timeline's sources that still take pictures. The others are closed collections, so asking them for news is only waiting.
const STILL = ['ztf', 'hubble', 'vlass', 'skymapper'];
export async function checkPlace(place, { since, until, clock: at0 = Date.now(), signal, step = () => {}, compare = comparePlaceAway, parts = ['alerts', 'images', 'star', 'observations'] } = {}) {
  const now = until || new Date(at0).toISOString(), clock = Date.parse(now), marks = { ...place.marks }, first = !since && !place.last, back = new Date(clock - 30 * DAY).toISOString(), kept = (k) => (past(marks[k], clock) === null ? null : marks[k]), from = (k) => since || kept(k) || back, lines = [], finds = [], today = now.slice(0, 10), at = { ra: place.ra, dec: place.dec }, r = place.width * 30, base = { place: place.id, name: place.name, found: new Date().toISOString() };
  const link = (x, w, extra = {}) => `#/timeline?${new URLSearchParams({ t: place.name, ra: x.ra, dec: x.dec, w, ...extra })}`;

  if (parts.includes('alerts')) await attempt(lines, 'alerts', async () => {
    step('Asking for new survey alerts');
    // Without a rehearsal's dates: from the last look for the part watched before, a month back for a part that is new.
    const { bounds, grown } = since ? { bounds: [[r, since]] } : rings(marks.rings, r, back, clock), a = grown ? back : from('alerts'), told = new Set(since ? [] : marks.told), held = since || !Array.isArray(marks.held) ? [] : marks.held;
    const d = await api('newalerts', { ...at, r: r.toFixed(1), since: a.slice(0, 16), until: now.slice(0, 16), also: held.join(',') }, signal); if (d.blind) return lines.push({ k: 'alerts', text: `Alerts: ${d.blind}.` });
    // The classes come in a second request, for the new objects only. Without them nothing seen only once or twice is told: most of those are asteroids.
    const need = siftAlerts(d.items, { bounds, told }).tell.filter((x) => x.class === undefined).slice(0, 180); for (let i = 0; i < need.length; i += 60) { const some = need.slice(i, i + 60); step('Asking what the new alerts look like'); try { const c = await api('alertclass', { ids: some.map((x) => x.id).join(',') }, signal); for (const x of some) Object.assign(x, { class: null }, c[x.id]); } catch (e) { if (e.name === 'AbortError') throw e; for (const x of some) x.unjudged = true; } }
    const { tell, junk, unsure, active, again } = siftAlerts(d.items.toSorted((x, y) => y.detections - x.detections), { bounds, told }), few = tell.slice(0, LISTED), later = tell.slice(LISTED), quiet = clock - 45 * DAY, next = [...later, ...unsure].filter((x) => utc(x.last) > quiet).slice(0, HELD);
    for (const x of few) finds.push({ ...base, id: `alert:${x.id}:${place.id}`, kind: 'alert', ra: x.ra, dec: x.dec, title: `New alert ${x.id}`, when: x.first, text: `The Zwicky survey first raised an alert here on ${day(x.first)} and has raised ${n(x.detections)} by now. ${classWords(x)}.`, url: x.url, urlName: 'ALeRCE page', w: Math.max(6, Math.min(12, place.width)) });
    const left = tell.length - few.length, soon = next.filter((x) => later.includes(x)).length, them = (l, one, many) => (l.length === 1 ? one : many);
    lines.push({ k: 'alerts', text: [`${tell.length ? plural(tell.length, 'new alert') : 'No new alert'} worth a look since ${day(tell.reduce((m, x) => (utc(x.first) < utc(m) ? x.first : m), a))}.`,
      left && `Only the ${LISTED} seen most often are listed; ${soon === left ? `the other ${n(left)} will follow at the next checks` : `${n(soon)} more will follow at the next checks and ${n(left - soon)} are left out, so choose a narrower width`}.`,
      junk.length && `${plural(junk.length, 'alert')} seen only once or twice ${them(junk, 'was', 'were')} set aside, because ALeRCE’s classifier takes ${them(junk, 'it for an asteroid or a camera flaw. It is', 'them for asteroids or camera flaws. They are')} judged again if ${them(junk, 'it is', 'they are')} seen again.`,
      unsure.length && `${plural(unsure.length, 'alert')} seen only once or twice could not be judged, because ALeRCE’s classifier did not answer. The next check tries again.`,
      again.length && `${plural(again.length, 'alert')} you were told about before ${them(again, 'was', 'were')} active again.`, active.length && `${plural(active.length, 'source')} already known for flickering ${them(active, 'was', 'were')} active again.`,
      d.capped && 'There were too many to read them all; choose a narrower width.'].filter(Boolean).join(' ') });
    // Alerts can arrive a few days late, so the next check looks back a little. Anything already told is not told twice.
    Object.assign(marks, { alerts: new Date(clock - 4 * DAY).toISOString(), rings: bounds, told: [...told, ...few.map((x) => x.id)].slice(-300), held: next.map((x) => x.id) });
  });

  if (parts.includes('images')) await attempt(lines, 'images', async () => {
    step('Looking for new images'); const a = since || kept('images'), spot = { ...at, fov: 0.1 }, list = await listEpochs(spot, { sources: STILL, signal }), dated = inWindow(list.items, null, today), newest = {}; for (const e of dated) if (!(newest[e.telescope]?.date > e.date)) newest[e.telescope] = e;
    // The newest image that was really compared is remembered apart from the newest one seen, so that a comparison that failed is made up for later.
    // A place that was made wider has not been compared in full, so it starts again.
    const c = since || (marks.comparedWidth >= Math.min(WIDEST, place.width) ? kept('compared') : null), early = [a, c].filter(Boolean).sort()[0];
    // The list holds the best image of each year. For a survey still at work, ask for every night of the years in question.
    const recent = dated.filter((e) => e.id.startsWith('ztf:')).sort((p, q) => q.date.localeCompare(p.date)), Y = +today.slice(0, 4), last = +(recent[0]?.date.slice(0, 4) || 0), from0 = Math.max(early ? +early.slice(0, 4) : last, last - 3), years = last ? Array.from({ length: Math.max(1, Math.min(Y, last) - from0 + 1) }, (_, i) => from0 + i) : [];
    const nights = (await Promise.all(years.map((y) => listYear(spot, 'ztf', y, signal)))).flat(), all = [...new Map([...dated, ...nights].map((e) => [e.id, e])).values()], fresh = a ? inWindow(all, a.slice(0, 10), today) : [], ztf = inWindow(nights, c?.slice(0, 10), today), top = inWindow(nights, null, today).reduce((m, e) => (e.date > m ? e.date : m), '');
    if (list.missing.length) lines.push({ k: 'images', bad: true, text: `No answer from ${list.missing.join(', ')}, so new images there were not looked for.` });
    if (fresh.length) { const by = [...new Set(fresh.map((e) => e.telescope))]; const f = { ...base, id: `images:${place.id}`, kind: 'images', news: true, count: fresh.length, by: by.map((t) => `the ${t}`).join(' and '), newest: fresh.reduce((m, e) => (e.date > m ? e.date : m), ''), ...at, since: a, title: 'New images', href: link(place, Math.max(6, Math.min(20, place.width)), { y: +fresh.at(-1).date.slice(0, 4) }) }; finds.push({ ...f, text: newsText(f) }); }
    // Without an answer from the nightly survey there is nothing to say about what it did or did not take.
    const mute = list.missing.includes(SOURCE_NAMES.ztf) && !fresh.length && !top;
    if (!mute) lines.push({ k: 'images', text: a ? `${fresh.length ? plural(fresh.length, 'new image') : 'No new image'} since ${day(a)}.${!fresh.length && top ? ` The newest public one is from ${day(top)}; the survey releases them some weeks after they are taken.` : ''}` : top ? `The newest public image is from ${day(top)}. Later ones will be reported as they are released.` : 'No nightly survey that Deepfield reads covers this place.' });
    if (top) marks.images = top > (a || '') ? top : a;
    const pair = choosePair(ztf, dated.filter((e) => e.id.startsWith('ztf:')), c?.slice(0, 10)); if (!pair) return top && (fresh.length || !a) && lines.push({ k: 'compare', text: 'There is no older image in the same colour to compare the newest one with.' });
    let missed = true; const got = await attempt(lines, 'compare', async () => { const g = await compare({ place: at, width: place.width, fresh: pair.fresh.slice(0, 12), older: pair.older.slice(0, 5) }, { signal, step }); missed = false; return g; }); if (missed) return null;
    Object.assign(marks, { compared: got?.b.date || pair.fresh[0].date, comparedWidth: Math.min(WIDEST, place.width) });
    return got ? judgeImages(got, pair) : lines.push({ k: 'compare', text: 'The newest image shows too little of this place to compare it with an older one.' });
  });

  async function judgeImages(got, pair) {
    const pictures = `the images from ${day(got.a.date)} and ${day(got.b.date)}`; if (got.thin) return lines.push({ k: 'compare', text: `Compared ${pictures}, but they share too few stars to judge. Try a wider place.` });
    const { keep, aside } = sift(got.items), shown = []; let passing = 0;
    for (const it of keep.slice(0, 5)) {
      // Is an asteroid the answer? The image's name gives its time to the second.
      let known = null; if (!until || parts.includes('known')) { step('Checking what is already known there'); const c = await check(it, { radius: 4, at: timeOf(got.b), observer: 'I41', signal }), v = verdict(c); if (v.level === 'mover' && it.nights !== 2) { passing++; continue; } if (v.level !== 'nothing') known = { text: v.text, level: v.level }; }
      shown.push(it); const sure = it.nights === 2;
      finds.push({ ...base, id: `change:${place.id}:${it.ra.toFixed(4)}:${it.dec.toFixed(4)}`, kind: 'change', change: it.kind, ra: it.ra, dec: it.dec, when: got.b.date, known, nights: it.nights, title: `Possible change: ${VERB[it.kind].toLowerCase()}`, crops: { before: it.before, after: it.after, a: got.a.date, b: got.b.date },
        text: `${VERB[it.kind]} in the image from ${day(got.b.date)}, compared with ${day(got.a.date)}. ${sure ? `The image from ${day(got.second.date)} shows it too${it.kind === 'new' ? ', so it is not a passing asteroid or a camera flaw' : ''}.` : it.nights === 1 ? `The image from ${day(got.second.date)} does not show it. It may be brand new, but an asteroid or a flaw is more likely.` : 'There was no second night to check it against.'}`,
        at: timeOf(got.b), href: link({ ra: place.ra, dec: place.dec }, Math.max(6, Math.min(14, place.width)), { f: pair.family, a: got.a.id, b: got.b.id, y: got.b.date.slice(0, 4) }) });
    }
    const off = [passing && `${plural(passing, 'known asteroid')} passing by`, aside.sharp && `${plural(aside.sharp, 'hit', 'hits')} of a particle on the camera`, aside.once && `${plural(aside.once, 'change')} that another night does not show`].filter(Boolean);
    return lines.push({ k: 'compare', text: `Compared ${pictures}: ${shown.length ? plural(shown.length, 'possible change') : 'no possible change'}. ${n(got.pairs)} stars and galaxies match.${off.length ? ` Set aside: ${off.join(', ')}.` : ''}${keep.length > 5 ? ` The strongest 5 of ${keep.length} are listed; so many usually means that the images differ in depth.` : ''}${place.width > WIDEST ? ` Only the middle ${WIDEST}′ was compared.` : ''}${got.part < 0.9 ? ' Part of the field was missing from one of them.' : ''}` });
  }

  if (parts.includes('star') && place.star) await attempt(lines, 'star', async () => {
    step('Reading its brightness'); const got = await Promise.all(['ztf', 'alerce'].map((source) => api('history', { ...at, source }, signal))), band = {}, stop = Date.parse(now) / DAY + 40587; if (got.every((d) => d.state === 'blind')) return lines.push({ k: 'star', text: `Brightness: ${got[0].why}.` });
    for (const d of got) for (const x of d.series) if (!x.added) (band[x.band] ||= []).push(...x.points.filter((p) => p[0] <= stop));
    const mjd = since ? Date.parse(since) / DAY + 40587 : marks.star <= stop ? marks.star : -Infinity, all = newestAgainstUsual(Object.entries(band).map(([b, points]) => ({ source: 'ZTF', band: b, points })), Number.isFinite(mjd) ? mjd : undefined), fresh = all.filter((x) => x.newest[0] > mjd).sort((a, b) => b.newest[0] - a.newest[0]), FILTER = { g: 'green', r: 'red', i: 'near-infrared' }, when = (x) => day(new Date((x.newest[0] - 40587) * DAY).toISOString());
    const say = (x) => `Magnitude ${x.newest[1].toFixed(2)} in ${FILTER[x.band]} light on ${when(x)}, ${x.state === 'few' ? 'with too few earlier measurements to say what is usual' : `${x.state === 'usual' ? 'inside' : `${x.state} than`} its usual range of ${x.range.bright.toFixed(2)} to ${x.range.faint.toFixed(2)}, set by ${plural(x.range.n, 'earlier measurement')}`}`;
    if (!all.length) return lines.push({ k: 'star', text: 'Brightness: the public surveys have no measurements of a steady source at this spot.' });
    for (const x of fresh.filter((q) => q.state === 'brighter' || q.state === 'fainter').slice(0, 1)) { const agree = fresh.filter((q) => q.state === x.state).length; finds.push({ ...base, id: `star:${place.id}:${x.state}:${x.start}`, kind: 'star', ...at, when: new Date((x.newest[0] - 40587) * DAY).toISOString(), title: `${place.name} is ${x.state} than usual`, text: `${say(x)}. ${x.nights >= 2 ? `${x.nights === 3 ? 'All of the last three nights' : 'Two of the last three nights'} agree` : 'Only one night shows it so far, and a single measurement is often a bad one'}${agree > 1 ? ', and so does another filter' : ''}.` }); }
    lines.push({ k: 'star', text: `Brightness: ${(fresh.length ? fresh : all.sort((a, b) => b.newest[0] - a.newest[0])).slice(0, 2).map(say).join('. ')}.${fresh.length ? '' : ' Nothing newer has been published since the last check.'}` }); marks.star = Math.max(...all.map((x) => x.newest[0]));
  });

  if (parts.includes('observations')) await attempt(lines, 'observations', async () => {
    const archives = await api('archives', {}, signal), radius = Math.min(1, Math.max(0.005, place.width / 120)), a = from('observations'), added = [], late = [], silent = [], table = (v) => (v && typeof v === 'object' ? { ...v } : {}); let done = 0;
    // What each archive listed last time, to notice old observations that have just been made public. The list is only good for the same circle: in a
    // wider one everything further out would look newly released. owed: archives that did not answer, and since when.
    const seen = marks.seenWidth === place.width ? table(marks.seen) : {}, owed = table(marks.owed);
    const one = async (x) => {
      const start = (!since && past(owed[x.id], clock) !== null && owed[x.id] < a ? owed[x.id] : a).slice(0, 10);
      try {
        const d = await api('observe', { archive: x.id, ...at, r: radius }, signal), had = typeof seen[x.id] === 'string' && new Set(seen[x.id].split(','));
        for (const o of d.rows) { const t = o.start?.slice(0, 10); if (t && t > start && t <= today) added.push(o); else if (!since && had && !d.capped && !had.has(mark(`${o.id}|${o.filter || ''}`))) late.push(o); }
        delete owed[x.id]; if (d.capped) delete seen[x.id]; else seen[x.id] = d.rows.slice(0, 400).map((o) => mark(`${o.id}|${o.filter || ''}`)).join(',');
      } catch (e) { if (e.name === 'AbortError') throw e; silent.push(x.name); owed[x.id] = owed[x.id] < a ? owed[x.id] : a; }
      step(`Asking the observatories: ${++done} of ${archives.length}`);
    };
    const queue = [...archives]; await Promise.all([1, 2, 3].map(async () => { for (let x; (x = queue.shift());) await one(x); }));   // three at a time, so that the page's own requests are not held up
    const news = [...added, ...late], by = [...new Set(news.map((o) => o.mission))];
    if (news.length) { const f = { ...base, id: `obs:${place.id}`, kind: 'obs', news: true, count: news.length, by: by.length > 3 ? `${by.slice(0, 3).join(', ')} and ${by.length - 3} more` : by.join(' and '), newest: news.map((o) => o.start || '').sort().at(-1)?.slice(0, 10) || null, ...at, since: a, title: 'New observations', href: `#/sky?${new URLSearchParams({ t: place.name, ...at, fov: +Math.max(0.05, (place.width / 60) * 1.4).toFixed(3) })}` }; finds.push({ ...f, text: newsText(f) }); }
    lines.push({ k: 'observations', text: `Observatories: ${added.length ? plural(added.length, 'new observation') : 'no new observation'} since ${day(a)}${late.length ? `, and ${plural(late.length, 'older one')} newly made public` : ''}.` }); if (silent.length) lines.push({ k: 'observations', bad: true, text: `No answer from ${silent.join(', ')}, so new observations there were not looked for. The next check goes back to where this one stopped.` });
    if (!since) Object.assign(marks, { seen, seenWidth: place.width, owed, observations: now });
  });

  // An alert may be something with a name already. Ask about each one listed, unless this is a rehearsal of an old date.
  for (const f of finds.filter((x) => x.kind === 'alert')) { const twin = finds.find((x) => x.kind === 'change' && apart(x, f) < 5); if (twin?.known) { f.known = twin.known; continue; } if (until && !parts.includes('known')) continue; step('Checking what is already known there'); const v = verdict(await check(f, { radius: 4, at: f.when.slice(0, 19), observer: 'I41', signal })); if (v.level !== 'nothing') f.known = { text: v.text, level: v.level }; }
  return { finds, lines, marks, until: now, first };
}

// ---------- What is remembered in this browser ----------

const listeners = new Set(), tell = () => { for (const f of listeners) f(); };
/** Called whenever the list, the findings or the progress change. Returns a function that stops it. */
export const onChange = (f) => { listeners.add(f); return () => listeners.delete(f); };
/** Write to storage and say whether it worked. store.set() in dom.js lets a full storage pass without a word, and here that would lose findings. */
const keep = (k, v) => { try { localStorage.setItem(`deepfield:watch:${k}`, JSON.stringify(v)); return true; } catch { return false; } };
const words = (x, ...keys) => keys.every((k) => typeof x[k] === 'string');
/** Findings from storage, without any that are damaged. */
export function tidyFinds(list) {
  return (Array.isArray(list) ? list : []).filter((f) => f && typeof f === 'object' && words(f, 'id', 'place', 'kind', 'name', 'title', 'text', 'found') && Number.isFinite(Date.parse(f.found)) && Number.isFinite(f.ra) && Number.isFinite(f.dec)).map((f) => ({ ...f,
    known: f.known && words(f.known, 'text') ? f.known : null, pics: f.pics && words(f.pics, 'before', 'after', 'a', 'b') && [f.pics.before, f.pics.after].every((p) => p.startsWith('data:image/')) ? f.pics : null, href: typeof f.href === 'string' && f.href.startsWith('#/') ? f.href : null, count: Number(f.count) || 0, when: typeof f.when === 'string' ? f.when : null }));
}
// What was read from storage, so that it is not taken apart again at every step. When storage is full these hold what could not be written, for as long as the tab is open.
let shelf = null, tray = null, trayText = null; const lost = { places: false, finds: false };
/** True when this browser could not store the last thing that was found. */
export const noRoom = () => lost.places || lost.finds;
export const places = () => (shelf ||= tidyPlaces(store.get('watch:places', [])));
export function finds() { if (lost.finds) return tray; let text = null; try { text = localStorage.getItem('deepfield:watch:finds'); } catch { /* no storage at all */ } if (!tray || text !== trayText) { trayText = text; tray = tidyFinds(store.get('watch:finds', [])); } return tray; }
/** Small pictures are the bulk of the findings: only the newest `most` keep theirs. */
const thin = (l, most) => { let k = 0; return l.map((f) => (f.pics && ++k > most ? { ...f, pics: null } : f)); };
/** Store the findings, giving up older pictures first when there is no room. False when even the words did not fit. */
function putFinds(l) { const most = [30, 10, 3, 0].find((m) => keep('finds', thin(l, m))); lost.finds = most === undefined; tray = lost.finds ? l : null; tell(); return !lost.finds; }
function putPlaces(l) { shelf = l; lost.places = !keep('places', l) && !(finds().some((f) => f.pics) && putFinds(thin(finds(), 0)) && keep('places', l)); tell(); return !lost.places; }
const dismissed = () => { const l = store.get('watch:gone', []); return (Array.isArray(l) ? l : []).filter((d) => d && typeof d === 'object'); };
/**
 * Keep what a check found. r: from checkPlace. The findings are stored first. What the place remembers moves on only if that worked, so that whatever
 * could not be kept is found again next time. Returns the findings that are new.
 */
export function record(pid, r, seconds = 0) {
  const m = mergeFinds(finds(), r.finds, dismissed()), stored = putFinds(m.list); change(pid, { last: r.until, ...(stored ? { marks: r.marks } : {}), report: { at: r.until, lines: r.lines, seconds } }); return m.added;
}
export const prefs = () => { const p = store.get('watch:prefs', {}); return { every: EVERY.some(([v]) => v === p.every) ? p.every : 24, notify: p.notify === true }; };
const putPrefs = (p) => { keep('prefs', { ...prefs(), ...p }); tell(); };
addEventListenerSafe('storage', (e) => { if (e.key?.startsWith('deepfield:watch:')) { if (!lost.places) shelf = null; tell(); } });   // another tab changed something
function addEventListenerSafe(...a) { if (typeof addEventListener === 'function') addEventListener(...a); }

/** Add a place: { name, ra, dec, width (arcminutes), star }. Returns the entry, or the one already there. */
export function addPlace(p) { const [q] = tidyPlaces([{ ...p, id: undefined, last: null, marks: {}, report: null, added: null }]), l = places(); if (!q) return null; const had = l.find((x) => same(x, q)); if (had) return had; if (l.length >= MOST) throw new Error(`The watch list holds ${MOST} places at most`); putPlaces([q, ...l]); return q; }
export const removePlace = (pid) => { putPlaces(places().filter((p) => p.id !== pid)); putFinds(finds().filter((f) => f.place !== pid)); };
const change = (pid, x) => putPlaces(places().map((p) => (p.id === pid ? { ...p, ...x } : p)));
export function dismiss(ids) { const out = finds().filter((f) => ids.includes(f.id)); keep('gone', [...out.filter((f) => !f.news).map(({ id: i, place, kind, ra, dec }) => ({ id: i, place, kind, ra, dec })), ...dismissed()].slice(0, 500)); putFinds(finds().filter((f) => !ids.includes(f.id))); }

/** A button that adds a place to the watch list, or says that it is there. place: { name, ra, dec, width?, star? } with width in arcminutes. */
export function watchButton(place) {
  const box = h('span', { class: 'watchbtn' }), p = { width: 12, ...place }, on = () => places().some((x) => same(x, { ...p, width: p.width }));
  const draw = (fresh) => fill(box, on() ? h('a', { class: 'btn', href: '#/watch' }, fresh ? 'Added. Open the watch list' : 'On your watch list') : h('button', { class: 'btn', type: 'button', onclick: () => { try { addPlace(p); draw(true); box.firstChild.focus(); } catch (e) { fill(box, h('span', { class: 'err' }, `${e.message}.`)); } } }, 'Watch this place'));
  draw(); return box;
}

// ---------- The engine ----------

const state = { busy: null, step: '', queue: [], ctl: null, error: null };
export const progress = () => state;
/** Turn the comparison's crops into two small pictures that can be kept in storage. */
async function develop(list) {
  if (!list.some((f) => f.crops)) return list; const { paint } = await import('./stamps.js');
  return list.map(({ crops, ...f }) => { if (!crops) return f; const pic = ({ z, top, n: size }) => paint(document.createElement('canvas'), Float32Array.from(z, (v) => (v === null ? NaN : v)), size, top).toDataURL('image/png'); return { ...f, pics: { before: pic(crops.before), after: pic(crops.after), a: crops.a, b: crops.b } }; });
}
async function work() {
  while (state.queue.length) {
    const pid = state.queue.shift(), place = places().find((p) => p.id === pid); if (!place) continue;
    state.busy = pid; state.step = 'Starting'; tell(); const began = Date.now(), { signal } = state.ctl;
    try {
      const r = await checkPlace(place, { signal, step: (t) => { state.step = t; tell(); } }), fresh = await develop(r.finds); if (signal.aborted) break;
      announce(place, record(pid, { ...r, finds: fresh }, Math.round((Date.now() - began) / 1000)).filter((f) => !f.news));
    } catch (e) { if (e.name === 'AbortError') break; console.error('watch', e); change(pid, { last: new Date().toISOString(), report: { at: new Date().toISOString(), lines: [{ k: 'all', bad: true, text: `The check did not finish: ${e.message}` }] } }); }
    await rest(1500);   // one place at a time, with a pause: the archives are shared
  }
}
/** Check these places, one after the other. Works on when the person moves to another page. */
export async function run(ids) {
  state.queue.push(...ids.filter((i) => i !== state.busy && !state.queue.includes(i))); if (state.ctl || !state.queue.length) return tell();
  state.ctl = new AbortController(); state.error = null; tell(); let held = false;
  // With Deepfield open in two tabs only one of them should be asking.
  const go = async () => { held = true; await work(); }; if (globalThis.navigator?.locks) await navigator.locks.request('deepfield-watch', { ifAvailable: true }, (l) => (l ? go() : null)); else await go();
  if (!held) state.error = 'Another Deepfield tab is checking right now.'; Object.assign(state, { busy: null, step: '', queue: [], ctl: null }); tell();
}
export const stop = () => { state.queue = []; state.ctl?.abort(); };
function announce(place, added) { if (!added.length || !prefs().notify || typeof Notification === 'undefined' || Notification.permission !== 'granted') return; try { const x = new Notification(`Deepfield: ${place.name}`, { body: added.length === 1 ? added[0].title : `${added.length} things worth a look`, tag: `deepfield-${place.id}` }); x.onclick = () => { window.focus(); location.hash = '#/watch'; }; } catch { /* phones allow notifications only through a service worker */ } }
let started = false;
/** Start the automatic checks. Called once, when the app opens. */
export function boot() { if (started) return; started = true; const look = () => { if (navigator.onLine === false || state.ctl) return; const d = due(places(), prefs().every); if (d.length) run(d.map((p) => p.id)); }; setTimeout(look, 12000); setInterval(look, 10 * 60e3); }

// ---------- The page ----------

const ago = (t, now = Date.now()) => { const m = Math.max(0, (now - Date.parse(t)) / 60e3); return m < 2 ? 'just now' : m < 60 ? `${Math.round(m)} minutes ago` : m < 2880 ? `${Math.round(m / 60)} hours ago` : `${Math.round(m / 1440)} days ago`; };
export function show(root) {
  let undo = null; const q = h('input', { type: 'search', id: 'wq', placeholder: 'Object name or coordinates', autocomplete: 'off' }), width = h('select', { id: 'ww' }, WIDTHS.map(([v, t]) => h('option', { value: String(v), selected: v === 12 }, t))), star = h('input', { type: 'checkbox', id: 'wst' }), msg = h('p', { class: 'err', role: 'alert' }), said = h('p', { class: 'dim', role: 'status' });
  const top = h('div', { class: 'row patrolrow' }), prog = h('div', { class: 'progress1' }), ideas = h('div', { class: 'starters' }), found = h('section', { class: 'part' }), listing = h('section', { class: 'part' }), file = h('input', { type: 'file', id: 'wf', accept: '.json,application/json', class: 'vh', onchange: async (e) => { msg.textContent = said.textContent = ''; try { const { list, added, had, left } = mergePlaces(places(), parseImport(await e.target.files[0].text())); putPlaces(list); said.textContent = `${added ? plural(added, 'place') : 'No place'} imported${had ? `; ${n(had)} ${had === 1 ? 'was' : 'were'} on the list already` : ''}${left ? `; ${n(left)} did not fit, because the list holds ${MOST} places at most` : ''}.`; } catch (x) { msg.textContent = `Import failed: ${x.message}.`; } e.target.value = ''; } });
  const put = (p) => { msg.textContent = ''; try { const had = places().length, x = addPlace(p); said.textContent = places().length > had ? `${x.name} added. Press “Check now” to look at it straight away.` : `${x.name} is on the list already.`; } catch (e) { msg.textContent = `${e.message}.`; } };
  root.append(h('section', { class: 'page' }, h('h1', null, 'Watch list'), subnav('watch'), h('p', { class: 'lede' }, 'Keep an eye on places in the sky. Deepfield looks for new survey alerts, images and observations of each one, and compares the newest image with an older one to see whether anything changed.'), h('div', { class: 'patrol' }, top, prog, h('p', { class: 'dim' }, 'Checks run only while Deepfield is open in your browser. Close it and they stop until you come back. You can move to other pages meanwhile. A check takes from half a minute to two minutes, because about twenty archives are asked.')), found, listing,
    h('section', { class: 'part' }, h('h2', null, 'Add a place'), h('form', { class: 'find', onsubmit: async (e) => { e.preventDefault(); const v = q.value.trim(); if (!v) return q.focus(); msg.textContent = ''; try { const t = await api('resolve', { q: v }); put({ name: t.type === 'Position' ? t.name : v, ra: t.ra, dec: t.dec, width: +width.value, star: star.checked }); q.value = ''; star.checked = false; } catch (x) { msg.textContent = `${x.message}.`.replace(/\.\.$/, '.'); } } }, h('label', { class: 'wide1' }, 'Place', q), h('label', null, 'Width to watch', width), h('label', { class: 'chk' }, star, 'Also watch the brightness of the star at its centre'), h('button', { class: 'btn main' }, 'Add')), msg, said, ideas, h('div', { class: 'row' }, file, h('label', { class: 'btn', for: 'wf' }, 'Import a saved list')))));
  const nav = root.querySelector('.huntnav'), on = nav?.querySelector('[aria-current]'); if (on) nav.scrollLeft = on.offsetLeft - nav.offsetLeft - 60;   // on a phone the row is wider than the screen

  function drawTop() {
    const l = places(), p = prefs(), can = typeof Notification !== 'undefined';
    fill(top, state.ctl ? h('button', { class: 'btn', onclick: stop }, 'Stop checking') : l.length > 0 && h('button', { class: 'btn main', onclick: () => run(l.map((x) => x.id)) }, l.length > 1 ? `Check all ${l.length} now` : 'Check now'),
      h('label', { class: 'setting' }, 'Check by itself', h('select', { id: 'we', onchange: (e) => putPrefs({ every: +e.target.value }) }, EVERY.map(([v, t]) => h('option', { value: String(v), selected: v === p.every }, t)))),
      can && h('label', { class: 'chk' }, h('input', { type: 'checkbox', id: 'wn', checked: p.notify && Notification.permission === 'granted', onchange: async (e) => { const on = e.target.checked && (await Notification.requestPermission()) === 'granted'; putPrefs({ notify: on }); if (e.target.checked && !on) said.textContent = 'Your browser is blocking notifications for this site.'; } }), 'Notify me when something is found'));
  }
  const drawProgress = () => { const busy = state.busy && places().find((x) => x.id === state.busy); fill(prog, busy ? h('p', { class: 'busy working', role: 'status' }, `Checking ${busy.name}. ${state.step}${state.queue.length ? `. ${plural(state.queue.length, 'more place')} to go` : ''}`) : state.error && h('p', { class: 'warn' }, state.error), noRoom() && h('p', { class: 'warn', role: 'alert' }, 'This browser has no room left to keep findings, or does not let Deepfield store anything. What you see here is lost when you close this tab. Dismiss findings or remove places to make room, then check again.')); };
  function drawIdeas() {
    const l = places(), here = store.get('here', []), last = (Array.isArray(here) ? tidyPlaces(here.map((x) => ({ ...x, width: 12 }))) : []).filter((x) => !l.some((y) => apart(x, y) < 60)).slice(0, 3), start = STARTERS.filter((x) => !l.some((y) => apart(x, y) < 60));
    fill(ideas, last.length > 0 && h('div', null, h('h3', null, 'Places you looked at'), h('div', { class: 'row' }, last.map((x) => h('button', { class: 'btn', onclick: () => put({ ...x, width: +width.value }) }, `Add ${x.name}`)))),
      start.length > 0 && h('div', null, h('h3', null, 'Good places to begin'), h('ul', { class: 'begin' }, start.map((x) => h('li', null, h('div', null, h('b', null, x.name), h('span', null, x.why)), h('button', { class: 'btn', 'aria-label': `Add ${x.name}`, onclick: () => put(x) }, 'Add'))))));
  }
  const pics = (f) => f.pics && h('div', { class: 'pair' }, [['before', 'a', 'Before'], ['after', 'b', 'After']].map(([k, d, t]) => h('figure', null, h('div', { class: 'pic1' }, h('img', { src: f.pics[k], alt: `${t}, ${day(f.pics[d])}`, width: 96, height: 96 }), cross()), h('figcaption', null, h('b', null, t), h('span', null, day(f.pics[d]))))));
  const cross = () => h('svg:svg', { viewBox: '0 0 100 100', class: 'marks', 'aria-hidden': 'true' }, h('svg:circle', { cx: 50, cy: 50, r: 22, class: 'ringx' }));
  function drawFound() {
    const l = finds(), groups = groupFinds(l.filter((f) => !f.news)), news = l.filter((f) => f.news);
    fill(found, h('h2', null, groups.length ? `Worth a look (${groups.length})` : 'Worth a look'), groups.length ? h('div', { class: 'findings' }, groups.map((g) => {
      const f = g.find((x) => x.kind === 'change') || g[0], alert = g.find((x) => x.kind === 'alert'), known = g.find((x) => x.known)?.known, at = f.at || alert?.when?.slice(0, 16), closer = { name: `${f.name}: ${alert ? alert.id.split(':')[1] : `change at ${hms(f.ra, 0)}`}`, ra: f.ra, dec: f.dec, width: 3, star: true };
      return h('article', { class: 'finding' }, pics(f), h('div', { class: 'ftext' }, h('p', { class: 'dim' }, `${f.name}, found ${ago(f.found)}`), h('h3', null, f.title), known && h('p', { class: /incomplete|faded/.test(known.level) ? 'warn' : 'knownas' }, `${known.text}.`), g.map((x) => h('p', null, x !== f && x.kind === 'alert' ? `Alert ${x.id.split(':')[1]}: ${x.text}` : x.text)), f.kind !== 'star' && h('p', { class: 'num dim' }, `${hms(f.ra, 2)}  ${dms(f.dec, 1)}`),
        h('div', { class: 'row' }, (f.href || alert) && h('a', { class: 'btn', href: f.href || `#/timeline?${new URLSearchParams({ t: f.name, ra: f.ra, dec: f.dec, w: f.w || 10 })}` }, 'Open in the Timeline'), h('a', { class: 'btn', href: `#/check?${new URLSearchParams({ ra: f.ra, dec: f.dec, ...(at ? { at: at.slice(0, 16) } : {}), name: f.kind === 'star' ? f.name : closer.name, ...(f.kind === 'change' ? { o: 'I41' } : {}) })}` }, 'Check this spot'), f.kind !== 'star' && !places().some((p) => same(p, closer)) && h('button', { class: 'btn', onclick: () => put(closer) }, 'Watch closer'), alert && ext(alert.url, alert.urlName, 'btn'), h('button', { class: 'btn', onclick: () => dismiss(g.map((x) => x.id)) }, 'Dismiss'))));
    })) : h('p', { class: 'dim' }, places().length ? (places().some((p) => p.last) ? 'Nothing so far. Findings appear here and stay until you dismiss them.' : 'Nothing has been checked yet.') : 'Add a place below, and anything found there will appear here.'), groups.length > 0 && h('p', { class: 'dim' }, 'Each of these is a candidate for you to check, not a discovery. Image flaws, asteroids and ordinary variable stars can all look like this.'),
      news.length > 0 && h('div', { class: 'newdata' }, h('h3', null, 'New data'), h('ul', null, news.map((f) => h('li', null, h('div', null, h('b', null, f.name), h('span', null, f.text)), h('div', { class: 'row' }, h('a', { class: 'btn', href: f.href }, f.kind === 'images' ? 'See them in the Timeline' : 'See them in the sky'), h('button', { class: 'btn', 'aria-label': `Dismiss ${f.title.toLowerCase()} of ${f.name}`, onclick: () => dismiss([f.id]) }, 'Dismiss')))))));
  }
  function drawList() {
    const l = places(); if (!l.length && !undo) return fill(listing); fill(listing, h('div', { class: 'split' }, h('h2', null, `Your places (${l.length})`), l.length > 0 && h('button', { class: 'btn', onclick: () => save('deepfield-watch-list.json', 'application/json', JSON.stringify({ deepfield: 'watch list', places: l.map(({ report, marks, last, id: _, ...p }) => p) }, null, 1)) }, 'Save the list as a file')),
      undo && h('p', { class: 'dim' }, `${undo.name} removed. `, h('button', { class: 'link', onclick: () => { putPlaces([undo, ...places()]); undo = null; drawList(); } }, 'Undo')),
      h('div', { class: 'watched' }, l.map((p) => h('article', { class: state.busy === p.id ? 'place now' : 'place' }, h('div', { class: 'split' }, h('div', null, h('h3', null, p.name), h('p', { class: 'num dim' }, `${hms(p.ra, 0)}  ${dms(p.dec)}`)), h('div', { class: 'row' }, h('button', { class: 'btn', disabled: state.busy === p.id || state.queue.includes(p.id), onclick: () => run([p.id]) }, state.busy === p.id ? 'Checking' : state.queue.includes(p.id) ? 'Waiting' : 'Check now'), h('a', { class: 'btn', href: `#/timeline?${new URLSearchParams({ t: p.name, ra: p.ra, dec: p.dec, w: Math.min(14, p.width) })}` }, 'Timeline'), h('button', { class: 'btn', 'aria-label': `Remove ${p.name}`, onclick: () => { undo = p; removePlace(p.id); } }, 'Remove'))),
        h('div', { class: 'opts' }, h('label', null, 'Width', h('select', { 'aria-label': `Width to watch around ${p.name}`, onchange: (e) => change(p.id, { width: +e.target.value }) }, [...new Map([...WIDTHS, ...(WIDTHS.some(([v]) => v === p.width) ? [] : [[p.width, `${p.width}′`]])]).entries()].sort((a, b) => a[0] - b[0]).map(([v, t]) => h('option', { value: String(v), selected: v === p.width }, t)))), h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: p.star, 'aria-label': `Watch the brightness of ${p.name}`, onchange: (e) => change(p.id, { star: e.target.checked }) }), 'Also watch the brightness of the star at its centre')),
        p.report ? [h('p', { class: 'dim' }, `Last checked ${ago(p.report.at)}${p.report.seconds ? `, in ${p.report.seconds} seconds` : ''}`), h('ul', { class: 'says' }, p.report.lines.map((x) => h('li', { class: x.bad ? 'warn' : null }, x.bad && x.k !== 'all' && !/^No answer/.test(x.text) ? `Could not check ${{ alerts: 'the alerts', images: 'the images', compare: 'the newest image against an older one', star: 'the brightness', observations: 'the observatories' }[x.k] || 'one thing'}: ${x.text}.${x.k === 'compare' ? ' The next check tries this image again.' : ''}` : x.text)))] : h('p', { class: 'dim' }, 'Not checked yet.')))), l.length > 0 && h('p', { class: 'dim' }, 'The list and everything found are kept in this browser only. Save it as a file to keep a copy or move it to another device.'));
  }
  let tick = 0; const draw = () => { drawTop(); if (listing.contains(document.activeElement) && /SELECT/.test(document.activeElement.tagName)) return; drawFound(); drawIdeas(); drawList(); };
  // Progress messages come several times a second; redraw the lists only when something in them changed.
  let sig = ''; const off = onChange(() => { cancelAnimationFrame(tick); tick = requestAnimationFrame(() => { drawProgress(); const now = JSON.stringify([noRoom(), Boolean(state.ctl), state.busy, state.queue, shelf?.map((p) => [p.id, p.last, p.width, p.star]), finds().map((f) => f.id + f.text)]); if (now !== sig) { sig = now; draw(); } }); });
  draw(); drawProgress();
  return { leave() { off(); cancelAnimationFrame(tick); } };
}
