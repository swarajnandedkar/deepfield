// The watch list: what is due, which images are compared, what is kept or set aside, and a whole check against stand-in answers. Offline.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tidyPlaces, parseImport, same, due, inWindow, choosePair, sift, siftAlerts, mergeFinds, groupFinds, counted, newsText, mark, classWords, checkPlace, STARTERS } from '../public/js/watch.js';
import { tiles, apart, comparePlace } from '../public/js/watch-worker.js';

const at = { ra: 210.8023, dec: 54.349 }, DEG = Math.PI / 180;
test('places from a file are checked, trimmed and never doubled', () => {
  const l = tidyPlaces([{ name: 'M 101', ...at, width: 12 }, { name: 'again', ra: 210.8025, dec: 54.349, width: 12 }, { name: 'closer', ...at, width: 3 }, { name: 'bad', ra: 'x', dec: 1 }, { ra: 10, dec: -99 }, null, { ra: 360, dec: 5, width: 900, last: 'never', name: 'a'.repeat(200) }]);
  assert.deepEqual(l.map((p) => p.name.slice(0, 6)), ['M 101', 'closer', 'aaaaaa']); assert.equal(l[2].width, 60); assert.equal(l[2].ra, 0); assert.equal(l[2].last, null); assert.equal(l[2].name.length, 80); assert.match(l[0].id, /^\w{4,20}$/);
  assert.equal(tidyPlaces('nonsense').length, 0); assert.equal(same(l[0], l[1]), false); assert.equal(tidyPlaces(Array.from({ length: 90 }, (_, i) => ({ ra: i, dec: 0 }))).length, 60);
  assert.equal(parseImport(JSON.stringify({ deepfield: 'watch list', places: [{ name: 'M 51', ra: 202.4696, dec: 47.1952, width: 12 }] }))[0].name, 'M 51'); assert.throws(() => parseImport('hello'), /not a watch list/); assert.throws(() => parseImport('{"places":[]}'), /No places/); assert.equal(tidyPlaces(STARTERS).length, STARTERS.length);
});
test('only places checked too long ago are due, the longest ago first', () => {
  const now = Date.parse('2026-12-31T12:00:00Z'), p = (id, last) => ({ id, last }); assert.deepEqual(due([p('a', '2026-12-31T06:00:00Z'), p('b', '2026-12-29T00:00:00Z'), p('c', null)], 24, now).map((x) => x.id), ['c', 'b']); assert.deepEqual(due([p('c', null)], 0, now), []);
});
const img = (id, date, family = 'red', res = 2) => ({ id: `ztf:${id}`, date, family, res, from: +date.slice(0, 4), telescope: 'Zwicky Transient Facility' });
test('the comparison takes the colour with the newest night and an older image from before the last check', () => {
  const nights = [img('r1', '2023-05-03'), img('b1', '2023-05-25', 'blue'), img('b2', '2023-05-29', 'blue', 2.5), img('i', '2023-05-25', 'nir')], yearly = [img('B22', '2022-05-16', 'blue'), img('B23', '2023-04-22', 'blue'), img('R22', '2022-07-15'), img('B26', '2026-01-20', 'blue')], c = choosePair(inWindow(nights, '2023-05-01', '2023-06-01'), yearly, '2023-05-01');
  assert.equal(c.family, 'blue'); assert.deepEqual(c.fresh.map((e) => e.date), ['2023-05-29', '2023-05-25']); assert.deepEqual(c.older.map((e) => e.date), ['2023-04-22', '2022-05-16']);
  assert.equal(choosePair([img('x', '2023-05-03')], [img('y', '2023-04-28')]), null);   // three weeks apart at least
  assert.equal(choosePair([img('a', '2026-05-10', 'red', 4.4), img('b', '2026-05-06', 'red', 2)], [img('o', '2025-05-10')]).fresh[0].date, '2026-05-06');   // a sharper night of the same week goes first
  assert.equal(choosePair([], yearly), null); assert.equal(inWindow([img('a', '2023-05-01'), img('b', '2023-06-01'), { id: 'merged', date: null }], '2023-05-01', '2023-06-01').length, 1);
});
test('camera hits and changes that a second night does not show are set aside', () => {
  const r = sift([{ kind: 'new', sharp: true, nights: 1, snr: 90 }, { kind: 'new', sharp: false, nights: 1, snr: 20 }, { kind: 'new', sharp: false, nights: 2, snr: 15 }, { kind: 'brighter', nights: 1, snr: 50 }, { kind: 'gone', nights: null, snr: 50 }, { kind: 'fainter', nights: 2, snr: 5 }]);
  assert.deepEqual(r.keep.map((i) => [i.kind, i.nights, i.snr]), [['new', 2, 15], ['fainter', 2, 5], ['new', 1, 20]]); assert.deepEqual(r.aside, { sharp: 1, once: 2 });
  const a = siftAlerts([{ id: 'a', fresh: true, class: 'bogus', detections: 1 }, { id: 'b', fresh: true, class: 'SNII', detections: 9 }, { id: 'c', fresh: true, detections: 1 }, { id: 'd', fresh: false }]); assert.deepEqual([a.tell.length, a.junk.length, a.active.length], [2, 1, 1]);
  assert.match(classWords({ class: 'SNII', probability: 0.17 }), /ALeRCE’s classifier, a computer program.*only 17% sure/); assert.match(classWords({}), /not settled/);
});
test('findings: merged by spot, told once, dismissed for good, and counted once for each spot', () => {
  const f = (id, kind, x = {}) => ({ id, place: 'p', kind, ra: 210.9107, dec: 54.3117, found: '2026-12-01T00:00:00Z', text: id, ...x }), first = mergeFinds([], [f('alert:1:p', 'alert'), f('change:p:1', 'change', { ra: 210.9108 }), f('images:p', 'images', { news: true, count: 3, by: 'the X', newest: '2026-11-01' })]);
  assert.equal(first.added.length, 3); assert.equal(counted(first.list), 1); assert.equal(groupFinds(first.list).length, 2);
  // The same change measured half an arcsecond away is the same change, and new images add up.
  const again = mergeFinds(first.list, [f('change:p:2', 'change', { ra: 210.9109, found: '2026-12-09T00:00:00Z' }), f('images:p', 'images', { news: true, count: 2, by: 'the X', newest: '2026-12-08' })]); assert.equal(again.added.length, 0); assert.equal(again.list.length, 3); assert.match(again.list.find((x) => x.news).text, /^5 new images from the X/); assert.equal(again.list.find((x) => x.kind === 'change').found, '2026-12-01T00:00:00Z');
  const gone = mergeFinds([], [f('change:p:3', 'change'), f('images:p', 'images', { news: true, count: 1 })], [f('change:p:1', 'change')]); assert.deepEqual(gone.added.map((x) => x.kind), ['images']); assert.match(newsText({ kind: 'obs', count: 1, by: 'Hubble' }), /^1 new observation from Hubble$/); assert.notEqual(mark('a|b'), mark('a|c'));
});
test('a wide place is compared in squares that cover it', () => {
  assert.equal(tiles(at, 12).list.length, 1); assert.equal(tiles(at, 3).width, 8); const t = tiles(at, 40); assert.equal(t.width, 20); assert.equal(t.list.length, 4); assert.ok(Math.abs(apart(t.list[0], t.list[1]) - 600) < 2 && Math.abs(apart(t.list[0], t.list[2]) - 600) < 2);
});

