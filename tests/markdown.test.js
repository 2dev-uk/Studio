import test from 'node:test';
import assert from 'node:assert/strict';
import { md } from '../js/markdown.js';

test('links: only http(s)/mailto become anchors, markup stays escaped', () => {
  assert.equal(md('[docs](https://a.dev/x?y=1&z=2)'), '<p><a href="https://a.dev/x?y=1&amp;z=2" target="_blank" rel="noopener noreferrer">docs</a></p>');
  assert.equal(md('[x](javascript:alert(1))').includes('<a'), false);
  assert.equal(md('<img src=x onerror=alert(1)>').includes('<img'), false);
  assert.match(md('see https://a.dev/p.'), /<a href="https:\/\/a\.dev\/p" [^>]+>https:\/\/a\.dev\/p<\/a>\./);
});

test('nested lists follow indentation and mix ordered/unordered', () => {
  assert.equal(md('- a\n  - b\n  - c\n- d'), '<ul><li>a<ul><li>b</li><li>c</li></ul></li><li>d</li></ul>');
  assert.equal(md('1. one\n   - sub\n2. two'), '<ol><li>one<ul><li>sub</li></ul></li><li>two</li></ol>');
});

test('tables render with alignment; a lone pipe line stays a paragraph', () => {
  assert.equal(md('| A | B |\n|---|--:|\n| 1 | **2** |'),
    '<table><thead><tr><th>A</th><th style="text-align:right">B</th></tr></thead><tbody><tr><td>1</td><td style="text-align:right"><strong>2</strong></td></tr></tbody></table>');
  assert.equal(md('a | b'), '<p>a | b</p>');
});

test('existing block rules still hold: headings, quotes, code, paragraphs', () => {
  assert.equal(md('## T\n\n> q\n\nline 1\nline 2 with `*code*`'), '<h2>T</h2><blockquote>q</blockquote><p>line 1<br />line 2 with <code>*code*</code></p>');
  assert.match(md('```js\nlet a = 1;\n```'), /^<pre><code>.*<\/code><\/pre>$/s);
});
