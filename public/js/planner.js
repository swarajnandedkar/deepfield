// When can an observatory see a target? Altitude through one night, with twilight, the Moon and pointing limits.
import { h, fill, api, n, store } from './dom.js';
import { altaz, sun, moon, airmass, separation, lst, hms, dms } from './astro.js';
import { plot, table, INK } from './charts.js';
import { PLACES, RADIO_PLACES } from './surveys.js';

// name, latitude, longitude, time zone, radio?, lowest altitude it can point to, note
const SITES = {
  gmrt: ['GMRT, Khodad, India', 19.0965, 74.0497, 'Asia/Kolkata', true, 17], hanle: ['Indian Astronomical Observatory, Hanle', 32.7794, 78.9642, 'Asia/Kolkata', false, 20], devasthal: ['Devasthal Observatory, India', 29.3609, 79.6841, 'Asia/Kolkata', false, 20], kavalur: ['Vainu Bappu Observatory, Kavalur', 12.5767, 78.8267, 'Asia/Kolkata', false, 20],
  vla: ['VLA, New Mexico', 34.0784, -107.6184, 'America/Denver', true, 8], gbt: ['Green Bank Telescope', 38.4331, -79.8398, 'America/New_York', true, 5], lofar: ['LOFAR core, Netherlands', 52.9088, 6.8670, 'Europe/Amsterdam', true, 30], effelsberg: ['Effelsberg, Germany', 50.5247, 6.8828, 'Europe/Berlin', true, 8], fast: ['FAST, China', 25.6529, 106.8566, 'Asia/Shanghai', true, 50], meerkat: ['MeerKAT, South Africa', -30.713, 21.443, 'Africa/Johannesburg', true, 15], askap: ['ASKAP, Australia', -26.697, 116.631, 'Australia/Perth', true, 15], alma: ['ALMA, Chile', -23.0193, -67.7532, 'America/Santiago', true, 20],
  paranal: ['VLT, Cerro Paranal', -24.6275, -70.4044, 'America/Santiago', false, 20], pachon: ['Rubin and Gemini South, Cerro Pachón', -30.2407, -70.7366, 'America/Santiago', false, 20], maunakea: ['Keck and Gemini North, Maunakea', 19.826, -155.4747, 'Pacific/Honolulu', false, 20], lapalma: ['La Palma', 28.7606, -17.8816, 'Atlantic/Canary', false, 20],
};
const HOUR = 36e5;
const parts = (ms, tz) => Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(ms).map((p) => [p.type, p.value]));
/** The instant when a site's clocks read noon on the given date. */
export function noonAt(date, tz) { const want = Date.parse(`${date}T12:00:00Z`); let t = want; for (let i = 0; i < 2; i++) { const p = parts(t, tz); t += want - Date.UTC(+p.year, p.month - 1, +p.day, +p.hour, +p.minute); } return t; }

