import test from 'node:test';
import assert from 'node:assert/strict';
import { sealBackup, openBackup, collectSettings, applySettings } from '../js/backup.js';
import { SecureVault } from '../js/securevault.js';

const store = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: k => m.delete(k) }; };
const keyStore = () => { const m = new Map(); return { get: async k => m.get(k) ?? null, set: async (k, v) => m.set(k, v) }; };
const vault = () => new SecureVault({ durable: store(), session: store(), keyStore: keyStore(), blobStore: null, iterations: 1000 }).init();
const FAST = { iterations: 1000 }, PASS = 'correct horse', SECRET = 'sk-super-secret-123';
const TYPES = ['github', 'openai', 'custom'];

test('a backup round-trips, and the file holds no readable secret', async () => {
  const data = { prefs: { win: '131072' }, connectors: { openai: { type: 'openai', credentials: { apiKey: SECRET } } } };
  const file = await sealBackup(data, PASS, FAST);
  assert.ok(!file.includes(SECRET) && !file.includes('apiKey') && !file.includes('131072'));
  assert.deepEqual(await openBackup(file, PASS), data);
  assert.notEqual(await sealBackup(data, PASS, FAST), file, 'fresh salt and iv each time');
  const lines = file.trimEnd().split('\n').map((l) => JSON.parse(l)); // every line is JSON on its own: LDJSON
  assert.deepEqual([lines[0].format, lines[0].v, lines[0].records, Object.keys(lines[1])], ['2dev-backup', 2, 2, ['data']]);

  const chat = { pinnedId: 2, nextId: 3, history: [{ id: 1, role: 'user', text: 'hi ✓', parts: [{ text: 'hi ✓' }] }, { id: 2, role: 'model', text: 'x'.repeat(200_000) }], ctxFiles: [{ name: 'a.txt', mime: 'text/plain', text: 'ctx' }] };
  const big = await sealBackup({ ...data, chat }, PASS, FAST);
  assert.ok(big.trimEnd().split('\n').length > 4, 'long payloads span several lines');
  assert.ok(big.split('\n').every((l) => l.length < 70_000));
  assert.deepEqual(await openBackup(big, PASS), { ...data, chat });
});

test('wrong passphrase, tampering and foreign files are refused', async () => {
  const file = await sealBackup({ prefs: { a: 1 } }, PASS, FAST), [head, body] = file.trimEnd().split('\n').map((l) => JSON.parse(l));
  const make = (h, b = body) => `${JSON.stringify(h)}\n${JSON.stringify(b)}\n`;
  await assert.rejects(sealBackup({}, 'short', FAST), /at least 8 characters/);
  await assert.rejects(openBackup(file, 'wrong passphrase'), /Wrong passphrase/);
  const flipped = body.data.slice(0, 2) + (body.data[2] === 'A' ? 'B' : 'A') + body.data.slice(3);
  await assert.rejects(openBackup(make(head, { data: flipped }), PASS), /Wrong passphrase, or the backup file is damaged/);
  await assert.rejects(openBackup(`${JSON.stringify(head)}\n`, PASS), /Wrong passphrase, or the backup file is damaged/, 'ciphertext lines removed');
  await assert.rejects(openBackup(make({ ...head, v: 9 }), PASS), /format 9, which this version cannot read/);
  await assert.rejects(openBackup(make({ ...head, kdf: { ...head.kdf, iterations: 1e9 } }), PASS), /damaged/);
  await assert.rejects(openBackup(make({ ...head, iv: '***' }), PASS), /damaged/);
  await assert.rejects(openBackup(make(head, { data: '***' }), PASS), /damaged/);
  for (const bad of ['', 'not json', '[]', '{"format":"other"}', '{"hello":1}\n{"data":"AA"}']) await assert.rejects(openBackup(bad, PASS), /not a 2Dev Studio backup/);
});

