// "Is this already known?": readers, motion, verdict rules, and the brightness maths. Offline: the network is replaced by a stand-in that refuses.
import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { moment, propagate, closest, reach, couldArrive, simbadKind, tidyName, readSimbad, readGaia, readVsx, readNed, readBts, readFink, readGalaxies, depthIn, parseTns, tnsNear, unzipFirst, tnsMarker, snName, readSkybot, readJpl, jplName, parallax, passing, readSnad, readPs1, readGaiaEpochs, readAlerts, readPlates, bestClass } from '../lib/known.mjs';
import { handle } from '../lib/api.mjs';
import { verdict, atSpot, timeOf, observerOf, span, snWords, tnsLink } from '../public/js/known.js';
import { findPeriod, fold, tooBright, usualRange, newestAgainstUsual, changes, busiest } from '../public/js/variability.js';
import { summary, against, reportOrder, lasts } from '../public/js/check.js';

globalThis.fetch = async () => { throw new TypeError('no network in tests'); };
const ask = (ra, dec, r = 5, from = 2024.4, to = from) => ({ ra, dec, r, from, to });
const BARNARD = { main_id: "NAME Barnard's star", ra: 269.4520769586187, dec: 4.693364966576667, pmra: -801.551, pmdec: 10362.394, otype: 'BY*', path: '* > ** > BY*', description: 'BY Dra Variable', V: 9.511, G: 8.193974, nbref: 907 };

