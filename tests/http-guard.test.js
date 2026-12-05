import test from 'node:test';
import assert from 'node:assert/strict';
import { checkUrl, isPrivateHost, guardedFetch, downloadAsset, GuardError, API_POLICY, ASSET_POLICY } from '../js/http-guard.js';
import { ConnectorManager } from '../js/connectors.js';
import { Vault } from '../js/vault.js';

const code = (c) => (e) => e instanceof GuardError && e.code === c;
const res = (body = '', { status = 200, headers = {}, url } = {}) => ({ ok: status < 400, status, url, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, text: async () => String(body), arrayBuffer: async () => new TextEncoder().encode(String(body)).buffer });

test('private and loopback hosts are recognised in every spelling', () => {
  for (const h of ['localhost', 'app.localhost', '127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.5', '169.254.169.254', '0.0.0.0', '100.64.0.1', '[::1]', '[fd00::1]', '[fe80::1]', 'nas.local', 'db.internal']) assert.equal(isPrivateHost(h), true, h);
  for (const h of ['example.com', '8.8.8.8', '172.32.0.1', '192.169.1.1', '[2606:4700::1111]', 'localhost.example.com']) assert.equal(isPrivateHost(h), false, h);
  assert.equal(isPrivateHost(new URL('http://2130706433/').hostname), true, 'decimal form of 127.0.0.1');
});

test('API policy: https anywhere, plain http only to this machine or the local network', () => {
  assert.equal(checkUrl('https://api.example.com/v1').host, 'api.example.com');
  assert.ok(checkUrl('http://localhost:11434/v1'));
  assert.ok(checkUrl('http://192.168.1.20:8080/'));
  assert.throws(() => checkUrl('http://api.example.com/v1'), code('insecure'));
  assert.throws(() => checkUrl('https://user:pw@api.example.com/'), code('credentials'));
  assert.throws(() => checkUrl('file:///etc/passwd'), code('scheme'));
  assert.throws(() => checkUrl('javascript:alert(1)'), code('scheme'));
  assert.throws(() => checkUrl('not a url'), code('bad-url'));
});

test('asset policy: public https only', () => {
  assert.ok(checkUrl('https://cdn.example.com/a.png', ASSET_POLICY));
  assert.throws(() => checkUrl('http://cdn.example.com/a.png', ASSET_POLICY), code('insecure'));
  assert.throws(() => checkUrl('https://169.254.169.254/latest/meta-data', ASSET_POLICY), code('private-host'));
  assert.throws(() => checkUrl('http://localhost/a', ASSET_POLICY), code('private-host'));
});

test('guardedFetch strips cookies and referrer, and refuses bad methods, headers and redirects', async () => {
  const seen = [];
  const f = guardedFetch(async (u, o) => { seen.push({ u, o }); return res('ok', { url: u }); });
  await f('https://api.example.com/x', { method: 'post', headers: { Authorization: 'Bearer k' }, body: '{}' });
  assert.equal(seen[0].o.credentials, 'omit'); assert.equal(seen[0].o.referrerPolicy, 'no-referrer'); assert.equal(seen[0].o.method, 'POST');
  await assert.rejects(f('https://api.example.com/x', { method: 'TRACE' }), code('method'));
  await assert.rejects(f('https://api.example.com/x', { headers: { 'X-Key': 'a\r\nHost: evil' } }), code('header'));
  await assert.rejects(f('https://api.example.com/x', { headers: { 'Bad Name': 'a' } }), code('header'));
  const asset = guardedFetch(async (u, o) => { seen.push({ u, o }); return res('ok'); }, ASSET_POLICY);
  await asset('https://cdn.example.com/ok');
  assert.equal(seen.pop().o.redirect, 'error', 'downloads never follow redirects');
  assert.equal(seen[0].o.redirect, undefined);
  await assert.rejects(asset('https://cdn.example.com/a', { method: 'POST' }), code('method'));
  await assert.rejects(asset('https://cdn.example.com/a', { headers: { Authorization: 'Bearer k' } }), code('header'));
  assert.equal(seen.length, 1, 'refused requests never reach the network');
  await assert.rejects(guardedFetch(async () => res('x', { url: 'http://10.0.0.5/internal' }), ASSET_POLICY)('https://cdn.example.com/a'), code('private-host'));
});

