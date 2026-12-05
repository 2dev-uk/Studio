import test from 'node:test';
import assert from 'node:assert/strict';
import { sniff, classify, readAttachments, pastedImageFiles, dataUrlPart, toDataUrl, toPart, chipsHtml, imagesHtml } from '../js/attachments.js';
import { SAMPLES, mockFile, mockClipboardItem } from './helpers.js';

const read1 = async (...a) => { const r = await readAttachments([mockFile(...a)]); return { item: r.items[0], problem: r.problems[0] }; };

test('sniff recognises each supported format from its leading bytes', () => {
  const got = Object.fromEntries(Object.entries(SAMPLES).map(([k, b]) => [k, sniff(new Uint8Array(b))]));
  assert.deepEqual(got, {
    png: 'image/png', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic', bmp: null,
    pdf: 'application/pdf', svg: null, docx: 'application/zip', pptx: 'application/zip', doc: 'application/x-cfb', binary: null,
  });
  assert.equal(sniff(new Uint8Array(0)), null);
});

test('images are sent with the MIME type of their bytes, whatever the browser claimed', async () => {
  for (const [k, mime] of [['png', 'image/png'], ['jpeg', 'image/jpeg'], ['gif', 'image/gif'], ['webp', 'image/webp'], ['heic', 'image/heic']]) {
    const { item } = await read1(`photo.${k}`, SAMPLES[k], `image/${k}`);
    assert.deepEqual(item, { name: `photo.${k}`, mime, data: SAMPLES[k].toString('base64'), isImage: true });
  }
  assert.equal((await read1('IMG_0001', SAMPLES.png, '')).item.mime, 'image/png');          // blank type, no extension
  assert.equal((await read1('shot.png', SAMPLES.jpeg, 'image/png')).item.mime, 'image/jpeg'); // wrong extension and type
});

test('PDFs go inline and .docx becomes text', async () => {
  assert.deepEqual((await read1('spec.bin', SAMPLES.pdf, '')).item, { name: 'spec.bin', mime: 'application/pdf', data: SAMPLES.pdf.toString('base64'), isDoc: true });
  assert.deepEqual((await read1('notes.docx', SAMPLES.docx, '')).item, { name: 'notes.docx', mime: 'text/plain', text: 'Hello docx' });
});

test('text is accepted by content: code with a blank type, SVG as markup, BOM removed', async () => {
  assert.equal((await read1('main.go', 'package main\n', '')).item.text, 'package main\n');
  assert.equal((await read1('Dockerfile', 'FROM node:22\n', 'application/octet-stream')).item.text, 'FROM node:22\n');
  assert.deepEqual((await read1('logo.svg', SAMPLES.svg, 'image/svg+xml')).item, { name: 'logo.svg', mime: 'text/plain', text: SAMPLES.svg.toString() });
  assert.equal((await read1('utf8.txt', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('héllo')]), 'text/plain')).item.text, 'héllo');
});

