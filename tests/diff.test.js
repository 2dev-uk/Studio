import test from 'node:test';
import assert from 'node:assert/strict';
import { diffItems, diffLines, diffStats, diffHtml } from '../js/diff.js';

const ops = (a, b) => diffLines(a, b).map((o) => o.op + o.text);

test('diffLines finds added, removed and unchanged lines', () => {
  assert.deepEqual(ops('a\nb\nc', 'a\nc\nd'), [' a', '-b', ' c', '+d']);
  assert.deepEqual(ops('', 'new'), ['-', '+new']);
  assert.deepEqual(ops('same\ntext', 'same\ntext'), [' same', ' text']);
  assert.deepEqual(ops('x', 'top\nx\nbottom'), ['+top', ' x', '+bottom']);
  assert.deepEqual(diffItems([1, 2, 3, 4], [2, 4, 5]).map(([o, v]) => o + v), ['-1', ' 2', '-3', ' 4', '+5']);
  assert.deepEqual(diffStats(diffLines('a\nb', 'a\nc\nd')), { added: 2, removed: 1 });
});

test('a rewritten line shows which words changed; unrelated lines do not', () => {
  const [del, add] = diffLines('The quick brown fox', 'The slow brown fox jumps');
  assert.deepEqual(del.parts, [[' ', 'The'], [' ', ' '], ['-', 'quick'], [' ', ' '], [' ', 'brown'], [' ', ' '], [' ', 'fox']]);
  assert.deepEqual(add.parts.filter(([o]) => o === '+').map(([, t]) => t), ['slow', ' ', 'jumps']);
  const far = diffLines('alpha beta gamma', '12345');
  assert.ok(!far[0].parts && !far[1].parts);
});

test('diffHtml marks every change in words and symbols, escapes the text and folds long unchanged runs', () => {
  const html = diffHtml('keep <b>\nold line here\n' + Array.from({ length: 20 }, (_, i) => `same ${i}`).join('\n') + '\nend', 'keep <b>\nnew line here\n' + Array.from({ length: 20 }, (_, i) => `same ${i}`).join('\n') + '\nend\nextra & more');
  assert.match(html, /<span class="text-emerald-300">\+ 2 lines added<\/span> · <span class="text-rose-300">− 1 line removed<\/span>/);
  assert.match(html, /<div class="df-same"><span class="df-mark" aria-hidden="true"> <\/span>keep &lt;b&gt;<\/div>/);
  assert.match(html, /<div class="df-del"><span class="df-mark" aria-hidden="true">−<\/span><span class="sr-only">Removed: <\/span><del>old<\/del> line here<\/div><div class="df-add"><span class="df-mark" aria-hidden="true">\+<\/span><span class="sr-only">Added: <\/span><ins>new<\/ins> line here<\/div>/);
  assert.match(html, /same 2<\/div><div class="df-skip">⋯ 15 unchanged lines<\/div><div class="df-same"><span[^>]*> <\/span>same 18<\/div>/);
  assert.match(html, /<span class="sr-only">Added: <\/span>extra &amp; more<\/div>/);
  assert.ok(!html.includes('<b>'));
  assert.match(diffHtml('a', 'a'), /No differences/);
});

test('very large rewrites still finish', () => {
  const a = Array.from({ length: 3000 }, (_, i) => `a${i}`).join('\n'), b = Array.from({ length: 3000 }, (_, i) => `b${i}`).join('\n');
  assert.deepEqual(diffStats(diffLines(a, b)), { added: 3000, removed: 3000 });
});
