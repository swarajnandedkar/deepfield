// "Is this already known?" for a position on the sky, and when given, a time.
import { api, day } from './dom.js';

const LISTS = ['objects', 'stars', 'variables', 'transients', 'alerts', 'galaxies', 'gone'];
// What each request asks, so that a request which fails outright can still say what went unchecked.
const ASKED = { first: ['SIMBAD', 'Gaia DR3', 'AAVSO VSX'], rest: ['NED', 'SIMBAD galaxy sizes', 'ALeRCE', 'ZTF Bright Transient Survey', 'ANTARES', 'Fink'], bodies: ['IMCCE SkyBoT'] };

// ---------- Links a person can open ----------

export const tnsLink = ({ ra, dec }, r = 10) => `https://www.wis-tns.org/search?${new URLSearchParams({ ra: ra.toFixed(6), decl: dec.toFixed(6), radius: Math.max(5, Math.round(r)), coords_unit: 'arcsec' })}`;
export const MPCHECKER = 'https://www.minorplanetcenter.net/cgi-bin/checkmp.cgi';

// ---------- When and where a survey image was taken ----------

const iso = (ms) => new Date(ms).toISOString().slice(0, 19);
/** The time of an image from listEpochs, as exactly as its name gives it: to the second for most surveys, to the day for plates, null for surveys stacked over years. */
export function timeOf(e) {
  let m;
  if ((m = e.id.match(/ztf_(\d{4})(\d\d)(\d\d)(\d{6})_/))) return iso(Date.UTC(+m[1], m[2] - 1, +m[3]) + (+m[4] / 1e6) * 864e5 + 15e3);   // the name gives the start of a 30 second exposure as a fraction of a day
  if ((m = e.id.match(/PTF_(\d{4})(\d\d)(\d\d)\d*_.*_t(\d\d)(\d\d)(\d\d)_/))) return iso(Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) + 30e3);
  if ((m = e.id.match(/\.wrp\.[grizy]\.(\d{5})_(\d{5})\./))) return iso((+m[1] - 40587) * 864e5 + +m[2] * 1000 + 20e3);
  if ((m = e.id.match(/^skym:(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)/))) return iso(Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) + 50e3);
  return e.date || null;
}
/** The Minor Planet Center's code for the telescope that took it, for working out where asteroids were. */
export const observerOf = (e) => ({ ztf: 'I41', ptf: 'I41', ps1: 'F51', skym: 'Q55', hla: '250', dss: /Palomar/.test(e.telescope) ? '261' : '260' })[e.id.split(':')[0]] || '500';

// ---------- Asking ----------

const empty = () => ({ objects: [], stars: [], variables: [], transients: [], alerts: [], galaxies: [], gone: [], movers: [], nearby: [], services: [], notes: [] });
/** Put the lists together and work out what was and was not checked. */
function finish(r, { waiting, at, asked }) {
  for (const k of [...LISTS, 'movers']) r[k].sort((a, b) => a.sep - b.sep);
  const by = (state) => r.services.filter((s) => s.state === state);
  r.asked = asked; r.checked = by('ok').map((s) => s.name); r.failed = by('failed').map((s) => s.name); r.blind = by('blind'); r.waiting = waiting; r.done = !waiting.length;
  r.unchecked = [
    r.tns !== 'asked' && { name: 'Transient Name Server', why: 'The official list of new supernovae and candidates. It asks programs to identify a person, so Deepfield does not search it for you. Its newest entries may be missing here.', url: tnsLink(asked, asked.radius), link: 'Search it at this position' },
    !at && { name: 'Asteroids and comets', why: 'They move, so they can only be checked for a known date and time.' },
    at && { name: 'Minor Planet Center', why: 'A second opinion on asteroids and comets. It wants people to use its own form, so copy the position and time into it.', url: MPCHECKER, link: 'Open its MPChecker form' },
    { name: 'Satellites, aircraft, cosmic rays and camera flaws', why: 'No catalogue holds these. A second image from the same night settles most of them.' },
  ].filter(Boolean);
  return r;
}
/**
 * pos: { ra, dec } in degrees; opts: { radius: arcseconds (default 5), at: ISO time of the observation (UTC), observer: Minor Planet Center code, near: how far
 * out to list asteroids in arcseconds, signal, onPart }. onPart(result) fires each time a group of services has answered; result.done says whether it was the last.
 * Resolves with { objects, stars, variables, transients, movers, checked, failed }; each list holds { name, type, sep (arcseconds), source, url? } nearest first.
 * `checked` and `failed` name the services asked. Also: alerts (unnamed survey detections), galaxies that reach this spot, gone (stars that have moved away),
 * nearby (asteroids further out), services (one line each), blind (services that cannot see this part of the sky) and unchecked (what nobody was asked).
 */