// A field of stars as a camera would record it, 1 arcsecond to a pixel, north up and east left. extra: [[ra, dec, light, sharp]]
let seed = 11; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }, STARS = Array.from({ length: 90 }, () => [(rnd() - 0.5) * 0.2, (rnd() - 0.5) * 0.2, 1500 + 30000 * rnd() ** 3]);
function field(extra = [], S = 760) {
  const data = new Float32Array(S * S), put = (x, y, f, w) => { for (let j = -7; j <= 7; j++) for (let i = -7; i <= 7; i++) { const X = Math.round(x) + i, Y = Math.round(y) + j; if (X >= 0 && Y >= 0 && X < S && Y < S) data[Y * S + X] += (f / (2 * Math.PI * w * w)) * Math.exp(-((X - x) ** 2 + (Y - y) ** 2) / (2 * w * w)); } };
  for (let i = 0; i < data.length; i++) data[i] = 200 + 4 * (rnd() + rnd() + rnd() + rnd() - 2) * 1.7; const pix = (dx, dy) => [S / 2 - 0.5 - dx * 3600, S / 2 - 0.5 + dy * 3600]; for (const [dx, dy, f] of STARS) put(...pix(dx, dy), f, 1.1);
  for (const [ra, dec, f, sharp] of extra) { const [x, y] = pix((ra - at.ra) * Math.cos(at.dec * DEG), dec - at.dec); if (sharp) data[Math.round(y) * S + Math.round(x)] += f; else put(x, y, f, 1.1); }
  return { img: { w: S, h: S, data, header: {}, wcs: { crval: [at.ra, at.dec], crpix: [S / 2 + 0.5, S / 2 + 0.5], cd: [-1 / 3600, 0, 0, 1 / 3600] } }, res: 2.6, linear: true };
}
const SN = [210.9107, 54.3117, 9000], ROCK = [210.7, 54.37, 9000];
test('image comparison: a new star on two nights is kept, an asteroid is marked, and a quiet field gives nothing', async () => {
  const shots = { old: field(), older: field(), n1: field([SN, ROCK, [210.75, 54.33, 9000, true]]), n2: field([SN]), quiet: field() }, get = async (e) => shots[e.id.slice(4)], older = [img('old', '2023-04-22', 'blue'), img('older', '2022-05-16', 'blue')], place = { ra: at.ra, dec: at.dec };
  const r = await comparePlace({ place, width: 12, fresh: [img('n1', '2023-05-29', 'blue'), img('n2', '2023-05-25', 'blue')], older }, { get }); assert.equal(r.a.date, '2023-04-22'); assert.equal(r.second.date, '2023-05-25');
  const near = (q) => r.items.find((i) => apart(i, { ra: q[0], dec: q[1] }) < 2), sn = near(SN), rock = near(ROCK); assert.equal(sn.kind, 'new'); assert.equal(sn.nights, 2); assert.equal(sn.sharp, false); assert.equal(sn.before.z.length, sn.before.n ** 2); assert.equal(rock.nights, 1); const hit = near([210.75, 54.33]); assert.ok(!hit || hit.sharp);
  const kept = sift(r.items); assert.equal(kept.keep[0], sn); assert.ok(kept.keep.length <= 2);
  assert.equal((await comparePlace({ place, width: 12, fresh: [img('quiet', '2023-05-29')], older }, { get })).items.length, 0);
  await assert.rejects(comparePlace({ place, width: 12, fresh: [img('n1', '2023-05-29')], older }, { get: async () => { throw new Error('HTTP 503'); } }), /503/);
});

