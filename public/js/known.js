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
const cap = (t) => t[0].toUpperCase() + t.slice(1);
const apart = (p, q) => Math.hypot((((p.ra - q.ra + 540) % 360) - 180) * Math.cos((p.dec * Math.PI) / 180), p.dec - q.dec) * 3600;   // arcseconds, for places close together
const short = (s) => s.source.replace(/, from the Transient Name Server$/, '');
const nice = (x) => (x.kind === 'quasar' ? 'quasar' : /active/.test(x.kind) ? 'active galaxy' : x.kind);
const most = (l) => [...l].sort((p, q) => (q.source === 'SIMBAD' ? q.papers || 1 : 0) - (p.source === 'SIMBAD' ? p.papers || 1 : 0) || (q.papers || 0) - (p.papers || 0) || p.sep - q.sep)[0];

/** How close an entry must be to count as the thing at the spot. Anything further inside the circle is a neighbour. An exact position gets a small circle. */
export const atSpot = (radius) => Math.max(0.5, Math.min(2, radius / 2), 0.3 * radius);
// The services that hear of a new supernova within days. Without any of them, an empty answer says nothing about new ones.
const NEWS = ['Transient Name Server', 'ALeRCE', 'ZTF Bright Transient Survey', 'ANTARES', 'Fink'];
const YEAR = 365.25 * 864e5, unnamed = (x) => /^Gaia DR\d \d+$/.test(x.name), bySep = (l) => [...l].sort((p, q) => p.sep - q.sep);
const BURST = (x) => (/gamma/i.test(x.type) ? 'a burst of gamma rays' : /radio/i.test(x.type) ? 'a burst of radio waves' : 'a burst of gravitational waves');
const wide = (x) => /^(nebula|star cluster)$/.test(x.kind) || /nebula|cluster|remnant|region|cloud/i.test(x.type || '');   // bigger than a point, so its middle says little about a star nearby

/**
 * Judge a result: { known, text, level, lines, cautions, name, item }. text is one plain sentence without its full stop.
 * level: 'transient' a named supernova, nova or candidate; 'faded' one from years before the image; 'mover' an asteroid or comet; 'active' the flickering heart of a
 * galaxy; 'variable'; 'neighbour' a variable or a supernova is close, but something else is nearer; 'suspected' variable; 'galaxy' the centre of one; 'seen' by a survey
 * but unnamed; 'star' with no known change; 'listed' as something else; 'gone' a star that has moved on; 'nothing'; 'incomplete'.
 * known is true for all but 'faded', 'nothing' and 'incomplete'. Nothing here says that a thing is new: only that these lists do not have it.
 */
