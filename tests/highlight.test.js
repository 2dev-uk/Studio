import { test } from 'node:test';
import assert from 'node:assert/strict';
import { highlight, detectFormat } from '../js/highlight.js';

test('detectFormat recognises html, fenced code and markdown', () => {
  assert.equal(detectFormat('<!DOCTYPE html><p>x</p>').kind, 'html');
  assert.deepEqual(detectFormat('```html\n<b>hi</b>\n```'), { kind: 'html', lang: 'html', source: '<b>hi</b>' });
  assert.deepEqual(detectFormat('```js\nlet a = 1;\n```'), { kind: 'code', lang: 'js', source: 'let a = 1;' });
  assert.equal(detectFormat('# Title\n\ntext ```js\nx\n```').kind, 'md');
});

test('highlight colours tokens and escapes markup', () => {
  const js = highlight('const a = "<b>"; // hi', 'js');
  assert.match(js, /tk-k">const/);
  assert.match(js, /tk-s">&quot;&lt;b&gt;&quot;/);
  assert.match(js, /tk-c">\/\/ hi/);
  assert.match(highlight('<a href="x">t</a>', 'html'), /tk-t">a<\/span>.*tk-a">href/);
  assert.doesNotMatch(highlight('<script>alert(1)</script>', 'html'), /<script>/);
  assert.match(highlight('# H\n- `c`', 'md'), /tk-t">#/);
});
