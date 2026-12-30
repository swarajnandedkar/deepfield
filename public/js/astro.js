// Positional astronomy and cosmology. Angles in degrees unless a name says otherwise.
const D = Math.PI / 180, mod = (x, m) => ((x % m) + m) % m, clamp = (x) => Math.max(-1, Math.min(1, x));
const sin = (d) => Math.sin(d * D), cos = (d) => Math.cos(d * D);

export function separation(a, b) {
  const h = Math.sin(((b.dec - a.dec) * D) / 2) ** 2 + cos(a.dec) * cos(b.dec) * Math.sin(((b.ra - a.ra) * D) / 2) ** 2;
  return (2 * Math.asin(Math.min(1, Math.sqrt(h)))) / D;
}
/** Position angle from a to b, east of north. */
export const positionAngle = (a, b) => mod(Math.atan2(sin(b.ra - a.ra) * cos(b.dec), cos(a.dec) * sin(b.dec) - sin(a.dec) * cos(b.dec) * cos(b.ra - a.ra)) / D, 360);
export function galactic(ra, dec) {
  const pole = 192.85948, pd = 27.12825, node = 122.93192;
  const b = Math.asin(clamp(sin(pd) * sin(dec) + cos(pd) * cos(dec) * cos(ra - pole))) / D;
  const l = node - Math.atan2(cos(dec) * sin(ra - pole), cos(pd) * sin(dec) - sin(pd) * cos(dec) * cos(ra - pole)) / D;
  return [mod(l, 360), b];
}
const pad = (n, w = 2) => String(n).padStart(w, '0');
export function hms(ra, p = 1) { let t = Math.round((mod(ra, 360) / 15) * 3600 * 10 ** p); t %= 86400 * 10 ** p; const s = t / 10 ** p; return `${pad(Math.floor(s / 3600))}h ${pad(Math.floor((s % 3600) / 60))}m ${pad((s % 60).toFixed(p), p ? 3 + p : 2)}s`; }
export function dms(dec, p = 0) { const s = Math.round(Math.abs(dec) * 3600 * 10 ** p) / 10 ** p; return `${dec < 0 ? '−' : '+'}${pad(Math.floor(s / 3600))}° ${pad(Math.floor((s % 3600) / 60))}′ ${pad((s % 60).toFixed(p), p ? 3 + p : 2)}″`; }
export const angle = (d) => (d >= 1 ? `${d.toFixed(d < 10 ? 2 : 1)}°` : d >= 1 / 60 ? `${(d * 60).toFixed(d * 60 < 10 ? 2 : 1)}′` : `${(d * 3600).toFixed(1)}″`);

// ---------- Where things are in the sky of an observatory ----------
export const julian = (ms) => ms / 864e5 + 2440587.5;
export const lst = (ms, lon) => { const d = julian(ms) - 2451545; return mod(280.46061837 + 360.98564736629 * d + lon, 360); };
export function altaz(ra, dec, ms, lat, lon) {
  const H = lst(ms, lon) - ra, alt = Math.asin(clamp(sin(dec) * sin(lat) + cos(dec) * cos(lat) * cos(H))) / D;
  return { alt, az: mod(Math.atan2(-cos(dec) * sin(H), sin(dec) * cos(lat) - cos(dec) * sin(lat) * cos(H)) / D, 360) };
}
const fromEcliptic = (lon, lat, d) => { const e = 23.439 - 4e-7 * d; return { ra: mod(Math.atan2(sin(lon) * cos(e) - Math.tan(lat * D) * sin(e), cos(lon)) / D, 360), dec: Math.asin(clamp(sin(lat) * cos(e) + cos(lat) * sin(e) * sin(lon))) / D }; };
/** Sun to about 0.01 degrees. */
export function sun(ms) { const d = julian(ms) - 2451545, g = 357.529 + 0.98560028 * d, L = 280.459 + 0.98564736 * d; return { ...fromEcliptic(L + 1.915 * sin(g) + 0.02 * sin(2 * g), 0, d), lon: mod(L + 1.915 * sin(g) + 0.02 * sin(2 * g), 360) }; }
/** Moon to within a degree (parallax is ignored), which is enough to plan around it. */
export function moon(ms) {
  const d = julian(ms) - 2451545, L = 218.316 + 13.176396 * d, M = 134.963 + 13.064993 * d, F = 93.272 + 13.22935 * d, El = 297.85 + 12.190749 * d, Ms = 357.529 + 0.98560028 * d;
  const lon = L + 6.289 * sin(M) + 1.274 * sin(2 * El - M) + 0.658 * sin(2 * El) + 0.214 * sin(2 * M) - 0.186 * sin(Ms) - 0.114 * sin(2 * F), lat = 5.128 * sin(F) + 0.281 * sin(M + F) + 0.278 * sin(M - F) + 0.173 * sin(2 * El - F);
  const p = fromEcliptic(lon, lat, d); return { ...p, lit: (1 - cos(lon - sun(ms).lon) * cos(lat)) / 2 };
}
export const airmass = (alt) => (alt <= 0 ? null : 1 / (sin(alt) + 0.50572 * (alt + 6.07995) ** -1.6364));

// ---------- Cosmology: flat Lambda-CDM with Planck 2018 values ----------
export function cosmology(z, H0 = 67.7, Om = 0.31) {
  if (!(z > 0)) return null;
  const E = (x) => Math.sqrt(Om * (1 + x) ** 3 + 1 - Om), N = 500, h = z / N;
  let c = 0, t = 0;
  for (let i = 0; i <= N; i++) { const w = i === 0 || i === N ? 1 : i % 2 ? 4 : 2, x = i * h; c += w / E(x); t += w / ((1 + x) * E(x)); }
  const comoving = ((c * h) / 3) * (299792.458 / H0);
  return { comoving, luminosity: comoving * (1 + z), scale: (comoving / (1 + z)) * 1000 * D / 3600, lookback: ((t * h) / 3) * (977.8 / H0) };
}
/** Least-squares power law through [frequency, flux] points: flux = A * frequency^alpha. */
export function powerLaw(pts) {
  const n = pts.length;
  if (n < 2) return null;
  const X = pts.map((p) => Math.log10(p[0])), Y = pts.map((p) => Math.log10(p[1])), mx = X.reduce((a, b) => a + b) / n, my = Y.reduce((a, b) => a + b) / n;
  const sxx = X.reduce((a, x) => a + (x - mx) ** 2, 0);
  if (sxx < 0.01) return null;
  const alpha = X.reduce((a, x, i) => a + (x - mx) * (Y[i] - my), 0) / sxx, at = (f) => 10 ** (my + alpha * (Math.log10(f) - mx));
  const rss = X.reduce((a, x, i) => a + (Y[i] - my - alpha * (x - mx)) ** 2, 0);
  return { alpha, at, err: n > 2 ? Math.sqrt(rss / (n - 2) / sxx) : null, scatter: Math.sqrt(rss / n) };   // scatter in dex
}
