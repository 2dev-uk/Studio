import test from 'node:test';
import assert from 'node:assert/strict';
import { formatOf, previewHtml, attachmentsHtml, tableHtml, htmlFrame, mhtmlParts, mhtmlHtml, youtubeIds, youtubeHtml } from '../js/preview.js';
import { SAMPLE_FILES } from '../js/mock-data.js';
import { MHTML_SAMPLE } from './helpers.js';

const file = (name, text, extra = {}) => ({ name, mime: 'text/plain', text, ...extra });
const count = (html, re) => (html.match(re) || []).length;

test('formatOf picks the renderer from the kind of attachment, its name and its content', () => {
  const id = (f) => { const x = formatOf(f); return x.id === 'code' ? `code:${x.lang}` : x.id; };
  assert.deepEqual([
    { name: 'a.png', isImage: true }, { name: 'a.pdf', isDoc: true }, file('a.svg', '<svg/>'), file('a.csv', ''), file('a.TSV', ''), file('a.xlsx', ''), file('a.xls', ''),
    file('a.json', '{"a":1}'), file('api.json', SAMPLE_FILES['api/openapi.json']), file('api.yaml', 'openapi: 3.1.0\npaths:\n  /x: {}'), file('ci.yml', 'jobs: {}'),
    file('a.md', ''), file('a.txt', ''), file('a.docx', ''), file('a.html', ''), file('a.mht', ''), file('a.mhtml', ''), file('a.js', ''), file('a.css', ''), file('Dockerfile', ''), file('LICENSE', ''),
    file('Budget 2026', 'a,b', { format: 'csv' }), file('Project brief', 'x', { format: 'document' }),
  ].map(id), ['image', 'pdf', 'svg', 'csv', 'csv', 'sheet', 'sheet', 'json', 'openapi', 'openapi', 'code:yml', 'markdown', 'text', 'document', 'html', 'mhtml', 'mhtml', 'code:js', 'code:css', 'code:dockerfile', 'text', 'csv', 'document']);
  assert.deepEqual([formatOf(file('a.js', '')).label, formatOf(file('a.css', '')).label, formatOf(file('a.xlsx', '')).label], ['JavaScript', 'CSS', 'Spreadsheet']);
});

test('spreadsheets and CSV render as a labelled table with header cells, capped for size', () => {
  const html = previewHtml(file('sales.csv', SAMPLE_FILES['data/sales.csv']));
  assert.match(html, /<caption class="sr-only">sales\.csv<\/caption><thead><tr><th scope="col">Region<\/th><th scope="col">Q1<\/th>/);
  assert.match(html, /<td>South, coastal<\/td><td>98<\/td><td>110<\/td><td>Includes &quot;island&quot; stores<\/td>/);
  assert.equal(count(html, /<tr>/g), 4);

  const book = previewHtml(file('book.xlsx', '# Sheet: One\na,b\n1,<b>2</b>\n\n# Sheet: Two\nx\n'));
  assert.equal(count(book, /<table>/g), 2);
  assert.match(book, /<h4[^>]*>One<\/h4>[\s\S]*aria-label="book\.xlsx: One"[\s\S]*<td>&lt;b&gt;2&lt;\/b&gt;<\/td>[\s\S]*<h4[^>]*>Two<\/h4>/);

  const big = tableHtml([['n'], ...Array.from({ length: 500 }, (_, i) => [String(i)])], 'big');
  assert.equal(count(big, /<tr>/g), 201);
  assert.match(big, /Showing the first 200 of 500 rows\./);
  assert.match(tableHtml([], 'none'), /empty/);
});

test('images, SVG and PDF previews carry a text alternative', () => {
  assert.equal(previewHtml({ name: 'p"x.png', mime: 'image/png', data: 'AAAA', isImage: true }), '<img src="data:image/png;base64,AAAA" alt="p&quot;x.png" class="max-h-96 max-w-full rounded-lg" />');
  assert.match(previewHtml({ name: 'r.pdf', mime: 'application/pdf', data: 'JVBERg==', isDoc: true }), /^<iframe src="data:application\/pdf;base64,JVBERg==" title="r\.pdf"/);
  const svg = previewHtml(file('logo.svg', '<svg onload="alert(1)"><script>x</script></svg>'));
  assert.match(svg, /^<img src="data:image\/svg\+xml;charset=utf-8,%3Csvg%20onload%3D%22alert\(1\)%22%3E[^"]*" alt="logo\.svg"/, 'drawn as an image, where scripts cannot run');
  assert.ok(!svg.includes('<script>'));
});

