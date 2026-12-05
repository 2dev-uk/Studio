import { deflateRawSync } from 'node:zlib';

export function installBrowserShims() {
  const mk = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; };
  globalThis.localStorage = mk();
  globalThis.sessionStorage = mk();
}
export function mockFetch(handler) {
  const calls = [];
  globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), opts });
    const { status = 200, body = {} } = await handler(String(url), opts);
    return { ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) };
  };
  return calls;
}

// Minimal zip of { name: content } (no CRC needed by the reader). zip() is the single-entry form.
export function zipAll(entries, deflate = true) {
  const locals = [], centrals = []; let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const n = Buffer.from(name), raw = Buffer.from(content), data = deflate ? deflateRawSync(raw) : raw;
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(deflate ? 8 : 0, 8); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(deflate ? 8 : 0, 10); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(raw.length, 24); central.writeUInt16LE(n.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, n, data); centrals.push(central, n); offset += 30 + n.length + data.length;
  }
  const dir = Buffer.concat(centrals), end = Buffer.alloc(22), count = Object.keys(entries).length;
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}
export const zip = (name, content, deflate) => zipAll({ [name]: content }, deflate);

// Smallest byte sequences that carry each format's real signature (headers only, not decodable pictures).
const bytes = (...parts) => Buffer.concat(parts.map((p) => (typeof p === 'string' ? Buffer.from(p, 'latin1') : Buffer.from(p))));
export const SAMPLES = {
  png: bytes([0x89], 'PNG\r\n', [0x1a, 0x0a, 0, 0, 0, 0x0d], 'IHDR', [0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]),
  jpeg: bytes([0xff, 0xd8, 0xff, 0xe0, 0, 0x10], 'JFIF', [0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]),
  gif: bytes('GIF89a', [1, 0, 1, 0, 0, 0, 0, 0x3b]),
  webp: bytes('RIFF', [0x1a, 0, 0, 0], 'WEBPVP8L', [0x0d, 0, 0, 0, 0x2f, 0, 0, 0, 0]),
  heic: bytes([0, 0, 0, 0x18], 'ftypheic', [0, 0, 0, 0], 'mif1heic'),
  bmp: bytes('BM', [0x3a, 0, 0, 0, 0, 0, 0, 0, 0x36, 0, 0, 0]),
  pdf: bytes('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n'),
  svg: bytes('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>'),
  docx: zip('word/document.xml', '<w:document><w:body><w:p><w:r><w:t>Hello docx</w:t></w:r></w:p></w:body></w:document>', true),
  pptx: zip('ppt/presentation.xml', '<presentation/>', true),
  doc: bytes([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], Buffer.alloc(504)),
  binary: bytes([0x7f], 'ELF', [2, 1, 1, 0, 0, 0, 0, 0]),
};

// Stand-in for a browser File. `type` is whatever the browser would claim (often '' or wrong);
// `failRead` makes every read reject, as when a file is deleted or unreadable after being picked.
export function mockFile(name, content = '', type = '', { failRead = false, size } = {}) {
  const blob = new Blob([content]);
  const part = (b) => ({ arrayBuffer: () => (failRead ? Promise.reject(new Error('The file could not be read')) : b.arrayBuffer()) });
  return { name, type, size: size ?? blob.size, slice: (a, b) => part(blob.slice(a, b)), ...part(blob) };
}
// Stand-in for a DataTransferItem from a paste or drop.
export const mockClipboardItem = (file, kind = 'file') => ({ kind, type: file?.type ?? 'text/plain', getAsFile: () => (kind === 'file' ? file : null) });

