import test from 'node:test';
import assert from 'node:assert/strict';
import { SecureVault } from '../js/securevault.js';

const store = () => { const m = new Map(); return { m, getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: k => m.delete(k) }; };
const keyStore = () => { const m = new Map(); return { get: async k => m.get(k) ?? null, set: async (k, v) => m.set(k, v) }; };
const mk = (o = {}) => new SecureVault({ durable: store(), session: store(), keyStore: keyStore(), blobStore: null, iterations: 1000, ...o });
const SECRET = 'sk-super-secret-123';

test('device mode encrypts keys at rest and round-trips', async () => {
  const durable = store(), ks = keyStore();
  const v = await mk({ durable, keyStore: ks }).init();
  assert.equal(v.mode, 'device');
  v.set('openai', { type: 'openai', credentials: { apiKey: SECRET }, enabled: true, remember: true });
  await v.flush();
  assert.ok(!JSON.stringify([...durable.m.values()]).includes(SECRET), 'no plaintext in storage');
  const again = await mk({ durable, keyStore: ks }).init();
  assert.equal(again.get('openai').credentials.apiKey, SECRET);
});

test('lost device key yields unreadable keys, not plaintext', async () => {
  const durable = store();
  const v = await mk({ durable }).init();
  v.set('a', { type: 'github', credentials: { token: SECRET }, remember: true }); await v.flush();
  const again = await mk({ durable }).init();
  assert.equal(again.keyLost, true);
  assert.equal(again.get('a').credentials, null);
});

test('passphrase mode locks, rejects wrong passphrase, unlocks', async () => {
  const durable = store(), ks = keyStore();
  const v = await mk({ durable, keyStore: ks }).init();
  v.set('a', { type: 'github', credentials: { token: SECRET }, remember: true });
  await assert.rejects(v.setPassphrase('short'));
  await v.setPassphrase('correct horse');
  assert.ok(!JSON.stringify([...durable.m.values()]).includes(SECRET));

  const again = await mk({ durable, keyStore: ks }).init();
  assert.equal(again.locked, true);
  assert.equal(again.get('a').credentials, null);
  assert.throws(() => again.set('b', {}), /locked/);
  await assert.rejects(again.unlock('wrong passphrase'), /Wrong passphrase/);
  assert.equal(again.locked, true);
  await again.unlock('correct horse');
  assert.equal(again.get('a').credentials.token, SECRET);

  await again.lock();
  assert.equal(again.get('a').credentials, null);
  await again.unlock('correct horse');
  assert.equal(again.get('a').credentials.token, SECRET);
});

test('removing the passphrase returns to device mode without losing keys', async () => {
  const durable = store(), ks = keyStore();
  const v = await mk({ durable, keyStore: ks }).init();
  v.set('a', { type: 'github', credentials: { token: SECRET }, remember: true });
  await v.setPassphrase('correct horse'); await v.removePassphrase();
  const again = await mk({ durable, keyStore: ks }).init();
  assert.equal(again.mode, 'device');
  assert.equal(again.get('a').credentials.token, SECRET);
});

test('migrates the old plaintext vault and removes it', async () => {
  const durable = store();
  durable.setItem('2dev:vault:v1', JSON.stringify({ v: 1, entries: { gemini: { type: 'gemini', credentials: { apiKey: SECRET }, remember: true } } }));
  const v = await mk({ durable }).init();
  assert.equal(v.get('gemini').credentials.apiKey, SECRET);
  assert.equal(durable.getItem('2dev:vault:v1'), null);
  assert.ok(!JSON.stringify([...durable.m.values()]).includes(SECRET));
});

test('session-only entries never reach durable storage', async () => {
  const durable = store(), session = store();
  const v = await mk({ durable, session }).init();
  v.set('a', { type: 'github', credentials: { token: SECRET }, remember: false }); await v.flush();
  assert.ok(!durable.getItem('2dev:secure:v1').includes('"a"'));
  assert.ok(session.getItem('2dev:secure:v1').includes('"a"'));
  assert.ok(!session.getItem('2dev:secure:v1').includes(SECRET));
});
