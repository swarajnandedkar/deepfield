import { h, api, ext } from './dom.js';

const S = [
  ['NASA', [
    ['mast', 'MAST', 'Webb, Hubble, TESS, Kepler and GALEX observations.', 'https://archive.stsci.edu/'], ['heasarc', 'HEASARC', 'NuSTAR, Swift, NICER and XRISM high-energy observations.', 'https://heasarc.gsfc.nasa.gov/'],
    ['harvard', 'Harvard plates (DASCH)', 'Glass plates of the sky from 1885 to 1992, for the Timeline.', 'https://dasch.cfa.harvard.edu/'], ['plates', 'Palomar and UK Schmidt plates', 'Photographic surveys from 1949 to 1999, scanned by STScI.', 'https://archive.stsci.edu/cgi-bin/dss_form'], ['legacy', 'DECam, Bok and Mayall', 'Single exposures behind the Legacy Surveys, 2013 to 2021.', 'https://www.legacysurvey.org/'], ['irsa', 'IRSA', 'Dated images from ZTF, PTF, WISE and NEOWISE.', 'https://irsa.ipac.caltech.edu/'], ['tesslc', 'TESS light curves', 'Brightness of stars every few minutes, for the planet hunt. From NASA’s MAST archive.', 'https://archive.stsci.edu/missions-and-data/tess'], ['tesscut', 'TESScut', 'Patches of TESS images, for finding moving objects.', 'https://mast.stsci.edu/tesscut/'], ['exofop', 'ExoFOP', 'What follow-up observers wrote about each planet candidate.', 'https://exofop.ipac.caltech.edu/tess/'], ['exoplanets', 'NASA Exoplanet Archive', 'Confirmed planets and their measured properties.', 'https://exoplanetarchive.ipac.caltech.edu/'], ['opus', 'PDS OPUS', 'Voyager, Cassini, New Horizons and Galileo raw frames.', 'https://opus.pds-rings.seti.org/'],
    ['horizons', 'JPL Horizons', 'Spacecraft and planet positions.', 'https://ssd.jpl.nasa.gov/horizons/'], ['dsn', 'Deep Space Network', 'Which antenna is talking to which craft, live.', 'https://eyes.nasa.gov/apps/dsn-now/'], ['nasa', 'NASA Image Library', 'Processed pictures from every NASA centre.', 'https://images.nasa.gov/']]],
  ['ISRO', [
    ['astrosat', 'AstroSat UVIT DR1', 'The first full UVIT catalogue: 420,363 ultraviolet detections (Piridi et al. 2024). A copy ships with Deepfield, because its public mirrors are slow.', 'https://ui.adsabs.harvard.edu/abs/2024ApJS..275...34P/abstract'],
    ['astrosat', 'AstroSat survey of M31', 'UVIT’s 74,907 detections in the Andromeda Galaxy (Leahy et al. 2020), also bundled.', 'https://ui.adsabs.harvard.edu/abs/2020ApJS..247...47L/abstract'],
    ['isro', 'ISRO mission pages', 'Chandrayaan-3, Aditya-L1, XPoSat and AstroSat pictures.', 'https://www.isro.gov.in/']]],
  ['ESA', [['esasky', 'ESASky', 'XMM-Newton, Euclid, Herschel, ISO, plus Webb, Hubble, Chandra, Suzaku, AKARI and ALMA.', 'https://sky.esa.int/']]],
  ['JAXA', [['darts', 'DARTS', 'XRISM, Suzaku, MAXI and AKARI sky maps.', 'https://darts.isas.jaxa.jp/']]],
  ['Radio observatories', [
    ['tgss', 'GMRT, India', 'The TGSS all-sky survey at 150 MHz: maps from ASTRON, plus 623,604 sources bundled from NASA HEASARC (Intema et al. 2017).', 'https://tgssadr.strw.leidenuniv.nl/'],
    ['casda', 'ASKAP, Australia', 'RACS maps and source lists at 888 MHz and 1.37 GHz.', 'https://research.csiro.au/casda/'], ['astron', 'LOFAR, Netherlands', 'LoTSS and LoLSS maps and source lists at 54 and 144 MHz.', 'https://lofar-surveys.org/'], ['vlass', 'VLA, United States', 'The VLASS map at 3 GHz, from NRAO’s own server. NVSS comes from CDS and HEASARC.', 'https://science.nrao.edu/vlass']]],
  ['ESO and Canada', [['eso', 'ESO Science Archive', 'VLT, VISTA and La Silla data.', 'https://archive.eso.org/scienceportal/'], ['cadc', 'Canadian Astronomy Data Centre', 'Gemini, CFHT and JCMT data.', 'https://www.cadc-ccda.hia-iha.nrc-cnrc.gc.ca/']]],
  ['Research tools', [['vsx', 'AAVSO Variable Star Index', 'Known and suspected variable stars.', 'https://vsx.aavso.org/'], ['gaia', 'Gaia DR3 at MAST', 'Stars, how they move, and their brightness over time.', 'https://mast.stsci.edu/'], ['skybot', 'IMCCE SkyBoT', 'Which known asteroids and comets were at a place at a time.', 'https://ssp.imcce.fr/webservices/skybot/'], ['snad', 'SNAD ZTF viewer', 'Brightness measurements from the ZTF data releases.', 'https://ztf.snad.space/'], ['bts', 'ZTF Bright Transient Survey', 'Named bright supernovae.', 'https://sites.astro.caltech.edu/ztf/bts/bts.php'], ['antares', 'ANTARES', 'A second reader of the Zwicky survey alerts.', 'https://antares.noirlab.edu/'], ['fink', 'Fink', 'Alerts from the Rubin Observatory.', 'https://lsst.fink-portal.org/'], ['ned', 'NED', 'Redshifts and published photometry for the object page.', 'https://ned.ipac.caltech.edu/'], ['arxiv', 'arXiv', 'Papers that mention an object.', 'https://arxiv.org/'], ['alerce', 'ALeRCE', 'Supernova candidates and light curves from the Zwicky Transient Facility.', 'https://alerce.online/'], ['gracedb', 'GraceDB', 'Gravitational-wave events from LIGO, Virgo and KAGRA.', 'https://gracedb.ligo.org/']]],
  ['Shared services', [['hips', 'CDS sky surveys', 'Over 1,200 sky maps in the atlas.', 'https://aladin.cds.unistra.fr/hips/'], ['simbad', 'SIMBAD', 'What an object is, from two mirrors of the catalogue in Strasbourg, whose own site has been offline since December 2026.', 'https://simbad.idia.ac.za/simbad/'], ['names', 'Object names', 'Name lookup by the MAST resolver at STScI, with NED and SIMBAD as fallbacks.', 'https://mastresolver.stsci.edu/Santa-war/']]],
];
export function show(root) {
  const cells = [];
  const run = () => cells.forEach(async ([id, el]) => {
    el.className = 'state'; el.textContent = 'Checking…';
    try { const d = await api('status', { id }); el.classList.add(d.ok ? 'ok' : 'bad'); el.textContent = d.ok ? (['astrosat', 'tgss'].includes(id) ? 'Bundled copy' : `Answering, ${(d.ms / 1000).toFixed(1)} s`) : `Not answering: ${d.why}`; } catch { el.classList.add('bad'); el.textContent = 'Could not check'; }
  });
  root.append(h('section', { class: 'page' }, h('h1', null, 'Sources'), h('p', { class: 'lede' }, 'Read live from these public services, except the AstroSat, GMRT and labelled-object catalogues, which are bundled. Each record links back to its source.'),
    h('button', { class: 'btn', onclick: run }, 'Check again'),
    S.map(([agency, list]) => h('section', { class: 'src' }, h('h2', null, agency), h('ul', null, list.map(([id, name, what, url]) => { const st = h('span', { class: 'state' }); cells.push([id, st]); return h('li', null, h('div', null, ext(url, name), h('p', null, what)), st); })))),
    h('section', { class: 'src' }, h('h2', null, 'What ISRO keeps behind a login'),
      h('p', { class: 'body' }, 'ISRO releases raw AstroSat observations through AstroBrowse, and Chandrayaan, Aditya-L1 and XPoSat instrument data through PRADAN. Both need a free personal account, so Deepfield cannot search them for you.'),
      h('div', { class: 'row' }, ext('https://astrobrowse.issdc.gov.in/astro_archive/archive/Home.jsp', 'Open AstroBrowse', 'btn'), ext('https://pradan.issdc.gov.in/', 'Open PRADAN', 'btn')))));
  run();
  return {};
}
