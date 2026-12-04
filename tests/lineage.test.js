import test from 'node:test';
import assert from 'node:assert/strict';
import { newRootEnvelope, branchEnvelope, serialize, parse, renderMarkdown, diffLines, sha256Hex, estimateTokens } from '../js/lineage-engine.js';

test('sha256 matches known vector', async () => {
  assert.equal(await sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('branch increments rehashDepth and keeps canonical root', async () => {
  const root = await newRootEnvelope('A', '# A\n\nbody');
  const b = await branchEnvelope(root, '# A2', 'local');
  assert.equal(b.lineage.rehashDepth, 1);
  assert.equal(b.lineage.canonicalRootId, root.id);
  assert.equal(b.lineage.parentId, root.id);
});

test('serialize/parse round-trips, even with --> in the body', async () => {
  const env = await newRootEnvelope('T', '# T\n\ntext --> more <!-- x -->');
  const back = parse(serialize(env));
  assert.equal(back.bodyMarkdown, env.bodyMarkdown);
  assert.equal(back.lineage.contentSha256, env.lineage.contentSha256);
});

test('renderMarkdown escapes HTML', () => {
  const html = renderMarkdown('<script>alert(1)</script> **b**');
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('<strong>b</strong>'));
});

test('diffLines marks adds and deletes', () => {
  const d = diffLines('a\nb', 'a\nc');
  assert.deepEqual(d.map(x => x.t), ['same', 'del', 'add']);
});

test('estimateTokens ~ chars/4', () => assert.equal(estimateTokens('12345678'), 2));
