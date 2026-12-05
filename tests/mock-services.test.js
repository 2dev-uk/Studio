import test from 'node:test';
import assert from 'node:assert/strict';
import { installBrowserShims } from './helpers.js';
installBrowserShims();
const { GoogleDriveDriver, OneDriveGraphDriver, ConflictError } = await import('../js/storage-driver.js');
const { GoogleTasksDriver, MicrosoftToDoDriver } = await import('../js/task-driver.js');
const { TelegramConnector, HttpPollConnector } = await import('../js/chat-connectors.js');
const { newRootEnvelope, finalize } = await import('../js/lineage-engine.js');
const { mockGoogleTasksApi, mockToDoApi, mockDriveApi, mockOneDriveApi, mockTelegramApi, mockBridgeApi } = await import('../js/mock-services.js');

const token = async () => 'mock-token';
const until = async (ok) => { for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 10)); assert.ok(ok(), 'timed out waiting'); };

for (const [name, Driver, api] of [['Google Tasks', GoogleTasksDriver, mockGoogleTasksApi], ['Microsoft To Do', MicrosoftToDoDriver, mockToDoApi]]) {
  test(`${name} driver lists, creates and completes tasks against mock data`, async () => {
    const d = new Driver(token, api().fetch);
    const start = await d.listTasks();
    assert.equal(start.length, 2);
    assert.deepEqual(Object.keys(start[0]), ['id', 'title', 'notes', 'status', 'dueDate']);
    assert.match(start[0].dueDate, /^2026-12-0\d$/);
    const made = await d.createTask({ title: 'Ship it', notes: 'Friday', dueDate: '2026-12-11' });
    assert.deepEqual({ ...made, id: 0 }, { id: 0, title: 'Ship it', notes: 'Friday', status: 'open', dueDate: '2026-12-11' });
    assert.deepEqual((await d.listTasks()).map((t) => t.title).slice(-1), ['Ship it']);
    await d.completeTask(made.id);
    assert.ok(!(await d.listTasks()).some((t) => t.id === made.id));
  });
}

for (const [name, Driver, api] of [['Google Drive', GoogleDriveDriver, mockDriveApi], ['OneDrive', OneDriveGraphDriver, mockOneDriveApi]]) {
  test(`${name} driver: save, conflict after a remote edit, force overwrite, versions`, async () => {
    const cloud = api(), d = new Driver(token, cloud.fetch);
    assert.deepEqual(await d.listNotes(), []);
    const env = await newRootEnvelope('N', '# N\n\nhello');
    const { fileId, etag } = await d.saveNewBranch(env);
    assert.deepEqual((await d.listNotes()).map((n) => [n.fileId, n.etag]), [[fileId, etag]]);
    assert.equal((await d.loadNote(fileId)).envelope.bodyMarkdown, '# N\n\nhello');

    cloud.remoteEdit(fileId);
    const draft = await finalize({ ...structuredClone(env), bodyMarkdown: '# N\n\nmine' });
    await assert.rejects(() => d.casOverwrite(fileId, draft, etag), (e) => e instanceof ConflictError && /edited elsewhere/.test(e.remoteEnvelope.bodyMarkdown));
    const forced = await d.forceOverwrite(fileId, draft);
    assert.notEqual(forced.etag, etag);
    const cur = await d.loadNote(fileId);
    assert.equal(cur.envelope.bodyMarkdown, '# N\n\nmine');
    const ok = await d.casOverwrite(fileId, await finalize({ ...structuredClone(env), bodyMarkdown: '# N\n\nagain' }), cur.etag);
    assert.notEqual(ok.etag, cur.etag);

    const versions = await d.listVersions(fileId);
    assert.equal(versions.length, 4);
    const oldest = versions.at(-1);
    assert.equal((await d.loadVersion(fileId, oldest.id)).bodyMarkdown, '# N\n\nhello');
    await d.restoreVersion(fileId, oldest.id);
    assert.equal((await d.loadNote(fileId)).envelope.bodyMarkdown, '# N\n\nhello');
    if (name === 'Google Drive') assert.equal((await d.listVersions(fileId))[0].keepForever, true, 'new head is pinned');
  });
}

test('Telegram connector delivers inbound messages and sends replies against mock data', async () => {
  const api = mockTelegramApi(), c = new TelegramConnector('123:mock', api.fetch), got = [];
  api.push('Where is my order?', 'Ada');
  c.start((m) => got.push(m));
  try {
    await until(() => got.length === 1);
    api.push('Hello again', 'Ada');
    await until(() => got.length === 2);
    assert.deepEqual(got, [{ threadId: '555', from: 'Ada', text: 'Where is my order?' }, { threadId: '555', from: 'Ada', text: 'Hello again' }]);
    await c.send('555', 'On its way');
    assert.deepEqual(api.sent, [{ chat_id: '555', text: 'On its way' }]);
  } finally { c.stop(); }
});

test('HTTP bridge connector polls and sends against mock data', async () => {
  const api = mockBridgeApi(), c = new HttpPollConnector({ pollUrl: api.pollUrl, sendUrl: api.sendUrl, intervalMs: 10, fetch: api.fetch }), got = [];
  api.push('Hi there');
  c.start((m) => got.push(m));
  try {
    await until(() => got.length === 1);
    assert.deepEqual(got, [{ threadId: 'thread-1', from: 'Customer', text: 'Hi there' }]);
    await c.send('thread-1', 'Hello!');
    assert.deepEqual(api.sent, [{ threadId: 'thread-1', text: 'Hello!' }]);
  } finally { c.stop(); }
});
