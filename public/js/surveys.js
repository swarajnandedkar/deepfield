// The wavelength tuner's stops, ordered from the shortest waves to the longest.
export const STOPS = [
  ['gamma', 'CDS/P/Fermi/color', 'Fermi', 'NASA', '100 MeV and up'],
  ['xray', 'JAXA/P/MAXI/GSC/Image', 'MAXI', 'JAXA', '2 to 20 keV'], ['xray', 'cxc.harvard.edu/P/cda/hips/allsky/rgb', 'Chandra', 'NASA', '0.2 to 6 nm'], ['xray', 'ESDC/P/XMM/EPIC-RGB', 'XMM', 'ESA', '0.2 to 12 keV'],
  ['uv', 'CDS/P/GALEXGR6_7/color', 'GALEX', 'NASA', '134 to 283 nm'],
  ['optical', 'CDS/P/DSS2/color', 'DSS', 'Digitized Sky Survey', '400 to 600 nm'], ['optical', 'CDS/P/PanSTARRS/DR1/color-i-r-g', 'Pan-STARRS', 'IfA Hawaii', '394 to 843 nm'], ['optical', 'CDS/P/HST/EPO', 'Hubble', 'NASA, ESA', '200 nm to 2 µm'], ['optical', 'CDS/P/Euclid/Q1/color', 'Euclid', 'ESA', '0.5 to 2 µm'], ['optical', 'CDS/P/Rubin/FirstLook', 'Rubin', 'NSF, DOE', '372 to 755 nm'],
  ['infrared', 'CDS/P/2MASS/color', '2MASS', 'NASA, NSF', '1.1 to 2.3 µm'], ['infrared', 'CDS/P/SPHEREx/QR2/color', 'SPHEREx', 'NASA', '0.75 to 5 µm'], ['infrared', 'CDS/P/JWST/EPO', 'Webb', 'NASA, ESA, CSA', '0.6 to 30 µm'], ['infrared', 'CDS/P/allWISE/color', 'WISE', 'NASA', '2.8 to 28 µm'], ['infrared', 'CDS/P/AKARI/FIS/Color', 'AKARI', 'JAXA', '65 to 140 µm'], ['infrared', 'ESAVO/P/Herschel/color', 'Herschel', 'ESA', '60 to 500 µm'],
  ['submm', 'CDS/P/PLANCK/R3/HFI/color', 'Planck', 'ESA', '0.35 to 0.85 mm'],
  ['radio', 'NRAO/P/VLASS-Quicklook-MedianStack', 'VLA', 'NRAO', '7 to 15 cm'], ['radio', 'CSIRO/P/RACS/mid/I', 'ASKAP', 'CSIRO', '21 to 23 cm'], ['radio', 'astron.nl/P/lotss_dr3_high', 'LOFAR', 'ASTRON', '1.8 to 2.5 m'],
].map(([band, id, name, agency, range]) => ({ band, id, name, agency, range }));

// Small-coverage surveys and a place where each one has data.
export const PARTIAL = { 'CDS/P/HST/EPO': 'Pillars of Creation', 'CDS/P/JWST/EPO': 'Cosmic Cliffs', 'CDS/P/Euclid/Q1/color': 'Euclid Deep Field North', 'CDS/P/Rubin/FirstLook': 'Trifid Nebula' };

export const PLACES = [
  ['Andromeda Galaxy', 10.6847, 41.2688, 2.6, 'Nearest large galaxy'], ['Pillars of Creation', 274.7, -13.807, 0.3, 'Eagle Nebula, M 16'], ['Cosmic Cliffs', 159.215, -58.622, 0.16, 'Edge of the Carina Nebula'],
  ['Hubble Ultra Deep Field', 53.1625, -27.7914, 0.12, 'Ten thousand galaxies'], ['Webb’s First Deep Field', 110.8375, -73.4539, 0.08, 'Galaxy cluster SMACS 0723'], ['M 87', 187.7059, 12.3911, 0.3, 'First imaged black hole'], ['Sagittarius A*', 266.4168, -29.0078, 0.5, 'Centre of the Milky Way'],
  ['Crab Nebula', 83.6331, 22.0145, 0.2, 'Supernova of 1054'], ['Orion Nebula', 83.8221, -5.3911, 1.2, 'Nearest massive nursery'], ['Trifid Nebula', 270.675, -22.972, 0.9, 'M 20'], ['Centaurus A', 201.365, -43.019, 0.5, 'Active galaxy'], ['Stephan’s Quintet', 338.99, 33.96, 0.12, 'Colliding galaxies'], ['COSMOS field', 150.1163, 2.2058, 1.2, 'Deep survey field'], ['Euclid Deep Field North', 269.73, 66.02, 1.5, 'Deep survey field'], ['TRAPPIST-1', 346.6224, -5.0414, 0.1, 'Seven rocky planets'],
].map(([name, ra, dec, fov, type]) => ({ name, ra, dec, fov, type }));

