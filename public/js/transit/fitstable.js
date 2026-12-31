// Reads FITS binary tables (the format of TESS light curves). Works unchanged in Node 22 and in a browser: ArrayBuffer and DataView only.

const SIZE = { L: 1, X: 1, B: 1, I: 2, J: 4, K: 8, A: 1, E: 4, D: 8, C: 8, M: 16, P: 8, Q: 16 };

/** Every header-data unit: { header, columns?, rows?, at, bytes }. Nothing is decoded until column() is called. */
export function hdus(buf) {
  const out = [], bytes = new Uint8Array(buf), text = new TextDecoder('latin1');
  let o = 0;
  while (o + 2880 <= buf.byteLength) {
    const h = {}; let end = false;
    while (!end && o + 2880 <= buf.byteLength) {
      const block = text.decode(bytes.subarray(o, o + 2880)); o += 2880;
      for (let i = 0; i < 36; i++) {
        const c = block.slice(i * 80, i * 80 + 80), k = c.slice(0, 8).trim();
        if (k === 'END') { end = true; break; }
        if (c[8] !== '=') continue;
        const v = c.slice(10).trim();
        // Strings keep embedded quotes doubled; numbers and T/F stop at the comment slash.
        if (v[0] === "'") { const m = v.match(/^'((?:[^']|'')*)'/); h[k] = (m ? m[1] : v.slice(1)).replace(/''/g, "'").trimEnd(); }
        else { const s = v.split('/')[0].trim(); h[k] = s === 'T' ? true : s === 'F' ? false : s !== '' && Number.isFinite(Number(s)) ? Number(s) : s; }
      }
    }
    if (!end) break;
    const naxis = h.NAXIS || 0; let n = naxis ? 1 : 0;
    for (let i = 1; i <= naxis; i++) n *= h[`NAXIS${i}`];
    const size = (Math.abs(h.BITPIX || 8) / 8) * n + (h.PCOUNT || 0), u = { header: h, at: o, bytes: size };
    if (h.XTENSION === 'BINTABLE') {
      u.rows = h.NAXIS2; u.width = h.NAXIS1; u.columns = []; let off = 0;
      for (let i = 1; i <= h.TFIELDS; i++) {
        const m = String(h[`TFORM${i}`]).match(/^(\d*)([LXBIJKAEDCMPQ])/); if (!m) throw new Error(`unreadable column format ${h[`TFORM${i}`]}`);
        const repeat = m[1] === '' ? 1 : +m[1], type = m[2], width = type === 'X' ? Math.ceil(repeat / 8) : repeat * SIZE[type];
        u.columns.push({ name: String(h[`TTYPE${i}`] ?? `COL${i}`).trim(), type, repeat, unit: h[`TUNIT${i}`] ?? null, off, width, nul: h[`TNULL${i}`], scale: h[`TSCAL${i}`] ?? 1, zero: h[`TZERO${i}`] ?? 0 });
        off += width;
      }
    }
    out.push(u);
    o += Math.ceil(size / 2880) * 2880;
  }
  return out;
}

/** One scalar column as a typed array: Float64Array for E, D and K, Int32Array for B, I, J and L. Missing integers become the TNULL value as stored. */
export function column(buf, hdu, name) {
  const c = hdu.columns.find((x) => x.name === name); if (!c) return null;
  if (c.repeat !== 1 && c.type !== 'A') throw new Error(`${name} holds ${c.repeat} values per row`);
  const view = new DataView(buf, hdu.at, hdu.rows * hdu.width), n = hdu.rows, w = hdu.width, o = c.off;
  if (c.type === 'A') { const t = new TextDecoder('latin1'), b = new Uint8Array(buf, hdu.at, n * w), out = []; for (let i = 0; i < n; i++) out.push(t.decode(b.subarray(i * w + o, i * w + o + c.width)).trim()); return out; }
  const float = c.type === 'E' || c.type === 'D' || c.type === 'K' || c.scale !== 1 || c.zero % 1 !== 0, out = float ? new Float64Array(n) : new Int32Array(n);
  const read = { D: (p) => view.getFloat64(p), E: (p) => view.getFloat32(p), J: (p) => view.getInt32(p), I: (p) => view.getInt16(p), B: (p) => view.getUint8(p), L: (p) => (view.getUint8(p) === 84 ? 1 : 0), K: (p) => Number(view.getBigInt64(p)) }[c.type];
  if (!read) throw new Error(`column type ${c.type} is not supported`);
  const plain = c.scale === 1 && c.zero === 0;
  for (let i = 0; i < n; i++) { const v = read(i * w + o); out[i] = plain ? v : v * c.scale + c.zero; }
  return out;
}

/** The first binary table that has every wanted column; names are tried in order, so callers can list alternatives. */
export function table(buf, wanted = []) {
  const all = hdus(buf), t = all.find((u) => u.columns && wanted.every((w) => u.columns.some((c) => c.name === w))) || all.find((u) => u.columns);
  return { primary: all[0]?.header || {}, hdu: t || null, all };
}