export function show(root, params) {
  const saved = store.get('site', 'gmrt'), today = (tz) => { const p = parts(Date.now(), tz); return `${p.year}-${p.month}-${p.day}`; };
  const s = { site: SITES[saved] ? saved : 'gmrt', target: { name: 'Cygnus A', ra: 299.8682, dec: 40.7339 }, date: null, own: store.get('ownsite', null) };
  const out = h('div', { class: 'out' }), name = h('input', { type: 'search', id: 'pt', 'aria-label': 'Target', placeholder: 'Object name or coordinates' }), msg = h('p', { class: 'err', role: 'alert' }), date = h('input', { type: 'date', id: 'pd', onchange: () => { s.date = date.value || null; draw(); } }), sites = h('select', { id: 'ps', onchange: () => (sites.value === 'own' && !s.own ? locate() : (s.site = sites.value, store.set('site', s.site), draw())) });
  const get = () => (s.site === 'own' && s.own ? ['Your location', s.own[0], s.own[1], Intl.DateTimeFormat().resolvedOptions().timeZone, false, 20] : SITES[s.site] || SITES.gmrt);
  root.append(h('section', { class: 'page' }, h('h1', null, 'Planner'), h('p', { class: 'lede' }, 'When an observatory can see your target, with twilight, the Moon and the telescope’s own pointing limit.'),
    h('form', { class: 'find', onsubmit: async (e) => { e.preventDefault(); const q = name.value.trim(); if (!q) return; msg.textContent = ''; const known = [...PLACES, ...RADIO_PLACES].find((p) => p.name.toLowerCase() === q.toLowerCase()); try { const t = known || await api('resolve', { q }); set({ name: known ? t.name : t.type === 'Position' ? t.name : q, ra: t.ra, dec: t.dec }); } catch (x) { msg.textContent = `${x.message}.`; } } }, h('label', null, 'Target', name), h('button', { class: 'btn' }, 'Set target'), h('label', null, 'Observatory', sites), h('label', null, 'Night of', date)), msg, out));
  const set = (t) => { location.hash = `#/planner?${new URLSearchParams({ t: t.name, ra: +t.ra.toFixed(5), dec: +t.dec.toFixed(5) })}`; };
  function locate() { msg.textContent = 'Asking your browser for a location…'; navigator.geolocation?.getCurrentPosition((p) => { s.own = [+p.coords.latitude.toFixed(2), +p.coords.longitude.toFixed(2)]; store.set('ownsite', s.own); s.site = 'own'; store.set('site', 'own'); msg.textContent = ''; draw(); }, () => { msg.textContent = 'No location was shared, so pick an observatory instead.'; sites.value = s.site; }); }
  function read(p) { const ra = Number(p.get('ra')), dec = Number(p.get('dec')); if (p.has('ra') && ra >= 0 && ra <= 360 && Math.abs(dec) <= 90) s.target = { name: p.get('t') || 'Target', ra, dec }; name.value = s.target.name; }

  function draw() {
    const [label, lat, lon, tz, radio, floor] = get(), t = s.target, day = s.date || today(tz), t0 = noonAt(day, tz), step = 10 * 60e3;
    if (!date.value) date.value = day;
    fill(sites, h('optgroup', { label: 'Radio' }, Object.entries(SITES).filter(([, x]) => x[4]).map(([k, x]) => h('option', { value: k, selected: k === s.site }, x[0]))), h('optgroup', { label: 'Optical and infrared' }, Object.entries(SITES).filter(([, x]) => !x[4]).map(([k, x]) => h('option', { value: k, selected: k === s.site }, x[0]))), h('option', { value: 'own', selected: s.site === 'own' }, s.own ? 'Your location' : 'Use my location'));
    const clock = (ms) => { const p = parts(ms, tz); return `${p.hour}:${p.minute}`; }, hour = (ms) => (ms - t0) / HOUR;
    const rows = Array.from({ length: 145 }, (_, i) => { const ms = t0 + i * step, m = moon(ms); return { ms, alt: altaz(t.ra, t.dec, ms, lat, lon).alt, moon: altaz(m.ra, m.dec, ms, lat, lon).alt, sun: altaz(sun(ms).ra, sun(ms).dec, ms, lat, lon).alt }; });
    const good = (r) => r.alt >= floor && (radio || r.sun <= -18), spans = (test) => { const g = []; for (const r of rows) { if (test(r)) { const l = g.at(-1); if (l && r.ms - l[1] <= step) l[1] = r.ms; else g.push([r.ms, r.ms]); } } return g; };
    const windows = spans(good), dark = spans((r) => r.sun <= -18), dusk = spans((r) => r.sun <= 0), peak = rows.reduce((a, b) => (b.alt > a.alt ? b : a)), mid = moon(t0 + 12 * HOUR), sep = separation(t, mid), total = windows.reduce((a, [x, y]) => a + (y - x), 0) / HOUR, best = rows.filter(good).reduce((a, b) => (!a || b.alt > a.alt ? b : a), null), max = 90 - Math.abs(lat - t.dec);
    const hhmm = (x) => `${Math.floor(x)} h ${Math.round((x % 1) * 60)} min`;
    fill(out, h('div', { class: 'verdict' }, h('h2', null, max < floor ? `${t.name} never rises high enough at ${label.split(',')[0]}` : total ? `${t.name} is observable for ${hhmm(total)}` : `${t.name} is not observable this night`),
      h('p', { class: 'body' }, max < floor ? `It peaks at ${Math.max(-90, max).toFixed(0)}°, and the telescope needs at least ${floor}°.` : total ? `${windows.map(([a, b]) => (b - a >= 23.8 * HOUR ? 'All day and night' : `${clock(a)} to ${clock(b)}`)).join(', then ')} local time. Best at ${clock(best.ms)}, ${best.alt.toFixed(0)}° up${radio ? '' : `, airmass ${airmass(best.alt).toFixed(2)}`}.` : radio ? `It stays below the ${floor}° limit.` : `It is above ${floor}° only in daylight or twilight. Try another date.`),
      radio && h('p', { class: 'dim' }, 'Radio telescopes work day and night, so daylight does not count against the target.')),
    plot({ title: `Altitude of ${t.name} from ${label}`, height: 340, cross: true, caption: `Altitude at ${label}, noon to noon`, x: { domain: [0, 24], label: `Local time (${tz.split('/')[1].replace('_', ' ')})`, ticks: Array.from({ length: 9 }, (_, i) => [i * 3, clock(t0 + i * 3 * HOUR)]), tip: (v) => clock(t0 + v * HOUR) }, y: { domain: [0, 90], label: 'Altitude (degrees)', ticks: [0, 15, 30, 45, 60, 75, 90].map((v) => [v, String(v)]) },
      shade: [...(dusk.map(([a, b]) => ({ from: hour(a), to: hour(b), opacity: 0.05 }))), ...(dark.map(([a, b]) => ({ from: hour(a), to: hour(b), opacity: 0.06 })))], refs: [{ y: floor, label: `Lowest pointing, ${floor}°` }],
      series: [{ name: t.name, color: INK.a, kind: 'line', pts: rows.map((r) => [hour(r.ms), r.alt]), tip: (p) => [`${p[1].toFixed(0)}°`, t.name] }, { name: `Moon, ${Math.round(mid.lit * 100)}% lit`, color: INK.b, kind: 'line', dash: true, pts: rows.map((r) => [hour(r.ms), r.moon]), tip: (p) => [`${p[1].toFixed(0)}°`, 'Moon'] }] }),
    h('p', { class: 'dim' }, 'Lighter bands are night; the lightest is full astronomical darkness, with the Sun more than 18° down.'),
    h('dl', { class: 'big four' }, [['Highest point', `${peak.alt.toFixed(0)}° at ${clock(peak.ms)}`], ['Distance from the Moon', `${sep.toFixed(0)}°`], ['Full darkness', dark.length ? `${clock(dark[0][0])} to ${clock(dark.at(-1)[1])}` : 'None'], ['Sidereal time at midnight', hms(lst(t0 + 12 * HOUR, lon), 0).slice(0, 7)]].map(([k, v]) => h('div', null, h('dt', null, k), h('dd', null, v)))),
    table(['Local time', 'UTC', 'Altitude', 'Azimuth', 'Airmass', 'Sun altitude', 'Moon altitude'], rows.filter((_, i) => i % 6 === 0).map((r) => [clock(r.ms), new Date(r.ms).toISOString().slice(11, 16), `${r.alt.toFixed(1)}°`, `${altaz(t.ra, t.dec, r.ms, lat, lon).az.toFixed(0)}°`, airmass(r.alt)?.toFixed(2), `${r.sun.toFixed(0)}°`, `${r.moon.toFixed(0)}°`]), 'Hour by hour'),
    h('div', { class: 'row' }, h('a', { class: 'btn', href: `#/sky?${new URLSearchParams({ t: t.name, ra: t.ra, dec: t.dec, fov: 0.5 })}` }, 'See it in the sky')), h('p', { class: 'dim' }, `Target at ${hms(t.ra)}, ${dms(t.dec)}. Refraction and the horizon profile are not included.`));
  }
  read(params); draw();
  return { update(p) { read(p); draw(); } };
}
