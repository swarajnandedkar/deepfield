import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as astro from '../public/js/astro.js';
import { STOPS, RADIO_STOPS, RADIO_PLACES, PLACES } from '../public/js/surveys.js';
import { parseImport, toRegions, csvRows, labelsOf } from '../public/js/tags.js';
import { toCsv } from '../public/js/charts.js';
import { gather } from '../public/js/object.js';
import { fitsPixels } from '../public/js/tools.js';
import { noonAt } from '../public/js/planner.js';
import { parseSed, parseAtom, tgss, radio, SERVICES, RADIO } from '../lib/workbench.mjs';
import { handle } from '../lib/api.mjs';

const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} is not within ${tol} of ${b}`);

test('Sun, Moon and sidereal time agree with JPL Horizons at GMRT', () => {
  const ms = Date.UTC(2026, 11, 31), lat = 19.0965, lon = 74.0497, s = astro.sun(ms), m = astro.moon(ms);
  near(s.ra, 280.12337, 0.02, 'Sun RA'); near(s.dec, -23.11201, 0.02, 'Sun Dec');
  const a = astro.altaz(s.ra, s.dec, ms, lat, lon); near(a.alt, -22.162, 0.03, 'Sun altitude'); near(a.az, 107.909, 0.03, 'Sun azimuth');
  near(m.ra, 189.532, 1, 'Moon RA'); near(m.dec, -8.768, 1, 'Moon Dec'); near(m.lit, 0.476, 0.01, 'Moon phase');
  near(astro.lst(ms, lon) / 15, 11.56589, 0.001, 'sidereal time');
});
test('coordinates, separations and distances', () => {
  const [l, b] = astro.galactic(266.41681662, -29.00782497); near(l, 359.944, 0.002, 'l'); near(b, -0.046, 0.002, 'b');
  assert.equal(astro.hms(359.999999), '00h 00m 00.0s'); assert.equal(astro.dms(-0.5), '−00° 30′ 00″'); assert.equal(astro.hms(83.6331, 1), '05h 34m 31.9s');
  near(astro.separation({ ra: 0.1, dec: 0 }, { ra: 359.9, dec: 0 }), 0.2, 1e-9, 'wrap'); near(astro.positionAngle({ ra: 10, dec: 0 }, { ra: 11, dec: 0 }), 90, 1e-6, 'east');
  const c = astro.cosmology(1); near(c.comoving, 3396, 10, 'comoving at z=1'); near(c.lookback, 7.94, 0.03, 'lookback at z=1'); assert.equal(astro.cosmology(0), null);
});
test('power-law fit recovers a known spectral index', () => {
  const f = astro.powerLaw([1.5e8, 8.9e8, 1.4e9].map((x) => [x, 3 * (x / 1e9) ** -0.8])); near(f.alpha, -0.8, 1e-9, 'alpha'); near(f.at(1e9), 3, 1e-9, 'flux'); near(f.err, 0, 1e-9, 'error');
  assert.equal(astro.powerLaw([[1e9, 1]]), null); assert.equal(astro.powerLaw([[1.37e9, 1], [1.4e9, 2]]), null, 'too close in frequency to mean anything');
});
test('pieces of one radio source are added up before comparing surveys', () => {
  const lotss = [[8337.7, 7], [95272, 19.2], [1886.7, 30.7]].map(([flux, s]) => ({ flux, sep: s / 3600 })), g = gather(lotss);   // 3C 273 as LoTSS lists it
  near(g.flux, 103609.7, 0.1, 'sum'); assert.equal(g.parts, 2); near(g.sep * 3600, 19.2, 1e-6, 'offset of the brightest'); assert.equal(gather([{ flux: 1, sep: 1 }]), null);
  const mixed = astro.powerLaw([[1.44e8, 8.3], [1.5e8, 115.7], [8.9e8, 63.9], [1.4e9, 55]]), clean = astro.powerLaw([[1.44e8, 103.6], [1.5e8, 115.7], [8.9e8, 63.9], [1.4e9, 55]]);
  assert.ok(mixed.scatter > 0.12, 'mismatched pieces are flagged'); assert.ok(clean.scatter < 0.12); near(clean.alpha, -0.31, 0.04, '3C 273 spectral index');
});
test('local noon is right across time zones', () => {
  assert.equal(new Date(noonAt('2026-12-31', 'Asia/Kolkata')).toISOString(), '2026-12-31T06:30:00.000Z');
  assert.equal(new Date(noonAt('2026-07-01', 'America/Santiago')).toISOString(), '2026-07-01T16:00:00.000Z');
});
test('tags survive a round trip and import from other tools', () => {
  const t = [{ name: 'Lobe, "north"', ra: 10.5, dec: -20.25, labels: ['radio', 'follow up'], note: 'line', made: '2026-12-30T00:00:00Z' }];
  const back = parseImport(csvRows(t)); assert.equal(back[0].name, t[0].name); assert.deepEqual(back[0].labels, t[0].labels); assert.equal(back[0].dec, -20.25);
  assert.deepEqual(parseImport(JSON.stringify(t))[0].labels, t[0].labels);
  assert.match(toRegions(t), /fk5\npoint\(10\.500000,-20\.250000\) # point=circle text=\{.*\} tag=\{radio\} tag=\{follow up\}/);
  assert.equal(parseImport('RAJ2000,DEJ2000,main_id\n1,2,M 1\n999,0,bad\n').length, 1); assert.throws(() => parseImport('a,b\n1,2\n'), /ra and dec/);
  assert.deepEqual(labelsOf(' Radio, radio ; AGN '), ['radio', 'agn']); assert.equal(toCsv(['a'], [['x,y'], [null]]), 'a\n"x,y"\n');
});
test('reads FITS pixels', () => {
  const cards = ['SIMPLE  =                    T', 'BITPIX  =                  -32', 'NAXIS   =                    2', 'NAXIS1  =                    2', 'NAXIS2  =                    2', 'END'], b = new ArrayBuffer(2880 + 16), u = new Uint8Array(b).fill(32, 0, 2880), d = new DataView(b);
  cards.forEach((c, i) => [...c].forEach((x, j) => { u[i * 80 + j] = x.charCodeAt(0); })); [3, NaN, 1, 2].forEach((v, i) => d.setFloat32(2880 + i * 4, v)); assert.deepEqual(fitsPixels(b), [1, 2, 3]);
});
test('reads NED photometry and arXiv listings', () => {
  const f = ['DataSpectralPassBand', 'DataFluxStatErr', 'DataSpectralValue', 'DataFluxValue', 'DataFluxUnit', 'DataRefcode'], row = (...c) => `<TR>${c.map((x) => `<TD>${x}</TD>`).join('')}</TR>`;
  const xml = `<TABLE>${f.map((n) => `<FIELD name="${n}"/>`).join('')}<DATA><TABLEDATA>${row('<![CDATA[1.4 GHz &amp; up ]]>', '1', '1.40E+09', ' 5.5 ', 'Jy', '1998AJ....115.1693C')}${row('x', '<2', '1E9', '1', 'Jy', 'limit')}${row('x', '1', '1E9', '', 'Jy', 'blank')}</TABLEDATA></DATA></TABLE>`;
  assert.deepEqual(parseSed(xml), [[1.4e9, 5.5, '1.4 GHz & up', '1998AJ....115.1693C']]);
  const a = parseAtom('<feed><entry><id>http://arxiv.org/abs/2612.35596v1</id><published>2026-12-21T00:00:00Z</published><title>A &amp; B</title><author><name>X Y</name></author><summary>s</summary></entry></feed>'); assert.equal(a[0].url, 'https://arxiv.org/abs/2612.35596'); assert.equal(a[0].title, 'A & B');
});
test('GMRT snapshot is complete, and its strip index finds what a full scan finds', async () => {
  const { buf, n } = await tgss(); assert.equal(n, 623604);
  for (const [ra, dec, r] of [[252.7839, 4.9925, 0.05], [0.02, 10.999, 0.3], [359.98, -20.01, 0.3], [120, 89.4, 0.5]]) {
    let brute = 0; for (let i = 0; i < n; i++) { const y = buf.readInt32LE(i * 12 + 4) / 1e5; if (Math.abs(y - dec) <= r && astro.separation({ ra, dec }, { ra: buf.readInt32LE(i * 12) / 1e5, dec: y }) <= r) brute++; }
    assert.equal((await radio('tgss', ra, dec, r)).sources.length, Math.min(400, brute), `${ra} ${dec}`);
  }
  const [her] = (await radio('tgss', 252.7839, 4.9925, 0.05)).sources; near(her.flux, 394900, 1000, 'Hercules A at 150 MHz'); assert.equal((await radio('tgss', 10, -80, 0.05)).outside, true);
});
test('labelled objects are sane', async () => {
  const o = JSON.parse(await readFile(new URL('../public/data/objects.json', import.meta.url), 'utf8')); assert.ok(o.length > 19000);
  for (const [name, kind, ra, dec] of o) assert.ok(name && kind && ra >= 0 && ra < 360.00001 && Math.abs(dec) <= 90, name);
  assert.equal(new Set(o.filter((x) => /^M \d/.test(x[0])).map((x) => x[0])).size, 109); for (const [n, k] of [['M 87', 'gal'], ['M 13', 'glob'], ['M 42', 'neb'], ['M 57', 'pn'], ['M 1', 'snr'], ['M 45', 'open'], ['PSR J0534+2200', 'psr'], ['Abell 2744', 'clu']]) assert.equal(o.find((x) => x[0] === n)?.[1], k, n);
  near(o.find((x) => x[0] === 'M 31')[2], 10.68, 0.02, 'M 31');
});
test('every curated map and place is well formed', () => {
  for (const s of [...STOPS, ...RADIO_STOPS]) assert.ok(s.id && s.name && s.agency && s.range, s.id);
  for (const p of [...PLACES, ...RADIO_PLACES]) assert.ok(p.ra >= 0 && p.ra < 360 && Math.abs(p.dec) <= 90 && p.fov > 0, p.name); assert.ok(RADIO.every((r) => r.mhz > 0));
});
test('the query endpoint only reaches listed archives, and only to read', async () => {
  const ask = async (p) => { const r = await handle(new Request(`http://x/api/${p}`)); return r.status; };
  assert.equal(await ask('query?service=evil&q=select+1'), 400); assert.equal(await ask('query?service=constructor&q=select+1'), 400); assert.equal(await ask('query?service=esasky&q=drop+table+x'), 400); assert.equal(await ask('lightcurve?id=../x'), 400); assert.equal(await ask('radio?survey=tgss&ra=1'), 400);
  for (const s of Object.values(SERVICES)) assert.match(s.url, /^https:/);
});
