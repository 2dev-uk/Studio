// Spreadsheets with no dependencies: CSV text, .xlsx (zip of XML) and .xls (BIFF8 inside a compound file).
// Workbooks are read into [{ name, rows: [[cell text]] }]; sheetsText() turns that into the CSV the model is sent.
import { unzipEntry } from './docx.js';

const MAX_ROWS = 5000, MAX_COLS = 256;

/* ---------- CSV ---------- */
// RFC 4180 quoting; the delimiter (comma, semicolon, tab or pipe) is taken from the first line unless given.
export function parseCsv(text, delim) {
  const s = String(text ?? '').replace(/^\ufeff/, '');
  if (!delim) {
    const first = s.slice(0, s.search(/\r?\n/) < 0 ? s.length : s.search(/\r?\n/)).replace(/"[^"]*"/g, '');
    delim = [',', ';', '\t', '|'].map((d) => [d, first.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  }
  const rows = []; let row = [], cell = '', quoted = false, i = 0;
  const endCell = () => { row.push(cell); cell = ''; }, endRow = () => { endCell(); rows.push(row); row = []; };
  while (i < s.length) {
    const c = s[i++];
    if (quoted) { if (c !== '"') cell += c; else if (s[i] === '"') { cell += '"'; i++; } else quoted = false; }
    else if (c === '"' && cell === '') quoted = true;
    else if (c === delim) endCell();
    else if (c === '\n' || c === '\r') { if (c === '\r' && s[i] === '\n') i++; endRow(); }
    else cell += c;
  }
  if (cell !== '' || row.length) endRow();
  return rows;
}
const csvCell = (v) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
export const toCsv = (rows) => rows.map((r) => r.map((v) => csvCell(String(v ?? ''))).join(',')).join('\n') + '\n';

const SHEET_MARK = /^# Sheet: (.*)$/;
// One sheet is plain CSV; several are separated by "# Sheet: name" lines. splitSheets() reverses it.
export const sheetsText = (sheets) => (sheets.length === 1 ? toCsv(sheets[0].rows) : sheets.map((s) => `# Sheet: ${s.name}\n${toCsv(s.rows)}`).join('\n'));
export function splitSheets(text) {
  const out = []; let cur = null;
  for (const line of String(text ?? '').split('\n')) {
    const m = SHEET_MARK.exec(line);
    if (m) { cur = { name: m[1], lines: [] }; out.push(cur); } else { if (!cur) { cur = { name: '', lines: [] }; out.push(cur); } cur.lines.push(line); }
  }
  return out.map((s) => ({ name: s.name, rows: parseCsv(s.lines.join('\n'), ',') })).filter((s) => s.rows.length || s.name);
}

/* ---------- Shared cell formatting ---------- */
const BUILTIN_DATE = (id) => (id >= 14 && id <= 22) || (id >= 27 && id <= 36) || (id >= 45 && id <= 47) || (id >= 50 && id <= 58);
const isDateFormat = (id, code) => (code == null ? BUILTIN_DATE(id) : /[dmyhs]/i.test(String(code).replace(/"[^"]*"|\[[^\]]*\]|\\./g, '').replace(/general/i, '')));
const pad = (n) => String(n).padStart(2, '0');
// Serial day number -> 'YYYY-MM-DD', with ' HH:MM' when there is a time part; under one day it is a time only.
function serialDate(n, date1904) {
  const ms = Math.round((n + (date1904 ? 1462 : 0)) * 86400000), d = new Date(Date.UTC(1899, 11, 30) + ms);
  if (isNaN(d)) return String(n);
  const time = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`, secs = d.getUTCSeconds() ? `:${pad(d.getUTCSeconds())}` : '';
  if (n >= 0 && n < 1) return time + secs;
  return d.toISOString().slice(0, 10) + (Number.isInteger(n) ? '' : ` ${time}${secs}`);
}
const tidyNumber = (n) => (Number.isInteger(n) ? String(n) : String(parseFloat(n.toPrecision(15))));
const numberCell = (n, isDate, date1904) => (!Number.isFinite(n) ? '' : isDate ? serialDate(n, date1904) : tidyNumber(n));
// Sparse { row: { col: text } } -> rectangular rows, dropping empty rows and columns at the end.
function grid(cells) {
  const rs = Object.keys(cells).map(Number); if (!rs.length) return [];
  const height = Math.min(Math.max(...rs) + 1, MAX_ROWS), width = Math.min(Math.max(...rs.map((r) => Math.max(-1, ...Object.keys(cells[r]).map(Number)))) + 1, MAX_COLS);
  return Array.from({ length: height }, (_, r) => Array.from({ length: width }, (_, c) => cells[r]?.[c] ?? ''));
}
const put = (cells, r, c, v) => { if (r < MAX_ROWS && c < MAX_COLS && v !== '') (cells[r] ||= {})[c] = v; };

/* ---------- XLSX ---------- */
const utf8 = new TextDecoder();
const XML_ENT = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };
const xmlText = (s) => String(s).replace(/&(?:#x([0-9a-f]+)|#(\d+)|(lt|gt|quot|apos|amp));/gi, (_, hex, dec, name) => (name ? XML_ENT[name.toLowerCase()] : String.fromCodePoint(parseInt(hex || dec, hex ? 16 : 10))));
const attr = (tag, name) => new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag)?.[1];
const tTexts = (xml) => [...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((m) => xmlText(m[1])).join('');
const colIndex = (ref) => [...(/^[A-Z]+/.exec(ref || '')?.[0] || '')].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;

export async function xlsxSheets(buf) {
  const file = async (name) => { const e = await unzipEntry(buf, name); return e ? utf8.decode(e) : null; };
  const wb = await file('xl/workbook.xml');
  if (!wb) throw new Error('No workbook found (is this an .xlsx file?)');
  const rels = Object.fromEntries([...((await file('xl/_rels/workbook.xml.rels')) || '').matchAll(/<Relationship\b([^>]*)>/g)].map((m) => [attr(m[1], 'Id'), attr(m[1], 'Target')]));
  const shared = [...((await file('xl/sharedStrings.xml')) || '').matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((m) => tTexts(m[1]));
  const styles = (await file('xl/styles.xml')) || '';
  const custom = Object.fromEntries([...styles.matchAll(/<numFmt\b([^>]*)>/g)].map((m) => [attr(m[1], 'numFmtId'), xmlText(attr(m[1], 'formatCode') || '')]));
  const dateStyle = [...(/<cellXfs\b[\s\S]*?<\/cellXfs>/.exec(styles)?.[0] || '').matchAll(/<xf\b([^>]*)>/g)].map((m) => { const id = attr(m[1], 'numFmtId') || '0'; return isDateFormat(+id, custom[id]); });
  const date1904 = /<workbookPr\b[^>]*date1904="(1|true)"/.test(wb);

  const sheets = [];
  for (const m of wb.matchAll(/<sheet\b([^>]*)>/g)) {
    const target = rels[attr(m[1], 'r:id')] || `worksheets/sheet${sheets.length + 1}.xml`;
    const xml = await file(target.startsWith('/') ? target.slice(1) : `xl/${target}`);
    if (xml == null) continue; // chart sheets and the like
    const cells = {}; let r = -1;
    for (const row of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      r = attr(row[1], 'r') ? +attr(row[1], 'r') - 1 : r + 1; let c = -1;
      for (const cell of (row[2] || '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        c = attr(cell[1], 'r') ? colIndex(attr(cell[1], 'r')) : c + 1;
        const t = attr(cell[1], 't'), body = cell[2] || '', v = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body)?.[1];
        let out = '';
        if (t === 'inlineStr') out = tTexts(body);
        else if (v == null) { const f = /<f\b[^>]*>([\s\S]*?)<\/f>/.exec(body)?.[1]; out = f ? `=${xmlText(f)}` : ''; } // no saved result: show the formula
        else if (t === 's') out = shared[+v] ?? '';
        else if (t === 'b') out = v === '1' ? 'TRUE' : 'FALSE';
        else if (t === 'str' || t === 'e' || t === 'd') out = xmlText(v);
        else out = numberCell(Number(v), dateStyle[+(attr(cell[1], 's') || 0)], date1904);
        put(cells, r, c, out);
      }
    }
    sheets.push({ name: xmlText(attr(m[1], 'name') || `Sheet${sheets.length + 1}`), rows: grid(cells) });
  }
  if (!sheets.length) throw new Error('This workbook has no worksheets');
  return sheets;
}

/* ---------- XLS: compound file container ---------- */
const FREE = 0xfffffffa; // this and above are end-of-chain / unused markers
const u32s = (b) => { const v = new DataView(b.buffer, b.byteOffset, b.byteLength), out = []; for (let i = 0; i + 4 <= b.length; i += 4) out.push(v.getUint32(i, true)); return out; };
function join(parts, size) {
  const out = new Uint8Array(size ?? parts.reduce((n, p) => n + p.length, 0)); let o = 0;
  for (const p of parts) { if (o >= out.length) break; out.set(p.subarray(0, out.length - o), o); o += p.length; }
  return out;
}
// -> bytes of the first stream found among `names`, or null.
function compoundStream(buf, names) {
  const b = new Uint8Array(buf), v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length < 512 || v.getUint32(0, true) !== 0xe011cfd0 || v.getUint32(4, true) !== 0xe11ab1a1) throw new Error('Not an Excel 97-2003 workbook');
  const ss = 1 << v.getUint16(30, true), mss = 1 << v.getUint16(32, true), cutoff = v.getUint32(56, true);
  const sector = (n) => b.subarray((n + 1) * ss, (n + 2) * ss);
  const fatSectors = u32s(b.subarray(76, 512)).filter((s) => s < FREE);
  for (let next = v.getUint32(68, true), guard = 0; next < FREE && guard < 4096; guard++) { const d = u32s(sector(next)); next = d.pop(); fatSectors.push(...d.filter((s) => s < FREE)); }
  const fat = fatSectors.flatMap((s) => u32s(sector(s)));
  const chain = (start, table) => { const out = []; for (let s = start; s < FREE && out.length <= table.length; s = table[s]) out.push(s); return out; };
  const read = (start, size) => join(chain(start, fat).map(sector), size);
  const dir = read(v.getUint32(48, true)), dv = new DataView(dir.buffer, dir.byteOffset, dir.byteLength), entries = [];
  for (let o = 0; o + 128 <= dir.length; o += 128) {
    const type = dir[o + 66], len = Math.max(0, Math.min(64, dv.getUint16(o + 64, true)) - 2);
    if (type) entries.push({ type, name: new TextDecoder('utf-16le').decode(dir.subarray(o, o + len)), start: dv.getUint32(o + 116, true), size: dv.getUint32(o + 120, true) });
  }
  const e = names.map((n) => entries.find((x) => x.type === 2 && x.name === n)).find(Boolean), root = entries.find((x) => x.type === 5);
  if (!e) return null;
  if (e.size >= cutoff || !root) return read(e.start, e.size);
  const mini = read(root.start, root.size), miniFat = u32s(read(v.getUint32(60, true)));
  return join(chain(e.start, miniFat).map((s) => mini.subarray(s * mss, (s + 1) * mss)), e.size);
}

/* ---------- XLS: BIFF8 records ---------- */
// Unicode string at p: [cch u16 | u8][flags u8][runs u16]?[ext u32]?[chars] -> text.
function biffString(d, p, lenBytes) {
  const cch = lenBytes === 1 ? d[p] : d[p] | (d[p + 1] << 8), flags = d[p + lenBytes]; let q = p + lenBytes + 1;
  if (flags & 8) q += 2;
  if (flags & 4) q += 4;
  let s = '';
  for (let i = 0; i < cch; i++) s += String.fromCharCode(flags & 1 ? d[q + 2 * i] | (d[q + 2 * i + 1] << 8) : d[q + i]);
  return s;
}
// Shared string table. A string may run on into CONTINUE records, each restating whether it is 8- or 16-bit.
function sharedStrings(chunks) {
  let ci = 0, c = chunks[0], p = 8; const out = [];
  const next = () => { if (ci + 1 >= chunks.length) return false; c = chunks[++ci]; p = 0; return true; };
  const byte = () => { if (p >= c.length && !next()) return 0; return c[p++]; };
  const u16 = () => byte() | (byte() << 8);
  const count = new DataView(c.buffer, c.byteOffset, c.byteLength).getUint32(4, true);
  for (let i = 0; i < count; i++) {
    if (p >= c.length && !next()) break;
    let left = u16(), flags = byte(); const runs = flags & 8 ? u16() : 0, ext = flags & 4 ? u16() | (u16() << 16) : 0;
    let s = '', wide = flags & 1;
    while (left > 0) {
      if (p >= c.length) { if (!next()) break; wide = c[p++] & 1; }
      const n = Math.min(left, wide ? (c.length - p) >> 1 : c.length - p);
      if (n <= 0) { p = c.length; continue; }
      for (let k = 0; k < n; k++) s += String.fromCharCode(wide ? c[p + 2 * k] | (c[p + 2 * k + 1] << 8) : c[p + k]);
      p += wide ? 2 * n : n; left -= n;
    }
    for (let skip = runs * 4 + ext; skip > 0;) { if (p >= c.length && !next()) break; const n = Math.min(skip, c.length - p); p += n; skip -= n; }
    out.push(s);
  }
  return out;
}
function rkNumber(rk) {
  let n;
  if (rk & 2) n = rk >> 2;
  else { const dv = new DataView(new ArrayBuffer(8)); dv.setUint32(4, rk & 0xfffffffc, true); n = dv.getFloat64(0, true); }
  return rk & 1 ? n / 100 : n;
}

export function xlsSheets(buf) {
  const wb = compoundStream(buf, ['Workbook', 'Book']);
  if (!wb) throw new Error('No workbook found in this .xls file');
  const v = new DataView(wb.buffer, wb.byteOffset, wb.byteLength), recs = [], at = new Map();
  for (let p = 0; p + 4 <= wb.length;) { const len = v.getUint16(p + 2, true); at.set(p, recs.length); recs.push({ id: v.getUint16(p, true), d: wb.subarray(p + 4, p + 4 + len), p: p + 4 }); p += 4 + len; }
  if (recs[0]?.id !== 0x0809 || v.getUint16(recs[0].p, true) !== 0x0600) throw new Error('Unsupported .xls version (only Excel 97-2003 workbooks can be read)');

  const bound = [], xfs = [], formats = {}; let sst = [], date1904 = false;
  for (let i = 1; i < recs.length && recs[i].id !== 0x000a; i++) {
    const { id, d, p } = recs[i];
    if (id === 0x002f) throw new Error('This workbook is password-protected');
    else if (id === 0x0022) date1904 = v.getUint16(p, true) === 1;
    else if (id === 0x041e) formats[v.getUint16(p, true)] = biffString(d, 2, 2);
    else if (id === 0x00e0) xfs.push(v.getUint16(p + 2, true));
    else if (id === 0x0085) bound.push({ off: v.getUint32(p, true), type: d[5], name: biffString(d, 6, 1) });
    else if (id === 0x00fc) { const chunks = [d]; while (recs[i + 1]?.id === 0x003c) chunks.push(recs[++i].d); sst = sharedStrings(chunks); }
  }
  const number = (xf, n) => { const f = xfs[xf] ?? 0; return numberCell(n, isDateFormat(f, formats[f]), date1904); };

  const sheets = [];
  for (const s of bound.filter((x) => x.type === 0)) {
    const cells = {}; let pending = null;
    for (let i = (at.get(s.off) ?? recs.length) + 1; i < recs.length && recs[i].id !== 0x000a; i++) {
      const { id, d, p } = recs[i];
      if (d.length < 6 && id !== 0x0207) continue;
      const r = v.getUint16(p, true), c = v.getUint16(p + 2, true), xf = v.getUint16(p + 4, true);
      if (id === 0x00fd) put(cells, r, c, sst[v.getUint32(p + 6, true)] ?? '');
      else if (id === 0x0203) put(cells, r, c, number(xf, v.getFloat64(p + 6, true)));
      else if (id === 0x027e) put(cells, r, c, number(xf, rkNumber(v.getUint32(p + 6, true))));
      else if (id === 0x00bd) { for (let k = 0; 4 + 6 * k + 6 <= d.length - 2; k++) put(cells, r, c + k, number(v.getUint16(p + 4 + 6 * k, true), rkNumber(v.getUint32(p + 6 + 6 * k, true)))); }
      else if (id === 0x0204 || id === 0x00d6) put(cells, r, c, biffString(d, 6, 2));
      else if (id === 0x0205) put(cells, r, c, d[7] ? '#ERROR' : d[6] ? 'TRUE' : 'FALSE');
      else if (id === 0x0006) {
        if (v.getUint16(p + 12, true) !== 0xffff) put(cells, r, c, number(xf, v.getFloat64(p + 6, true)));
        else if (d[6] === 0) pending = [r, c];
        else if (d[6] === 1) put(cells, r, c, d[8] ? 'TRUE' : 'FALSE');
        else if (d[6] === 2) put(cells, r, c, '#ERROR');
      } else if (id === 0x0207 && pending) { put(cells, pending[0], pending[1], biffString(d, 0, 2)); pending = null; }
    }
    sheets.push({ name: s.name, rows: grid(cells) });
  }
  if (!sheets.length) throw new Error('This workbook has no worksheets');
  return sheets;
}
