import test from 'node:test';
import assert from 'node:assert/strict';
import { ConnectorManager, ConnectorError, googleSignInScopes } from '../js/connectors.js';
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

test('provider-reported scopes lock only what the token cannot do', async () => {
  const { mgr } = mk(reply({ login: 'me' }, { 'x-oauth-scopes': 'read:user' }));
  mgr.save('github', { credentials: { token: 'ghp_x' } });
  mgr.setGrant('github', 'issue.create', true);
  assert.equal((await mgr.test('github')).identity, 'me');
  assert.equal(mgr.can('github', 'issue.create').reason, 'provider-denied');
  assert.ok(mgr.can('github', 'repos.list').ok, 'public reads need no scope');

  const jwt = `x.${btoa(JSON.stringify({ scp: 'User.Read Files.Read.All' }))}.y`;
  const ms = mk(reply({ userPrincipalName: 'me@x.test' })).mgr;
  ms.save('microsoft', { credentials: { accessToken: jwt } });
  await ms.test('microsoft');
  assert.ok(ms.can('microsoft', 'files.read').ok);
  assert.equal(ms.can('microsoft', 'mail.list').reason, 'provider-denied');
});

test('permissions added after a connector was saved default to on for reads, off for writes', () => {
  const { mgr } = mk(reply([]));
  mgr.save('github', { credentials: { token: 'ghp_x' } });
  mgr.vault.get('github').grants = { 'user.read': true }; // as stored by an older version
  assert.ok(mgr.can('github', 'contents.read').ok);
  assert.equal(mgr.can('github', 'issue.create').reason, 'not-granted');
  mgr.setGrant('github', 'contents.read', false);
  assert.equal(mgr.can('github', 'contents.read').reason, 'not-granted');
});

test('OneDrive file read uses the download URL without sending the token to it', async () => {
  const seen = [];
  const { mgr } = mk(async (u, o) => { seen.push({ u, o }); return reply(u.includes('graph.microsoft.com') ? { '@microsoft.graph.downloadUrl': 'https://dl.test/f' } : 'hello')(); });
  mgr.save('microsoft', { credentials: { accessToken: 'tok' } });
  assert.deepEqual(await mgr.call('microsoft', 'files.read', { id: 'ABC!1', name: 'a.txt' }), { name: 'a.txt', text: 'hello' });
  assert.ok(!seen[0].u.includes('/content'));
  assert.equal(seen[1].u, 'https://dl.test/f'); assert.equal(seen[1].o.headers.Authorization, undefined);
});

test('Google sign-in asks for read-only scopes of the switched-on permissions only', () => {
  const all = googleSignInScopes(undefined).split(' ');
  assert.deepEqual(all.map(s => s.split('/auth/')[1]), ['drive.readonly', 'tasks.readonly', 'gmail.readonly', 'calendar.readonly']);
  assert.ok(!googleSignInScopes({ 'gmail.list': false }).includes('gmail'));
});

test('an expired token is explained instead of surfacing a bare 401', async () => {
  const { mgr } = mk(async () => ({ ok: false, status: 401, text: async () => '{"error":{"message":"Invalid Credentials"}}', headers: { get: () => null } }));
  mgr.save('google', { credentials: { accessToken: 'old' } });
  await assert.rejects(mgr.call('google', 'drive.list'), /Sign in with Google.*Invalid Credentials/);
});

test('file tree listings: GitHub in one recursive call, Drive one folder at a time', async () => {
  let url;
  const gh = mk(async (u) => { url = u; return reply({ truncated: false, tree: [{ path: 'src', type: 'tree' }, { path: 'src/a.js', type: 'blob', size: 5 }] })(); }).mgr;
  gh.save('github', { credentials: { token: 'ghp_x' } });
  assert.deepEqual(await gh.call('github', 'contents.list', { repo: 'o/r', ref: 'main', recursive: true }), { truncated: false, items: [{ path: 'src/a.js', size: 5 }] });
  assert.equal(url, 'https://api.github.com/repos/o/r/git/trees/main?recursive=1');
  await assert.rejects(gh.call('github', 'contents.list', { repo: 'o/r', ref: '../x', recursive: true }), /Bad branch/);

  const gd = mk(async (u) => { url = u; return reply({ files: [{ id: 'f1', name: 'Notes', mimeType: 'text/plain' }] })(); }).mgr;
  gd.save('google', { credentials: { accessToken: 'tok' } });
  assert.equal((await gd.call('google', 'drive.list', { parent: 'abc_1' }))[0].id, 'f1');
  assert.match(decodeURIComponent(url), /q='abc_1' in parents and trashed=false/);
  await assert.rejects(gd.call('google', 'drive.list', { parent: "x' or 'y" }), /Bad folder id/);
});

test('a blocked or failed network call names the host instead of "Failed to fetch"', async () => {
  const { mgr } = mk(async () => { throw new TypeError('Failed to fetch'); });
  mgr.save('openai', { credentials: { apiKey: 'sk-x' } });
  await assert.rejects(mgr.call('openai', 'models'), e => e.code === 'network' && /could not reach api\.openai\.com/.test(e.message));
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

test('Gemini chat: explains empty and cut-off replies, hides thoughts, counts thinking tokens, refuses oversized requests', async () => {
  let body;
  const { mgr } = mk(async () => reply(body)());
  mgr.save('gemini', { credentials: { apiKey: 'k' } });
  const chat = (extra = {}) => mgr.call('gemini', 'chat', { contents: [{ role: 'user', parts: [{ text: 'hi' }] }], ...extra });

  body = { candidates: [{ content: { parts: [{ text: 'planning…', thought: true }, { text: 'Answer' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 3, thoughtsTokenCount: 40 } };
  assert.deepEqual([(await chat()).text, (await chat()).usage], ['Answer', { in: 5, out: 43 }]);
  body = { candidates: [{ content: {}, finishReason: 'MAX_TOKENS' }], usageMetadata: { promptTokenCount: 5, thoughtsTokenCount: 256 } };
  assert.match((await chat({ maxTokens: 256 })).text, /^\(No reply: Gemini ran out of output tokens \(limit 256\)\. Thinking counts towards the limit: raise “Max output tokens”/);
  body = { candidates: [{ content: { parts: [{ text: 'Half an ans' }] }, finishReason: 'MAX_TOKENS' }] };
  assert.match((await chat()).text, /^Half an ans\n\n_\(Cut short: Gemini ran out of output tokens\./);
  body = { candidates: [{ finishReason: 'SAFETY' }] };
  assert.equal((await chat()).text, '(Gemini stopped: its safety filters blocked the reply.)');
  body = { promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } };
  assert.match((await chat()).text, /Gemini refused the request: PROHIBITED_CONTENT/);
  body = { candidates: [] };
  assert.deepEqual([(await chat()).text, (await chat()).usage], ['(Model returned an empty response)', { in: null, out: null }]);

  const big = { contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'application/pdf', data: 'A'.repeat(21 * 1024 * 1024) } }] }] };
  await assert.rejects(mgr.call('gemini', 'chat', big), (e) => e.code === 'too-large' && /come to 21\.0 MB once encoded; Gemini accepts 20 MB/.test(e.message));
});