test('settings move from one browser\'s vault to another through a backup file', async () => {
  const a = await vault();
  a.set('github', { type: 'github', credentials: { token: SECRET }, enabled: true, grants: { 'repos.list': true, 'issue.create': false }, remember: true, remote: { identity: 'me' } });
  a.set('custom:my-api', { type: 'custom', name: 'My API', credentials: { baseUrl: 'https://api.example.com', apiKey: 'k' }, enabled: false, grants: { get: true }, remember: false });
  a.set('openai', { type: 'openai', credentials: null, enabled: true }); // unreadable key: left out
  const file = await sealBackup(collectSettings({ vault: a, prefs: { win: '131072', mock: false } }), PASS, FAST);

  const b = await vault();
  b.set('openai', { type: 'openai', credentials: { apiKey: 'keep-me' }, enabled: true, remember: true });
  b.set('github', { type: 'github', credentials: { token: 'old' }, enabled: true, remember: true });
  const r = applySettings(await openBackup(file, PASS), { vault: b, types: TYPES });
  assert.deepEqual(r, { connectors: ['github', 'custom:my-api'], prefs: { win: '131072', mock: false }, chat: null });
  assert.equal(b.get('github').credentials.token, SECRET);
  assert.deepEqual(b.get('github').grants, { 'repos.list': true, 'issue.create': false });
  assert.equal(b.get('github').remote, undefined, 'the provider check is repeated on the new device');
  assert.deepEqual([b.get('custom:my-api').name, b.get('custom:my-api').enabled, b.get('custom:my-api').remember], ['My API', false, false]);
  assert.equal(b.get('openai').credentials.apiKey, 'keep-me', 'connectors not in the backup are kept');
});

test('applySettings takes only known connectors and plain fields from the file', async () => {
  const v = await vault();
  const data = { prefs: 'nope', connectors: JSON.parse(`{
    "github": { "type": "github", "credentials": { "token": "t", "extra": { "x": 1 }, "n": 5 }, "enabled": "yes", "grants": { "repos.list": 1, "issue.create": true }, "evil": true },
    "openai": { "type": "github", "credentials": {} },
    "weird": { "type": "nope", "credentials": {} },
    "custom:Bad Id": { "type": "custom", "credentials": {} },
    "__proto__": { "type": "github", "credentials": {} },
    "custom": "text"
  }`) };
  const r = applySettings(data, { vault: v, types: TYPES });
  assert.deepEqual(r, { connectors: ['github'], prefs: {}, chat: null });
  const { savedAt, ...e } = v.get('github');
  assert.deepEqual(e, { type: 'github', name: undefined, credentials: { token: 't' }, enabled: false, grants: { 'repos.list': false, 'issue.create': true }, remember: true });
  assert.deepEqual(Object.keys(v.all()), ['github']);
  for (const bad of [null, [], {}, { connectors: [] }]) assert.throws(() => applySettings(bad, { vault: v, types: TYPES }), /holds no settings/);
});

test('a conversation in a backup is taken only in the expected shape', async () => {
  const v = await vault();
  const chat = { pinnedId: 99, nextId: 1, history: [{ id: 4, role: 'user', text: 'hi' }, { id: 5, role: 'pending', text: '' }, { id: 'x', role: 'user', text: 'no' }, 'junk', { id: 7, role: 'model', text: 'yo' }], ctxFiles: [{ name: 'a.txt', mime: 'text/plain', text: 'ok' }, { name: 5 }, null] };
  const r = applySettings({ prefs: {}, connectors: {}, chat }, { vault: v, types: TYPES });
  assert.deepEqual(r.chat, { history: [chat.history[0], chat.history[4]], ctxFiles: [chat.ctxFiles[0]], pinnedId: null, nextId: 8 });
  assert.equal(applySettings({ prefs: {}, connectors: {}, chat: 'nope' }, { vault: v, types: TYPES }).chat, null);
  const collected = collectSettings({ vault: v, prefs: {}, chat: { history: [], ctxFiles: [], pinnedId: null, nextId: 1 } });
  assert.deepEqual((await openBackup(await sealBackup(collected, PASS, FAST), PASS)).chat, collected.chat);
});
