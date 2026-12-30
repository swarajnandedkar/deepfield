// Imagery: processed pictures from agency galleries, and raw frames from spacecraft cameras.
import { get, cached, clean, https } from './util.mjs';
import { stripTags, unescapeHtml } from './parse.mjs';

// ESA/Webb, ESA/Hubble and ESO run the same gallery software, which embeds its results as a script array.
export function parseGallery(html, base) {
  const js = html.match(/var images = \[([\s\S]*?)\];/)?.[1] || '';
  const str = (b, k) => { const v = b.match(new RegExp(`\\b${k}:\\s*'((?:[^'\\\\]|\\\\.)*)'`))?.[1]; return v === undefined ? null : unescapeHtml(v.replace(/\\u([\da-f]{4})/gi, (m, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\(.)/g, '$1')); };
  return [...js.matchAll(/\{([\s\S]*?)\}/g)].map(([, b]) => ({
    id: str(b, 'id'), title: str(b, 'title'), thumb: str(b, 'src'), page: base + str(b, 'url'), date: str(b, 'potw') || null,
    width: Number(b.match(/width:\s*(\d+)/)?.[1]) || null, height: Number(b.match(/height:\s*(\d+)/)?.[1]) || null,
  })).filter((x) => x.id && x.thumb);
}

const gallery = (base, root, credit) => ({
  async search({ q, page }) {
    const u = `${base}${root}${page > 1 ? `page/${page}/` : ''}${q ? `?search=${encodeURIComponent(q)}` : ''}`;
    let html;
    try { html = await get(u, { as: 'text' }); } catch (e) { if (page > 1 && /404/.test(e.message)) return { items: [], more: false }; throw e; }
    const items = parseGallery(html, base).map((x) => ({ ...x, credit, large: x.thumb.replace('/thumb300y/', '/screen/'), full: x.thumb.replace('/thumb300y/', '/large/') }));
    return { items, more: items.length >= 20 };
  },
  async detail(id) {
    if (!/^[\w-]+$/.test(id)) return null;
    const html = await get(`${base}${root}${id}/`, { as: 'text' });
    const main = html.slice(html.indexOf('</h1>') + 5).replace(/<(script|style)\b[\s\S]*?<\/\1>/g, '');
    const end = main.search(/class="credit"|<h3|<p[^>]*>\s*(?:<[^>]+>\s*)*Credit:/);
    const credit = main.match(/<div class="credit">([\s\S]*?)<\/div>/)?.[1];
    return { text: stripTags(main.slice(0, end > 0 ? end : 4000).replace(/<[^>]*$/, '')).slice(0, 2500) || null, credit: credit ? stripTags(credit) : null };
  },
});

const nasa = {
  async search({ q, page }) {
    const d = await get(`https://images-api.nasa.gov/search?media_type=image&page_size=48&page=${page}&q=${encodeURIComponent(q || 'deep space')}`);
    const c = d.collection || {};
    const items = (c.items || []).map((i) => {
      const m = i.data?.[0] || {}, links = i.links || [];
      const pick = (s) => links.find((l) => l.href?.includes(s))?.href;
      const thumb = pick('~thumb') || links[0]?.href;
      if (!thumb) return null;
      const by = (s) => https(encodeURI(decodeURI(thumb)).replace('~thumb', s));
      return {
        id: m.nasa_id, title: m.title, thumb: https(pick('~small') || thumb), large: https(pick('~large') || pick('~medium')) || by('~medium'), full: https(pick('~orig')) || by('~orig'),
        date: m.date_created?.slice(0, 10), text: m.description ? stripTags(m.description) : null, credit: [m.center && `NASA ${m.center}`, m.secondary_creator || m.photographer].filter(Boolean).join(' / ') || 'NASA',
        page: `https://images.nasa.gov/details/${encodeURIComponent(m.nasa_id)}`,
      };
    }).filter(Boolean);
    return { items, total: c.metadata?.total_hits, more: (c.links || []).some((l) => l.rel === 'next') };
  },
};

export const ISRO_PAGES = {
  chandrayaan3: ['Chandrayaan-3', 'chandrayaan3_gallery.html'],
  suit: ['Aditya-L1 SUIT solar images', 'Aditya_L1_SUIT.html'],
  aditya: ['Aditya-L1', 'AdityaL1_gallery.html'],
  xposat: ['XPoSat', 'XpoSat_Gallery.html'],
  astrosat: ['AstroSat', 'AstroSat.html'],
};
export function parseIsro(html, mission, page) {
  const out = new Map();
  const add = (src, title) => {
    if (!src || !/\/media_isro\/image\//.test(src) || /\/icon\/|logo|banner|footer/i.test(src)) return;
    const url = `https://www.isro.gov.in${encodeURI(decodeURI(src.replace(/^https?:\/\/[^/]+/, '')))}`;
    const t = clean(title ? stripTags(title) : null);
    const had = out.get(url);
    if (!had || (t && t.length > had.title.length)) out.set(url, { id: url, title: t || mission, thumb: url, large: url, full: url, page: `https://www.isro.gov.in/${page}`, credit: 'ISRO', set: mission });
  };
  for (const [, a] of html.matchAll(/<a\b([^>]*gallery-lightbox[^>]*)>/g)) add(a.match(/href="([^"]*)"/)?.[1], a.match(/title="([^"]*)"/)?.[1]);
  for (const [, a] of html.matchAll(/<img\b([^>]*)>/g)) add(a.match(/\bsrc="([^"]*)"/)?.[1], a.match(/\btitle="([^"]*)"/)?.[1] || a.match(/\balt="([^"]*)"/)?.[1]);
  return [...out.values()];
}
const isro = {
  async search({ q, set }) {
    const keys = ISRO_PAGES[set] ? [set] : Object.keys(ISRO_PAGES);
    const got = await Promise.allSettled(keys.map((k) => cached(`isro:${k}`, 6 * 3600e3, async () => parseIsro(await get(`https://www.isro.gov.in/${ISRO_PAGES[k][1]}`, { as: 'text' }), ISRO_PAGES[k][0], ISRO_PAGES[k][1]))));
    const ok = got.filter((g) => g.status === 'fulfilled');
    if (!ok.length) throw got[0].reason;
    const items = ok.flatMap((g) => g.value).filter((i) => !q || `${i.title} ${i.set}`.toLowerCase().includes(q.toLowerCase()));
    return { items, total: items.length, more: false };
  },
};

export const GALLERIES = {
  webb: gallery('https://esawebb.org', '/images/', 'ESA/Webb, NASA & CSA'),
  hubble: gallery('https://esahubble.org', '/images/', 'NASA & ESA Hubble'),
  eso: gallery('https://www.eso.org', '/public/images/', 'ESO'),
  nasa, isro,
};

// ---------- Raw frames ----------

const OPUS = 'https://opus.pds-rings.seti.org/opus/api';
export const OPUS_MISSIONS = ['Voyager', 'Cassini', 'New Horizons', 'Galileo'];
const opusQuery = ({ mission, planet, target, instrument, from, to }) => {
  const p = new URLSearchParams({ mission });
  if (planet) p.set('planet', planet);
  if (target) p.set('target', target);
  if (instrument) p.set('instrument', instrument);
  if (from) p.set('time1', from);
  if (to) p.set('time2', to);
  return p;
};
export async function opus({ start = 1, limit = 48, ...f }) {
  const { mission } = f, p = opusQuery(f);
  p.set('startobs', start); p.set('limit', limit); p.set('order', 'time1,opusid');
  const cols = 'opusid,instrument,planet,target,time1,observationduration';
  const [im, da] = await Promise.all([get(`${OPUS}/images.json?${p}`), get(`${OPUS}/data.json?${p}&cols=${cols}`)]);
  const meta = new Map((da.page || []).map((r) => [r[0], r]));
  return {
    total: im.available,
    items: (im.data || []).map((x) => {
      const m = meta.get(x.opus_id) || [];
      return {
        id: x.opus_id, title: m[3] && m[3] !== 'None' ? m[3] : 'No target recorded', instrument: m[1], planet: m[2], date: m[4], exposure: Number(m[5]) || null,
        thumb: x.small_url || x.thumb_url, large: x.full_url || x.med_url, full: x.full_url, credit: `NASA/JPL, ${mission}, PDS Ring-Moon Systems Node`,
        page: `https://opus.pds-rings.seti.org/opus/#/opusid=${encodeURIComponent(x.opus_id)}&view=detail&detail=${encodeURIComponent(x.opus_id)}`,
        download: `${OPUS}/download/${encodeURIComponent(x.opus_id)}.zip`,
      };
    }).filter((x) => x.thumb),
  };
}
export const opusFacets = ({ mission, planet }) => cached(`facets:${mission}:${planet}`, 864e5, async () => {
  const q = opusQuery({ mission, planet });
  const [ins, pl, ta] = await Promise.all([get(`${OPUS}/meta/mults/instrument.json?${q}`), get(`${OPUS}/meta/mults/planet.json?${new URLSearchParams({ mission })}`), get(`${OPUS}/meta/mults/target.json?${q}`)]);
  const list = (o) => Object.entries(o.mults || {}).filter(([, n]) => n > 0).map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n);
  return { instruments: list(ins), planets: list(pl), targets: list(ta) };
});

export async function mars({ rover, page = 1 }) {
  const cat = rover === 'Curiosity' ? 'msl' : 'mars2020';
  const d = await get(`https://mars.nasa.gov/rss/api/?feed=raw_images&category=${cat}&feedtype=json&num=48&page=${page - 1}&order=sol+desc`);
  return {
    total: d.total_images ?? d.total_results ?? null,
    items: (d.images || []).map((x) => ({
      id: x.imageid, title: `${x.camera?.instrument || 'Camera'}, sol ${x.sol}`, instrument: x.camera?.instrument, planet: 'Mars', date: x.date_taken_utc?.slice(0, 19), text: clean(x.caption),
      thumb: https(x.image_files?.small || x.image_files?.medium), large: https(x.image_files?.large || x.image_files?.full_res), full: https(x.image_files?.full_res), credit: clean(x.credit) || 'NASA/JPL-Caltech', page: https(x.link),
    })).filter((x) => x.thumb),
  };
}
