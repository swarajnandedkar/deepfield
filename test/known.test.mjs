// "Is this already known?": readers, motion, verdict rules, and the brightness maths. Offline: the network is replaced by a stand-in that refuses.
import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { moment, propagate, closest, reach, couldArrive, simbadKind, tidyName, readSimbad, readGaia, readVsx, readNed, readBts, readFink, readGalaxies, depthIn, parseTns, tnsNear, unzipFirst, tnsMarker, snName, readSkybot, readJpl, jplName, parallax, passing, readSnad, readPs1, readGaiaEpochs, readAlerts, readPlates, bestClass, bodies } from '../lib/known.mjs';
import { handle } from '../lib/api.mjs';
import { verdict, atSpot, timeOf, observerOf, span, snWords, tnsLink } from '../public/js/known.js';
import { findPeriod, rhythm, fold, tooBright, usualRange, newestAgainstUsual, changes, busiest } from '../public/js/variability.js';
import { summary, against, reportOrder, lasts, dateOf, placeOf, tints, REPORTS } from '../public/js/check.js';
import { INK } from '../public/js/charts.js';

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
  assert.equal(simbadKind('rB', 'Rad > rB', 'Radio Burst'), 'burst'); assert.equal(simbadKind('gB', 'gam > gB', 'Gamma-ray Burst'), 'burst'); assert.equal(simbadKind('PN', '* > Ev* > PN', 'Planetary Nebula'), 'nebula');
  assert.equal(tidyName('* alf CMa'), 'Alpha CMa'); assert.equal(tidyName('V* RR Lyr'), 'RR Lyr'); assert.equal(tidyName("NAME Barnard's star"), "Barnard's star"); assert.equal(tidyName('M  87'), 'M 87');
});
test('planets are never named for their star, and stars that left are remembered', () => {
  const planet = { ...BARNARD, main_id: "NAME Barnard's Star b", otype: 'Pl', path: '* > Pl', description: 'Extra-solar Planet' }, r = readSimbad([planet, BARNARD, BARNARD], ask(269.4521, 4.6934));
  assert.equal(r.items.length, 0); assert.deepEqual(r.gone.map((x) => x.name), ["Barnard's star"]); assert.equal(r.gone[0].epoch, 2000);
  const sn = readSimbad([{ main_id: 'SN 1987A', ra: 83.86661833, dec: -69.26975372, pmra: null, pmdec: null, otype: 'SN*', path: '* > SN*', description: 'SuperNova', sp_type: 'SNIIpec', nbref: 5204 }], ask(83.8667, -69.2697)).items[0]; assert.equal(sn.type, 'SN II pec');
  // SIMBAD gives 0, 0 to bursts whose place is not known.
  assert.equal(readSimbad([{ main_id: 'Fermi bn100227067', ra: 0, dec: 0, otype: 'gB', path: 'gam > gB', description: 'Gamma-ray Burst' }], ask(0, 0)).items.length, 0); assert.equal(readNed('prefname,ra,dec,prefphytype,z,zflag,n_crosref\n"X",0,0,"G",,,1\n', ask(0, 0)).items.length, 0);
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
  assert.deepEqual(readNed('prefname,ra,dec,prefphytype,z,zflag,n_crosref\n"Messier 087",187.705930,12.391123,"G",0.0043,"UUN",3798\n', ask(187.7059, 12.3911)).items.map((x) => [x.name, x.kind]), [['M 87', 'galaxy']]); assert.equal(readNed('', ask(1, 1)).items.length, 0); assert.equal(readNed('prefname,ra,dec,prefphytype,z,zflag,n_crosref\n"AT 2020hur",29.503,65.7167,"Other",0.03,"",162\n', ask(29.503, 65.7167)).items[0].kind, 'transient');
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
  assert.equal(readGalaxies([], ask(83.8667, -69.2697))[0].name, 'Large Magellanic Cloud');
  // SIMBAD's own entries for the Clouds are the same galaxies again, but a small galaxy inside one of them is not.
  const row = (main_id, ra, dec, size) => ({ main_id, ra, dec, galdim_majaxis: size, galdim_minaxis: size, galdim_angle: 0, rvz_redshift: null, description: 'Galaxy' }); assert.deepEqual(readGalaxies([row('NAME LMC', 80.894, -69.756, 645), row('ESO 56-99', 80.8, -69.78, 2)], ask(80.8, -69.78)).map((g) => g.name).sort().reverse(), ['Large Magellanic Cloud', 'ESO 56-99']); assert.ok(depthIn({ ra: 10, dec: 0, size: 10 }, 10, 0.05) > 0.59);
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
  assert.deepEqual(bestClass([{ classifier: 'stamp_classifier', class: 'bogus', probability: 0.9 }, { classifier: 'lc_classifier_BHRF_forced_phot', class: 'SNII', probability: 0.17 }]), { class: 'SNII', probability: 0.17, classifier: 'lc_classifier_BHRF_forced_phot' }); assert.equal(bestClass([{ classifier: 'stamp_classifier', class: 'SN', probability: 0.1 }]), null); assert.equal(bestClass([]), null);
});

