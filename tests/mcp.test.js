import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handle, TOOLS, SERVER } from '../mcp/server.js';
import { DRIVERS } from '../js/connectors.js';
import { xlsxSample } from './helpers.js';

let n = 0;
const rpc = (method, params, ctx) => handle({ jsonrpc: '2.0', id: ++n, method, params }, ctx);
const call = async (name, args, ctx) => { const r = (await rpc('tools/call', { name, arguments: args }, ctx)).result; return { error: !!r.isError, text: r.content[0].text, get json() { return JSON.parse(r.content[0].text); } }; };

test('handshake and tool list follow the protocol', async () => {
  const init = await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '0' } });
  assert.deepEqual([init.result.protocolVersion, init.result.serverInfo, init.result.capabilities], ['2024-11-05', SERVER, { tools: {} }]);
  assert.equal(await handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  assert.deepEqual((await rpc('ping')).result, {});
  const { tools } = (await rpc('tools/list')).result;
  assert.deepEqual(tools.map((t) => t.name), Object.keys(TOOLS));
  for (const t of tools) assert.ok(/^studio_[a-z_]+$/.test(t.name) && t.description.length > 30 && t.inputSchema.type === 'object', t.name);
});

test('bad requests get JSON-RPC errors, tool failures come back as tool errors', async () => {
  assert.equal((await handle({ id: 1, method: 'ping' })).error.code, -32600);
  assert.equal((await rpc('nope')).error.code, -32601);
  assert.match((await rpc('tools/call', { name: 'studio_nope' })).error.message, /Unknown tool/);
  assert.match((await rpc('tools/call', { name: 'studio_diff', arguments: { before: 'a' } })).error.message, /Missing argument "after"/);
  assert.match((await rpc('tools/call', { name: 'studio_diff', arguments: { before: 'a', after: 5 } })).error.message, /"after" must be a string/);
  assert.match((await rpc('tools/call', { name: 'studio_diff', arguments: { before: 'a', after: 'b', x: 1 } })).error.message, /Unknown argument "x"/);
  assert.match((await rpc('tools/call', { name: 'studio_format_for_platform', arguments: { platform: 'myspace', markdown: 'x' } })).error.message, /must be one of: github, jira/);
  const r = await call('studio_call_connector', { connector: 'github', capability: 'nope' });
  assert.ok(r.error && /unavailable/.test(r.text));
});

test('text tools run the project code', async () => {
  assert.deepEqual((await call('studio_format_for_platform', { platform: 'jira', markdown: '# Hi\n**b**' })).json, { messages: ['h1. Hi\n*b*'], notes: [] });
  assert.equal((await call('studio_list_platforms', {})).json.length, 5);
  assert.match((await call('studio_render_markdown', { markdown: '# T\n<script>' })).text, /<h1>T<\/h1>[\s\S]*&lt;script&gt;/);
  assert.match((await call('studio_highlight_code', { code: 'const a = 1;', language: 'js' })).text, /<span class="tk-k">const<\/span>/);
  assert.deepEqual((await call('studio_diff', { before: 'a\nb', after: 'a\nc' })).json, { added: 1, removed: 1, diff: '  a\n- b\n+ c' });
  assert.deepEqual((await call('studio_check_url', { url: 'http://example.com/x' })).json, { allowed: false, code: 'insecure', reason: 'example.com: plain http is refused, use https' });
  assert.equal((await call('studio_check_url', { url: 'http://localhost:1/x', policy: 'asset' })).json.code, 'private-host');
  const m = (await call('studio_model_info', { provider: 'anthropic', model: 'x', temperature: 1.8, tokensIn: 1000, tokensOut: 10 })).json;
  assert.deepEqual([m.known, m.settings, m.costUsd], [false, { temperature: 1 }, null]);
});

test('connector tools cover every connector and capability, with mock data only', async () => {
  const list = (await call('studio_list_connectors', {})).json;
  assert.deepEqual(list.map((c) => c.id), DRIVERS.map((d) => d.type));
  for (const c of list) for (const cap of c.capabilities) {
    const r = await call('studio_call_connector', { connector: c.id, capability: cap.id });
    assert.ok(!r.error, `${c.id}.${cap.id}: ${r.text}`);
    assert.equal(r.json.mock, true);
  }
  const mail = (await call('studio_call_connector', { connector: 'google', capability: 'gmail.list' })).json;
  assert.match(mail.asText, /1\. Preview build ready\n {3}From: Ada Lovelace <ada@example\.com>/);
  assert.equal((await call('studio_call_connector', { connector: 'github', capability: 'contents.read', args: { repo: 'mock-org/demo-app', path: 'notes.txt' } })).json.result.name, 'notes.txt');
});

test('file tools read attachments inside the root folder only', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mcp-')), outside = await mkdtemp(join(tmpdir(), 'mcp-out-'));
  try {
    await writeFile(join(root, 'book.xlsx'), xlsxSample()); await writeFile(join(root, 'a.csv'), 'x,y\n1,2\n'); await writeFile(join(root, 'p.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]));
    await writeFile(join(outside, 'secret.txt'), 'secret'); await symlink(join(outside, 'secret.txt'), join(root, 'link.txt'));
    const ctx = { root };
    const book = (await call('studio_read_file', { path: 'book.xlsx' }, ctx)).json;
    assert.equal(book.kind, 'Spreadsheet'); assert.match(book.text, /^# Sheet: Sales & costs\nRegion,Date,,Total <net>\n/);
    assert.deepEqual((await call('studio_read_file', { path: 'p.png' }, ctx)).json, { name: 'p.png', kind: 'Image', mime: 'image/png', base64Chars: 16, problems: [] });
    assert.match((await call('studio_preview_file', { path: 'a.csv' }, ctx)).json.html, /<th scope="col">x<\/th>/);
    for (const path of ['../' + outside.split('/').pop() + '/secret.txt', join(outside, 'secret.txt'), 'link.txt']) {
      const r = await call('studio_read_file', { path }, ctx);
      assert.ok(r.error && /outside the folder/.test(r.text), path);
    }
    assert.match((await call('studio_read_file', { path: 'missing.txt' }, ctx)).text, /No such file/);
    assert.match((await call('studio_read_file', { path: '.' }, ctx)).text, /not a file/);
  } finally { await rm(root, { recursive: true }); await rm(outside, { recursive: true }); }
});

test('the server speaks line-delimited JSON over stdio', async () => {
  const child = spawn(process.execPath, [new URL('../mcp/server.js', import.meta.url).pathname], { stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = []; let buf = '';
  child.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { lines.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
  child.stdin.write('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}\n{"jsonrpc":"2.0","method":"notifications/initialized"}\nnot json\n');
  child.stdin.write('{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"studio_diff","arguments":{"before":"a","after":"b"}}}\n');
  for (let i = 0; i < 200 && lines.length < 3; i++) await new Promise((r) => setTimeout(r, 20));
  child.kill();
  assert.deepEqual(lines.map((l) => l.id), [1, null, 2]);
  assert.equal(lines[1].error.code, -32700);
  assert.equal(JSON.parse(lines[2].result.content[0].text).added, 1);
});
