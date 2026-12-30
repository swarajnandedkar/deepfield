# Deepfield

Browse deep-space telescope and spacecraft data from NASA, ISRO, ESA, JAXA, ESO and Canada in one web app.

The Sky page is a zoomable map of the whole sky, with about 1,300 survey maps from gamma rays to radio. Search for an object to see what 19 archives hold there, with previews and download links. Radio mode has 15 maps from 54 MHz to 150 GHz, including one from GMRT, India's radio telescope near Pune. All but the VLA's 3 GHz map load as raw FITS pixels, scaled to what is in view.

Each object has its own page with redshift, distance, cutouts at several wavelengths, a radio spectral index, published photometry and recent arXiv papers. You can lay one map over another, measure angles, and tag anything you find. Tags stay in your browser and export to CSV, JSON or DS9 regions.

The other pages:

- Missions shows where 26 deep-space craft are now, from JPL Horizons, and which ones the Deep Space Network is talking to.
- Raw frames has unprocessed images from Voyager, Cassini, New Horizons, Galileo, Perseverance and Curiosity.
- Gallery has processed pictures from Webb, Hubble, ISRO, NASA and ESO.
- Exoplanets is the NASA Exoplanet Archive table. Each planet links to its place in the sky.
- Alerts lists supernova candidates with light curves, and gravitational-wave detections.
- Query runs ADQL against nine archives, then plots the rows or puts them on the sky.
- Planner works out when a target is visible from 16 observatories, including GMRT and Hanle.
- Sources says what each service provides and whether it is answering.

## Running it

You need Node 20 or later. There is nothing to install and no API key.

```bash
npm start
```

Then open http://localhost:4173, or set `PORT` to use another port.

To deploy on Netlify, import the repo as it is. `public/` is the site, `netlify/functions/api.mjs` serves `/api/*`, and there is no build command or environment variable to set.

`npm test` runs offline. `npm run test:live` calls the real archives, so it also fails when one of them is down.

## Code

| Path | What it does |
| --- | --- |
| `lib/archives.mjs` | One adapter per telescope archive, all returning the same record shape. Add a telescope here. |
| `lib/workbench.mjs` | Radio sources, photometry, papers, alerts and catalogue queries. |
| `lib/missions.mjs` | The spacecraft list, Horizons positions and the Deep Space Network feed. |
| `lib/images.mjs` | Agency galleries and raw frames. |
| `lib/api.mjs` | Routes, name lookup, survey registry and service checks. |
| `public/js/` | The interface, in plain ES modules with no build step. |
| `data/`, `public/data/` | Bundled catalogues, built by `scripts/build-astrosat.mjs` and `scripts/build-catalogues.mjs`. |

## Data

Most data is read live. These catalogues are bundled because their public servers were slow or down:

- AstroSat UVIT DR1, 420,363 detections (Piridi et al. 2024, ApJS 275, 34), from VizieR
- AstroSat UVIT survey of M31, 74,907 detections (Leahy et al. 2020, ApJS 247, 47), from VizieR
- GMRT TGSS ADR1, 623,604 sources at 150 MHz (Intema et al. 2017), from NASA HEASARC
- 19,999 labelled objects from the Messier, NGC 2000.0, ATNF pulsar, Green supernova remnant, Harris globular cluster and Abell cluster catalogues, from NASA HEASARC

ISRO keeps its raw AstroSat, Chandrayaan, Aditya-L1 and XPoSat data behind personal logins on AstroBrowse and PRADAN. Deepfield links to both portals but cannot search them.

## Credits

Pictures and data belong to the agencies and teams named beside them. Check each agency's terms before you reuse them. The sky viewer is [Aladin Lite](https://aladin.cds.unistra.fr/) by CDS, under LGPL-3.0 (licence in `public/vendor/aladin`). Object names are looked up with the MAST resolver, NED and SIMBAD.
