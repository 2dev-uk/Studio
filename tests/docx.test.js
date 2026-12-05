import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { docxText } from '../js/docx.js';

// Minimal single-entry zip (no CRC needed by the reader).
function zip(name, content, deflate) {
  const n = Buffer.from(name), raw = Buffer.from(content), data = deflate ? deflateRawSync(raw) : raw;
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(deflate ? 8 : 0, 8); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(n.length, 26);
  const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(deflate ? 8 : 0, 10); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(raw.length, 24); central.writeUInt16LE(n.length, 28);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + n.length, 12); end.writeUInt32LE(30 + n.length + data.length, 16);
  return Buffer.concat([local, n, data, central, n, end]);
}
const XML = '<w:document><w:body><w:p><w:r><w:t>Hello &amp; welcome</w:t></w:r></w:p><w:p><w:r><w:t>Line</w:t><w:tab/><w:t>two</w:t></w:r></w:p></w:body></w:document>';

test('docxText extracts paragraphs from deflated and stored archives', async () => {
  for (const deflate of [true, false]) assert.equal(await docxText(zip('word/document.xml', XML, deflate)), 'Hello & welcome\nLine\ttwo');
});
test('docxText rejects files without a document body', async () => {
  await assert.rejects(docxText(zip('other.xml', XML, false)), /No document body/);
  await assert.rejects(docxText(Buffer.from('not a zip at all, definitely')), /Not a zip/);
});
