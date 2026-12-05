import test from 'node:test';
import assert from 'node:assert/strict';
import { docxText } from '../js/docx.js';
import { zip } from './helpers.js';

const XML = '<w:document><w:body><w:p><w:r><w:t>Hello &amp; welcome</w:t></w:r></w:p><w:p><w:r><w:t>Line</w:t><w:tab/><w:t>two</w:t></w:r></w:p></w:body></w:document>';

test('docxText extracts paragraphs from deflated and stored archives', async () => {
  for (const deflate of [true, false]) assert.equal(await docxText(zip('word/document.xml', XML, deflate)), 'Hello & welcome\nLine\ttwo');
});
test('docxText rejects files without a document body', async () => {
  await assert.rejects(docxText(zip('other.xml', XML, false)), /No document body/);
  await assert.rejects(docxText(Buffer.from('not a zip at all, definitely')), /Not a zip/);
});