// Radio mode: the same tuner, spread across the radio spectrum. dec = declinations the survey reached.
const R = (band, id, name, freq, scope, dec = [-90, 90], fits = true) => ({ band, id, name, freq, agency: scope, range: freq, dec, radio: true, fits });
export const RADIO_BANDS = { metre: ['Metre waves', '#b0794a'], decimetre: ['Decimetre', '#c48b58'], centimetre: ['Centimetre', '#dba470'], millimetre: ['Millimetre', '#f0c492'] };
export const RADIO_STOPS = [
  R('metre', 'astron.nl/P/lolss_dr1', 'LoLSS', '54 MHz', 'LOFAR, Netherlands', [45, 62]), R('metre', 'CDS/P/VLSSr', 'VLSSr', '74 MHz', 'VLA, United States', [-30, 90]), R('metre', 'astron.nl/P/lotss_dr3_high', 'LoTSS', '144 MHz', 'LOFAR, Netherlands', [0, 90]), R('metre', 'astron.nl/P/tgssadr', 'TGSS', '150 MHz', 'GMRT, India', [-53, 90]),
  R('decimetre', 'CDS/P/WENSS', 'WENSS', '325 MHz', 'Westerbork, Netherlands', [28, 90]), R('decimetre', 'CDS/P/Haslam408/v2', 'Haslam', '408 MHz', 'Jodrell Bank, Effelsberg and Parkes'), R('decimetre', 'CDS/P/SUMSS', 'SUMSS', '843 MHz', 'Molonglo, Australia', [-90, -30]), R('decimetre', 'CSIRO/P/RACS/low/I', 'RACS low', '888 MHz', 'ASKAP, Australia', [-90, 41]), R('decimetre', 'CSIRO/P/RACS/mid/I', 'RACS mid', '1.37 GHz', 'ASKAP, Australia', [-90, 49]), R('decimetre', 'CDS/P/NVSS', 'NVSS', '1.4 GHz', 'VLA, United States', [-40, 90]), R('decimetre', 'CDS/P/HI4PI/NHI', 'Hydrogen', '1.42 GHz', 'Effelsberg and Parkes'),
  R('centimetre', 'NRAO/P/VLASS-Quicklook-MedianStack', 'VLASS', '3 GHz', 'VLA, United States', [-40, 90], false), R('centimetre', 'CDS/P/PLANCK/R3/LFI30', 'Planck', '30 GHz', 'ESA'),
  R('millimetre', 'CDS/P/CO-Dame-2022', 'Carbon monoxide', '115 GHz', 'CfA 1.2 m telescopes'), R('millimetre', 'CDS/P/ACT-PLANCK/DR4DR6/f150', 'ACT', '150 GHz', 'Atacama Cosmology Telescope and Planck'),
];
for (const s of STOPS) s.fits = RADIO_STOPS.some((x) => x.id === s.id && x.fits);
// Planck's map describes itself wrongly: its finest tiles are 256 pixels wide, not 128 as it says, and the viewer paints them black. Told what the
// map is like in advance, without that last step, the viewer shows it at every zoom. Saved copies stop there too (cap in lib/offline.mjs).
STOPS.find((s) => s.id === 'CDS/P/PLANCK/R3/HFI/color').as = { url: 'https://alasky.cds.unistra.fr/PLANCK/R3/HFI_Color_353_545_857', maxOrder: 2, tileSize: 128, imgFormat: 'png', cooFrame: 'galactic' };
export const RADIO_PLACES = [
  ['Cygnus A', 299.8682, 40.7339, 0.12, 'Brightest radio galaxy'], ['Hercules A', 252.7839, 4.9925, 0.15, 'Radio galaxy with giant jets'], ['Centaurus A', 201.365, -43.019, 9, 'Lobes twenty Moons long'], ['Fornax A', 50.6738, -37.2083, 1.3, 'Radio lobes around NGC 1316'], ['M 87', 187.7059, 12.3911, 0.35, 'Virgo A'], ['Cassiopeia A', 350.85, 58.815, 0.25, 'Young supernova remnant'], ['Crab Nebula', 83.6331, 22.0145, 0.3, 'Pulsar and remnant of 1054'],
  ['Galactic Centre', 266.4168, -29.0078, 1.6, 'Sagittarius A* and its arcs'], ['W 50', 287.956, 4.983, 2.6, 'Nebula blown by SS 433'], ['Vela remnant', 128.5, -45.83, 8, 'Supernova remnant'], ['3C 273', 187.2779, 2.0524, 0.1, 'First quasar identified'], ['Perseus A', 49.9507, 41.5117, 0.3, 'Heart of the Perseus Cluster'], ['NGC 6251', 248.1333, 82.5379, 1.2, 'Jet a million light-years long'], ['Orion Nebula', 83.8221, -5.3911, 1.2, 'Thermal radio source'],
].map(([name, ra, dec, fov, type]) => ({ name, ra, dec, fov, type }));

export const KINDS = { gal: 'Galaxies', clu: 'Galaxy clusters', neb: 'Nebulae', pn: 'Planetary nebulae', snr: 'Supernova remnants', psr: 'Pulsars', open: 'Open clusters', glob: 'Globular clusters' };
export const KIND = { gal: 'Galaxy', clu: 'Galaxy cluster', neb: 'Nebula', pn: 'Planetary nebula', snr: 'Supernova remnant', psr: 'Pulsar', open: 'Open cluster', glob: 'Globular cluster' };

// Without a connection the viewer is pointed at the copies the service worker keeps under /_maps (see /sw.js). Only the published pictures are
// saved, never the measured values, so nothing may ask for FITS then: the viewer would paint one flat colour.
let copies = false;
export const useCopies = (on) => { copies = on; };
/** Does this map show measured values, which need a scale, rather than a finished picture? */
export const measured = (s) => Boolean(s?.fits) && !copies;
/** Raw FITS tiles where the survey offers them, so bright sources are not clipped to white; the published picture otherwise. */
export const layer = (A, s) => (copies ? `${location.origin}/_maps/${s.id}` : s.fits ? A.imageHiPS(s.id, { imgFormat: 'fits', colormap: 'inferno', stretch: 'asinh' }) : s.as ? A.imageHiPS(s.as.url, { name: s.name, ...s.as }) : s.id);
