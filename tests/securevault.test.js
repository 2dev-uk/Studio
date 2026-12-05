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

test('4-digit PIN: locks, counts wrong attempts across reloads, a right PIN clears the count', async () => {
  const durable = store(), ks = keyStore(), reopen = () => mk({ durable, keyStore: ks }).init();
  const v = await reopen();
  v.set('a', { type: 'github', credentials: { token: SECRET }, remember: true });
  for (const bad of ['123', '12345', '12a4', '']) await assert.rejects(v.setPin(bad), /exactly 4 digits/);
  await v.setPin('4821');
  assert.ok(!JSON.stringify([...durable.m.values()]).includes(SECRET));

  let again = await reopen();
  assert.deepEqual([again.locked, again.pin, again.failsLeft, again.get('a').credentials], [true, true, 10, null]);
  await assert.rejects(again.unlock('48'), /Enter the 4-digit PIN/);
  assert.equal(again.failsLeft, 10, 'malformed input is not an attempt');
  await assert.rejects(again.unlock('0000'), /Wrong PIN: 9 attempts left/);
  await assert.rejects(again.unlock('1111'), /Wrong PIN: 8 attempts left/);
  again = await reopen();
  assert.equal(again.failsLeft, 8, 'the count survives a reload');
  await again.unlock('4821');
  assert.equal(again.get('a').credentials.token, SECRET);
  assert.equal(again.failsLeft, 10);
  await again.lock();
  await assert.rejects(again.unlock('0000'), /9 attempts left/);
});

test('ten wrong PINs in a row erase every saved key', async () => {
  const durable = store(), session = store(), ks = keyStore();
  const v = await mk({ durable, session, keyStore: ks }).init();
  v.set('a', { type: 'github', credentials: { token: SECRET }, remember: true });
  v.set('b', { type: 'openai', credentials: { apiKey: SECRET }, remember: false });
  await v.setPin('4821');
  const locked = await mk({ durable, session, keyStore: ks }).init();
  for (let left = 9; left >= 1; left--) await assert.rejects(locked.unlock('0000'), new RegExp(`Wrong PIN: ${left} attempt${left === 1 ? '' : 's'} left`));
  assert.ok(durable.getItem('2dev:secure:v1').includes('"a"'), 'still stored after nine');
  await assert.rejects(locked.unlock('0000'), (e) => e.code === 'wiped' && /saved keys were erased/.test(e.message));
  assert.deepEqual([locked.locked, locked.pin, locked.mode, locked.all(), locked.failsLeft], [false, false, 'device', {}, 10]);
  assert.ok(!/"a"|"b"|_enc/.test(durable.getItem('2dev:secure:v1') + session.getItem('2dev:secure:v1')), 'nothing left in storage');
  const fresh = await mk({ durable, session, keyStore: ks }).init();
  assert.deepEqual([fresh.mode, fresh.all()], ['device', {}]);
  await fresh.unlock('4821'); // nothing to unlock any more
  assert.deepEqual(fresh.all(), {});
});

test('a copied PIN vault cannot be unlocked without this browser\'s device key, and switching mode clears the PIN', async () => {
  const durable = store(), ks = keyStore();
  const v = await mk({ durable, keyStore: ks }).init();
  v.set('a', { type: 'github', credentials: { token: SECRET }, remember: true });
  await v.setPin('4821');
  const stolen = await mk({ durable, keyStore: keyStore() }).init();
  await assert.rejects(stolen.unlock('4821'), /device key is gone/);
  assert.equal(stolen.failsLeft, 10);
  await assert.rejects(mk({ keyStore: null }).init().then((x) => x.setPin('4821')), /key storage/);

  await v.setPassphrase('correct horse');
  assert.equal(v.pin, false);
  const again = await mk({ durable, keyStore: ks }).init();
  await assert.rejects(again.unlock('wrong passphrase'), /^Error: Wrong passphrase$/);
  await again.unlock('correct horse');
  assert.equal(again.get('a').credentials.token, SECRET);
});

test('clearing localStorage alone does not reset the wrong-PIN count', async () => {
  const durable = store(), ks = keyStore();
  const v = await mk({ durable, keyStore: ks }).init();
  await v.setPin('4821');
  const a = await mk({ durable, keyStore: ks }).init();
  await assert.rejects(a.unlock('0000')); await assert.rejects(a.unlock('0000'));
  durable.removeItem('2dev:secure:fails');
  const b = await mk({ durable, keyStore: ks }).init();
  assert.equal(b.failsLeft, 8);
  await assert.rejects(b.unlock('0000'), /7 attempts left/);
});
