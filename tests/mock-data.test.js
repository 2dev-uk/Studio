import test from 'node:test';
import assert from 'node:assert/strict';
import { ConnectorManager, DRIVERS } from '../js/connectors.js';
import { MOCKS, SAMPLE_FILES, mockProvider } from '../js/mock-data.js';
import { Vault } from '../js/vault.js';

const store = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: k => m.delete(k) }; };
const live = async () => { throw new Error('mock mode must never reach the network'); };
const mk = (mock = mockProvider()) => ({ mock, mgr: new ConnectorManager({ vault: new Vault({ durable: store(), session: store(), mirror: false }), fetch: live, mock }) });

test('every connector has mock credentials and mock data for every capability', async () => {
  assert.deepEqual(Object.keys(MOCKS).sort(), DRIVERS.map(d => d.type).sort());
  for (const D of DRIVERS) {
    const m = MOCKS[D.type];
    for (const f of D.fields) if (!f.optional) assert.ok(m.credentials[f.id], `${D.type}: mock credential "${f.id}"`);
    assert.deepEqual(Object.keys(m.args).sort(), D.capabilities.map(c => c.id).sort(), `${D.type}: sample arguments per capability`);
    const { mgr, mock } = mk();
    assert.ok((await mgr.test(D.type)).identity, `${D.type}: identity`);
    for (const c of D.capabilities) {
      const before = mock.calls.length, out = await mgr.call(D.type, c.id, m.args[c.id]);
      assert.ok(mock.calls.length > before, `${D.type}.${c.id} made a request`);
      assert.ok(Array.isArray(out) ? out.length : typeof out === 'string' ? out.length : out && Object.keys(out).length, `${D.type}.${c.id} returned data`);
    }
    const used = new Set(mock.calls.map(c => m.routes.findIndex(([me, re]) => me === c.method && re.test(c.url))));
    assert.ok(!used.has(-1), `${D.type}: a request had no mock route`);
    assert.deepEqual(m.routes.map((_, i) => i).filter(i => !used.has(i)), [], `${D.type}: mock routes no capability uses`);
  }
});

test('mock results have the shape each feature relies on', async () => {
  const { mgr } = mk();
  assert.deepEqual(await mgr.call('gemini', 'models'), ['gemini-2.5-flash', 'gemini-2.5-pro']);
  assert.deepEqual(await mgr.call('openai', 'models'), ['gpt-4.1-mini', 'gpt-4.1']);
  const chat = { contents: [{ role: 'user', parts: [{ text: 'File: a.csv\n```\nx\n```' }, { inlineData: { mimeType: 'image/png', data: 'AAAA' } }, { text: 'Summarise this' }] }] };
  for (const [ai, model] of [['gemini', 'gemini-2.5-pro'], ['openai', 'gpt-4.1'], ['anthropic', 'claude-sonnet-4-5']]) {
    const r = await mgr.call(ai, 'chat', { ...chat, model, system: 'Be brief' });
    assert.match(r.text, new RegExp(`Mock reply\\*\\* from \`${model}\`[\\s\\S]*You said: “Summarise this”[\\s\\S]*Attachments received: 2`));
    assert.ok(r.usage.in > 800 && r.usage.out > 0);
  }
  assert.equal(await mgr.call('gemini', 'transcribe', MOCKS.gemini.args.transcribe), 'This is a mock transcript of the recording.');

  assert.deepEqual(await mgr.call('google', 'gmail.list'), [
    { id: 'm1', from: 'Ada Lovelace <ada@example.com>', subject: 'Preview build ready', date: '2026-11-30 10:00 UTC', snippet: 'The preview build is ready for review & sign-off.' },
    { id: 'm2', from: 'Billing <billing@example.com>', subject: 'Invoice 2026-11', date: '2026-11-29 10:00 UTC', snippet: 'Your invoice for November is attached.' },
    { id: 'm3', from: 'Grace Hopper <grace@example.com>', subject: 'Re: Stand-up time', date: '2026-11-28 10:00 UTC', snippet: 'Can we move stand-up to 10:00 tomorrow?' },
  ]);
  assert.deepEqual((await mgr.call('microsoft', 'mail.list'))[0], { id: 'AAMk1', from: 'Katherine Johnson <katherine@example.com>', subject: 'Quarterly numbers', date: '2026-12-01 08:30 UTC', snippet: 'Figures for Q4 are in the shared sheet.' });
  assert.deepEqual((await mgr.call('google', 'drive.list', { parent: 'fold1' })).map(f => f.name), ['config.json', 'logo.png']);
  assert.deepEqual((await mgr.call('google', 'sheets.recent')).map(f => f.text), ['Item,Budget,Spent\nDesign,5000,4200\nBuild,12000,9100\nLaunch,3000,0\n']);
  assert.deepEqual((await mgr.call('google', 'drive.sync')).map(f => f.id), ['doc1', 'sheet1', 'md1', 'json1']);
  assert.deepEqual((await mgr.call('microsoft', 'files.children', { id: 'OD1' })).map(f => f.name), ['sales.csv', 'summary.md']);
  assert.deepEqual(await mgr.call('microsoft', 'files.read', { id: 'OD3', name: 'sales.csv' }), { name: 'sales.csv', text: SAMPLE_FILES['data/sales.csv'] });
  assert.deepEqual(await mgr.call('aws', 's3.buckets'), ['mock-assets', 'mock-backups']);
  assert.deepEqual(await mgr.call('gcp', 'storage.buckets'), ['mock-project-uploads', 'mock-project-logs']);
  const tree = await mgr.call('github', 'contents.list', { repo: 'mock-org/demo-app', recursive: true });
  assert.deepEqual(tree.items.map(f => f.path), [...Object.keys(SAMPLE_FILES), 'public/photo.png']);
  assert.deepEqual((await mgr.call('github', 'contents.list', { repo: 'mock-org/demo-app', path: 'src' })).map(f => f.path), ['src/app.js', 'src/styles.css']);
  assert.equal((await mgr.call('github', 'contents.read', { repo: 'mock-org/demo-app', path: 'src/app.js' })).text, SAMPLE_FILES['src/app.js']);
  assert.equal((await mgr.call('github', 'issue.create', MOCKS.github.args['issue.create'])).html_url, 'https://github.com/mock-org/demo-app/issues/43');
  await assert.rejects(mgr.call('github', 'contents.read', { repo: 'mock-org/demo-app', path: 'nope.txt' }), /404/);
});

