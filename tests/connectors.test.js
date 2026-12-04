import test from 'node:test';
import assert from 'node:assert/strict';
import { ConnectorManager, ConnectorError } from '../js/connectors.js';
import { Vault } from '../js/vault.js';
import { signV4 } from '../js/sigv4.js';

const store = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: k => m.delete(k) }; };
const mk = (fetch, durable = store()) => ({ durable, mgr: new ConnectorManager({ vault: new Vault({ durable, session: store(), mirror: false }), fetch }) });
const reply = (body, headers = {}) => async () => ({ ok: true, status: 200, text: async () => JSON.stringify(body), headers: { get: k => headers[k] ?? null } });

test('features stay locked until connected, enabled and granted; writes are opt-in', async () => {
  let calls = 0;
  const { mgr } = mk(async (...a) => { calls++; return reply([])(...a); });
  assert.equal(mgr.can('github', 'repos.list').reason, 'not-connected');
  await assert.rejects(mgr.call('github', 'repos.list'), e => e instanceof ConnectorError && e.code === 'not-connected');
  mgr.save('github', { credentials: { token: 'ghp_x' } });
  assert.ok(mgr.can('github', 'repos.list').ok);
  assert.equal(mgr.can('github', 'issue.create').reason, 'not-granted');
  mgr.setGrant('github', 'repos.list', false);
  assert.equal(mgr.can('github', 'repos.list').reason, 'not-granted');
  mgr.setGrant('github', 'repos.list', true); mgr.setEnabled('github', false);
  assert.equal(mgr.can('github', 'repos.list').reason, 'disabled');
  await assert.rejects(mgr.call('github', 'repos.list'));
  assert.equal(calls, 0, 'no network attempt while locked');
});

test('provider-reported scopes lock capabilities the token cannot perform', async () => {
  const { mgr } = mk(reply({ login: 'me' }, { 'x-oauth-scopes': 'read:user' }));
  mgr.save('github', { credentials: { token: 'ghp_x' } });
  assert.equal((await mgr.test('github')).identity, 'me');
  assert.equal(mgr.can('github', 'repos.list').reason, 'provider-denied');
  assert.ok(mgr.can('github', 'user.read').ok);
});

test('custom connectors are added per instance and call with their header', async () => {
  let seen;
  const { mgr } = mk(async (u, o) => { seen = { u, o }; return reply({ ok: 1 })(); });
  const id = mgr.addCustom('My API');
  assert.equal(mgr.can(id, 'get').reason, 'not-connected');
  mgr.save(id, { credentials: { baseUrl: 'https://x.test/', apiKey: 'k1', headerName: 'X-Key', headerPrefix: '' } });
  mgr.setEnabled(id, true);
  assert.deepEqual(await mgr.call(id, 'get', { path: 'v1/ping' }), { ok: 1 });
  assert.equal(seen.u, 'https://x.test/v1/ping'); assert.equal(seen.o.headers['X-Key'], 'k1');
  assert.equal(mgr.can(id, 'post').reason, 'not-granted');
});

test('vault persists across instances; remember=false stays out of durable storage', async () => {
  const durable = store();
  const { mgr } = mk(reply({}), durable);
  mgr.save('gemini', { credentials: { apiKey: 'AIza1' } });
  mgr.save('openai', { credentials: { apiKey: 'sk-1' }, remember: false });
  assert.ok(!durable.getItem('2dev:vault:v1').includes('sk-1'));
  const again = await new Vault({ durable, session: store(), mirror: false }).init();
  assert.equal(again.get('gemini').credentials.apiKey, 'AIza1');
  assert.equal(again.get('openai'), undefined);
});

test('SigV4 matches the AWS documented get-vanilla vector', async () => {
  const h = await signV4({ url: 'https://example.amazonaws.com/', region: 'us-east-1', service: 'service', accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', now: new Date('2015-08-30T12:36:00Z') });
  assert.equal(h.authorization, 'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31');
});
