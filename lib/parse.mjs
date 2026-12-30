// Parsers for the formats the archives speak: VOTable (binary and text), CSV and VizieR TSV.

const SIZES = { double: 8, float: 4, int: 4, long: 8, short: 2, boolean: 1, unsignedByte: 1, char: 1, unicodeChar: 2 };

/** Decode a VOTable whose rows are BINARY/base64, as NASA HEASARC sends. */
export function votable(xml) {
  const err = xml.match(/<INFO[^>]*name="QUERY_STATUS"[^>]*value="ERROR"[^>]*>([^<]*)/);
  if (err) throw new Error(err[1].trim() || 'query refused');
  const table = xml.match(/<TABLE[\s\S]*?<\/TABLE>/)?.[0];
  if (!table) return [];
  const fields = [...table.matchAll(/<FIELD\b([^>]*)>/g)].map(([, a]) => ({
    name: a.match(/\bname="([^"]*)"/)?.[1], type: a.match(/\bdatatype="([^"]*)"/)?.[1], array: a.match(/\barraysize="([^"]*)"/)?.[1],
  }));
  const b64 = table.match(/<STREAM[^>]*>([\s\S]*?)<\/STREAM>/)?.[1];
  if (!b64) return [];
  const buf = Buffer.from(b64.replace(/\s+/g, ''), 'base64');
  const rows = [];
  let i = 0;
  const one = (t) => {
    const at = i; i += SIZES[t];
    if (t === 'double') return buf.readDoubleBE(at);
    if (t === 'float') return buf.readFloatBE(at);
    if (t === 'int') return buf.readInt32BE(at);
    if (t === 'long') return Number(buf.readBigInt64BE(at));
    if (t === 'short') return buf.readInt16BE(at);
    return buf[at];
  };
  while (i < buf.length) {
    const row = {};
    for (const f of fields) {
      if (!SIZES[f.type]) throw new Error(`unknown VOTable type ${f.type}`);
      let v;
      if (!f.array || f.array === '1') v = one(f.type);
      else {
        const n = /^\d+$/.test(f.array) ? Number(f.array) : one('int');
        if (f.type === 'char' || f.type === 'unicodeChar') {
          const len = n * SIZES[f.type];
          const s = buf.subarray(i, i + len);
          v = f.type === 'char' ? s.toString('utf8') : Buffer.from(s).swap16().toString('utf16le');
          i += len;
          v = v.replace(/\0+$/, '').trim();
        } else { v = Array.from({ length: n }, () => one(f.type)); }
      }
      row[f.name] = v === undefined || (typeof v === 'number' && Number.isNaN(v)) ? null : v;
    }
    rows.push(row);
  }
  return rows;
}

/** Turn a TAP JSON answer into row objects. */
export function tapRows(d) {
  if (Array.isArray(d)) return d;
  const names = (d.metadata || d.columns || d.info || []).map((m) => m.name);
  return (d.data || []).map((r) => Object.fromEntries(r.map((v, i) => [names[i], v])));
}

export function csv(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const head = rows.shift() || [];
  return rows.filter((r) => r.length === head.length).map((r) => Object.fromEntries(r.map((v, i) => [head[i], v])));
}

/** VizieR asu-tsv: comment lines, a header line, a units line, a dashes line, then rows. */
export function vizier(text) {
  const lines = text.split('\n').filter((l) => l && !l.startsWith('#'));
  const dash = lines.findIndex((l) => /^[-\t ]+$/.test(l));
  if (dash < 1) return [];
  const head = lines[dash - (dash >= 2 ? 2 : 1)].split('\t').map((s) => s.trim());
  return lines.slice(dash + 1).map((l) => l.split('\t')).filter((r) => r.length >= head.length)
    .map((r) => Object.fromEntries(head.map((n, i) => [n, r[i].trim()])));
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
export const unescapeHtml = (s) => s.replace(/&(#\d+|#x[\da-f]+|\w+);/gi, (m, e) =>
  ENT[e] ?? (/^#x/i.test(e) ? String.fromCodePoint(parseInt(e.slice(2), 16)) : e[0] === '#' ? String.fromCodePoint(+e.slice(1)) : m));
export const stripTags = (s) => unescapeHtml(s.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
