import test from 'node:test';
import assert from 'node:assert/strict';
import { Conversation, toMarkdown, textToPdf } from '../js/chat.js';
import { SimulatedConnector } from '../js/chat-connectors.js';

test('revising keeps versions, drops later messages, selectable', () => {
  const c = new Conversation();
  const q = c.add('user', 'v1'); c.add('ai', 'answer');
  c.revise(q.id, 'v2');
  assert.equal(c.messages.length, 1);
  assert.equal(c.text(q), 'v2');
  c.selectRevision(q.id, 0);
  assert.equal(c.text(q), 'v1');
  assert.equal(q.revisions.length, 2);
});

test('model mapping labels customer/human and maps ai to assistant', () => {
  const c = new Conversation();
  c.add('customer', 'hi'); c.add('ai', 'hello'); c.add('human', 'ok');
  assert.deepEqual(c.toModelMessages(), [
    { role: 'user', content: '[Customer] hi' }, { role: 'assistant', content: 'hello' }, { role: 'user', content: '[Human agent] ok' }]);
});

test('markdown export includes roles and version info', () => {
  const c = new Conversation(); const m = c.add('customer', 'a'); c.revise(m.id, 'b');
  const md = toMarkdown(c);
  assert.match(md, /\*\*Customer\*\*.*v2\/2/); assert.match(md, /\nb\n/);
});

test('PDF is structurally valid, escapes parens and paginates', () => {
  const long = Array.from({ length: 200 }, (_, i) => `line (${i}) \u201Cquoted\u201D`).join('\n');
  const pdf = Buffer.from(textToPdf(long, { title: 'T' })).toString('latin1');
  assert.ok(pdf.startsWith('%PDF-1.4') && pdf.trimEnd().endsWith('%%EOF'));
  assert.match(pdf, /\\\(0\\\)/);
  assert.ok(Number(/\/Count (\d+)/.exec(pdf)[1]) >= 3);
  const xref = Number(/startxref\n(\d+)/.exec(pdf)[1]);
  assert.equal(pdf.slice(xref, xref + 4), 'xref');
});

test('simulated connector delivers inbound and records sends', async () => {
  const k = new SimulatedConnector(); let got;
  k.start(m => { got = m; }); k.inject('hello');
  assert.equal(got.text, 'hello');
  await k.send('sim', 'reply'); assert.equal(k.sent[0].text, 'reply');
});
