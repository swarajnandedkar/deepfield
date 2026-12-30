// Deep-space missions: positions from JPL Horizons, live links from the Deep Space Network.
import { get, cached } from './util.mjs';

// id = JPL Horizons spacecraft number; the Deep Space Network feed uses the same numbers.
export const MISSIONS = [
  { id: -31, name: 'Voyager 1', agency: 'NASA', launch: '1977-09-05', at: 'Interstellar space', opus: 'Voyager', about: 'The most distant human-made object. Flew past Jupiter and Saturn, and has been in interstellar space since 2012.', url: 'https://science.nasa.gov/mission/voyager/' },
  { id: -32, name: 'Voyager 2', agency: 'NASA', launch: '1977-08-20', at: 'Interstellar space', opus: 'Voyager', about: 'The only spacecraft to have visited all four giant planets. Entered interstellar space in 2018.', url: 'https://science.nasa.gov/mission/voyager/' },
  { id: -98, name: 'New Horizons', agency: 'NASA', launch: '2006-01-19', at: 'Kuiper Belt', opus: 'New Horizons', about: 'First reconnaissance of Pluto, in July 2015, then of Arrokoth in January 2019.', url: 'https://science.nasa.gov/mission/new-horizons/' },
  { id: -23, name: 'Pioneer 10', agency: 'NASA', launch: '1972-03-03', at: 'Outer solar system, silent', about: 'First craft through the asteroid belt and past Jupiter. Last heard from in January 2003; its position is predicted.', url: 'https://science.nasa.gov/mission/pioneer-10/' },
  { id: -24, name: 'Pioneer 11', agency: 'NASA', launch: '1973-04-06', at: 'Outer solar system, silent', about: 'First craft to visit Saturn, in 1979. Contact ended in 1995; its position is predicted.', url: 'https://science.nasa.gov/mission/pioneer-11/' },
  { id: -61, name: 'Juno', agency: 'NASA', launch: '2011-08-05', at: 'Jupiter orbit', about: 'Maps Jupiter’s gravity, magnetic field and deep atmosphere from a polar orbit.', url: 'https://science.nasa.gov/mission/juno/' },
  { id: -159, name: 'Europa Clipper', agency: 'NASA', launch: '2024-10-14', at: 'Cruise to Jupiter', about: 'Will study whether the ocean beneath Europa’s ice could support life.', url: 'https://science.nasa.gov/mission/europa-clipper/' },
  { id: -28, name: 'JUICE', agency: 'ESA', launch: '2023-04-14', at: 'Cruise to Jupiter', about: 'Bound for Ganymede, Callisto and Europa, with a planned orbit of Ganymede.', url: 'https://www.esa.int/Science_Exploration/Space_Science/Juice' },
  { id: -49, name: 'Lucy', agency: 'NASA', launch: '2021-10-16', at: 'Cruise to the Trojans', about: 'Touring the Trojan asteroids that share Jupiter’s orbit.', url: 'https://science.nasa.gov/mission/lucy/' },
  { id: -255, name: 'Psyche', agency: 'NASA', launch: '2023-10-13', at: 'Cruise to asteroid Psyche', about: 'On its way to a metal-rich asteroid.', url: 'https://science.nasa.gov/mission/psyche/' },
  { id: -96, name: 'Parker Solar Probe', agency: 'NASA', launch: '2018-08-12', at: 'Close solar orbit', about: 'Flies through the Sun’s corona, closer than any craft before it.', url: 'https://science.nasa.gov/mission/parker-solar-probe/' },
  { id: -144, name: 'Solar Orbiter', agency: 'ESA', partners: 'NASA', launch: '2020-02-10', at: 'Inner solar orbit', about: 'Close-up images of the Sun, and views of its poles.', url: 'https://www.esa.int/Science_Exploration/Space_Science/Solar_Orbiter' },
  { id: -121, name: 'BepiColombo', agency: 'ESA', partners: 'JAXA', launch: '2018-10-20', at: 'Mercury', about: 'Two orbiters, one from ESA and one from JAXA, sent to Mercury.', url: 'https://www.esa.int/Science_Exploration/Space_Science/BepiColombo' },
  { id: -64, name: 'OSIRIS-APEX', agency: 'NASA', launch: '2016-09-08', at: 'Cruise to Apophis', about: 'Returned samples of asteroid Bennu in 2023 and is now heading for Apophis.', url: 'https://science.nasa.gov/mission/osiris-apex/' },
  { id: -37, name: 'Hayabusa2', agency: 'JAXA', launch: '2014-12-03', at: 'Extended mission', about: 'Returned samples of asteroid Ryugu in 2020. Its extended mission targets further small asteroids.', url: 'https://www.hayabusa2.jaxa.jp/en/' },
  { id: -91, name: 'Hera', agency: 'ESA', launch: '2024-10-07', at: 'Didymos rendezvous', about: 'Follows up NASA’s DART impact at the double asteroid Didymos.', url: 'https://www.esa.int/Space_Safety/Hera' },
  { id: -74, name: 'Mars Reconnaissance Orbiter', agency: 'NASA', launch: '2005-08-12', at: 'Mars orbit', about: 'High-resolution mapping of Mars, and a radio relay for the rovers.', url: 'https://science.nasa.gov/mission/mars-reconnaissance-orbiter/' },
  { id: -41, name: 'Mars Express', agency: 'ESA', launch: '2003-06-02', at: 'Mars orbit', about: 'Has imaged and sounded Mars from orbit since December 2003.', url: 'https://www.esa.int/Science_Exploration/Space_Science/Mars_Express' },
  { id: -143, name: 'ExoMars Trace Gas Orbiter', agency: 'ESA', partners: 'Roscosmos', launch: '2016-03-14', at: 'Mars orbit', about: 'Searches the Martian atmosphere for rare gases.', url: 'https://www.esa.int/Science_Exploration/Human_and_Robotic_Exploration/Exploration/ExoMars' },
  { id: -62, name: 'Hope', agency: 'UAESA', launch: '2020-07-19', at: 'Mars orbit', about: 'The Emirates Mars Mission, watching Martian weather from a high orbit.', url: 'https://www.emiratesmarsmission.ae/' },
  { id: -3, name: 'Mars Orbiter Mission', agency: 'ISRO', launch: '2013-11-05', at: 'Ended 2022', about: 'Mangalyaan, India’s first interplanetary mission. Reached Mars in September 2014 and worked there until contact was lost in 2022.', url: 'https://www.isro.gov.in/MarsOrbiterMissionSpacecraft.html' },
  { id: -156, name: 'Aditya-L1', agency: 'ISRO', launch: '2023-09-02', at: 'Sun–Earth L1', near: true, gallery: 'aditya', about: 'India’s first solar observatory in space, watching the Sun without interruption from L1.', url: 'https://www.isro.gov.in/Aditya_L1.html' },
  { id: -152, name: 'Chandrayaan-2 orbiter', agency: 'ISRO', launch: '2019-07-22', at: 'Lunar orbit', near: true, gallery: 'chandrayaan3', about: 'Maps the Moon from polar orbit, and relayed signals for Chandrayaan-3.', url: 'https://www.isro.gov.in/Chandrayaan_2.html' },
  { id: -155, name: 'Danuri', agency: 'KARI', launch: '2022-08-04', at: 'Lunar orbit', near: true, about: 'South Korea’s first lunar orbiter.', url: 'https://www.kari.re.kr/eng/' },
  { id: -170, name: 'James Webb', agency: 'NASA', partners: 'ESA, CSA', launch: '2021-12-25', at: 'Sun–Earth L2', near: true, archive: 'jwst', about: 'The largest telescope in space, observing the early universe in infrared light.', url: 'https://science.nasa.gov/mission/webb/' },
  { id: -211, name: 'Roman', agency: 'NASA', launch: '2026-08-30', at: 'Sun–Earth L2', near: true, about: 'Wide-field infrared surveys of dark energy, exoplanets and galaxies.', url: 'https://science.nasa.gov/mission/roman-space-telescope/' },
  { id: -680, name: 'Euclid', agency: 'ESA', launch: '2023-07-01', at: 'Sun–Earth L2', near: true, archive: 'euclid', about: 'Mapping a third of the sky to trace dark matter and dark energy.', url: 'https://www.esa.int/Science_Exploration/Space_Science/Euclid' },
];