test('JSON is pretty-printed, code is highlighted, text and Markdown are escaped', () => {
  assert.match(previewHtml(file('c.json', '{"a":[1,2]}')), /<pre class="code-view[^>]*><code>\{\n  <span class="tk-s">&quot;a&quot;<\/span>: \[\n/);
  assert.match(previewHtml(file('bad.json', '{oops')), /\{oops/);
  assert.match(previewHtml(file('a.js', SAMPLE_FILES['src/app.js'])), /<span class="tk-c">\/\/ Entry point<\/span>\n<span class="tk-k">export<\/span> <span class="tk-k">function<\/span> greet/);
  assert.match(previewHtml(file('a.css', SAMPLE_FILES['src/styles.css'])), /<span class="tk-c">\/\* Theme \*\/<\/span>/);
  assert.match(previewHtml(file('n.txt', 'a <b> & c')), /<pre class="whitespace-pre-wrap[^>]*>a &lt;b&gt; &amp; c<\/pre>/);
  assert.match(previewHtml(file('r.md', '# Title\n\n<img src=x onerror=alert(1)>')), /<h1>Title<\/h1>[\s\S]*&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(previewHtml(file('Brief', 'One\nstill one\n\nTwo <i>', { format: 'document' })), /<p>One<br>still one<\/p><p>Two &lt;i&gt;<\/p>/);
  assert.match(previewHtml(file('big.txt', 'x'.repeat(100_500))), /Preview shows the first 100,000 characters\./);
});

test('OpenAPI descriptions are summarised from JSON and from YAML', () => {
  const json = previewHtml(file('openapi.json', SAMPLE_FILES['api/openapi.json']));
  assert.match(json, /Demo API <span[^>]*>v1\.0\.0 · OpenAPI 3\.0\.3<\/span>/);
  assert.match(json, /Servers: https:\/\/api\.mock\.example\/v1/);
  assert.match(json, /<td>GET<\/td><td>\/items<\/td><td>List items<\/td>[\s\S]*<td>POST<\/td><td>\/items<\/td><td>Create an item<\/td>[\s\S]*<td>DELETE<\/td><td>\/items\/\{id\}<\/td><td>Delete an item<\/td>/);
  assert.match(json, /Demo API: 4 operations/);

  const yaml = ['openapi: "3.1.0"', 'info:', '  title: Pets <API>', '  version: 2.0.0', 'servers:', '  - url: https://pets.example/v2', 'paths:', '  /pets:', '    get:', '      summary: List pets', '      responses:', "        '200':", '          description: ok', '          summary: not this one', '    post:', '      operationId: addPet', '  "/pets/{id}":', '    parameters: []', '    delete:', "      summary: 'Remove a pet'", 'components: {}'].join('\n');
  const y = previewHtml(file('pets.yaml', yaml));
  assert.match(y, /Pets &lt;API&gt; <span[^>]*>v2\.0\.0 · OpenAPI 3\.1\.0<\/span>/);
  assert.match(y, /Servers: https:\/\/pets\.example\/v2/);
  assert.match(y, /<td>GET<\/td><td>\/pets<\/td><td>List pets<\/td><\/tr><tr><td>POST<\/td><td>\/pets<\/td><td><\/td><\/tr><tr><td>DELETE<\/td><td>\/pets\/\{id\}<\/td><td>Remove a pet<\/td>/);
});

test('HTML and web archives run in a script-less frame that cannot load remote content', () => {
  const html = htmlFrame('<html><head><title>t</title></head><body><script>alert(1)</script><img src="https://tracker.example/p.gif"></body></html>', 'page "one"');
  assert.match(html, /^<iframe sandbox="" referrerpolicy="no-referrer" title="page &quot;one&quot;"/);
  assert.match(html, /srcdoc="&lt;meta http-equiv=&quot;Content-Security-Policy&quot; content=&quot;default-src &#39;none&#39;; img-src data:;[^"]*&lt;html&gt;&lt;head&gt;&lt;title&gt;/);
  assert.match(htmlFrame('<!-- <head> --><!DOCTYPE html><img src="https://t.example/p.gif">', 'x'), /srcdoc="&lt;meta http-equiv/, 'a commented-out head cannot swallow the policy');
  assert.match(htmlFrame(' <!DOCTYPE html>\n<html></html>', 'x'), /srcdoc=" &lt;!DOCTYPE html&gt;&lt;meta http-equiv/);
  assert.equal(count(html, /<script|<img/g), 0, 'the page exists only inside the escaped srcdoc');
  assert.match(htmlFrame('<p>bare</p>', 'x'), /srcdoc="&lt;meta http-equiv=&quot;Content-Security-Policy&quot;[^"]*&lt;p&gt;bare&lt;\/p&gt;"/);
  assert.match(previewHtml(file('index.html', SAMPLE_FILES['public/index.html'])), /^<iframe sandbox=""/);

  assert.deepEqual(mhtmlParts(MHTML_SAMPLE).map((p) => [p.type, p.encoding, p.location || p.id]), [['text/html', 'quoted-printable', 'https://example.com/page'], ['image/png', 'base64', 'https://example.com/logo.png'], ['image/gif', 'base64', 'pic2@x']]);
  const page = mhtmlHtml(MHTML_SAMPLE);
  assert.match(page, /<title>Saved ✓<\/title>.*<h1>Café menu<\/h1><p>A long line that the archive wrapped here\.<\/p>/);
  assert.match(page, /<img src="data:image\/png;base64,iVBORw0KGgoAAAANSUhEUg=="><img src="data:image\/gif;base64,R0lGODlhAQABAAAAADs=">/);
  assert.match(previewHtml(file('saved.mhtml', MHTML_SAMPLE)), /^<iframe sandbox=""[\s\S]*Caf\u00e9 menu/);
  assert.equal(mhtmlParts('just text'), null);
  assert.match(previewHtml(file('broken.mht', 'just text')), /No web page was found in this archive\.[\s\S]*just text/);
});

test('message attachments: pictures show at once, other files render only when opened', () => {
  const files = [{ name: 'p.png', mime: 'image/png', data: 'AAAA', isImage: true }, file('sales.csv', 'a,b\n1,2'), file('<x>.md', '# Hi')];
  const closed = attachmentsHtml(files);
  assert.match(closed, /<figure[^>]*><img src="data:image\/png;base64,AAAA" alt="p\.png"[^>]*\/><figcaption[^>]*>p\.png<\/figcaption><\/figure>/);
  assert.match(closed, /<details data-pv="1" [^>]*><summary[^>]*><span aria-hidden="true">📊<\/span> sales\.csv <span[^>]*>· CSV preview<\/span><\/summary><div data-pv-body class="p-2"><\/div><\/details>/);
  assert.match(closed, /&lt;x&gt;\.md <span[^>]*>· Markdown preview/);
  assert.ok(!closed.includes('<table>') && !closed.includes('<h1>'));
  const open = attachmentsHtml(files, { 1: true });
  assert.match(open, /<details data-pv="1" open [\s\S]*<table>/);
  assert.ok(!open.includes('<h1>'));
  assert.equal(attachmentsHtml(undefined), '');
});

test('YouTube links become a click-to-load player', () => {
  const text = 'See https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10s and https://youtu.be/9bZkp7q19f0, shorts https://youtube.com/shorts/aqz-KE-bpKQ?x=1, again https://m.youtube.com/watch?feature=share&v=dQw4w9WgXcQ; not https://example.com/watch?v=dQw4w9WgXcQ or https://youtu.be/short';
  assert.deepEqual(youtubeIds(text), ['dQw4w9WgXcQ', '9bZkp7q19f0', 'aqz-KE-bpKQ']);
  const html = youtubeHtml(text, { '9bZkp7q19f0': true });
  assert.equal(count(html, /<button type="button" class="act" data-a="yt" data-yt="/g), 2);
  assert.equal(count(html, /<iframe /g), 1);
  assert.match(html, /<iframe src="https:\/\/www\.youtube-nocookie\.com\/embed\/9bZkp7q19f0" title="YouTube video 9bZkp7q19f0" sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"/);
  assert.equal(youtubeHtml('no links here'), '');
});
