import test from 'node:test';
import assert from 'node:assert/strict';
import { PLATFORMS, formatFor, splitMessage } from '../js/platform-format.js';

const MD = [
  '# Release **notes**', '', 'Some **bold with *nested* text**, _italic_, ~~gone~~ and `a*b_c`.', 'See [the docs](https://example.com/a_b_c) or https://example.com/x_y_z.', '',
  '- one', '  - two **deep**', '1. first', '2) second', '', '> quoted *line*', '', '```js', 'const a = **not bold**;', '```', '', '---', '',
  '| Name | Value |', '| --- | --- |', '| `x` | **1** |', '| y | 2 |', '', '![diagram](https://example.com/d.png) snake_case_word stays',
].join('\n');
const one = (p, md = MD) => { const r = formatFor(p, md); assert.equal(r.messages.length, 1); return r.messages[0]; };

test('GitHub takes the Markdown as written', () => {
  assert.equal(one('github'), MD);
  assert.deepEqual(formatFor('github', MD).notes, []);
});

test('Jira wiki markup', () => {
  assert.equal(one('jira'), [
    'h1. Release notes', '', 'Some *bold with _nested_ text*, _italic_, -gone- and {{a*b_c}}.', 'See [the docs|https://example.com/a_b_c] or https://example.com/x_y_z.', '',
    '* one', '** two *deep*', '# first', '# second', '', 'bq. quoted _line_', '', '{code:js}', 'const a = **not bold**;', '{code}', '', '----', '',
    '||Name||Value||', '|{{x}}|*1*|', '|y|2|', '', '!https://example.com/d.png! snake_case_word stays',
  ].join('\n'));
  assert.equal(one('jira', 'Use {braces} and [brackets]'), 'Use \\{braces} and \\[brackets]');
});

test('WhatsApp', () => {
  assert.equal(one('whatsapp'), [
    '*Release notes*', '', 'Some *bold with _nested_ text*, _italic_, ~gone~ and `a*b_c`.', 'See the docs (https://example.com/a_b_c) or https://example.com/x_y_z.', '',
    '- one', '  - two *deep*', '1. first', '2. second', '', '> quoted _line_', '', '```', 'const a = **not bold**;', '```', '', '———', '',
    '*Name | Value*', '`x` | *1*', 'y | 2', '', 'diagram (https://example.com/d.png) snake_case_word stays',
  ].join('\n'));
});

test('Messenger and Instagram', () => {
  const m = one('messenger');
  assert.match(m, /^\*Release notes\*\n\nSome \*bold with _nested_ text\*/);
  assert.match(m, /\n• one\n {2}• two \*deep\*\n1\. first\n2\. second\n\n“quoted _line_”\n/);
  assert.match(m, /\nName \| Value\n`x` \| \*1\*\n/);

  assert.equal(one('instagram'), [
    'RELEASE NOTES', '', 'Some bold with nested text, italic, gone and a*b_c.', 'See the docs (https://example.com/a_b_c) or https://example.com/x_y_z.', '',
    '• one', '  • two deep', '1. first', '2. second', '', '“quoted line”', '', 'const a = **not bold**;', '', '· · ·', '',
    'Name | Value', 'x | 1', 'y | 2', '', 'diagram (https://example.com/d.png) snake_case_word stays',
  ].join('\n'));
  assert.deepEqual(formatFor('instagram', MD).notes, ['Links are not clickable in Instagram captions.']);
});

test('length limits: chat messages are split at sensible places, posts are flagged', () => {
  const para = (n) => `Paragraph ${n} ` + 'word '.repeat(150).trim();
  const long = [1, 2, 3, 4, 5].map(para).join('\n\n');
  const r = formatFor('messenger', long);
  assert.ok(r.messages.length >= 2 && r.messages.every((m) => m.length <= 2000));
  assert.ok(r.messages.every((m) => m.startsWith('Paragraph')), 'cuts fall between paragraphs');
  assert.equal(r.messages.join('\n\n'), long);
  assert.match(r.notes[0], /^Split into \d messages: Messenger allows 2,000 characters in one message\.$/);

  const ig = formatFor('instagram', 'x'.repeat(2300) + ' ' + Array.from({ length: 31 }, (_, i) => `#tag${i}`).join(' '));
  assert.equal(ig.messages.length, 1);
  assert.match(ig.notes[0], /over the 2,200 allowed in one Instagram caption/);
  assert.equal(ig.notes[1], '31 hashtags: Instagram allows 30.');
  assert.deepEqual(splitMessage('a'.repeat(25), 10), ['a'.repeat(10), 'a'.repeat(10), 'a'.repeat(5)]);
  assert.deepEqual(splitMessage('one two three four', 9), ['one two', 'three', 'four']);
});

test('every platform declares its rules, and unknown ones are refused', () => {
  assert.deepEqual(Object.keys(PLATFORMS), ['github', 'jira', 'whatsapp', 'messenger', 'instagram']);
  for (const [id, p] of Object.entries(PLATFORMS)) {
    assert.ok(p.label && p.summary && p.limit > 0 && p.unit, id);
    assert.equal(formatFor(id, '').messages[0], '');
    assert.equal(formatFor(id, 'plain text').messages[0], 'plain text');
  }
  assert.throws(() => formatFor('myspace', 'x'), /Unknown platform/);
});