export async function check(pos, { radius = 5, at, observer, near, signal, onPart } = {}) {
  const r = empty(), at0 = { ra: +pos.ra.toFixed(6), dec: +pos.dec.toFixed(6) }, asked = { ...at0, radius, at: at || null, observer: observer || '500' }, jobs = { first: () => api('known', { ...at0, r: radius, at, part: 'first' }, signal), rest: () => api('known', { ...at0, r: radius, at, part: 'rest' }, signal), ...(at ? { bodies: () => api('bodies', { ...at0, r: radius, at, observer, near }, signal) } : {}) }, waiting = new Set(Object.keys(jobs));
  finish(r, { waiting: [...waiting].flatMap((k) => ASKED[k]), at, asked });
  await Promise.all(Object.entries(jobs).map(async ([part, ask]) => {
    try {
      const d = await ask(); if (d.tns) r.tns = d.tns;
      if (part === 'bodies') { r.movers.push(...d.movers); Object.assign(r, { nearby: d.nearby, loose: d.loose, total: d.total, within: d.within, hasTime: d.hasTime, observerName: d.observer }); r.notes.push(...d.notes); } else for (const k of LISTS) r[k].push(...d[k]);
      r.services.push(...d.services); r.notes.push(...d.services.filter((s) => s.note).map((s) => `${s.name}: ${s.note}`));
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      r.services.push(...ASKED[part].map((name) => ({ id: name, name, state: 'failed', why: e.message })));
    }
    waiting.delete(part); finish(r, { waiting: [...waiting].flatMap((k) => ASKED[k]), at, asked }); onPart?.(r);
  }));
  return r;
}

// ---------- Words ----------

const a = (s) => `${/^([aeiou]|X-|RR|SN|M\b)/i.test(s) && !/^(uni|eu)/i.test(s) ? 'an' : 'a'} ${s}`;
/** An angle given in arcseconds, in the unit that reads best. */
export const span = (s) => (s < 10 ? `${+s.toFixed(1)}″` : s < 90 ? `${Math.round(s)}″` : s < 5400 ? `${s < 600 ? (s / 60).toFixed(1) : Math.round(s / 60)}′` : `${(s / 3600).toFixed(1)}°`);
const list = (names, max = 4) => { const u = [...new Set(names)], cut = u.length > max ? [...u.slice(0, max), `${u.length - max} more`] : u; return cut.length < 2 ? cut.join('') : `${cut.slice(0, -1).join(', ')} and ${cut.at(-1)}`; };
/** "SN II pec" -> "peculiar Type II supernova"; "Nova" and other words pass through. */
export function snWords(type, kind = 'supernova') {
  const m = String(type || '').match(/^SN (.+)$/); if (!m) return type && !/^\W*$/.test(type) && !/^supernova$/i.test(type) ? type : kind;
  const odd = /\bpec\b/.test(m[1]), t = m[1].replace(/-?\s*(norm|pec)\b/g, '').trim(); return `${odd ? 'peculiar ' : ''}Type ${t} supernova`;
}
const short = (s) => s.source.replace(/, from the Transient Name Server$/, '');
const nice = (x) => (x.kind === 'quasar' ? 'quasar' : /active/.test(x.kind) ? 'active galaxy' : x.kind);
const most = (l) => [...l].sort((p, q) => (q.source === 'SIMBAD' ? q.papers || 1 : 0) - (p.source === 'SIMBAD' ? p.papers || 1 : 0) || (q.papers || 0) - (p.papers || 0) || p.sep - q.sep)[0];

/** How close an entry must be to count as the thing at the spot. Anything further inside the circle is a neighbour. */
export const atSpot = (radius) => Math.max(2, 0.3 * radius);

/**
 * Judge a result: { known, text, level, lines, cautions, name, item }. text is one plain sentence without its full stop.
 * level: 'transient' a named supernova, nova or candidate; 'mover' an asteroid or comet; 'active' the flickering heart of a galaxy; 'variable'; 'suspected' variable;
 * 'galaxy' the centre of one; 'seen' by a survey but unnamed; 'star' with no known change; 'listed' as something else; 'gone' a star that has moved on; 'nothing'; 'incomplete'.
 * known is true for all but the last two. Nothing here says that a thing is new: only that these lists do not have it.
 */
