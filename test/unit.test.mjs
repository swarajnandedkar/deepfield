import test from 'node:test';
import assert from 'node:assert/strict';
import { votable, csv, vizier, tapRows, stripTags } from '../lib/parse.mjs';
import { box, outline, separation, mjdToIso, race } from '../lib/util.mjs';
import { group, observe, latest, astrosat } from '../lib/archives.mjs';
import { parseDsn, MISSIONS } from '../lib/missions.mjs';
import { parseGallery, parseIsro } from '../lib/images.mjs';
import { parseCoords, handle } from '../lib/api.mjs';
import { planets } from '../public/js/orbits.js';

test('decodes HEASARC binary VOTables', () => {
  const s = Buffer.from('Crab'), b = Buffer.alloc(4 + 4 + 8 + 8);
  b.writeInt32BE(4, 0); s.copy(b, 4); b.writeDoubleBE(83.63, 8); b.writeDoubleBE(NaN, 16);
  const xml = `<VOTABLE><TABLE><FIELD datatype="char" arraysize="*" name="name"/><FIELD datatype="double" name="ra"/><FIELD datatype="double" name="time"/><DATA><BINARY><STREAM encoding="base64">${b.toString('base64')}</STREAM></BINARY></DATA></TABLE></VOTABLE>`;
  assert.deepEqual(votable(xml), [{ name: 'Crab', ra: 83.63, time: null }]);
  assert.throws(() => votable('<INFO name="QUERY_STATUS" value="ERROR">Unsupported format</INFO>'), /Unsupported format/);
});
test('reads CSV, TAP JSON and VizieR TSV', () => {
  assert.deepEqual(csv('a,b\n1,"x, ""y"""\n'), [{ a: '1', b: 'x, "y"' }]);
  assert.deepEqual(tapRows({ metadata: [{ name: 'a' }], data: [[1]] }), [{ a: 1 }]);
  assert.deepEqual(vizier('#note\nUID\tMag\n \tmag\n---\t---\nT1_2 \t 21.4\n'), [{ UID: 'T1_2', Mag: '21.4' }]);
});
test('box search wraps at RA 0 and covers the poles', () => {
  assert.match(box('ra', 'dec', 0.1, 0, 0.5), /ra >= 359\.(6|59)\d+ or ra <= 0\.6/);
  assert.match(box('ra', 'dec', 359.9, 0, 0.5), /or ra <= 0\.4/);
  assert.doesNotMatch(box('ra', 'dec', 10, 89.9, 0.5), /ra (between|>=)/);
});
test('footprints survive the archives’ different spellings', () => {
  assert.deepEqual(outline('POLYGON J2000 10 20 11 20 11 21 10 21'), [{ polygon: [[10, 20], [11, 20], [11, 21], [10, 21]] }]);
  assert.deepEqual(outline('CIRCLE ICRS 5 6 0.1'), [{ circle: [5, 6, 0.1] }]);
  assert.equal(outline('Polygon ICRS 1 2 3 4 5 6 Polygon ICRS 7 8 9 10 11 13').length, 2);
  assert.equal(outline('POSITION J2000 1 2'), null);
  const many = `POLYGON ${Array.from({ length: 900 }, (_, i) => `${10 + Math.cos(i / 143)} ${Math.sin(i / 143)}`).join(' ')}`;
  assert.ok(outline(many)[0].polygon.length <= 40);
});
test('angles and dates', () => {
  assert.ok(Math.abs(separation(359.9, 0, 0.1, 0) - 0.2) < 1e-9);
  assert.equal(mjdToIso(51544.5), '2000-01-01T12:00:00');
  assert.equal(mjdToIso(null), null);
});
test('race returns the first success and reports a failure only when all fail', async () => {
  assert.equal(await race([async () => { throw new Error('a'); }, async () => 2], 5), 2);
  await assert.rejects(race([async () => { throw new Error('a'); }], 5), /a/);
  // A failure starts the next candidate at once instead of waiting out the gap.
  const t = Date.now();
  assert.equal(await race([async () => { throw new Error('a'); }, async () => 'b'], 400), 'b');
  assert.ok(Date.now() - t < 200);
  // While the first is still working, the second waits its turn.
  let started = false;
  assert.equal(await race([async () => { await new Promise((r) => { setTimeout(r, 20); }); return 1; }, async () => { started = true; return 2; }], 300), 1);
  assert.equal(started, false);
});
test('groups detector rows into one pointing', () => {
  const g = group([{ id: 'a1', group: 'a', preview: null }, { id: 'a2', group: 'a', preview: 'p' }, { id: 'b' }]);
  assert.equal(g.length, 2); assert.equal(g[0].count, 2); assert.equal(g[0].preview, 'p'); assert.ok(!('group' in g[0]));
});
test('understands coordinates in degrees and sexagesimal', () => {
  assert.deepEqual(parseCoords('10.68, +41.27'), { ra: 10.68, dec: 41.27 });
  const c = parseCoords('00:42:44.3 -41:16:09');
  assert.ok(Math.abs(c.ra - 10.6846) < 1e-3 && Math.abs(c.dec + 41.2692) < 1e-3);
  assert.equal(parseCoords('M 31'), null); assert.equal(parseCoords('400 10'), null);
});
test('reads the Deep Space Network feed', () => {
  const d = parseDsn('<dsn><station name="mdscc" friendlyName="Madrid" timeUTC="1798659151000"/><dish name="DSS63" azimuthAngle="1" elevationAngle="2" activity="TT&amp;C"><downSignal active="true" signalType="data" dataRate="160" band="X" spacecraft="VGR1" spacecraftID="-31"/><target name="VGR1" id="31" rtlt="-1"/></dish></dsn>', { vgr1: 'Voyager 1' });
  assert.equal(d.dishes[0].station, 'Madrid'); assert.equal(d.dishes[0].targets[0].id, -31); assert.equal(d.dishes[0].targets[0].name, 'Voyager 1'); assert.equal(d.dishes[0].signals[0].rate, 160);
});
test('reads agency galleries', () => {
  const g = parseGallery("var images = [ { id: 'x1', title: 'Thor\\'s Helmet', width: 10, height: 20, src: 'https://cdn.eso.org/images/thumb300y/x1.jpg', url: '/public/images/x1/', potw: '' }, ];", 'https://www.eso.org');
  assert.equal(g[0].title, "Thor's Helmet"); assert.equal(g[0].page, 'https://www.eso.org/public/images/x1/');
  const i = parseIsro('<a class="gallery-lightbox" href="/media_isro/image/a b.png" title="Vikram &amp; Pragyan"><img src="/media_isro/image/a b.png" title="CH3"></a><img src="/media_isro/image/icon/pdficons.gif">', 'Chandrayaan-3', 'p.html');
  assert.equal(i.length, 1); assert.equal(i[0].title, 'Vikram & Pragyan'); assert.equal(i[0].full, 'https://www.isro.gov.in/media_isro/image/a%20b.png');
  assert.equal(stripTags('<p>a<br>b</p>'), 'a b');
});
test('planet positions match JPL Horizons for Earth on 2026-12-30', () => {
  const e = planets((2461405.3 - 2440587.5) * 864e5).Earth, r = Math.hypot(...e);
  assert.ok(r > 0.9832 && r < 0.9836, `r=${r}`);
  assert.ok(Math.abs((Math.atan2(e[1], e[0]) * 180) / Math.PI - 98.9) < 0.6);
});
test('missions have unique ids and secure links', () => {
  assert.equal(new Set(MISSIONS.map((m) => m.id)).size, MISSIONS.length);
  for (const m of MISSIONS) { assert.match(m.url, /^https:/); assert.match(m.launch, /^\d{4}-\d\d-\d\d$/); }
});
test('AstroSat snapshot is complete and searchable', async () => {
  const { fields, buf } = await astrosat();
  const count = (s) => fields.filter((f) => f.set === s).reduce((n, f) => n + f.n, 0);
  assert.equal(count('dr1'), 420363); assert.equal(count('m31'), 74907); assert.equal(buf.length, (420363 + 74907) * 16);
  const near = await observe('astrosat', { ra: 62.45305, dec: 16.80189, r: 0.01 });
  const hit = near.rows.find((r) => r.id === 'T01_057T01_21');
  assert.ok(hit); assert.equal(hit.mag, 21.179); assert.equal(hit.filter, 'NUVB13');
  assert.ok((await observe('astrosat', { ra: 10.6847, dec: 41.2688, r: 0.05 })).rows.length > 0, 'Andromeda');
  assert.equal((await latest('astrosat', 0)).rows.length, 60);
});
test('the API rejects bad input without calling anyone', async () => {
  const ask = async (p, init) => { const r = await handle(new Request(`http://x/api/${p}`, init)); return [r.status, await r.json()]; };
  assert.equal((await ask('observe?archive=jwst&ra=999&dec=0'))[0], 400);
  assert.equal((await ask('observe?archive=nope&ra=1&dec=0'))[0], 400);
  assert.equal((await ask('observe?archive=jwst&dec=0'))[0], 400);
  assert.equal((await ask('caption?source=webb&id=../../etc'))[0], 200);
  assert.equal((await ask('constructor'))[0], 404);
  assert.equal((await ask('frames?mission=Voyager&from=yesterday'))[0], 400);
  assert.equal((await ask('dsn', { method: 'POST' }))[0], 405);
});