test('dates are read strictly, in universal time', () => {
  assert.equal(moment('2023-06-01').iso, '2023-06-01T12:00:00.000Z'); assert.equal(moment('2023-06-01').hasTime, false);
  assert.equal(moment('2019-03-25T07:34:00.8').iso, '2019-03-25T07:34:00.800Z'); assert.equal(moment('2023-06-01T07:34Z').hasTime, true); assert.equal(moment(''), null);
  for (const bad of ['yesterday', '2023-02-31', '2023-6-1', '1700-01-01', '2023-06-01T25:00']) assert.throws(() => moment(bad), /at must/);
});
test('a fast star is moved to the date of the image before it is matched', () => {
  const [ra, dec] = propagate(BARNARD.ra, BARNARD.dec, BARNARD.pmra, BARNARD.pmdec, 2000, 2024.4);
  assert.ok(Math.abs(ra - 269.44662) < 0.0002 && Math.abs(dec - 4.7636) < 0.0002);
  const now = closest(ask(269.4521, 4.6934), BARNARD, 2000); assert.ok(now.sep > 250 && now.was < 0.3);
  // With no date the whole path since 2000 counts, and the year of the closest approach is given.
  const any = closest(ask(269.4521, 4.6934, 5, 2000, 2026.9), BARNARD, 2000); assert.ok(any.sep < 0.3); assert.equal(Math.round(any.year), 2000);
  const mid = closest(ask(269.4492, 4.7290, 5, 2000, 2026.9), BARNARD, 2000); assert.ok(mid.sep < 3 && mid.year > 2011 && mid.year < 2014);
  assert.ok(reach(ask(269.47, 4.39, 5, 1895), 2016).wide * 3600 > 1270);   // a plate from 1895 needs a third of a degree
  assert.equal(closest(ask(0.0001, 10, 5, 2000, 2020), { ra: 359.9999, dec: 10 }, 2000).sep < 1, true);   // across RA 0
});
test('the motion filter is safe SQL on both sides of the equator', () => {
  const a = ask(101.2872, -16.7161), q = couldArrive(a, reach(a, 2000), ['ra', 'dec', 'g.pm']); assert.ok(!q.includes('--')); assert.match(q, /\(-16\.716100\)/); assert.match(q, /360-abs/);
  assert.ok(!/abs\(ra/.test(couldArrive(ask(10, 89.5), reach(ask(10, 89.5), 2000), ['ra', 'dec', 'pm'])));
});
test('SIMBAD types and names are sorted into what matters', () => {
  assert.equal(simbadKind('BLL', 'G > AGN > QSO > Bla > BLL', 'BL Lac'), 'quasar'); assert.equal(simbadKind('AGN', 'G > AGN', 'Active Galaxy Nucleus'), 'active galaxy'); assert.equal(simbadKind('SN*', '* > SN*', 'SuperNova'), 'supernova');
  assert.equal(simbadKind('RR*', '* > Ev* > HB* > RR*', 'RR Lyrae Variable'), 'variable star'); assert.equal(simbadKind('RR?', '* > Ev* > HB* > RR*', 'RR Lyrae Candidate'), 'possible variable star'); assert.equal(simbadKind('Pl?', '* > Pl', 'Extra-solar Planet Candidate'), 'planet');
  assert.equal(simbadKind('SB*', '* > ** > SB*', 'Spectroscopic Binary'), 'star'); assert.equal(simbadKind('SNR', 'ISM > SNR', 'SuperNova Remnant'), 'other');
  assert.equal(tidyName('* alf CMa'), 'Alpha CMa'); assert.equal(tidyName('V* RR Lyr'), 'RR Lyr'); assert.equal(tidyName("NAME Barnard's star"), "Barnard's star"); assert.equal(tidyName('M  87'), 'M 87');
});
test('planets are never named for their star, and stars that left are remembered', () => {
  const planet = { ...BARNARD, main_id: "NAME Barnard's Star b", otype: 'Pl', path: '* > Pl', description: 'Extra-solar Planet' }, r = readSimbad([planet, BARNARD, BARNARD], ask(269.4521, 4.6934));
  assert.equal(r.items.length, 0); assert.deepEqual(r.gone.map((x) => x.name), ["Barnard's star"]); assert.equal(r.gone[0].epoch, 2000);
  const sn = readSimbad([{ main_id: 'SN 1987A', ra: 83.86661833, dec: -69.26975372, pmra: null, pmdec: null, otype: 'SN*', path: '* > SN*', description: 'SuperNova', sp_type: 'SNIIpec', nbref: 5204 }], ask(83.8667, -69.2697)).items[0]; assert.equal(sn.type, 'SN II pec');
});
test('Gaia flags become kinds', () => {
  const row = (x) => ({ source_id: '1', ra: 10, dec: 10, pmra: null, pmdec: null, phot_g_mean_mag: 15, phot_variable_flag: 'VARIABLE        ', in_qso_candidates: 0, in_galaxy_candidates: 0, ...x });
  assert.equal(readGaia([row({ best_class_name: 'RR' })], ask(10, 10)).items[0].type, 'variable star (RR Lyrae star)'); assert.equal(readGaia([row({ best_class_name: 'AGN' })], ask(10, 10)).items[0].kind, 'active galaxy');
  assert.equal(readGaia([row({ phot_variable_flag: 'NOT_AVAILABLE   ', in_galaxy_candidates: true })], ask(10, 10)).items[0].kind, 'possible galaxy'); assert.equal(readGaia([row({ phot_variable_flag: 'CONSTANT' })], ask(10, 10)).items[0].kind, 'star');
});
test('AAVSO categories: constant stars and suspicions are not announced as variables', () => {
  const v = (x) => readVsx([{ RA2000: '101.28717', Declination2000: '-16.71611', OID: '1', Name: 'x', ...x }], ask(101.2872, -16.7161)).items[0];
  assert.equal(v({ VariabilityType: 'CST:', Category: 'Non-Variable' }).kind, 'star'); assert.equal(v({ VariabilityType: 'CST:', Category: 'Non-Variable' }).constant, true); assert.equal(v({ Category: 'Suspected' }).kind, 'possible variable star');
  assert.equal(v({ VariabilityType: 'AGN', Category: 'Variable' }).kind, 'active galaxy'); assert.equal(v({ VariabilityType: 'SN II-L', Category: 'Variable' }).kind, 'supernova'); assert.equal(v({ VariabilityType: 'RRAB', Category: 'Variable', Period: '0.5' }).period, 0.5);
});
test('NED, the bright supernova list and Fink are read', () => {
  assert.deepEqual(readNed('prefname,ra,dec,prefphytype,z,zflag,n_crosref\n"Messier 087",187.705930,12.391123,"G",0.0043,"UUN",3798\n', ask(187.7059, 12.3911)).items.map((x) => [x.name, x.kind]), [['M 87', 'galaxy']]); assert.equal(readNed('', ask(1, 1)).items.length, 0);
  const b = readBts('\nZTFID,IAUID,RA,Dec,peakt,peakfilt,peakmag,peakabs,duration,rise,fade,type,redshift,b,A_V\nZTF23aaklqou,SN2023ixf,14:03:38.56,+54:18:41.9,2118.76,g,12.0186,-15.69,>25.5,>0,>25.5,SN II,0.0008,59.7,0.02', ask(210.9107, 54.3117))[0];
  assert.equal(b.name, 'SN 2023ixf'); assert.equal(b.peak, '2023-06-23'); assert.ok(b.sep < 1); assert.throws(() => readBts('<html>busy</html>', ask(1, 1)), /unreadable/);
  const f = readFink('[{"r:diaObjectId":171409527692328999,"r:ra":135.46385,"r:dec":-0.00648,"r:midpointMjdTai":61404.3,"f:xm_tns_fullname":"AT 2026abc"},{"r:diaObjectId":171409527692328999,"r:ra":135.46385,"r:dec":-0.00648,"r:midpointMjdTai":61406.3}]', ask(135.46385, -0.00648));
  assert.equal(f[0].name, 'Rubin 171409527692328999'); assert.equal(f[0].detections, 2); assert.equal(f[1].name, 'AT 2026abc'); assert.equal(snName('SN2023ixf'), 'SN 2023ixf'); assert.equal(snName('ZTF23aaklqou'), null);
});
test('the Transient Name Server list: line breaks in quotes, no radio bursts, a search by position', async () => {
  const text = '"2026-12-30 00:00:00"\n"objid","name_prefix","name","ra","declination","redshift","type","discoverydate","discoverymag","reporters","internal_names"\n"1","SN","2023ixf","210.910674637","54.3116510708","0.0008","SN II","2023-05-19 17:27:15.000","14.9","K. Itagaki","ZTF23aaklqou, PS23dij"\n"2","SN","2018lcd","10.5","-20.25","","SN Ia","2018-01-01 00:00:00","18.1","A, B\n and ""C""",""\n"3","FRB","20190127A","0","0","","FRB","2019-01-27 00:00:00","","x",""\n';
  const d = await parseTns(text); assert.equal(d.made, '2026-12-30 00:00:00'); assert.equal(d.rows.length, 2); assert.deepEqual(tnsNear(d, ask(210.9107, 54.3117)).map((x) => [x.name, x.type, x.discovered, x.alias]), [['SN 2023ixf', 'SN II', '2023-05-19', 'ZTF23aaklqou, PS23dij']]);
  assert.equal(tnsNear(d, ask(10.5, -20.25))[0].name, 'SN 2018lcd'); assert.equal(tnsNear(d, ask(0.0001, 0)).length, 0);
  // A zip archive with one file in it, built by hand.
  const raw = Buffer.from(text), body = deflateRawSync(raw), local = Buffer.alloc(30), dir = Buffer.alloc(46), end = Buffer.alloc(22); local.writeUInt32LE(0x04034b50, 0); dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(8, 10); dir.writeUInt32LE(body.length, 20); end.writeUInt32LE(0x06054b50, 0); end.writeUInt32LE(30 + body.length, 16);
  assert.equal((await unzipFirst(Buffer.concat([local, body, dir, end]))).toString(), text); await assert.rejects(unzipFirst(Buffer.from('not a zip file at all, really')), /not a zip/);
  assert.equal(tnsMarker('tns_marker{"tns_id":0,"type":"guest","name":"X"}').startsWith('tns_marker{'), true); for (const bad of [undefined, '', 'Mozilla', 'tns_marker{a}\r\nx: y']) assert.equal(tnsMarker(bad), null);
});
test('a place on the disc of M 31, 70 arcminutes out, is inside it; the same distance across the disc is not', () => {
  const along = readGalaxies([], ask(11.55, 42.22)); assert.equal(along[0].name, 'M 31'); assert.ok(along[0].depth < 0.8 && Math.abs(along[0].sep / 60 - 69) < 1.5);
  const k = Math.PI / 180, across = [10.6847 + (70 / 60) * Math.sin(125 * k) / Math.cos(41.2688 * k), 41.2688 + (70 / 60) * Math.cos(125 * k)]; assert.equal(readGalaxies([], ask(...across)).length, 0);
  assert.equal(readGalaxies([], ask(83.8667, -69.2697))[0].name, 'Large Magellanic Cloud'); assert.ok(depthIn({ ra: 10, dec: 0, size: 10 }, 10, 0.05) > 0.59);
});
test('asteroids: names, poorly known orbits, spacecraft and whole days', () => {
  const eris = { Num: 136199, Name: 'Eris', 'RA (hms)': '01 44 32.8780', 'DEC (dms)': '-01 56 56.780', Class: 'KBO>Detached', 'VMag (mag)': 18.6, 'Err (arcsec)': 0.14, 'dRA (arcsec/h)': -1.4173, 'dDEC (arcsec/h)': -0.4675, 'dg (ua)': 95.05 }, a = { ra: 26.13701, dec: -1.94912, r: 5 };
  const [x] = readSkybot(JSON.stringify([eris]), a); assert.equal(x.name, '(136199) Eris'); assert.ok(x.sep < 0.2); assert.equal(x.loose, false); assert.equal(readSkybot('', a).length, 0); assert.throws(() => readSkybot('{"flag":-1,"message":"Error"}', a), /positions/);
  assert.equal(readSkybot(JSON.stringify([{ ...eris, Num: null, Name: '2018 LC63', Class: 'MB>Inner', 'Err (arcsec)': 0 }]), a)[0].loose, true);
  assert.deepEqual(jplName('136199 Eris (2003 UB313)'), { number: 136199, name: '(136199) Eris' }); assert.deepEqual(jplName('(2016 QW134)'), { number: null, name: '2016 QW134' }); assert.equal(jplName('277253 (2005 RX45)').name, '(277253) 2005 RX45');
  const j = readJpl({ fields_second: ['Object name', 'Astrometric RA (hh:mm:ss)', "Astrometric Dec (dd mm'ss\")", 'Visual magnitude (V)', 'RA rate ("/h)', 'Dec rate ("/h)'], data_second_pass: [['136199 Eris (2003 UB313)', '01:44:32.88', "-01 56'56.8\"", 'n.a.', '1.417E+00', '4.675E-01']] }, a)[0]; assert.ok(j.sep < 0.3); assert.equal(j.mag, null); assert.equal(j.motionRa, null);
  // (127) Johanna for TESS, 25 December 2019: the shift from the Earth's centre is 108.6 arcseconds.
  const p = parallax(103.012442, 35.068699, 1.4877, [121911.21, 32820.185, 28897.686]); assert.ok(Math.hypot((p.ra - 103.048794) * Math.cos(35 * Math.PI / 180), p.dec - 35.063745) * 3600 < 12);
  // Moving 40 arcseconds an hour, 200 west of the spot at noon: it passes over at 17:00.
  const c = passing({ ra: 100, dec: 0 }, { ra: 100 - 200 / 3600, dec: 0, motionRa: 40, motionDec: 0 }); assert.equal(c.hour, 17); assert.ok(c.sep < 0.2); assert.equal(passing({ ra: 1, dec: 0 }, { ra: 1, dec: 0, motionRa: null, motionDec: null, sep: 3 }).hour, null);
});
test('brightness measurements from five services come out in one shape', () => {
  const snad = readSnad({ a: { meta: { filter: 'zg', coord: { ra: 10, dec: 10 } }, lc: [{ mjd: 58001, mag: 15, magerr: 0.01 }] }, b: { meta: { filter: 'zg', coord: { ra: 10.0001, dec: 10 } }, lc: [{ mjd: 58000, mag: 15.1, magerr: 0.01 }] }, c: { meta: { filter: 'zg', coord: { ra: 10.0008, dec: 10 } }, lc: [{ mjd: 58002, mag: 19, magerr: 0.1 }] } }, { ra: 10, dec: 10 }); assert.equal(snad.length, 1); assert.deepEqual(snad[0].points.map((p) => p[1]), [15.1, 15]);   // the neighbour 3 arcseconds away is left out
  const ps = readPs1('objID,obsTime,filterID,psfFlux,psfFluxErr,psfQfPerfect\n1,56086.5,2,0.003631,0.00001,0.99\n1,56087.5,2,0.9,0.1,0.2\n1,56088.5,3,-999,0,1\n'); assert.equal(ps.length, 1); assert.equal(ps[0].band, 'r'); assert.equal(ps[0].points[0][1], 15);
  assert.deepEqual(readGaiaEpochs({ g_transit_time: '[1730.5,1731.5]', g_transit_mag: '[7.84,7.17]', g_transit_flux_over_error: '[405,406]', variability_flag_g_reject: '[false,true]' })[0].points[0].slice(0, 2), [56927.5, 7.84]);
  const al = readAlerts({ detections: [{ mjd: 60083, fid: 1, magpsf: 15.9, sigmapsf: 0.03, isdiffpos: 1, corrected: false }, { mjd: 60084, fid: 1, magpsf: 15, sigmapsf: 0.03, isdiffpos: -1, corrected: false }], non_detections: [{ mjd: 60081, diffmaglim: 20.8, fid: 1 }, { mjd: 60070, diffmaglim: 20, fid: 1 }] }, 'ZTF1'); assert.equal(al[0].points.length, 1); assert.equal(al[0].added, true); assert.equal(al[0].unseen.mag, 20.8);
  const pl = readPlates(['date_jd,limiting_mag_local,magcal_magdep,magcal_local_rms', '2420000.5,14,12.1,0.1', '2420001.5,12,12.1,0.1', '2420002.5,14,99,0.1', '2420003.5,14,,0.1', '2420004.5,14,12.3,0.9']); assert.equal(pl[0].points.length, 1); assert.equal(pl[0].total, 1);
  assert.deepEqual(bestClass([{ classifier_name: 'stamp_classifier', classifier_version: '1', class_name: 'bogus', probability: 0.9, ranking: 1 }, { classifier_name: 'lc_classifier_BHRF_forced_phot', classifier_version: '2', class_name: 'SNII', probability: 0.17, ranking: 1 }]), { class: 'SNII', probability: 0.17, classifier: 'lc_classifier_BHRF_forced_phot' }); assert.equal(bestClass([]), null);
});

// ---------- Verdicts ----------

const result = (x, asked = {}) => ({ objects: [], stars: [], variables: [], transients: [], alerts: [], galaxies: [], gone: [], movers: [], nearby: [], services: [], checked: ['SIMBAD', 'Gaia DR3', 'AAVSO VSX'], failed: [], blind: [], unchecked: [], done: true, asked: { ra: 1, dec: 1, radius: 5, at: null, ...asked }, ...x });
const it = (name, kind, sep, source, x = {}) => ({ name, kind, sep, source, type: kind, ...x });
test('verdict: a named supernova, with its type and date', () => {
  const v = verdict(result({ transients: [it('SN 2023ixf', 'supernova', 0.1, 'AAVSO VSX', { type: 'SN II-L' }), it('SN 2023ixf', 'supernova', 0.13, 'ANTARES, from the Transient Name Server', { type: 'SN II', discovered: '2023-05-19' })], galaxies: [{ name: 'M 101', depth: 0.4, sep: 263 }], alerts: [it('ZTF23aaklqou', 'alert', 0.1, 'ALeRCE', { detections: 111, first: '2023-05-19', last: '2026-02-05' })] }, { at: '2023-05-10' }));
  assert.equal(v.level, 'transient'); assert.equal(v.known, true); assert.match(v.text, /^Already known: SN 2023ixf, a Type II supernova, found on /); assert.ok(v.lines.some((l) => /inside M 101, 4\.4′/.test(l))); assert.ok(v.cautions.some((l) => /before the discovery date/.test(l)));
  assert.match(verdict(result({ transients: [it('SN 1987A', 'supernova', 0.2, 'SIMBAD', { type: 'SN II pec' })] })).text, /SN 1987A, a peculiar Type II supernova, first seen in 1987$/);
  assert.match(verdict(result({ transients: [it('AT 2026abc', 'transient', 0.2, 'Fink, from the Transient Name Server', { type: null })] })).text, /^Already reported: AT 2026abc, a candidate that has not been classified/);
});
test('verdict: a quasar stays a quasar when a survey has reported its flicker', () => {
  const v = verdict(result({ transients: [it('AT 2019cgu', 'transient', 0.2, 'ANTARES, from the Transient Name Server', { type: null, discovered: '2019-01-11' })], objects: [it('3C 273', 'quasar', 0.07, 'SIMBAD', { papers: 6022 }), it('Gaia DR3 37', 'active galaxy', 0.07, 'Gaia DR3')] })); assert.equal(v.level, 'active'); assert.equal(v.text, 'This is 3C 273, a quasar'); assert.ok(v.lines.some((l) => /AT 2019cgu/.test(l)));
  // M 87: the famous entry wins over its jet and over distant novae.
  const m = verdict(result({ transients: [it('[MSF2007] 1', 'nova', 2.3, 'SIMBAD')], objects: [it('M87 Jet', 'other', 0.13, 'SIMBAD', { papers: 327 }), it('M 87', 'active galaxy', 0.36, 'SIMBAD', { papers: 8002 })], galaxies: [{ name: 'M 87', depth: 0, sep: 0.4 }] })); assert.equal(m.text, 'This is M 87, an active galaxy'); assert.ok(!m.lines.some((l) => /This spot is/.test(l)));
});
test('verdict: variables, suspicions, constant stars and neighbours', () => {
  const rr = verdict(result({ variables: [it('RR Lyr', 'variable star', 0.15, 'AAVSO VSX', { code: 'RRAB/BL', max: '7.17 V', min: '8.14 V', period: 0.566775 })] })); assert.equal(rr.level, 'variable'); assert.match(rr.lines[0], /ranging from magnitude 7\.17 V to 8\.14 V/);
  const sirius = verdict(result({ stars: [it('NSV 17173', 'star', 0.11, 'AAVSO VSX', { constant: true }), it('Alpha CMa', 'star', 0.16, 'SIMBAD', { papers: 1611 })], variables: [it('NSV 17174', 'possible variable star', 3.91, 'AAVSO VSX')] })); assert.equal(sirius.level, 'star'); assert.match(sirius.text, /Alpha CMa, a star.*not known to vary/); assert.match(sirius.lines[0], /found its brightness constant/);
  assert.equal(verdict(result({ variables: [it('NSV 1', 'possible variable star', 0.5, 'AAVSO VSX')] })).level, 'suspected');
  // At a TESS-sized radius a variable 33 arcseconds away is a neighbour, not the answer.
  const wide = verdict(result({ variables: [it('ZTF J2019', 'variable star', 32.7, 'AAVSO VSX')] }, { radius: 42 })); assert.equal(wide.level, 'nothing'); assert.equal(wide.known, false); assert.ok(wide.lines.some((l) => /neighbours.*ZTF J2019/.test(l))); assert.equal(atSpot(42), 12.6); assert.equal(atSpot(5), 2);
});
test('verdict: a star that moved on, an asteroid, an empty spot, and gaps', () => {
  const g = verdict(result({ gone: [{ name: "Barnard's star", source: 'SIMBAD', pm: 10393, was: 0.1, sep: 253.6, epoch: 2000 }] }, { at: '2024-06-01' })); assert.equal(g.level, 'gone'); assert.match(g.text, /Nothing is catalogued here now, but a fast-moving star used to be: Barnard's star/); assert.ok(g.lines.some((l) => /4\.2′ away at the date/.test(l)));
  const m = verdict(result({ movers: [{ name: '(136199) Eris', type: 'distant icy body', sep: 0.1, mag: 18.6, motion: 1.49, hour: 5, source: 'IMCCE SkyBoT', also: 'JPL' }], hasTime: false }, { at: '2019-10-15' })); assert.equal(m.level, 'mover'); assert.match(m.text, /passed over this spot that day: \(136199\) Eris/); assert.match(m.lines[0], /at about 05:00 UTC/); assert.ok(m.cautions.some((l) => /no time of day/.test(l)));
  const e = verdict(result({}, { at: '2024-06-01T05:00' })); assert.equal(e.level, 'nothing'); assert.equal(e.known, false); assert.match(e.lines.join(' '), /does not make it a discovery/);
  const f = verdict(result({ failed: ['SIMBAD', 'IMCCE SkyBoT'] }, { at: '2024-06-01T05:00' })); assert.equal(f.level, 'incomplete'); assert.equal(f.known, false); assert.match(f.text, /Cannot say yet, because SIMBAD did not answer/); assert.ok(f.cautions.some((l) => /SIMBAD and IMCCE SkyBoT/.test(l))); assert.ok(!f.lines.some((l) => /No asteroid/.test(l)));
  const rock = verdict(result({ failed: ['IMCCE SkyBoT', 'JPL'] }, { at: '2024-06-01T05:00' })); assert.equal(rock.level, 'incomplete'); assert.equal(rock.known, false); assert.match(rock.text, /asteroids could not be checked$/);
  const s = verdict(result({ alerts: [it('ZTF1', 'alert', 0.4, 'ALeRCE', { detections: 9, first: '2026-01-01', last: '2026-02-01' })] })); assert.equal(s.level, 'seen'); assert.match(s.text, /no supernova name/);
  for (const v of [g, m, e, f, s]) assert.ok(!/—/.test([v.text, ...v.lines, ...v.cautions].join('')));
});
test('when a survey image was taken, and by which telescope', () => {
  const e = (id, x) => ({ id, telescope: '', ...x });
  assert.equal(timeOf(e('ztf:2023/0602/270313/ztf_20230602270313_001794_zr_c14_o_q1_sciimg.fits')), '2023-06-02T06:29:30'); assert.equal(timeOf(e('ps1:/rings.v3.skycell/2381/028/rings.v3.skycell.2381.028.wrp.r.55247_38400.fits')), '2010-02-20T10:40:20'); assert.equal(timeOf(e('dss:poss1_red', { date: '1950-07-13' })), '1950-07-13'); assert.equal(timeOf(e('hips:ps1_r')), null);
  assert.equal(observerOf(e('ztf:x')), 'I41'); assert.equal(observerOf(e('ps1:x')), 'F51'); assert.equal(observerOf(e('dss:x', { telescope: 'Palomar Sky Survey I' })), '261'); assert.equal(observerOf(e('dss:x', { telescope: 'UK Schmidt, Australia' })), '260'); assert.equal(observerOf(e('hips:x')), '500');
  assert.equal(span(0.12), '0.1″'); assert.equal(span(45), '45″'); assert.equal(span(264), '4.4′'); assert.equal(span(7200), '2.0°'); assert.equal(snWords('SN Ia-norm'), 'Type Ia supernova'); assert.match(tnsLink({ ra: 1, dec: -2 }), /^https:\/\/www\.wis-tns\.org\/search\?ra=1\.000000&decl=-2\.000000/);
});

// ---------- The endpoints, with every service out of reach ----------

const call = async (q) => { const r = await handle(new Request(`http://x/api/${q}`)); return { status: r.status, cache: r.headers.get('cache-control'), body: await r.json() }; };
test('bad input is refused before anything is asked', async () => {
  for (const q of ['known?ra=400&dec=0', 'known?ra=1&dec=0&r=900', 'known?ra=1&dec=0&part=all', 'known?ra=1&dec=0&at=soon', 'bodies?ra=1&dec=0', 'bodies?ra=1&dec=0&at=2023-06-01&observer=http://evil', 'history?ra=1&dec=0&source=http://evil', 'history?ra=1&dec=0&source=constructor', 'newalerts?ra=1&dec=0&r=60', 'newalerts?ra=1&dec=0&r=9999&since=2023-01-01']) assert.equal((await call(q)).status, 400, q);
});
test('services that do not answer are named, the answer is not kept, and the far south is not called empty', async () => {
  const { status, cache, body } = await call('known?ra=30&dec=-75'); assert.equal(status, 200); assert.equal(cache, 'no-store'); assert.equal(body.tns, 'off'); assert.ok(!body.services.some((s) => s.id === 'tns'));
  const st = Object.fromEntries(body.services.map((s) => [s.id, s.state])); assert.equal(st.simbad, 'failed'); assert.equal(st.alerce, 'blind'); assert.equal(st.bts, 'blind'); assert.equal(st.antares, 'blind');
  const south = await call('history?ra=30&dec=-75&source=ztf'); assert.equal(south.body.state, 'blind'); assert.match((await call('newalerts?ra=30&dec=-75&r=60&since=2026-01-01')).body.blind, /far south/);
  assert.equal((await call('bodies?ra=26&dec=-2&at=2019-10-15')).body.services[0].state, 'failed');
});

test('without a marker the Transient Name Server is never contacted, and the Minor Planet Center form never at all', async () => {
  const before = globalThis.fetch, hosts = new Set(), agents = new Set(); delete process.env.TNS_MARKER; globalThis.fetch = async (u, o) => { hosts.add(new URL(u).host); agents.add(o.headers['user-agent']); throw new TypeError('no network in tests'); };
  try { for (const q of ['known?ra=210.9&dec=20.3', 'bodies?ra=210.9&dec=20.3&at=2026-01-02', ...['ztf', 'ps1', 'gaia', 'alerce', 'dasch'].map((x) => `history?ra=210.9&dec=20.3&source=${x}`), 'newalerts?ra=210.9&dec=20.3&r=60&since=2026-01-01']) await call(q); } finally { globalThis.fetch = before; }
  assert.ok(hosts.size > 10); assert.ok(![...hosts].some((h) => /wis-tns|minorplanetcenter/.test(h)), [...hosts].join()); assert.deepEqual([...agents], ['deepfield/1.0 (archive browser)']);
});

// ---------- Brightness maths ----------

let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }, gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
/** Nights as a survey keeps them: seasons, bad weather, a different hour each time. */
const nights = (n, days = 2500) => { const t = []; while (t.length < n) { const d = 58200 + Math.floor(rnd() * days); if ((d % 365) < 240) t.push(d + 0.2 + rnd() * 0.3); } return t.sort((a, b) => a - b); };
test('a sawtooth like RR Lyrae is found in two filters, to a few parts in 100,000', () => {
  const P = 0.5566565, shape = (t) => { const p = ((t / P) % 1 + 1) % 1; return p < 0.12 ? 0.9 * (1 - p / 0.12) : 0.9 * Math.min(1, ((p - 0.12) / 0.55)); };
  const s = ['g', 'r'].map((band, i) => ({ source: 'ZTF data release', band, points: nights(150).map((t) => [t, 16 - i * 0.3 + shape(t) * (i ? 0.7 : 1) + 0.02 * gauss(), 0.02]) })), r = findPeriod(s);
  assert.ok(r.convincing, r.why); assert.ok(Math.abs(r.period / P - 1) < 5e-5, String(r.period)); assert.ok(r.amplitude > 0.7 && r.amplitude < 1.1); assert.ok(changes(s[0].points).varies);
  const f = fold(s[0].points, r.period, r.epoch); assert.equal(f.length, 300); assert.ok(f.every((p) => p[0] >= 0 && p[0] < 2));
});
test('steady stars, slow wandering and too few points give no period', () => {
  const flat = [{ source: 'ZTF data release', band: 'r', points: nights(150).map((t) => [t, 16 + 0.02 * gauss(), 0.02]) }]; assert.equal(changes(flat[0].points).varies, false); assert.equal(findPeriod(flat).convincing, false);
  let level = 0, last = 58200; const wander = [{ source: 'ZTF data release', band: 'r', points: nights(200).map((t) => { level = level * Math.exp(-(t - last) / 60) + 0.4 * Math.sqrt(1 - Math.exp(-(t - last) / 30)) * gauss(); last = t; return [t, 16 + level, 0.02]; }) }]; assert.ok(changes(wander[0].points).varies); assert.equal(findPeriod(wander).convincing, false);
  assert.equal(findPeriod([{ source: 'x', band: 'r', points: nights(12).map((t) => [t, 16, 0.1]) }]), null); assert.equal(busiest([[0], [1], [2], [100], [5000]], 10).length, 3);
});
test('stars too bright for a camera are flagged', () => {
  const s = (source, band, ...m) => ({ source, band, points: m.map((v, i) => [i, v, 0.01]) });
  assert.equal(tooBright(s('Pan-STARRS', 'r', 8, 9, 14.5)).all, true); assert.equal(tooBright(s('Pan-STARRS', 'r', 15, 15.1)).all, false); assert.equal(tooBright(s('Pan-STARRS', 'r', 15, 15.1), 7.6).all, true); assert.deepEqual(tooBright(s('ZTF alerts', 'g', 12, 15, 16)), { limit: 13, all: false, points: 1 }); assert.equal(tooBright(s('Harvard plates', 'blue', 7)).limit, null);
});
test('the newest measurement is judged by what came before the outburst, not by the outburst', () => {
  const quiet = Array.from({ length: 200 }, (_, i) => [58000 + i * 2, 17.8 + 0.05 * Math.sin(i), 0.03]), burst = Array.from({ length: 20 }, (_, i) => [58420 + i, 14 + i * 0.03, 0.02]), u = usualRange(quiet); assert.ok(u.bright > 17.6 && u.faint < 18 && u.n === 200); assert.equal(usualRange(quiet.slice(0, 5)), null);
  const [x] = newestAgainstUsual([{ source: 'ZTF', band: 'g', points: [...quiet, ...burst] }]); assert.equal(x.state, 'brighter'); assert.equal(x.nights, 3); assert.equal(x.start, 58420); assert.equal(x.range.n, 190);
  const [one] = newestAgainstUsual([{ source: 'ZTF', band: 'g', points: [...quiet, [58405, 19, 0.02]] }]); assert.equal(one.state, 'fainter'); assert.equal(one.nights, 1); assert.equal(newestAgainstUsual([{ source: 'ZTF', band: 'g', points: quiet }])[0].state, 'usual'); assert.equal(newestAgainstUsual([{ source: 'ZTF', band: 'g', points: quiet.slice(0, 6) }])[0].state, 'few');
});
test('periods are compared with the catalogue, reports go to the right place, and the summary says what was not checked', () => {
  assert.equal(against(0.55666, 0.5566565), 'same'); assert.equal(against(0.251266, 0.5025347), 'half'); assert.equal(against(1.1, 0.55), 'double'); assert.equal(against(0.3, 0.5), 'other'); assert.equal(against(0.3, null), null); assert.equal(lasts(0.55666), '13 h 22 min'); assert.equal(lasts(0.05), '72.0 minutes'); assert.equal(lasts(130), '130.0 days');
  assert.equal(reportOrder({ level: 'nothing', inGalaxy: true, latitude: 2 })[0], 'tns'); assert.equal(reportOrder({ level: 'nothing', inGalaxy: false, latitude: 3 })[0], 'cbat'); assert.equal(reportOrder({ level: 'star', inGalaxy: false, latitude: 3 })[0], 'aavso'); assert.deepEqual(reportOrder({ level: 'mover' }).length, 4);
  const r = result({ failed: ['NED'], unchecked: [{ name: 'Transient Name Server' }], blind: [{ name: 'Fink' }] }), t = summary({ place: { name: 'X', ra: 200, dec: 40 }, at: '2024-06-01T05:00', observer: 'ZTF', radius: 5, result: r, judged: verdict(r), series: [{ source: 'ZTF data release', band: 'r', points: [[58000, 15, 0.1], [58001, 15.4, 0.1]] }], made: new Date('2026-12-31T00:00:00Z') });
  for (const want of ['13h 20m 00.00s', 'Did not answer: NED', 'Cannot see this part of the sky: Fink', 'Not checked: Transient Name Server', 'median magnitude 15.20', 'Nothing is catalogued within 5″', 'not a confirmation']) assert.ok(t.includes(want), want);
});