export function verdict(r) {
  const radius = r.asked?.radius ?? 5, on = atSpot(radius), here = (l) => bySep((l || []).filter((x) => x.sep <= on)), lines = [], cautions = [], failed = r.failed || [], blind = (r.blind || []).map((x) => x.name), heard = r.checked || [], dated = r.asked?.at, done = r.done !== false;
  if (done && !heard.length && ![...LISTS, 'movers'].some((k) => r[k]?.length)) return { known: false, text: 'Nobody answered, so nothing can be said about this spot', level: 'incomplete', lines, cautions: failed.length ? [`Not checked, because the service did not answer: ${list(failed, 12)}.`] : [], name: null, item: null };
  // Two entries are told apart when one is clearly nearer. How clearly depends on how exact the position is.
  const margin = Math.max(0.5, 0.1 * radius), group = (l) => l.filter((x) => x.sep - l[0].sep <= margin), closer = (x, l) => bySep(l.filter((q) => q.name !== x.name && x.sep - q.sep > margin)), mute = done && !NEWS.some((s) => heard.includes(s));
  const T = here(r.transients).filter((x) => !/^possible/.test(x.kind)), M = here(r.movers), V = here(r.variables).filter((x) => x.kind === 'variable star'), maybe = here(r.variables).filter((x) => x.kind !== 'variable star'), S = here(r.stars), all = here(r.objects), bursts = all.filter((x) => x.kind === 'burst'), O = all.filter((x) => x.kind !== 'burst'), solid = O.filter((x) => x.source !== 'NED' && !wide(x));
  const agn = O.filter((x) => /^(active galaxy|quasar)$/.test(x.kind)), core = O.filter((x) => x.kind === 'galaxy' && x.source !== 'Gaia DR3'), sure = T.filter((x) => x.kind !== 'transient' || (x.type && !/^(AGN|QSO|CV|Varstar|Other)$/i.test(x.type)));
  const alert = here(r.alerts).filter((x) => x.detections >= 2).sort((p, q) => q.detections - p.detections)[0], gaia = S.find((x) => x.source === 'Gaia DR3') || V.find((x) => x.source === 'Gaia DR3');
  // Bright steady stars collect a few false alerts a decade, left over from taking one image away from another. A real change brings many, or several within weeks.
  const spell = alert ? (Date.parse(alert.last) - Date.parse(alert.first)) / YEAR : 0, often = alert && (alert.detections >= 20 || (alert.detections >= 5 && spell < 0.17)), raised = (x) => (x.source === 'Fink' ? 'The Rubin Observatory' : 'The Zwicky survey');
  let level, text, item = null, name = null; const say = (l, t, x) => { level = l; text = t; item = x || null; name = x?.name || null; };
  /** Say that x is close by but that something else fits the position better. */
  const beside = (what, x, rivals) => { const q = most(rivals), star = unnamed(q) || /star/.test(q.kind); say('neighbour', `${what}, is ${span(x.sep)} away, but ${unnamed(q) ? `a different star${q.gmag ? ` of magnitude ${q.gmag}` : ''}` : `${/galax/.test(q.kind) ? 'the galaxy ' : star ? 'the star ' : ''}${q.name}`} is nearer to your position`, x); cautions.push(`Two different things are close together here. Your position fits ${unnamed(q) ? 'the other star' : q.name} better, at ${span(q.sep)}. Look closely at which of them you saw.`); };

  // A survey's unclassified report is no news when a flickering galaxy or a variable star sits at the same place.
  const flicker = T.length > 0 && [...agn, ...V].some((q) => Math.abs(q.sep - T[0].sep) <= margin), told = sure.length ? sure : flicker ? [] : T, first = told[0];
  const same = first ? told.filter((q) => q.name === first.name) : [], found = same.find((q) => q.discovered)?.discovered, year = first?.name.match(/^(?:SN|AT|TDE) (\d{4})/)?.[1], nova = first?.kind === 'nova' || /^nova$/i.test(first?.type || '');
  const start = found || (year ? `${year}-07-01` : null), age = (t) => (start && !nova ? (Date.parse(t.slice(0, 10)) - Date.parse(start)) / YEAR : 0), past = dated ? age(dated) > 2 : false, rivals = first ? closer(first, [...S, ...V, ...solid]) : [];
  const report = () => {
    const rank = (q) => ['Transient', 'ANTARES', 'ZTF Br', 'SIMBAD', 'AAVSO'].findIndex((s) => q.source.startsWith(s)), typed = same.filter((q) => q.type && !/^supernova$/i.test(q.type)).sort((p, q) => rank(p) - rank(q))[0], what = sure.length ? a(snWords(typed?.type, nova ? 'nova' : 'supernova')) : 'a candidate that has not been classified yet', peak = same.find((q) => q.peakMag), by = new Set(same.map(short)).size;
    if (rivals.length) beside(`${sure.length ? `A known ${nova ? 'nova' : 'supernova'}` : 'A reported candidate'}, ${first.name}`, first, rivals);
    else if (past) say('faded', `${first.name}, ${sure.length ? what : 'an unclassified candidate'}, was recorded here in ${start.slice(0, 4)} and should have faded by the date of your image`, first);
    else say('transient', `${sure.length ? 'Already known' : 'Already reported'}: ${first.name}, ${what}${found ? `, found on ${day(found)}` : year && sure.length ? `, first seen in ${year}` : ''}`, first);
    lines.push(`${list(same.map(short), 5)} ${by > 1 ? 'list' : 'lists'} it ${span(first.sep)} from this spot.${peak ? ` The Zwicky survey saw it as bright as magnitude ${peak.peakMag}${peak.peak ? `, on ${day(peak.peak)}` : ''}.` : ''}`);
    if (past) lines.push('If your image shows a bright light here, it may be something else: a new event, a star in the way, or one of the rare supernovae that flare again. Treat it as you would something new.');
    else if (!dated && !nova && age(new Date().toISOString()) > 2) cautions.push(`This one is from ${start.slice(0, 4)} and should have faded since. A bright light here in a recent image may be something else. Add the date of your image to check that.`);
    const also = level === 'faded' && most([...agn, ...V].filter((q) => q.name !== first.name)); if (also) lines.push(`Also at this spot: ${also.name}, ${agn.length ? 'an active galaxy, which flickers all the time' : 'a known variable star'}.`);
    if (dated && found && dated.slice(0, 10) < found) cautions.push('Your image is from before the discovery date. If it shows the object, that is a sighting from before the discovery, and worth reporting.');
  };
  const pulses = V.length ? group(V) : [], lead = pulses.find((q) => q.source === 'AAVSO VSX') || (pulses.length ? most(pulses) : null);

  if (first && !past && !rivals.length) report();
  else if (M.length) {
    const x = M[0]; say('mover', r.hasTime === false ? `A known ${x.type} passed over this spot that day: ${x.name}` : `A known ${x.type} was here at that time: ${x.name}`, x);
    lines.push(`${x.source}${x.also ? ` and ${x.also} place` : ' places'} it ${span(x.sep)} from this spot${r.hasTime === false && x.hour !== null ? ` at about ${String(Math.floor(x.hour) % 24).padStart(2, '0')}:00 UTC` : ''}${x.mag !== null ? `, at magnitude ${x.mag}` : ''}${x.motion ? `, moving ${span(x.motion)} an hour` : ''}. It will be gone from this spot on another night.`);
    if (r.hasTime === false) cautions.push('You gave a date but no time of day. Add the time to be sure that the asteroid was here when the image was taken.');
  } else if (first) report();
  else if (agn.length && !(V.length && agn[0].sep - V[0].sep > margin)) {
    const x = most(group(agn)), quasar = agn.some((q) => q.kind === 'quasar'), by = new Set(agn.map(short)).size; say('active', `This is ${x.name}, ${a(quasar ? 'quasar' : 'active galaxy')}`, x);
    lines.push(`${list(agn.map(short))} ${by > 1 ? 'agree' : 'says so'}. ${quasar ? 'Quasars' : 'The centres of active galaxies'} flicker all the time, so a change in brightness here is expected, and is far more likely than a supernova.`);
    if (T.length) lines.push(`${T[0].name} is a survey’s report of that flickering${T[0].discovered ? ` from ${day(T[0].discovered)}` : ''}. Nobody has classified it as anything else.`);
  } else if (lead) {
    const x = lead, vsx = x.source === 'AAVSO VSX' ? x : null, plain = unnamed(x), other = pulses.find((q) => q.source === 'SIMBAD' && q.name.toLowerCase() !== x.name.toLowerCase() && !(apart(q, x) > 0.4)), lo = vsx?.min, amp = lo?.match(/^\(([\d.]+)\)/), kind = !vsx && pulses.map((q) => q.type?.match(/\((.+)\)/)?.[1]).find(Boolean), rough = maybe.find((q) => q.source === 'AAVSO VSX'), steady = closer(pulses[0], [...S, ...solid]), called = `${plain && !vsx ? 'listed by Gaia' : x.name}${other ? ` (${other.name})` : ''}`;
    if (steady.length) {
      beside(`A known variable star, ${called}`, x, steady);
      // An old entry can have a rough position. If nothing else is catalogued where it points, it may well mean the star nearby.
      if (pulses.every((q) => q.source === 'AAVSO VSX') && ![...S, ...solid].some((q) => apart(q, x) < 0.6)) lines.push('Nothing else is catalogued at the variable’s own position, so its entry may be a rough position for the nearer star. Compare the brightness to tell.');
    } else say('variable', plain && vsx ? 'This is a known variable star that has only a catalogue number' : plain ? `This is a star that Gaia lists as variable${kind ? ` (${kind})` : ''}` : `This is ${called}, a known variable star${kind ? ` (${kind})` : ''}`, x);
    if (vsx) lines.push(`AAVSO’s index lists it ${span(vsx.sep)} from this spot${vsx.code ? ` as class ${vsx.code}` : ''}${vsx.max ? amp ? `, at magnitude ${vsx.max} and varying by ${amp[1]} magnitudes` : lo ? `, ranging from magnitude ${vsx.max} to ${lo}` : `, at magnitude ${vsx.max} when brightest` : ''}${vsx.period ? `, with a period of ${vsx.period} days` : ''}. A change inside that range is expected.`);
    else lines.push(`${list(pulses.map(short))} ${new Set(pulses.map(short)).size > 1 ? 'list' : 'lists'} it as variable${failed.includes('AAVSO VSX') ? '.' : rough ? `. AAVSO’s index has it as ${rough.name}, only suspected of varying, so good measurements would help.` : ', but AAVSO’s index does not have it at this position. Search there by name before calling its behaviour new.'}`);
    if (T.length) lines.push(`${T[0].name} is a survey’s report of this star.`);
  } else if (core.length) {
    const x = most(core); say('galaxy', `This is the centre of ${x.name}, a galaxy`, x);
    lines.push(`${x.source} places its centre ${span(x.sep)} from this spot. Supernovae do go off near centres, but so do harmless flickers of the galaxy’s own black hole, so note how far from the centre your change is.`);
  } else if (alert && (!S.length || often)) {
    const star = gaia || S[0]; say('seen', star ? `A catalogued star here has been seen changing ${alert.detections} times, but it is not listed as a variable` : `A survey has seen something change here (${alert.name}), but it has no supernova name in the lists checked`, alert);
    lines.push(`${raised(alert)} raised ${alert.detections} alerts here between ${day(alert.first)} and ${day(alert.last)}, according to ${alert.source}.${star ? ` The star is ${star.name}${star.gmag ? `, magnitude ${star.gmag}` : ''}.` : ' It may have been reported to the Transient Name Server without a classification, so search there next.'}`);
  } else if (maybe.length) {
    const x = most(maybe); say('suspected', `This is ${x.name}, a star suspected of varying`, x);
    lines.push(`${x.source} lists the suspicion ${span(x.sep)} from this spot${x.max ? `, at magnitude ${x.max}${x.min ? ` to ${x.min}` : ''}` : ''}. Nobody has settled it, so good measurements would help.`);
  } else if (S.length) {
    const at = group(S), x = most(at), g = at.find((q) => q.source === 'Gaia DR3') || at.find((q) => q.gmag), still = at.find((q) => q.constant), m = g?.gmag ? ` of magnitude ${g.gmag}` : ''; say('star', unnamed(x) ? `A catalogued star${m} is here. It is not known to vary` : `This is ${x.name}, a star${m} that is not known to vary`, x);
    if (still) lines.push(`AAVSO’s index says that somebody has checked this star (as ${still.name}) and found its brightness constant.`);
    else if (!failed.includes('AAVSO VSX')) lines.push(`AAVSO’s index has no variable star within ${span(on)} of this spot, and Gaia does not mark this one as variable. If you measured a real change in its brightness, look at its brightness history next.`);
    if (S.filter((q) => q.source === 'Gaia DR3').length > 1) cautions.push('More than one star sits at this spot, so make sure which of them changed.');
  } else if (O.length) {
    const x = most(O); say('listed', `Catalogued as ${x.name} (${x.type || nice(x)}), but not as anything that changes`, x);
    lines.push(`${x.source} lists it ${span(x.sep)} from this spot. No star, variable or supernova is recorded here.`);
  } else if (r.gone?.length) {
    const x = r.gone.toSorted((p, q) => (q.source === 'SIMBAD') - (p.source === 'SIMBAD') || q.pm - p.pm)[0]; say('gone', `Nothing is catalogued here now, but a fast-moving star used to be: ${x.name}`, x);
  } else say('nothing', done ? `Nothing is catalogued within ${span(on)} of this spot${bursts.length ? ` except ${BURST(bursts[0])}, ${bursts[0].name}` : ''}` : 'Nothing found so far', null);

  // What else bears on it.
  if (['active', 'galaxy', 'mover'].includes(level)) { const q = closer(item, [...S, ...(level === 'active' ? [] : V)])[0]; if (q) cautions.push(`${unnamed(q) ? 'A star' : q.name} is nearer to your position, at ${span(q.sep)}, so make sure which of the two you mean.`); }
  if (alert && level === 'star') { const y = Math.round(spell); lines.push(`${raised(alert)} has raised ${alert.detections} alerts on this star ${y > 1 ? `in ${y} years` : `between ${day(alert.first)} and ${day(alert.last)}`} (${alert.name}). Steady stars set off a few by accident, bright ones most of all, so look at its brightness history before you make anything of them.`); }
  // A variable a little further out may be the same star with a rough position in an old list.
  if (['star', 'variable', 'suspected', 'seen'].includes(level)) { const v = bySep((r.variables || []).filter((x) => x.source === 'AAVSO VSX' && x.kind === 'variable star' && x !== item && x.sep > (item?.sep || 0) + margin && x.sep < 5))[0]; if (v && !(level === 'variable' && item.source === 'AAVSO VSX')) lines.push(`AAVSO’s index lists a variable star, ${v.name}, ${span(v.sep)} from this spot. That may be a neighbour, or this star with a rougher position.`); }
  // Only the well-known ones: crowded places hold dozens of small clusters.
  const around = most(O.filter((x) => wide(x) && x !== item && x.papers >= 100)); if (around) lines.push(`${around.name} (${around.type || around.kind}) is centred here too, ${span(around.sep)} from this spot.`);
  if (bursts.length) lines.push(`${cap(BURST(bursts[0]))} was recorded near here: ${bursts[0].name}. Positions of such bursts can be far off, and an ordinary image does not show the burst itself, so this says little about what you found.${/gamma/i.test(bursts[0].type) ? ' The glow left behind fades within days.' : ''}`);
  const gone = r.gone?.toSorted((p, q) => (q.source === 'SIMBAD') - (p.source === 'SIMBAD') || q.pm - p.pm)[0];
  if (gone) lines.push(`${gone.name} crosses the sky at ${(gone.pm / 1000).toFixed(1)}″ a year. It was ${span(gone.was)} from this spot in ${gone.epoch} and is ${span(gone.sep)} away at the date of your image. If an older image shows a star here and a newer one does not, this is why.`);
  const quick = [...S, ...V].filter((x) => x.pm > 500).sort((p, q) => (q.source === 'SIMBAD') - (p.source === 'SIMBAD'))[0];
  if (quick) lines.push(`${/^Gaia/.test(quick.name) ? 'The star here' : quick.name} moves ${(quick.pm / 1000).toFixed(1)}″ a year${dated ? '' : `, and was at this spot in about ${Math.round(quick.year)}`}, so it can seem to vanish from one image and appear in another.`);
  const host = (r.galaxies || []).filter((g) => g.name !== name && !(core.length + agn.length && g.sep <= on)).slice(0, 2); for (const g of host) if (g.depth <= 1 || g === host[0]) lines.push(`This spot is ${g.depth <= 1 ? 'inside' : 'just beyond the catalogued edge of'} ${/Cloud$/.test(g.name) ? 'the ' : ''}${g.name}, ${span(g.sep)} from its centre.${['nothing', 'seen'].includes(level) && g.depth <= 1 && !mute ? ' A new point of light on a galaxy is how supernovae are found.' : ''}`);
  if (alert && !['seen', 'nothing', 'star'].includes(level)) lines.push(`${raised(alert)} has raised ${alert.detections} alerts at this spot (${alert.name}), the last on ${day(alert.last)}.`);
  if (['nothing', 'gone'].includes(level) && done) {
    const near = [...(r.stars || []), ...(r.variables || []), ...(r.transients || []), ...(r.objects || [])].filter((x) => x.sep > on && x.source !== 'NED' && x.kind !== 'burst').sort((p, q) => p.sep - q.sep), wider = (r.nearby || []).filter((x) => !x.loose).length;
    if (near.length) lines.push(`The nearest entries are neighbours: ${list(near.slice(0, 3).map((x) => `${x.name}${x.gmag ? ` (magnitude ${x.gmag})` : ''}, ${span(x.sep)} away`), 3)}. Unless your position could be that far off, none of them is your object.`);
    if (dated && !failed.includes('IMCCE SkyBoT')) lines.push(`No asteroid or comet with a well-known orbit was at this spot${r.hasTime === false ? ' that day' : ' at that time'}${wider ? `. ${wider} ${wider === 1 ? 'was' : 'were'} within ${span(r.within)}` : ''}.`);
    if (level === 'nothing') lines.push('Gaia lists most stars between about magnitudes 3 and 20, but misses some in crowded places and beside bright stars. An empty answer makes this worth a second look. It does not make it a discovery.');
  }
  if (r.loose) cautions.push(`${r.loose} ${r.loose === 1 ? 'asteroid with a poorly known orbit is' : 'asteroids with poorly known orbits are'} listed near here and may be somewhere else entirely, so ${r.loose === 1 ? 'it was' : 'they were'} not counted.`);
  if ((r.objects?.length || 0) + (r.stars?.length || 0) > 12) cautions.push(`This is a crowded place, with ${r.objects.length + r.stars.length} catalogue entries inside ${span(radius)}. Be sure which one you mean.`);
  // What was not asked, and what follows from that. A named supernova, an asteroid, a quasar or a variable already explains the spot.
  const open = !['transient', 'mover', 'active', 'variable'].includes(level), asteroids = dated && failed.includes('IMCCE SkyBoT');
  if (mute && open) cautions.push('None of the services that list new supernovae could be asked about this spot, so a new one here would not show up in this answer.');
  if (failed.length) cautions.push(`Not checked, because the service did not answer: ${list(failed, 12)}.`);
  if (blind.length && open) cautions.push(`Not checked, because ${blind.length > 1 ? 'they cannot' : 'it cannot'} see this part of the sky: ${list(blind, 12)}.`);
  const must = ['SIMBAD', 'Gaia DR3', 'AAVSO VSX'].filter((n) => failed.includes(n));
  if (must.length && ['nothing', 'star', 'listed', 'gone'].includes(level)) { text = `Cannot say yet, because ${list(must)} did not answer. ${level !== 'nothing' ? `So far: ${text}` : mute ? 'Nothing that lists new supernovae could be asked either' : 'The others found nothing here'}`; level = 'incomplete'; }
  else if (level === 'nothing' && mute) { text = `No star or galaxy is catalogued within ${span(on)} of this spot, but nothing that lists new supernovae could be asked${asteroids ? ', and asteroids could not be checked' : ''}`; level = 'incomplete'; }
  else if (level === 'nothing' && asteroids) { text = `Nothing fixed is catalogued within ${span(on)} of this spot, but asteroids could not be checked`; level = 'incomplete'; }
  return { known: !['faded', 'nothing', 'incomplete'].includes(level), text, level, lines, cautions, name, item };
}