const HZ = 'https://ssd.jpl.nasa.gov/api/horizons.api';
export async function vector(id, center, jd) {
  const u = `${HZ}?format=json&COMMAND='${id}'&OBJ_DATA='NO'&MAKE_EPHEM='YES'&EPHEM_TYPE='VECTORS'&CENTER='${center}'&TLIST='${jd.toFixed(5)}'&VEC_TABLE='3'&CSV_FORMAT='YES'&OUT_UNITS='AU-D'`;
  const { result = '', error } = await get(u, { timeout: 9000 });
  const body = result.split('$$SOE')[1]?.split('$$EOE')[0];
  if (!body) {
    const why = (error || result).match(/No ephemeris for target.*?after A\.D\. (\d{4}-[A-Z]{3}-\d\d)/i);
    return { ended: why?.[1] || null, missing: true };
  }
  const v = body.split(',').slice(2, 8).map(Number);
  return { r: v.slice(0, 3), v: v.slice(3, 6) };
}

/** Heliocentric ecliptic position and velocity for every craft, in au and au/day. */
export const positions = () => cached('positions', 30 * 60e3, async () => {
  const ms = Math.floor(Date.now() / 60e3) * 60e3, jd = ms / 864e5 + 2440587.5;
  const all = await Promise.allSettled([vector(399, '500@10', jd), vector(301, '500@10', jd), ...MISSIONS.map((m) => vector(m.id, '500@10', jd))]);
  const take = (p) => (p.status === 'fulfilled' ? p.value : { failed: p.reason.message });
  const [earth, moon, ...craft] = all.map(take);
  if (!earth.r) throw new Error('JPL Horizons did not answer');
  return { epoch: ms, earth, moon, missions: MISSIONS.map((m, i) => ({ ...m, ...craft[i] })) };
});