test('unusable files are refused with a reason and nothing is attached', async () => {
  const cases = [
    [['scan.bmp', SAMPLES.bmp, 'image/bmp'], /Unsupported image format: scan\.bmp \(use PNG, JPEG, GIF or WebP\)/],
    [['fake.png', 'just text', 'image/png'], /Unsupported image format: fake\.png/],
    [['fake.pdf', 'just text', 'application/pdf'], /fake\.pdf is not a valid PDF/],
    [['deck.pptx', SAMPLES.pptx, ''], /Unsupported file type: deck\.pptx \(archives and Office files other than \.docx and \.xlsx/],
    [['old.doc', SAMPLES.doc, 'application/msword'], /Unsupported file type: old\.doc \(save old Word documents as \.docx\)/],
    [['empty.xlsx', SAMPLES.pptx, ''], /Could not read empty\.xlsx: No workbook found/],
    [['app', SAMPLES.binary, ''], /Unsupported file type: app/],
    [['broken.docx', 'not a zip at all, definitely', ''], /Could not read broken\.docx: Not a zip archive/],
    [['empty.txt', '', 'text/plain'], /empty\.txt is empty/],
  ];
  for (const [args, re] of cases) {
    const { item, problem } = await read1(...args);
    assert.equal(item, undefined, args[0]);
    assert.match(problem, re);
  }
});

test('size limits: oversized images are refused unread, long text is cut and reported', async () => {
  let read = false;
  const big = { ...mockFile('huge.png', SAMPLES.png, 'image/png', { size: 30 * 1024 * 1024 }), arrayBuffer: async () => { read = true; return new ArrayBuffer(0); } };
  const r = await readAttachments([big]);
  assert.deepEqual(r.items, []);
  assert.match(r.problems[0], /huge\.png is too large \(30\.0 MB; the limit is 20\.0 MB\)/);
  assert.equal(read, false);

  const t = await readAttachments([mockFile('long.txt', 'x'.repeat(50))], { maxText: 10 });
  assert.equal(t.items[0].text, 'x'.repeat(10));
  assert.match(t.problems[0], /long\.txt was cut to the first 10 characters/);
});

test('a file that cannot be read is reported and the rest of the batch still loads', async () => {
  const r = await readAttachments([mockFile('gone.txt', 'abc', 'text/plain', { failRead: true }), mockFile('ok.md', '# hi', '')]);
  assert.deepEqual(r.items.map((f) => f.name), ['ok.md']);
  assert.deepEqual(r.problems, ['Could not read gone.txt: The file could not be read']);
  assert.deepEqual(await readAttachments(null), { items: [], problems: [] });
});

test('pastedImageFiles keeps image files only', () => {
  const png = mockFile('image.png', SAMPLES.png, 'image/png');
  const items = [mockClipboardItem(png), mockClipboardItem({ type: 'text/html' }, 'string'), mockClipboardItem(mockFile('a.txt', 'a', 'text/plain')), { kind: 'file', type: 'image/png', getAsFile: () => null }];
  assert.deepEqual(pastedImageFiles(items), [png]);
  assert.deepEqual(pastedImageFiles(undefined), []);
});

test('parts: attachments and pasted images map to what the drivers send', async () => {
  const { item } = await read1('p.png', SAMPLES.png, '');
  assert.deepEqual(toPart(item), { inlineData: { mimeType: 'image/png', data: item.data } });
  assert.deepEqual(dataUrlPart(toDataUrl(item)), toPart(item));
  assert.deepEqual(toPart({ name: 'a.js', mime: 'text/plain', text: 'x()' }), { text: 'File: a.js\n```\nx()\n```' });
  for (const bad of ['https://example.com/a.png', 'data:text/html;base64,PGI+', 'data:image/png;base64,AA" onerror="x', 'data:image/png,raw', '', null]) assert.equal(dataUrlPart(bad), null, String(bad));
});

test('chips and thumbnails carry text alternatives and escape file names', () => {
  const html = chipsHtml([{ name: '<b>"x".png', isImage: true }, { name: 'r.pdf', isDoc: true }, { name: 'n.txt' }], 'data-rm');
  assert.equal((html.match(/role="listitem"/g) || []).length, 3);
  assert.ok(!html.includes('<b>'));
  assert.match(html, /<span aria-hidden="true">🖼<\/span><span class="sr-only">Image: <\/span> <button type="button" data-view="0"[^>]*aria-label="Preview &lt;b&gt;&quot;x&quot;\.png">&lt;b&gt;&quot;x&quot;\.png<\/button> <button type="button" data-rm="0"[^>]*aria-label="Remove &lt;b&gt;&quot;x&quot;\.png">/);
  assert.match(html, /<span class="sr-only">PDF: <\/span> <button[^>]*data-view="1"[^>]*>r\.pdf<\/button> .*data-rm="1".*<span class="sr-only">File: <\/span> <button[^>]*data-view="2"[^>]*>n\.txt<\/button> .*data-rm="2"/);

  const ok = 'data:image/png;base64,AAAA';
  assert.equal(imagesHtml([ok]), `<img src="${ok}" alt="Attached image" class="max-h-32 rounded-lg mt-1" />`);
  const two = imagesHtml([ok, 'https://evil.example/x.png', 'data:image/png;base64,AA" onerror="alert(1)', ok]);
  assert.equal((two.match(/<img /g) || []).length, 2);
  assert.match(two, /alt="Attached image 1 of 2".*alt="Attached image 2 of 2"/);
  assert.ok(!two.includes('onerror') && !two.includes('evil'));
  assert.equal(imagesHtml(undefined), '');
});

test('only the start of a huge text file is read, and an archive that unpacks too large is refused', async () => {
  const sizes = [];
  const huge = { name: 'server.log', type: 'text/plain', size: 5_000_000, slice: (a, b) => { sizes.push(b - a); return new Blob(['line\n'.repeat(Math.min(b, 5_000_000) / 5)]); }, arrayBuffer: async () => { throw new Error('whole file must not be read'); } };
  const r = await readAttachments([huge], { maxText: 1000 });
  assert.deepEqual(sizes, [8192, 4000]);
  assert.equal(r.items[0].text.length, 1000);
  assert.match(r.problems[0], /server\.log was cut to the first 1,000 characters/);

  const bomb = Buffer.from(SAMPLES.docx);
  bomb.writeUInt32LE(0x7fffffff, bomb.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 24);
  assert.match((await readAttachments([mockFile('bomb.docx', bomb)])).problems[0], /Could not read bomb\.docx: The file expands to more than 200 MB/);
});

test('text encodings: UTF-16 by its byte-order mark, legacy Windows-1252, and a file cut mid-character', async () => {
  const u16 = (s, be) => { const b = Buffer.from('\ufeff' + s, 'utf16le'); return be ? b.swap16() : b; };
  assert.equal((await read1('le.txt', u16('héllo ✓'))).item.text, 'héllo ✓');
  assert.equal((await read1('be.csv', u16('a,b\n1,2', true))).item.text, 'a,b\n1,2');
  assert.equal((await read1('old.csv', Buffer.from('caf\xe9,\x80 5', 'latin1'))).item.text, 'café,€ 5');
  const cut = await readAttachments([mockFile('cut.txt', Buffer.from('é'.repeat(30)))], { maxText: 5 }); // 20 of 60 bytes read... odd cut lands inside a character
  assert.equal(cut.items[0].text, 'ééééé');
});

test('HEIC photos reach Gemini only', async () => {
  const { acceptsMedia, dropUnaccepted } = await import('../js/attachments.js');
  const contents = [{ role: 'user', parts: [{ inlineData: { mimeType: 'image/heic', data: 'A' } }, { inlineData: { mimeType: 'image/png', data: 'B' } }, { text: 'hi' }] }, { role: 'user', parts: [{ inlineData: { mimeType: 'image/heif', data: 'C' } }] }];
  assert.deepEqual(dropUnaccepted('gemini', contents), contents);
  assert.deepEqual(dropUnaccepted('anthropic', contents), [{ role: 'user', parts: [contents[0].parts[1], { text: 'hi' }] }]);
  assert.deepEqual([acceptsMedia('openai', 'image/heic'), acceptsMedia('openai', 'application/pdf')], [false, true]);
});