test('guardedFetch times out, and passes a caller abort through unchanged', async () => {
  const hang = (u, o) => new Promise((_, rej) => o.signal.addEventListener('abort', () => rej(o.signal.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' }))));
  await assert.rejects(guardedFetch(hang, { ...API_POLICY, timeoutMs: 20 })('https://slow.example.com/'), code('timeout'));
  const ctl = new AbortController(), p = guardedFetch(hang)('https://slow.example.com/', { signal: ctl.signal });
  ctl.abort();
  await assert.rejects(p, (e) => e.name === 'AbortError');
});

test('downloadAsset enforces status, content type and size, and names the file safely', async () => {
  const dl = (r, policy) => downloadAsset(async (u) => ({ ...r, url: r.url ?? u }), 'https://cdn.example.com/files/My%20Report%3F.csv?sig=1', policy);
  const ok = await dl(res('a,b\n1,2', { headers: { 'content-type': 'text/csv; charset=utf-8' } }));
  assert.deepEqual([new TextDecoder().decode(ok.bytes), ok.type, ok.name], ['a,b\n1,2', 'text/csv', 'My Report_.csv']);
  await assert.rejects(dl(res('', { status: 404 })), code('http'));
  await assert.rejects(dl(res('MZ', { headers: { 'content-type': 'application/x-msdownload' } })), code('type'));
  await assert.rejects(dl(res('x', { headers: { 'content-type': 'text/plain', 'content-length': String(50 * 1024 * 1024) } })), code('too-large'));
  await assert.rejects(dl(res('x'.repeat(100), { headers: { 'content-type': 'text/plain' } }), { ...ASSET_POLICY, maxBytes: 10 }), code('too-large'));
});

test('connector calls are guarded: a key is never sent over plain http to a public host', async () => {
  const store = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: k => m.delete(k) }; };
  let calls = 0;
  const mgr = new ConnectorManager({ vault: new Vault({ durable: store(), session: store(), mirror: false }), fetch: async () => { calls++; return { ok: true, status: 200, text: async () => '{"ok":true}', headers: { get: () => null } }; } });
  const id = mgr.addCustom('Plain');
  mgr.save(id, { credentials: { baseUrl: 'http://api.example.com', apiKey: 'k' } }); mgr.setEnabled(id, true);
  await assert.rejects(mgr.call(id, 'get', { path: '/x' }), (e) => e.code === 'blocked' && /plain http is refused/.test(e.message));
  assert.equal(calls, 0);
  mgr.save(id, { credentials: { baseUrl: 'http://localhost:8080', apiKey: 'k' } });
  assert.deepEqual(await mgr.call(id, 'get', { path: '/x' }), { ok: true });
});

test('single-label hosts count as local, and a download with no declared length stops at the cap', async () => {
  assert.equal(isPrivateHost('ollama'), true);
  assert.ok(checkUrl('http://ollama:11434/v1'));
  assert.throws(() => checkUrl('https://intranet/file.csv', ASSET_POLICY), code('private-host'));
  let pulled = 0, cancelled = false;
  const body = new ReadableStream({ pull(c) { pulled++; c.enqueue(new Uint8Array(1000)); }, cancel() { cancelled = true; } }, { highWaterMark: 0 });
  const r = { ok: true, status: 200, headers: { get: () => null }, body, arrayBuffer: async () => { throw new Error('must stream'); } };
  await assert.rejects(downloadAsset(async () => r, 'https://cdn.example.com/endless', { ...ASSET_POLICY, maxBytes: 2500 }), code('too-large'));
  assert.ok(pulled <= 4 && cancelled, 'reading stops once the cap is passed');
  const small = new Response('hello', { headers: { 'content-type': 'text/plain' } });
  assert.equal(new TextDecoder().decode((await downloadAsset(async () => small, 'https://cdn.example.com/a')).bytes), 'hello');
});