const attrs = (s) => Object.fromEntries([...s.matchAll(/(\w+)="([^"]*)"/g)].map(([, k, v]) => [k, v]));

export function parseDsn(xml, names = {}) {
  const dishes = [];
  let station = null;
  for (const m of xml.matchAll(/<station\b([^>]*)\/?>|<dish\b([^>]*)>([\s\S]*?)<\/dish>/g)) {
    if (m[1] !== undefined) { station = attrs(m[1]).friendlyName; continue; }
    const d = attrs(m[2]);
    const signals = [...m[3].matchAll(/<(up|down)Signal\b([^>]*)\/>/g)].map(([, dir, a]) => ({ dir, ...attrs(a) }))
      .filter((s) => s.active === 'true' && s.spacecraft)
      .map((s) => ({ dir: s.dir, type: s.signalType, band: s.band, rate: Number(s.dataRate) || 0, craft: s.spacecraft }));
    const targets = [...m[3].matchAll(/<target\b([^>]*)\/>/g)].map(([, a]) => attrs(a)).filter((t) => !/^(DSN|DSS|TEST)$/i.test(t.name))
      .map((t) => ({ id: -Number(t.id), code: t.name, name: names[t.name.toLowerCase()] || t.name, light: Number(t.rtlt) > 0 ? Number(t.rtlt) : null }));
    dishes.push({ dish: d.name.replace('DSS', 'DSS-'), station, activity: d.activity, az: Number(d.azimuthAngle), el: Number(d.elevationAngle), targets, signals });
  }
  const time = Number(xml.match(/<timestamp>(\d+)/)?.[1] || xml.match(/timeUTC="(\d+)/)?.[1]);
  return { time, dishes };
}

export const dsn = () => cached('dsn', 5e3, async () => {
  const names = await cached('dsn-names', 864e5, async () => {
    const x = await get('https://eyes.nasa.gov/apps/dsn-now/config.xml', { as: 'text' });
    return Object.fromEntries([...x.matchAll(/<spacecraft\b([^>]*)>/g)].map(([, a]) => attrs(a)).filter((a) => a.name).map((a) => [a.name.toLowerCase(), a.friendlyName]));
  }).catch(() => ({}));
  return parseDsn(await get(`https://eyes.nasa.gov/dsn/data/dsn.xml?r=${Math.floor(Date.now() / 5000)}`, { as: 'text' }), names);
});
