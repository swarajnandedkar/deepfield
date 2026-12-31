# Deepfield

Browse deep-space telescope and spacecraft data from NASA, ISRO, ESA, JAXA, ESO and Canada in one web app.

The Sky page is a zoomable map of the whole sky, with about 1,300 survey maps from gamma rays to radio. Search for an object to see what 19 archives hold there, with previews and download links. Radio mode has 15 maps from 54 MHz to 150 GHz, including one from GMRT, India's radio telescope near Pune. All but the VLA's 3 GHz map load as raw FITS pixels, scaled to what is in view.

Each object has its own page with redshift, distance, cutouts at several wavelengths, a radio spectral index, published photometry and recent arXiv papers. You can lay one map over another, measure angles, and tag anything you find. Tags stay in your browser and export to CSV, JSON or DS9 regions.

Timeline puts images of one place from different years side by side, from Harvard glass plates of the 1880s to last week's survey images, plus radio and infrared. It lines two of them up and marks what appeared, vanished, moved or changed brightness. You can add filters, play every date as a time-lapse, play only the difference, and press any spot to chart its brightness over the years.

Hunt is for finding things yourself:

- Moving objects adds hundreds of TESS images together along every likely path, so that something too faint for one image shows up. It finds the dwarf planet Sedna without being told where to look. You can hide made-up objects in the images to see how faint a search reached.
- Planets searches a star's brightness for a small dip that repeats, runs the checks that catch most false alarms, and says whether the dip is already known. It can work through a patch of sky star by star.
- Watch list looks for new alerts, images and changes at places you choose, while the app is open.
- Check a spot says what is catalogued at a position, shows its brightness history, and explains where to report a find.

Everything these tools flag is a candidate for you to check. Deepfield uses no AI, and it never submits anything for you. Alert classes shown from ALeRCE come from that service's own classifier.

Offline saves sky maps in your browser, so the Sky page works without a connection. Radio, microwave, infrared, ultraviolet, X-ray and gamma-ray maps can be saved. Visible-light surveys are too large.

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

If you have an account with the [Transient Name Server](https://www.wis-tns.org/content/tns-getting-started), you can set `TNS_MARKER` to the marker it describes, and Check a spot will also read its daily list of new supernovae. The marker names a person, so without it Deepfield never contacts that server.

`npm test` runs offline. `npm run test:live` calls the real archives, so it also fails when one of them is down.

## Code

| Path | What it does |
| --- | --- |
| `lib/archives.mjs` | One adapter per telescope archive, all returning the same record shape. Add a telescope here. |
| `lib/workbench.mjs` | Radio sources, photometry, papers, alerts and catalogue queries. |
| `lib/missions.mjs` | The spacecraft list, Horizons positions and the Deep Space Network feed. |
| `lib/images.mjs` | Agency galleries and raw frames. |
| `lib/timeline.mjs`, `lib/fitscut.mjs` | Dated images of one place, cut out of large files by byte range. |
| `lib/planets.mjs`, `public/js/transit/` | TESS light curves, and the search for repeating dips, which runs in web workers. |
| `lib/movers.mjs`, `public/js/stack/` | TESS image cutouts, and the search along moving paths, also in web workers. |
| `lib/known.mjs` | What is already catalogued at a position and time. |
| `public/js/changes.js` | Lining two images up and comparing them. |
| `public/sw.js`, `public/js/offline.js` | Saved sky maps and the offline copy of the app. Add new browser files to `FILES` in `sw.js`; a test fails if one is missing. |
| `lib/api.mjs` | Routes, name lookup, survey registry and service checks. |
| `public/js/` | The interface, in plain ES modules with no build step. |
| `data/`, `public/data/` | Bundled catalogues. Most are built by `scripts/build-astrosat.mjs` and `scripts/build-catalogues.mjs`. |

## Data

Most data is read live. These catalogues are bundled, mostly because their public servers were slow or down:

- AstroSat UVIT DR1, 420,363 detections (Piridi et al. 2024, ApJS 275, 34), from VizieR
- AstroSat UVIT survey of M31, 74,907 detections (Leahy et al. 2020, ApJS 247, 47), from VizieR
- GMRT TGSS ADR1, 623,604 sources at 150 MHz (Intema et al. 2017), from NASA HEASARC
- 4,577 eclipsing binary stars found by TESS (Prša et al. 2022, ApJS 258, 16), from NASA MAST
- 19,999 labelled objects from the Messier, NGC 2000.0, ATNF pulsar, Green supernova remnant, Harris globular cluster and Abell cluster catalogues, from NASA HEASARC

ISRO keeps its raw AstroSat, Chandrayaan, Aditya-L1 and XPoSat data behind personal logins on AstroBrowse and PRADAN. Deepfield links to both portals but cannot search them.

## Credits

Pictures and data belong to the agencies and teams named beside them. Check each agency's terms before you reuse them. The sky viewer is [Aladin Lite](https://aladin.cds.unistra.fr/) by CDS, under LGPL-3.0 (licence in `public/vendor/aladin`). Object names are looked up with the MAST resolver, NED and SIMBAD.