test('mock mode leaves saved connectors alone and switches off cleanly', async () => {
  const { mgr } = mk(null);
  mgr.save('github', { credentials: { token: 'ghp_real' } });
  mgr.setGrant('github', 'repos.list', false);
  const mock = mockProvider(); let changes = 0;
  mgr.onChange(() => changes++);
  mgr.setMock(mock);
  assert.equal(changes, 1);
  assert.ok(mgr.can('github', 'repos.list').ok && mgr.can('google', 'gmail.list').ok && mgr.can('github', 'issue.create').ok);
  assert.equal(mgr.can('github', 'nope').reason, 'unknown-capability');
  assert.deepEqual(mgr.available('chat').map(i => i.id), ['gemini', 'openai', 'anthropic']);
  assert.equal((await mgr.test('github')).identity, 'mock-user');
  await mgr.call('github', 'user.read');
  assert.ok(mock.calls.every(c => !JSON.stringify(c.headers).includes('ghp_real')), 'the saved token is never used');
  assert.equal(mgr.vault.get('github').remote, undefined, 'mock identity is not recorded against the real connector');
  assert.equal(mgr.vault.get('github').credentials.token, 'ghp_real');

  mgr.setMock(null);
  assert.equal(mgr.can('github', 'repos.list').reason, 'not-granted');
  assert.equal(mgr.can('google', 'gmail.list').reason, 'not-connected');
  await assert.rejects(mgr.call('google', 'gmail.list'), e => e.code === 'not-connected');
});

test('mock data answers while the device is offline', async () => {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: false }, configurable: true });
  try {
    assert.equal((await mk().mgr.call('github', 'user.read')).login, 'mock-user');
    const real = mk(null).mgr; real.save('github', { credentials: { token: 't' } });
    await assert.rejects(real.call('github', 'user.read'), (e) => e.code === 'offline');
  } finally { had ? Object.defineProperty(globalThis, 'navigator', had) : delete globalThis.navigator; }
});

test('cloud backup: saved to Drive or OneDrive, then the latest is loaded back; writes stay opt-in', async () => {
  const { sealBackup, openBackup, backupFileName } = await import('../js/backup.js');
  const data = { prefs: { win: '131072' }, connectors: { github: { type: 'github', credentials: { token: 'ghp_secret' } } }, chat: { history: [{ id: 1, role: 'user', text: 'hi' }], ctxFiles: [], pinnedId: null, nextId: 2 } };
  const text = await sealBackup(data, 'correct horse', { iterations: 1000 }), name = backupFileName(new Date('2026-12-05T10:20:30Z'));
  assert.equal(name, '2dev-backup-2026-12-05-10-20-30.ldjson');
  for (const cloud of ['google', 'microsoft']) {
    const { mgr, mock } = mk();
    assert.equal((await mgr.call(cloud, 'backup.save', { name, text })).name, name);
    const sent = mock.calls.at(-1);
    assert.ok(!JSON.stringify(sent.body).includes('ghp_secret') && String(sent.body).includes('"format\":\"2dev-backup') || String(sent.body).includes('"format":"2dev-backup"'), 'only the encrypted file is uploaded');
    const back = await mgr.call(cloud, 'backup.load');
    assert.deepEqual([back.name, back.text], [name, text]);
    assert.deepEqual(await openBackup(back.text, 'correct horse'), data);
    await assert.rejects(mgr.call(cloud, 'backup.save', { name: '../evil.ldjson', text }), (e) => e.code === 'args');
    await assert.rejects(mgr.call(cloud, 'backup.save', { name, text: '' }), (e) => e.code === 'args');
  }
  await assert.rejects(mk().mgr.call('google', 'backup.save', { name, text: 'x'.repeat(6 * 1048576) }), (e) => e.code === 'too-large' && /up to 5 MB/.test(e.message));

  const real = mk(null).mgr;
  real.save('google', { credentials: { accessToken: 't' } });
  assert.equal(real.can('google', 'backup.save').reason, 'not-granted');
  assert.ok(real.can('google', 'backup.load').ok);
});