// ---------- Verdicts ----------

const NEWS = ['ALeRCE', 'ZTF Bright Transient Survey', 'ANTARES', 'Fink'], ALL = ['SIMBAD', 'Gaia DR3', 'AAVSO VSX', 'NED', 'SIMBAD galaxy sizes', ...NEWS, 'IMCCE SkyBoT'], cannot = (...l) => l.map((name) => ({ name, why: 'too far south' }));
const result = (x, asked = {}) => ({ objects: [], stars: [], variables: [], transients: [], alerts: [], galaxies: [], gone: [], movers: [], nearby: [], services: [], checked: ALL.filter((s) => !(x.failed || []).includes(s) && !(x.blind || []).some((b) => b.name === s)), failed: [], blind: [], unchecked: [], done: true, asked: { ra: 1, dec: 1, radius: 5, at: null, ...asked }, ...x });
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
  const wide = verdict(result({ variables: [it('ZTF J2019', 'variable star', 32.7, 'AAVSO VSX')] }, { radius: 42 })); assert.equal(wide.level, 'nothing'); assert.equal(wide.known, false); assert.ok(wide.lines.some((l) => /neighbours.*ZTF J2019/.test(l))); assert.equal(atSpot(42), 12.6); assert.equal(atSpot(5), 2); assert.equal(atSpot(2), 1);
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
test('verdict: silence from the services that list new supernovae is not an empty sky', () => {
  const words = (v) => [v.text, ...v.lines, ...v.cautions].join(' '), host = { galaxies: [{ name: 'NGC 4783', depth: 0.2, sep: 6.6 }] };
  for (const gap of [{ failed: NEWS }, { blind: cannot(...NEWS) }, { failed: ['Fink'], blind: cannot('ALeRCE', 'ZTF Bright Transient Survey', 'ANTARES') }]) {
    const v = verdict(result({ ...gap, ...host })); assert.equal(v.level, 'incomplete'); assert.equal(v.known, false); assert.match(v.text, /^No star or galaxy is catalogued within 2″ of this spot, but nothing that lists new supernovae could be asked$/); assert.ok(!/how supernovae are found/.test(words(v))); for (const s of NEWS) assert.ok(v.cautions.join().includes(s), s);
  }
  // Some of them missing: the headline stands, and the gap is named beside it, blind and failed alike.
  const some = verdict(result({ failed: ['Fink'], blind: cannot('ALeRCE', 'ANTARES') })); assert.equal(some.level, 'nothing'); assert.ok(some.cautions.some((c) => /did not answer: Fink/.test(c))); assert.ok(some.cautions.some((c) => /cannot see this part of the sky: ALeRCE and ANTARES/.test(c)));
  assert.equal(verdict(result({ failed: NEWS.slice(1) })).level, 'nothing'); assert.equal(verdict(result({ checked: [...ALL.slice(0, 5), 'Transient Name Server'], failed: NEWS })).level, 'nothing');
  // A star or a galaxy is still named, with the gap beside it. A supernova that was found needs no such remark.
  const core = verdict(result({ failed: NEWS, objects: [it('NGC 4783', 'galaxy', 0.3, 'SIMBAD')] })); assert.equal(core.level, 'galaxy'); assert.match(core.cautions[0], /None of the services that list new supernovae could be asked/); assert.ok(!/None of the services/.test(words(verdict(result({ failed: NEWS, transients: [it('SN 2023ixf', 'supernova', 0.1, 'SIMBAD')] })))));
  // Each of the three star and object catalogues matters for "nothing" on its own; asteroids add to the gap; and nobody at all is said plainly.
  for (const s of ['SIMBAD', 'Gaia DR3', 'AAVSO VSX']) { const v = verdict(result({ failed: [s] })); assert.equal(v.level, 'incomplete', s); assert.ok(v.text.includes(s)); }
  assert.match(verdict(result({ failed: ['SIMBAD', ...NEWS] })).text, /SIMBAD did not answer\. Nothing that lists new supernovae could be asked either$/); assert.match(verdict(result({ failed: [...NEWS, 'IMCCE SkyBoT'] }, { at: '2024-06-01T05:00' })).text, /new supernovae could be asked, and asteroids could not be checked$/);
  const none = verdict(result({ checked: [], failed: ALL })); assert.equal(none.level, 'incomplete'); assert.equal(none.text, 'Nobody answered, so nothing can be said about this spot'); assert.match(none.cautions[0], /SIMBAD, Gaia DR3/);
  assert.equal(verdict(result({ checked: [], done: false })).text, 'Nothing found so far');
});
test('verdict: a variable star or a supernova close by is not the thing at the spot when something else is nearer', () => {
  const near = it('Gaia DR3 1', 'star', 0, 'Gaia DR3', { gmag: 16.8, ra: 10, dec: 0 }), at = (sep) => ({ ra: 10 + sep / 3600, dec: 0 }), rr = (sep) => it('V0368 CVn', 'variable star', sep, 'AAVSO VSX', { period: 0.54, ...at(sep) }), twin = (sep) => it('Gaia DR3 2', 'variable star', sep, 'Gaia DR3', at(sep));
  const v = verdict(result({ stars: [near], variables: [rr(1.14), twin(1.12)] })); assert.equal(v.level, 'neighbour'); assert.equal(v.known, true); assert.match(v.text, /^A known variable star, V0368 CVn, is 1\.1″ away, but a different star of magnitude 16\.8 is nearer to your position$/); assert.match(v.cautions[0], /Two different things are close together/); assert.ok(!v.lines.some((l) => /rough position/.test(l)));
  // With nothing else at the variable's own place, the old entry may mean the star nearby, and that is said.
  assert.ok(verdict(result({ stars: [near], variables: [rr(1.14)] })).lines.some((l) => /may be a rough position for the nearer star/.test(l)));
  // A difference inside the measuring error is no difference, and what counts as one grows with the uncertainty.
  assert.equal(verdict(result({ stars: [{ ...near, sep: 0.1 }], variables: [rr(0.5)] })).level, 'variable'); assert.equal(verdict(result({ stars: [{ ...near, sep: 20 }], variables: [rr(26)] }, { radius: 90 })).level, 'variable'); assert.equal(verdict(result({ stars: [{ ...near, sep: 2 }], variables: [rr(26)] }, { radius: 90 })).level, 'neighbour');
  // With an exact position the variable is outside the spot altogether, but it is still mentioned.
  const exact = verdict(result({ stars: [near], variables: [rr(1.14)] }, { radius: 2 })); assert.equal(exact.level, 'star'); assert.ok(exact.lines.some((l) => /V0368 CVn, 1\.1″ from this spot/.test(l)));
  // The black hole at the centre of the Milky Way, with a variable star beside it: the famous entry is the one that is named.
  assert.match(verdict(result({ stars: [it('S24', 'star', 0.04, 'SIMBAD', { papers: 22 })], objects: [it('Sgr A*', 'other', 0.09, 'SIMBAD', { type: 'X-ray source', papers: 4970 })], variables: [it('W7', 'variable star', 1.55, 'SIMBAD', { papers: 3 })] })).text, /^A known variable star, W7, is 1\.6″ away, but Sgr A\* is nearer/);
  assert.match(verdict(result({ stars: [near], transients: [it('SN 2020abc', 'supernova', 1.7, 'SIMBAD')] })).text, /^A known supernova, SN 2020abc, is 1\.7″ away, but a different star/); assert.equal(verdict(result({ stars: [{ ...near, sep: 0.3 }], transients: [it('SN 2020abc', 'supernova', 0.6, 'SIMBAD')] })).level, 'transient');
  // Of two variables the nearer one counts, also when only Gaia has it.
  const two = verdict(result({ variables: [rr(1.8), twin(0.1)] })); assert.match(two.text, /^This is a star that Gaia lists as variable$/); assert.ok(two.lines.some((l) => /V0368 CVn, 1\.8″ from this spot/.test(l)));
  const rock = verdict(result({ stars: [near], movers: [{ name: '(5) Astraea', type: 'main-belt asteroid', sep: 1.5, mag: 11, motion: 30, source: 'IMCCE SkyBoT' }], hasTime: true }, { at: '2024-06-01T05:00' })); assert.equal(rock.level, 'mover'); assert.ok(rock.cautions.some((c) => /A star is nearer to your position/.test(c)));
});
test('verdict: a few alerts on a steady star are not a change, many are, and so are several within weeks', () => {
  const star = it('Gaia DR3 1', 'star', 0.1, 'Gaia DR3', { gmag: 13.6 }), al = (detections, first, last) => result({ stars: [star], alerts: [it('ZTF1', 'alert', 0.2, 'ALeRCE', { detections, first, last })] });
  const few = verdict(al(4, '2019-06-29', '2026-11-10')); assert.equal(few.level, 'star'); assert.match(few.text, /not known to vary$/); assert.ok(few.lines.some((l) => /raised 4 alerts on this star in 7 years.*look at its brightness history/.test(l)));
  assert.equal(verdict(al(9, '2019-06-29', '2026-11-10')).level, 'star'); assert.match(verdict(al(116, '2019-06-29', '2026-11-10')).text, /has been seen changing 116 times/); assert.equal(verdict(al(6, '2026-10-29', '2026-11-20')).level, 'seen');
  assert.match(verdict(result({ alerts: [it('Rubin 17', 'alert', 0.2, 'Fink', { detections: 9, first: '2026-01-01', last: '2026-02-01' })] })).lines[0], /^The Rubin Observatory raised 9 alerts/);
});
test('verdict: a supernova from years before the image cannot be what the image shows', () => {
  const sn = [it('SN 2011fe', 'supernova', 0.05, 'SIMBAD', { type: 'SN Ia' })], old = verdict(result({ transients: sn }, { at: '2026-05-01' })); assert.equal(old.level, 'faded'); assert.equal(old.known, false); assert.match(old.text, /^SN 2011fe, a Type Ia supernova, was recorded here in 2011 and should have faded by the date of your image$/); assert.ok(old.lines.some((l) => /may be something else/.test(l)));
  assert.equal(verdict(result({ transients: sn }, { at: '2011-09-10' })).level, 'transient'); assert.equal(verdict(result({ transients: sn }, { at: '2012-12-01' })).level, 'transient'); assert.equal(verdict(result({ transients: [it('SN 2009ip', 'supernova', 0.05, 'AAVSO VSX')] }, { at: '2012-09-26' })).level, 'faded');
  const undated = verdict(result({ transients: sn })); assert.equal(undated.level, 'transient'); assert.ok(undated.cautions.some((c) => /from 2011 and should have faded since/.test(c)));
  // Novae come back, so their age says nothing; and an asteroid that was there explains a light better than an old supernova does.
  assert.equal(verdict(result({ transients: [it('AT 2017fvz', 'nova', 0.1, 'SIMBAD', { type: 'Nova' })] }, { at: '2026-05-01' })).level, 'transient'); assert.equal(verdict(result({ transients: sn, movers: [{ name: '(5) Astraea', type: 'main-belt asteroid', sep: 0.5, mag: 11, motion: 30, source: 'IMCCE SkyBoT' }], hasTime: true }, { at: '2026-05-01T04:00' })).level, 'mover');
});
test('verdict: bursts, nebulae, double entries and the verbs that go with them', () => {
  const frb = verdict(result({ objects: [it('FRB 20180916B', 'burst', 0.01, 'SIMBAD', { type: 'radio burst', papers: 457 })] })); assert.equal(frb.level, 'nothing'); assert.match(frb.text, /except a burst of radio waves, FRB 20180916B$/); assert.ok(frb.lines.some((l) => /can be far off/.test(l))); assert.ok(!/not as anything that changes/.test(frb.text));
  const ring = verdict(result({ variables: [it('Gaia DR3 209', 'variable star', 0.02, 'Gaia DR3', { type: 'variable star (variable white dwarf)' }), it('NSV 11500', 'possible variable star', 0.05, 'AAVSO VSX')], objects: [it('M 57', 'nebula', 0.02, 'SIMBAD', { type: 'planetary nebula', papers: 868 })] })); assert.equal(ring.text, 'This is a star that Gaia lists as variable (variable white dwarf)'); assert.ok(ring.lines.some((l) => /AAVSO’s index has it as NSV 11500, only suspected/.test(l))); assert.ok(ring.lines.some((l) => /M 57 \(planetary nebula\) is centred here too/.test(l)));
  assert.ok(verdict(result({ variables: [it('A', 'variable star', 0.1, 'SIMBAD'), it('B', 'variable star', 0.2, 'SIMBAD')] })).lines.some((l) => /^SIMBAD lists it as variable/.test(l))); assert.ok(verdict(result({ variables: [it('A', 'variable star', 0.1, 'SIMBAD'), it('Gaia DR3 5', 'variable star', 0.2, 'Gaia DR3')] })).lines.some((l) => /^SIMBAD and Gaia DR3 list it/.test(l)));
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

/** Answer outside requests from a table of [pattern, body or function of the address]; anything else is out of reach. */
const world = async (table, run) => { const before = globalThis.fetch, asked = []; globalThis.fetch = async (u) => { const url = decodeURIComponent(String(u)); asked.push(url); const hit = table.find(([re]) => re.test(url)); if (!hit) throw new TypeError('no network in tests'); const body = typeof hit[1] === 'function' ? hit[1](new URL(String(u))) : hit[1]; return new Response(typeof body === 'string' ? body : JSON.stringify(body)); }; try { return { got: await run(), asked }; } finally { globalThis.fetch = before; } };
test('survey alerts: the window, the newest objects first, identifiers looked up besides, and classes in one request for each classifier', async () => {
  const mjd = (t) => Date.parse(t) / 864e5 + 40587, row = (oid, first, last, ndet) => ({ oid, firstmjd: mjd(first), lastmjd: mjd(last), ndet, meanra: 210.9, meandec: 54.3 }), rows = [row('ZTF26aaaaaaa', '2026-06-12', '2026-06-14', 3), row('ZTF18bbbbbbb', '2018-06-12', '2026-06-14', 80), row('ZTF26zzzzzzz', '2026-06-20', '2026-06-20', 1)];
  const { got, asked } = await world([[/oid=ZTF26ccccccc/, { items: [row('ZTF26ccccccc', '2026-05-20', '2026-05-28', 2)] }], [/objects\/\?ra=/, { items: rows }]], () => call('newalerts?ra=210.8&dec=54.35&r=360&since=2026-06-10&until=2026-06-15&also=ZTF26ccccccc')); assert.equal(got.status, 200);
  assert.deepEqual(got.body.items.map((x) => [x.id, x.first.slice(0, 10), x.detections]), [['ZTF18bbbbbbb', '2018-06-12', 80], ['ZTF26aaaaaaa', '2026-06-12', 3], ['ZTF26ccccccc', '2026-05-20', 2]]);   // not the one first seen after the end
  const q = new URL(asked.find((u) => /ra=/.test(u))).searchParams; assert.deepEqual(q.getAll('lastmjd').map(Number), [mjd('2026-06-10T12:00:00Z'), 99999]); assert.equal(q.get('order_by'), 'firstmjd'); assert.equal(q.get('order_mode'), 'DESC');
  const cls = await world([[/classifier=stamp_classifier_2025_beta/, { items: [{ oid: 'ZTF26aaaaaaa', classifier: 'stamp_classifier_2025_beta', class: 'bogus', probability: 0.83 }] }], [/classifier=stamp_classifier&/, { items: [] }], [/classifier=/, { items: [] }]], () => call('alertclass?ids=ZTF26aaaaaaa,ZTF26ccccccc')); assert.deepEqual(cls.got.body, { ZTF26aaaaaaa: { class: 'bogus', probability: 0.83, classifier: 'stamp_classifier_2025_beta' } }); assert.equal(cls.asked.length, 4);
  assert.equal((await call('alertclass?ids=ZTF26ddddddd')).status, 502); for (const bad of ['alertclass?ids=', 'alertclass?ids=http://evil', 'newalerts?ra=1&dec=0&r=60&since=2026-01-01&also=x', `alertclass?ids=${Array.from({ length: 61 }, (_, i) => `ZTF26aaaaa${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`)}`]) assert.equal((await call(bad)).status, 400, bad);
});
test('solar system bodies: both services, joined, and each one missing on its own', async () => {
  const eris = { Num: 136199, Name: 'Eris', 'RA (hms)': '01 44 32.8780', 'DEC (dms)': '-01 56 56.780', Class: 'KBO>Detached', 'VMag (mag)': 18.6, 'Err (arcsec)': 0.14, 'dRA (arcsec/h)': -1.4173, 'dDEC (arcsec/h)': -0.4675, 'dg (ua)': 95.05 }, a = { ra: 26.13701, dec: -1.94912, r: 5 }, when = moment(`${new Date().getUTCFullYear() - 2}-10-15T05:00`);
  const far = { fields_second: ['Object name', 'Astrometric RA (hh:mm:ss)', "Astrometric Dec (dd mm'ss\")", 'Visual magnitude (V)', 'RA rate ("/h)', 'Dec rate ("/h)'], data_second_pass: [['136199 Eris (2003 UB313)', '01:44:32.88', "-01 56'56.8\"", 'n.a.', '1.417E+00', '4.675E-01']] };
  const both = (await world([[/skybot/, JSON.stringify([eris])], [/sb_ident/, far]], () => bodies(a, when, 'W84'))).got; assert.deepEqual(both.movers.map((x) => [x.name, x.source, x.also]), [['(136199) Eris', 'IMCCE SkyBoT', 'JPL']]); assert.deepEqual(both.services.map((x) => x.state), ['ok', 'ok']);
  const sky = (await world([[/skybot/, JSON.stringify([eris])]], () => bodies(a, when, 'W84'))).got; assert.equal(sky.movers[0].also, undefined); assert.deepEqual(sky.services.map((x) => [x.id, x.state]), [['skybot', 'ok'], ['jpl', 'failed']]);
  const away = (await world([[/skybot/, JSON.stringify([eris])], [/sb_ident/, far]], () => bodies({ ...a, dec: -1.9 }, when, 'W84'))).got; assert.equal(away.movers.length, 0); assert.equal(away.nearby.length, 1);
});

test('without a marker the Transient Name Server is never contacted, and the Minor Planet Center form never at all', async () => {
  const before = globalThis.fetch, hosts = new Set(), agents = new Set(); delete process.env.TNS_MARKER; globalThis.fetch = async (u, o) => { hosts.add(new URL(u).host); agents.add(o.headers['user-agent']); throw new TypeError('no network in tests'); };
  try { for (const q of ['known?ra=210.9&dec=20.3', 'bodies?ra=210.9&dec=20.3&at=2026-01-02', ...['ztf', 'ps1', 'gaia', 'alerce', 'dasch'].map((x) => `history?ra=210.9&dec=20.3&source=${x}`), 'newalerts?ra=210.9&dec=20.3&r=60&since=2026-01-01', 'alertclass?ids=ZTF26aaaaaaa']) await call(q); } finally { globalThis.fetch = before; }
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
test('a star measured once a night at the same hour: the true period is given, with the ones that cannot be told from it', () => {
  // Hours that hardly change make a wrong period, off by whole turns a day, fit nearly as well as the true one.
  for (const [P, spread] of [[0.54881, 0.02], [0.268038 / 2, 0.02], [0.72026, 0.02]]) {
    const t = []; while (t.length < 120) { const d = Math.floor(rnd() * 2000); if (d % 365 < 230) t.push(58200.3 + d + (rnd() - 0.5) * 2 * spread); } t.sort((a, b) => a - b);
    const r = findPeriod([{ source: 'ZTF data release', band: 'r', points: t.map((x) => [x, 16 + 0.2 * Math.sin((2 * Math.PI * x) / P) + 0.03 * gauss(), 0.03]) }]), all = [r.period, ...r.rivals.map((q) => q.period)]; assert.ok(r.convincing, r.why); assert.ok(r.rivals.length > 0, 'partners are named'); assert.ok(all.some((p) => Math.abs(p / P - 1) < 1e-3), `${P}: ${all}`); for (const q of r.rivals) { assert.match(against(q.period, r.period), /daily/); assert.ok(q.r2 <= r.r2 + 1e-6, 'the one named first fits best'); }
  }
  // Measurements spread over the night leave no doubt.
  const free = findPeriod([{ source: 'ZTF data release', band: 'r', points: nights(150).map((x) => [x, 16 + 0.2 * Math.sin((2 * Math.PI * x) / 0.54881) + 0.03 * gauss(), 0.03]) }]); assert.ok(Math.abs(free.period / 0.54881 - 1) < 1e-4); assert.deepEqual(free.rivals, []);
  // A slow rise, seen once a night, must not pass for a period of one turn of the Earth.
  for (let k = 0; k < 6; k++) { const T = []; while (T.length < 100) { const d = Math.floor(rnd() * 2000), y = d % 365.25; if (y < 230) T.push(58200.3 + d + ((115 - y) / 365.25) * 0.6 + (rnd() - 0.5) * 0.2); } T.sort((a, b) => a - b); const slow = findPeriod([{ source: 'ZTF data release', band: 'r', points: T.map((x) => [x, 17 + (x - 59200) / 4000 + 0.3 * Math.exp(-((x - 59000) ** 2) / 90000) + 0.02 * gauss(), 0.02]) }]); assert.equal(slow.convincing, false, String(slow.period)); }
  for (const d of [1, 0.99727, 0.9969, 0.5, 0.49863, 1 / 3, 0.25, 365.25, 29.53]) assert.equal(rhythm(1 / d, 2000), true, String(d)); for (const d of [0.268038, 0.5566565, 0.95, 1.05, 3.7, 130]) assert.equal(rhythm(1 / d, 2000), false, String(d));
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
  assert.equal(against(0.55666, 0.5566565), 'same'); assert.equal(against(0.251266, 0.5025347), 'half'); assert.equal(against(1.1, 0.55), 'double'); assert.equal(against(0.3, 0.5), 'other'); assert.equal(against(0.1056287, 0.268038), 'daily'); assert.equal(against(0.113912, 0.257203), 'daily'); assert.equal(against(0.3, null), null); assert.equal(lasts(0.55666), '13 h 22 min'); assert.equal(lasts(0.05), '72.0 minutes'); assert.equal(lasts(130), '130.0 days');
  assert.equal(reportOrder({ level: 'nothing', inGalaxy: true, latitude: 2 })[0], 'tns'); assert.equal(reportOrder({ level: 'nothing', inGalaxy: false, latitude: 3 })[0], 'cbat'); assert.equal(reportOrder({ level: 'star', inGalaxy: false, latitude: 3 })[0], 'aavso'); assert.deepEqual(reportOrder({ level: 'mover' }).length, 4);
  const r = result({ failed: ['NED'], unchecked: [{ name: 'Transient Name Server' }], blind: [{ name: 'Fink' }] }), t = summary({ place: { name: 'X', ra: 200, dec: 40 }, at: '2024-06-01T05:00', observer: 'ZTF', radius: 5, result: r, judged: verdict(r), series: [{ source: 'ZTF data release', band: 'r', points: [[58000, 15, 0.1], [58001, 15.4, 0.1]] }], made: new Date('2026-12-31T00:00:00Z') });
  for (const want of ['13h 20m 00.00s', 'Did not answer: NED', 'Cannot see this part of the sky: Fink', 'Not checked: Transient Name Server', 'median magnitude 15.20', 'Nothing is catalogued within 5″', 'not a confirmation']) assert.ok(t.includes(want), want);
});

test('links: an impossible date or an empty position is noticed', () => {
  assert.equal(dateOf('2023-06-01'), '2023-06-01'); assert.equal(dateOf('2023-06-01T07:34Z'), '2023-06-01T07:34'); assert.equal(dateOf('2023-06-01T07:34:01.5'), '2023-06-01T07:34:01'); for (const bad of ['2023-02-31', '1700-01-01', '2023-06-01T25:00', 'soon', '', null, '2023-6-1']) assert.equal(dateOf(bad), '', String(bad));
  for (const good of ['2023-06-01', '1850-01-01', '2024-02-29T23:59']) assert.doesNotThrow(() => moment(dateOf(good)));
  const at = (q) => placeOf(new URLSearchParams(q)); assert.deepEqual(at('ra=0&dec=0'), { ra: 0, dec: 0 }); assert.deepEqual(at('ra=359.9&dec=-90'), { ra: 359.9, dec: -90 }); for (const bad of ['ra=&dec=', 'ra=10', 'ra=%20&dec=5', 'ra=360&dec=0', 'ra=1&dec=91', 'ra=x&dec=1']) assert.equal(at(bad), null, bad);
});
test('a filter keeps its colour from chart to chart, and every quote names a page', () => {
  assert.deepEqual(tints(['g', 'r', 'i']), { g: INK.a, r: INK.b, i: INK.c }); assert.equal(tints(['r', 'g']).r, INK.b); assert.equal(tints(['r', 'g']).g, INK.a); assert.equal(new Set(Object.values(tints(['r', 'i', 'z']))).size, 3); assert.equal(tints(['g', 'r', 'i', 'z', 'y']).y, INK.b);
  for (const x of Object.values(REPORTS)) { assert.match(x.from || x.url, /^https:/); assert.ok(!/…/.test(x.quote)); assert.ok(!/—/.test(JSON.stringify(x))); } assert.match(REPORTS.cbat.from, /DiscoveryInfo/); assert.match(REPORTS.mpc.from, /mpc-processing/); assert.match(REPORTS.mpc.more[1], /archival-submissions/);
  const r = result({ checked: [], failed: ALL }), t = summary({ place: { name: 'X', ra: 200, dec: 40 }, radius: 5, result: r, judged: verdict(r) }); assert.match(t, /Result: Nobody answered/); assert.match(t, /No service answered, so what is catalogued here is not known/);
});