export function verdict(r) {
  const radius = r.asked?.radius ?? 5, on = atSpot(radius), here = (l) => (l || []).filter((x) => x.sep <= on), lines = [], cautions = [], failed = r.failed || [], dated = r.asked?.at;
  const T = here(r.transients).filter((x) => !/^possible/.test(x.kind)), M = here(r.movers), V = here(r.variables).filter((x) => x.kind === 'variable star'), maybe = here(r.variables).filter((x) => x.kind !== 'variable star'), O = here(r.objects), S = here(r.stars);
  const agn = O.filter((x) => /^(active galaxy|quasar)$/.test(x.kind)), core = O.filter((x) => x.kind === 'galaxy' && x.source !== 'Gaia DR3'), sure = T.filter((x) => x.kind !== 'transient' || (x.type && !/^(AGN|QSO|CV|Varstar|Other)$/i.test(x.type)));
  const alert = here(r.alerts).filter((x) => x.detections >= 2).sort((p, q) => q.detections - p.detections)[0], gaia = S.find((x) => x.source === 'Gaia DR3') || V.find((x) => x.source === 'Gaia DR3');
  let level, text, item = null, name = null; const say = (l, t, x) => { level = l; text = t; item = x || null; name = x?.name || null; };

  if (sure.length || (T.length && !agn.length && !V.length)) {
    const set = sure.length ? sure : T, x = set[0], same = set.filter((q) => q.name === x.name), rank = (q) => ['Transient', 'ANTARES', 'ZTF Br', 'SIMBAD', 'AAVSO'].findIndex((s) => q.source.startsWith(s)), typed = same.filter((q) => q.type && !/^supernova$/i.test(q.type)).sort((p, q) => rank(p) - rank(q))[0], found = same.find((q) => q.discovered)?.discovered, year = x.name.match(/^(?:SN|AT) (\d{4})/)?.[1], kind = x.kind === 'nova' ? 'nova' : 'supernova';
    say('transient', sure.length ? `Already known: ${x.name}, ${a(snWords(typed?.type, kind))}${found ? `, found on ${day(found)}` : year ? `, first seen in ${year}` : ''}` : `Already reported: ${x.name}, a candidate that has not been classified yet${found ? `, found on ${day(found)}` : ''}`, x);
    const peak = same.find((q) => q.peakMag); lines.push(`${list(same.map(short), 5)} ${new Set(same.map(short)).size > 1 ? 'list' : 'lists'} it ${span(x.sep)} from this spot.${peak ? ` The Zwicky survey saw it as bright as magnitude ${peak.peakMag}${peak.peak ? `, on ${day(peak.peak)}` : ''}.` : ''}`);
    if (dated && found && dated.slice(0, 10) < found) cautions.push(`Your image is from before the discovery date. If it shows the object, that is a sighting from before the discovery, and worth reporting.`);
  } else if (M.length) {
    const x = M[0]; say('mover', r.hasTime === false ? `A known ${x.type} passed over this spot that day: ${x.name}` : `A known ${x.type} was here at that time: ${x.name}`, x);
    lines.push(`${x.source}${x.also ? ` and ${x.also} place` : ' places'} it ${span(x.sep)} from this spot${r.hasTime === false && x.hour !== null ? ` at about ${String(Math.floor(x.hour) % 24).padStart(2, '0')}:00 UTC` : ''}${x.mag !== null ? `, at magnitude ${x.mag}` : ''}${x.motion ? `, moving ${span(x.motion)} an hour` : ''}. It will be gone from this spot on another night.`);
    if (r.hasTime === false) cautions.push('You gave a date but no time of day. Add the time to be sure that the asteroid was here when the image was taken.');
  } else if (agn.length) {
    const x = most(agn), quasar = agn.some((q) => q.kind === 'quasar'); say('active', `This is ${x.name}, ${a(quasar ? 'quasar' : 'active galaxy')}`, x);
    lines.push(`${list(agn.map(short))} ${new Set(agn.map(short)).size > 1 ? 'agree' : 'says so'}. ${quasar ? 'Quasars' : 'The centres of active galaxies'} flicker all the time, so a change in brightness here is expected, and is far more likely than a supernova.`);
    if (T.length) lines.push(`${T[0].name} is a survey’s report of that flickering${T[0].discovered ? ` from ${day(T[0].discovered)}` : ''}. Nobody has classified it as anything else.`);
  } else if (V.length) {
    const vsx = V.find((q) => q.source === 'AAVSO VSX'), x = vsx || most(V), other = V.find((q) => q.source === 'SIMBAD' && q.name.toLowerCase() !== x.name.toLowerCase()), lo = vsx?.min, amp = lo?.match(/^\(([\d.]+)\)/), kind = !vsx && V[0].type?.match(/\((.+)\)/)?.[1];
    say('variable', `This is ${/^Gaia DR3 \d+$/.test(x.name) ? 'a known variable star' : x.name}${other ? ` (${other.name})` : ''}${/^Gaia DR3 \d+$/.test(x.name) ? ', listed by Gaia' : ', a known variable star'}${kind ? ` of the ${kind} kind` : ''}`, x);
    if (vsx) lines.push(`AAVSO’s index lists it ${span(vsx.sep)} from this spot${vsx.code ? ` as class ${vsx.code}` : ''}${vsx.max ? amp ? `, at magnitude ${vsx.max} and varying by ${amp[1]} magnitudes` : lo ? `, ranging from magnitude ${vsx.max} to ${lo}` : `, at magnitude ${vsx.max} when brightest` : ''}${vsx.period ? `, with a period of ${vsx.period} days` : ''}. A change inside that range is expected.`);
    else lines.push(`${list(V.map(short))} ${V.length > 1 ? 'list' : 'lists'} it as variable${failed.includes('AAVSO VSX') ? '.' : ', but AAVSO’s index does not have it at this position. Search there by name before calling its behaviour new.'}`);
    if (T.length) lines.push(`${T[0].name} is a survey’s report of this star.`);
  } else if (core.length) {
    const x = most(core); say('galaxy', `This is the centre of ${x.name}, a galaxy`, x);
    lines.push(`${x.source} places its centre ${span(x.sep)} from this spot. Supernovae do go off near centres, but so do harmless flickers of the galaxy’s own black hole, so note how far from the centre your change is.`);
  } else if (alert) {
    const star = gaia || S[0]; say('seen', star ? 'A catalogued star here has been seen changing, but it is not listed as a variable' : `A survey has seen something change here (${alert.name}), but it has no supernova name in the lists checked`, alert);
    lines.push(`The Zwicky survey raised ${alert.detections} alerts here between ${day(alert.first)} and ${day(alert.last)}, according to ${alert.source}.${star ? ` The star is ${star.name}${star.gmag ? `, magnitude ${star.gmag}` : ''}.` : ' It may have been reported to the Transient Name Server without a classification, so search there next.'}`);
  } else if (maybe.length) {
    const x = most(maybe); say('suspected', `This is ${x.name}, a star suspected of varying`, x);
    lines.push(`${x.source} lists the suspicion ${span(x.sep)} from this spot${x.max ? `, at magnitude ${x.max}${x.min ? ` to ${x.min}` : ''}` : ''}. Nobody has settled it, so good measurements would help.`);
  } else if (S.length) {
    const x = most(S), g = gaia || S.find((q) => q.gmag), still = S.find((q) => q.constant), m = g?.gmag ? ` of magnitude ${g.gmag}` : ''; say('star', /^Gaia DR\d \d+$/.test(x.name) ? `A catalogued star${m} is here. It is not known to vary` : `This is ${x.name}, a star${m} that is not known to vary`, x);
    if (still) lines.push(`AAVSO’s index says that somebody has checked this star (as ${still.name}) and found its brightness constant.`);
    else if (!failed.includes('AAVSO VSX')) lines.push('It is not in AAVSO’s index of variable stars, and Gaia does not mark it as variable. If you measured a real change in its brightness, look at its brightness history next.');
    if (S.filter((q) => q.source === 'Gaia DR3').length > 1) cautions.push('More than one star sits at this spot, so make sure which of them changed.');
  } else if (O.length) {
    const x = most(O); say('listed', `Catalogued as ${x.name} (${x.type || nice(x)}), but not as anything that changes`, x);
    lines.push(`${x.source} lists it ${span(x.sep)} from this spot. No star, variable or supernova is recorded here.`);
  } else if (r.gone?.length) {
    const x = r.gone.toSorted((p, q) => (q.source === 'SIMBAD') - (p.source === 'SIMBAD') || q.pm - p.pm)[0]; say('gone', `Nothing is catalogued here now, but a fast-moving star used to be: ${x.name}`, x);
  } else say('nothing', r.done === false ? 'Nothing found so far' : `Nothing is catalogued within ${span(on)} of this spot`, null);

  // What else bears on it.
  const gone = r.gone?.toSorted((p, q) => (q.source === 'SIMBAD') - (p.source === 'SIMBAD') || q.pm - p.pm)[0];
  if (gone) lines.push(`${gone.name} crosses the sky at ${(gone.pm / 1000).toFixed(1)}″ a year. It was ${span(gone.was)} from this spot in ${gone.epoch} and is ${span(gone.sep)} away at the date of your image. If an older image shows a star here and a newer one does not, this is why.`);
  const quick = [...S, ...V].filter((x) => x.pm > 500).sort((p, q) => (q.source === 'SIMBAD') - (p.source === 'SIMBAD'))[0];
  if (quick) lines.push(`${/^Gaia/.test(quick.name) ? 'The star here' : quick.name} moves ${(quick.pm / 1000).toFixed(1)}″ a year${dated ? '' : `, and was at this spot in about ${Math.round(quick.year)}`}, so it can seem to vanish from one image and appear in another.`);
  const host = (r.galaxies || []).filter((g) => g.name !== name && !(core.length + agn.length && g.sep <= on)).slice(0, 2); for (const g of host) if (g.depth <= 1 || g === host[0]) lines.push(`This spot is ${g.depth <= 1 ? 'inside' : 'just beyond the catalogued edge of'} ${/Cloud$/.test(g.name) ? 'the ' : ''}${g.name}, ${span(g.sep)} from its centre.${['nothing', 'seen'].includes(level) && g.depth <= 1 ? ' A new point of light on a galaxy is how supernovae are found.' : ''}`);
  if (alert && !['seen', 'nothing'].includes(level)) lines.push(`The Zwicky survey has raised ${alert.detections} alerts at this spot (${alert.name}), the last on ${day(alert.last)}.`);
  if (['nothing', 'gone'].includes(level) && r.done !== false) {
    const near = [...(r.stars || []), ...(r.variables || []), ...(r.transients || []), ...(r.objects || [])].filter((x) => x.sep > on && x.source !== 'NED').sort((p, q) => p.sep - q.sep), wide = (r.nearby || []).filter((x) => !x.loose).length;
    if (near.length) lines.push(`The nearest entries are neighbours: ${list(near.slice(0, 3).map((x) => `${x.name}${x.gmag ? ` (magnitude ${x.gmag})` : ''}, ${span(x.sep)} away`), 3)}. Unless your position could be that far off, none of them is your object.`);
    if (dated && !failed.includes('IMCCE SkyBoT')) lines.push(`No asteroid or comet with a well-known orbit was at this spot${r.hasTime === false ? ' that day' : ' at that time'}${wide ? `. ${wide} ${wide === 1 ? 'was' : 'were'} within ${span(r.within)}` : ''}.`);
    if (level === 'nothing') lines.push('Gaia lists most stars between about magnitudes 3 and 20, but misses some in crowded places and beside bright stars. An empty answer makes this worth a second look. It does not make it a discovery.');
  }
  if (r.loose) cautions.push(`${r.loose} ${r.loose === 1 ? 'asteroid with a poorly known orbit is' : 'asteroids with poorly known orbits are'} listed near here and may be somewhere else entirely, so ${r.loose === 1 ? 'it was' : 'they were'} not counted.`);
  if ((r.objects?.length || 0) + (r.stars?.length || 0) > 12) cautions.push(`This is a crowded place, with ${r.objects.length + r.stars.length} catalogue entries inside ${span(radius)}. Be sure which one you mean.`);
  if (failed.length) cautions.push(`Not checked, because the service did not answer: ${list(failed, 12)}.`);
  const must = ['SIMBAD', 'Gaia DR3', 'AAVSO VSX'].filter((n) => failed.includes(n));
  if (must.length && ['nothing', 'star', 'listed', 'gone'].includes(level)) { text = `Cannot say yet, because ${list(must)} did not answer. ${level === 'nothing' ? 'The others found nothing here' : `So far: ${text}`}`; level = 'incomplete'; }
  else if (level === 'nothing' && dated && failed.includes('IMCCE SkyBoT')) { text = `Nothing fixed is catalogued within ${span(on)} of this spot, but asteroids could not be checked`; level = 'incomplete'; }
  return { known: !['nothing', 'incomplete'].includes(level), text, level, lines, cautions, name, item };
}