/* ---------- Spreadsheet fixtures ---------- */
const xml = (body) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${body}`;
// A two-sheet .xlsx using shared, rich and inline strings, dates (built-in and custom formats), booleans,
// formula results, sparse cells and an empty styled cell.
export const xlsxSample = () => zipAll({
  '[Content_Types].xml': xml('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'),
  'xl/workbook.xml': xml('<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><workbookPr/><sheets><sheet name="Sales &amp; costs" sheetId="1" r:id="rId1"/><sheet name="Notes" sheetId="2" r:id="rId2"/></sheets></workbook>'),
  'xl/_rels/workbook.xml.rels': xml('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="x/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="x/worksheet" Target="/xl/worksheets/sheet2.xml"/><Relationship Id="rId3" Type="x/styles" Target="styles.xml"/></Relationships>'),
  'xl/sharedStrings.xml': xml('<sst count="4" uniqueCount="4"><si><t>Region</t></si><si><t xml:space="preserve">North, &quot;coastal&quot;</t></si><si><r><rPr><b/></rPr><t>Rich </t></r><r><t>text</t></r><rPh sb="0" eb="1"><t>ignored</t></rPh></si><si><t>Date</t></si></sst>'),
  'xl/styles.xml': xml('<styleSheet><numFmts count="1"><numFmt numFmtId="164" formatCode="dd/mm/yyyy\\ hh:mm"/></numFmts><cellStyleXfs count="1"><xf numFmtId="14"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/><xf numFmtId="164"/><xf numFmtId="2"/></cellXfs></styleSheet>'),
  'xl/worksheets/sheet1.xml': xml('<worksheet><cols><col min="1" max="1" width="12"/></cols><sheetData>'
    + '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>3</v></c><c r="D1" t="inlineStr"><is><t>Total &lt;net&gt;</t></is></c></row>'
    + '<row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2" s="1"><v>46000</v></c><c r="C2" s="2"><v>46000.75</v></c><c r="D2" s="3"><v>1234.5</v></c></row>'
    + '<row r="3"><c r="A3" t="s"><v>2</v></c><c r="B3" s="1"/><c r="C3" t="b"><v>1</v></c><c r="D3" t="str"><f>A1&amp;"!"</f><v>Region!</v></c></row>'
    + '<row r="5"><c r="A5"><v>0.30000000000000004</v></c><c r="B5" t="e"><v>#DIV/0!</v></c></row>'
    + '</sheetData></worksheet>'),
  'xl/worksheets/sheet2.xml': xml('<worksheet><sheetData><row><c t="inlineStr"><is><t>Only cell</t></is></c></row></sheetData></worksheet>'),
});

// An Excel 97-2003 (BIFF8) workbook built record by record from the published format, wrapped in a compound file.
// `mini: true` stores the workbook in the mini stream, as small files written by some tools are.
export function xlsSample({ mini = false } = {}) {
  const rec = (id, ...parts) => { const d = Buffer.concat(parts.map((p) => (Buffer.isBuffer(p) ? p : Buffer.from(p)))), h = Buffer.alloc(4); h.writeUInt16LE(id, 0); h.writeUInt16LE(d.length, 2); return Buffer.concat([h, d]); };
  const u16 = (...v) => { const b = Buffer.alloc(2 * v.length); v.forEach((x, i) => b.writeUInt16LE(x, 2 * i)); return b; };
  const u32 = (...v) => { const b = Buffer.alloc(4 * v.length); v.forEach((x, i) => b.writeUInt32LE(x >>> 0, 4 * i)); return b; };
  const f64 = (x) => { const b = Buffer.alloc(8); b.writeDoubleLE(x); return b; };
  const narrow = (s) => Buffer.concat([u16(s.length), Buffer.from([0]), Buffer.from(s, 'latin1')]);
  const wide = (s) => Buffer.concat([u16(s.length), Buffer.from([1]), Buffer.from(s, 'utf16le')]);
  const cell = (r, c, xf = 0) => u16(r, c, xf);
  const bof = (type) => rec(0x0809, u16(0x0600, type, 0x0dbb, 0x07cc), u32(0, 6));
  const eof = rec(0x000a);

  const long = 'L'.repeat(20) + 'é'.repeat(10); // starts 8-bit in the SST record, continues 16-bit after the break
  const sst = [
    rec(0x00fc, u32(5, 5), narrow('Name'), wide('Ünïcode ✓'),
      u16(4), Buffer.from([0x08]), u16(1), Buffer.from('Rich', 'latin1'), u16(0, 1),          // one formatting run
      u16(3), Buffer.from([0x04]), u32(4), Buffer.from('Ext', 'latin1'), Buffer.from([9, 9, 9, 9]), // phonetic block
      u16(long.length), Buffer.from([0]), Buffer.from('L'.repeat(20), 'latin1')),
    rec(0x003c, Buffer.from([1]), Buffer.from('é'.repeat(10), 'utf16le')),
  ];
  const sheet1 = Buffer.concat([bof(0x0010),
    rec(0x00fd, cell(0, 0), u32(0)), rec(0x00fd, cell(0, 1), u32(1)), rec(0x00fd, cell(0, 2), u32(2)), rec(0x00fd, cell(0, 3), u32(3)),
    rec(0x0203, cell(1, 0), f64(3.14159)), rec(0x027e, cell(1, 1), u32((42 << 2) | 2)), rec(0x027e, cell(1, 2), u32((150 << 2) | 3)), rec(0x027e, cell(1, 3), u32(0x3fe00000)),
    rec(0x00bd, u16(2, 0), u16(0), u32((-7 << 2) | 2), u16(0), u32((2599 << 2) | 3), u16(1)),
    rec(0x0203, cell(3, 0, 1), f64(46000)), rec(0x0203, cell(3, 1, 2), f64(46000.75)), rec(0x0203, cell(3, 2), f64(46000)),
    rec(0x0006, cell(4, 0), Buffer.from([0, 0, 0, 0, 0, 0, 0xff, 0xff]), u16(0), u32(0)), rec(0x0207, narrow('formula text')),
    rec(0x0006, cell(4, 1), f64(7), u16(0), u32(0)), rec(0x0205, cell(4, 2), Buffer.from([1, 0])), rec(0x0205, cell(4, 3), Buffer.from([7, 1])),
    rec(0x00fd, cell(5, 0), u32(4)),
    eof]);
  const sheet2 = Buffer.concat([bof(0x0010), rec(0x0204, cell(0, 0), wide('Only ✓ cell')), eof]);
  const names = [Buffer.concat([Buffer.from([6, 0]), Buffer.from('Sheet1', 'latin1')]), Buffer.concat([Buffer.from([5, 1]), Buffer.from('Nötes', 'utf16le')])];
  const globals = (offs) => Buffer.concat([bof(0x0005), rec(0x0022, u16(0)), rec(0x041e, u16(164), narrow('dd/mm/yyyy hh:mm')),
    rec(0x00e0, u16(0, 0), Buffer.alloc(16)), rec(0x00e0, u16(0, 14), Buffer.alloc(16)), rec(0x00e0, u16(0, 164), Buffer.alloc(16)),
    rec(0x0085, u32(offs[0]), Buffer.from([0, 0]), names[0]), rec(0x0085, u32(offs[1]), Buffer.from([0, 0]), names[1]), ...sst, eof]);
  const g = globals([0, 0]).length;
  let wb = Buffer.concat([globals([g, g + sheet1.length]), sheet1, sheet2]);

  const END = 0xfffffffe, FATSECT = 0xfffffffd, FREE = 0xffffffff, SS = 512;
  const padTo = (b, n) => Buffer.concat([b, Buffer.alloc((n - (b.length % n)) % n)]);
  const dirEntry = (name, type, start, size) => { const e = Buffer.alloc(128); e.write(name, 0, 'utf16le'); e.writeUInt16LE(name ? 2 * name.length + 2 : 0, 64); e[66] = type; e.writeUInt32LE(start >>> 0, 116); e.writeUInt32LE(size, 120); return e; };
  const table = (entries) => { const t = Buffer.alloc(SS, 0xff); entries.forEach((x, i) => t.writeUInt32LE(x >>> 0, 4 * i)); return t; };
  const chainOf = (first, n) => Array.from({ length: n }, (_, i) => (i === n - 1 ? END : first + i + 1));
  const header = Buffer.alloc(SS, 0);
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(header);
  header.writeUInt16LE(0x003e, 24); header.writeUInt16LE(3, 26); header.writeUInt16LE(0xfffe, 28); header.writeUInt16LE(9, 30); header.writeUInt16LE(6, 32);
  header.writeUInt32LE(1, 44); header.writeUInt32LE(4096, 56); header.writeUInt32LE(END, 68); header.fill(0xff, 76);

  if (!mini) {
    const size = Math.max(wb.length, 4096); wb = padTo(Buffer.concat([wb, Buffer.alloc(size - wb.length)]), SS);
    const w = wb.length / SS;
    header.writeUInt32LE(w, 48); header.writeUInt32LE(END, 60); header.writeUInt32LE(w + 1, 76);
    const dir = padTo(Buffer.concat([dirEntry('Root Entry', 5, END, 0), dirEntry('Workbook', 2, 0, size)]), SS);
    return Buffer.concat([header, wb, dir, table([...chainOf(0, w), END, FATSECT])]);
  }
  if (wb.length >= 4096) throw new Error('mini fixture must stay under 4096 bytes');
  const m = Math.ceil(wb.length / 64), stream = padTo(padTo(wb, 64), SS), c = stream.length / SS;
  header.writeUInt32LE(c + 1, 48); header.writeUInt32LE(c, 60); header.writeUInt32LE(1, 64); header.writeUInt32LE(c + 2, 76);
  const dir = padTo(Buffer.concat([dirEntry('Root Entry', 5, 0, m * 64), dirEntry('Workbook', 2, 0, wb.length)]), SS);
  return Buffer.concat([header, stream, table(chainOf(0, m)), dir, table([...chainOf(0, c), END, END, FATSECT])]);
}

export const MHTML_SAMPLE = [
  'From: <Saved by a browser>', 'Subject: Saved page', 'MIME-Version: 1.0', 'Content-Type: multipart/related;', '\ttype="text/html";', '\tboundary="----MultipartBoundary--abc123----"', '',
  '------MultipartBoundary--abc123----', 'Content-Type: text/html; charset="utf-8"', 'Content-Transfer-Encoding: quoted-printable', 'Content-Location: https://example.com/page', '',
  '<html><head><title>Saved =E2=9C=93</title></head><body><h1>Caf=C3=A9 menu</h1><p>A long line that the archive wrapped=', ' here.</p><img src=3D"https://example.com/logo.png"><img src=3D"cid:pic2@x"><script>alert(1)</script></body></html>', '',
  '------MultipartBoundary--abc123----', 'Content-Type: image/png', 'Content-Transfer-Encoding: base64', 'Content-Location: https://example.com/logo.png', '', 'iVBORw0KGgo', 'AAAANSUhEUg==', '',
  '------MultipartBoundary--abc123----', 'Content-Type: image/gif', 'Content-Transfer-Encoding: base64', 'Content-ID: <pic2@x>', '', 'R0lGODlhAQABAAAAADs=', '',
  '------MultipartBoundary--abc123------', '',
].join('\r\n');