// ---------- A whole check, with stand-in services ----------

const ALERTS = { items: [{ id: 'ZTF23aaklqou', ra: 210.910686, dec: 54.311667, first: '2023-05-19T07:45:07', last: '2026-02-05T11:53:05', detections: 111, fresh: true, class: 'SNII', probability: 0.17, url: 'https://alerce.online/object/ZTF23aaklqou' }, { id: 'ZTF23bogus', ra: 210.8, dec: 54.3, first: '2023-05-20T07:45:07', last: '2023-05-20T07:45:07', detections: 1, fresh: true, class: 'bogus', probability: 0.9 }, { id: 'ZTF18old', ra: 210.7, dec: 54.3, fresh: false, detections: 60 }], capped: false };
function standIn(asked, over = {}) {
  const answers = { newalerts: () => ALERTS, epochs: (p) => (p.get('source') !== 'ztf' ? { items: [] } : { items: p.get('year') ? [img('n2', '2023-05-25', 'blue'), img('n1', '2023-05-29', 'blue'), img('late', '2023-06-03', 'blue')] : [img('old', '2023-04-22', 'blue')] }), archives: () => [{ id: 'jwst', name: 'James Webb' }, { id: 'hst', name: 'Hubble' }], observe: (p) => (p.get('archive') === 'hst' ? null : { rows: [{ id: 'a', start: '2023-05-14T00:00:00', mission: 'James Webb' }, { id: 'b', start: '2019-01-01T00:00:00', mission: 'James Webb' }, { id: 'c', start: '2023-07-01T00:00:00', mission: 'James Webb' }] }),
    known: () => ({ objects: [], stars: [], variables: [], alerts: [], galaxies: [], gone: [], transients: [{ name: 'SN 2023ixf', kind: 'supernova', type: 'SN II', sep: 0.1, source: 'SIMBAD' }], services: [{ id: 'simbad', name: 'SIMBAD', state: 'ok', found: 1 }] }), bodies: () => ({ movers: [], nearby: [], services: [], notes: [] }), history: () => ({ state: 'ok', series: [] }), ...over };
  return async (u) => { const x = new URL(u, 'http://x'), name = x.pathname.slice(5), d = answers[name]?.(x.searchParams); asked.push(name); return new Response(JSON.stringify(d || { error: 'down' }), { status: d ? 200 : 502 }); };
}
const crop = { z: [0], top: 9, n: 1 }, found = { a: img('old', '2023-04-22', 'blue'), b: img('n1', '2023-05-29', 'blue'), second: img('n2', '2023-05-25', 'blue'), pairs: 58, part: 1, items: [{ kind: 'new', ra: 210.9107, dec: 54.3116, snr: 200, nights: 2, sharp: false, before: crop, after: crop }] };
test('M 101 between 1 May and 1 June 2023: the supernova comes from the alerts and from the images, as one finding', async () => {
  const asked = [], jobs = []; globalThis.fetch = standIn(asked); const [place] = tidyPlaces([{ name: 'M 101', ...at, width: 12 }]);
  const r = await checkPlace(place, { since: '2023-05-01T00:00:00.000Z', until: '2023-06-01T00:00:00.000Z', parts: ['alerts', 'images', 'observations', 'known'], compare: async (j) => { jobs.push(j); return found; } });
  assert.deepEqual(jobs[0].fresh.map((e) => e.date), ['2023-05-29', '2023-05-25']); assert.deepEqual(jobs[0].older.map((e) => e.date), ['2023-04-22']);
  const kinds = r.finds.map((f) => f.kind); assert.deepEqual(kinds, ['alert', 'change', 'images', 'obs'].filter((k) => kinds.includes(k)).sort((a, b) => kinds.indexOf(a) - kinds.indexOf(b))); assert.equal(counted(r.finds), 1);
  const alert = r.finds.find((f) => f.kind === 'alert'), change = r.finds.find((f) => f.kind === 'change'); assert.match(alert.text, /ALeRCE’s classifier/); assert.match(change.known.text, /SN 2023ixf/); assert.match(alert.known.text, /SN 2023ixf/); assert.match(change.text, /shows it too, so it is not a passing asteroid/); assert.match(change.href, /^#\/timeline\?.*a=ztf%3Aold&b=ztf%3An1&y=2023$/);
  assert.equal(r.finds.find((f) => f.kind === 'images').count, 2); assert.equal(r.finds.find((f) => f.kind === 'obs').count, 1); assert.ok(r.lines.some((l) => l.bad && /Hubble/.test(l.text))); assert.ok(r.lines.some((l) => /1 alert seen only once or twice was set aside/.test(l.text))); assert.equal(r.marks.images, '2023-05-29');
  assert.ok(!/—/.test(JSON.stringify([r.finds, r.lines])));
});
test('a known asteroid is set aside, a quiet field finds nothing, and what fails is said', async () => {
  const [place] = tidyPlaces([{ name: 'quiet', ra: 150.1, dec: 2.2, width: 12 }]), opt = { parts: ['alerts', 'images', 'known'], since: '2023-05-01T00:00:00Z', until: '2023-06-01T00:00:00Z' }, once = { ...found, items: [{ ...found.items[0], nights: 1 }] };
  globalThis.fetch = standIn([], { newalerts: () => ({ items: [] }), known: () => ({ objects: [], stars: [], variables: [], alerts: [], galaxies: [], gone: [], transients: [], services: [] }), bodies: () => ({ movers: [{ name: '(5) Astraea', type: 'main-belt asteroid', sep: 0.4, mag: 11, motion: 30, source: 'IMCCE SkyBoT' }], nearby: [], services: [], notes: [], hasTime: true }) });
  const a = await checkPlace(place, { ...opt, compare: async () => once }); assert.equal(counted(a.finds), 0); assert.ok(a.lines.some((l) => /Set aside: 1 known asteroid passing by/.test(l.text)));
  const q = await checkPlace(place, { ...opt, compare: async () => ({ ...found, items: [] }) }); assert.equal(counted(q.finds), 0); assert.ok(q.lines.some((l) => /no possible change/.test(l.text)));
  globalThis.fetch = standIn([], { newalerts: () => null }); const b = await checkPlace(place, { ...opt, compare: async () => { throw new Error('no image within 25 s'); } }); assert.deepEqual(b.lines.filter((l) => l.bad).map((l) => l.k), ['alerts', 'compare']); assert.equal(b.marks.alerts, undefined);
});
test('a watched star in outburst is told once, with its range and how many measurements set it', async () => {
  const day = (iso) => Date.parse(iso) / 864e5 + 40587, T = day('2019-08-24'), points = [...Array.from({ length: 60 }, (_, i) => [T - 400 + i * 5, 17.8 + 0.05 * Math.sin(i), 0.03]), ...Array.from({ length: 14 }, (_, i) => [T - 13 + i, 14.4, 0.02])], [place] = tidyPlaces([{ name: 'V3101 Cyg', ra: 316.0196, dec: 46.5203, width: 3, star: true }]);
  globalThis.fetch = standIn([], { history: (p) => ({ state: 'ok', series: p.get('source') === 'ztf' ? [{ source: 'ZTF data release', band: 'g', points }] : [] }) });
  const r = await checkPlace(place, { parts: ['star'], until: '2019-08-25T00:00:00Z' }), f = r.finds[0]; assert.equal(f.kind, 'star'); assert.match(f.title, /brighter than usual/); assert.match(f.text, /usual range of 17\.\d\d to 17\.\d\d, set by 60 earlier measurements\. All of the last three nights agree/);
  const next = await checkPlace({ ...place, last: '2019-08-23T00:00:00Z', marks: { star: T - 1 } }, { parts: ['star'], until: '2019-08-25T00:00:00Z' }); assert.equal(next.finds[0].id, f.id); const idle = await checkPlace({ ...place, last: '2019-08-25T00:00:00Z', marks: { star: T } }, { parts: ['star'], until: '2019-08-26T00:00:00Z' }); assert.equal(idle.finds.length, 0); assert.match(idle.lines[0].text, /Nothing newer has been published/);
});
