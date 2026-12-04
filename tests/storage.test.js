import test from 'node:test';
import assert from 'node:assert/strict';
import { installBrowserShims } from './helpers.js';
installBrowserShims();
const { LocalStorageDriver, SimulatedCloudDriver, ConflictError } = await import('../js/storage-driver.js');
const { newRootEnvelope, finalize } = await import('../js/lineage-engine.js');

for (const [name, make] of [['local', () => new LocalStorageDriver('t:local')], ['sim-onedrive', () => new SimulatedCloudDriver('onedrive')], ['sim-google', () => new SimulatedCloudDriver('google-drive')]]) {
  test(`${name}: CAS conflict after remote edit, then force overwrite`, async () => {
    const d = make();
    const env = await newRootEnvelope('N', '# N\n\nhello');
    const { fileId, etag } = await d.saveNewBranch(env);
    await d.remoteEdit(fileId);
    const draft = await finalize({ ...structuredClone(env), bodyMarkdown: '# N\n\nmine' });
    await assert.rejects(() => d.casOverwrite(fileId, draft, etag), ConflictError);
    const ok = await d.forceOverwrite(fileId, draft);
    assert.notEqual(ok.etag, etag);
    assert.equal((await d.loadNote(fileId)).envelope.bodyMarkdown, '# N\n\nmine');
    assert.ok((await d.listVersions(fileId)).length >= 3);
  });

  test(`${name}: CAS with fresh etag succeeds`, async () => {
    const d = make();
    const env = await newRootEnvelope('M', '# M');
    const { fileId, etag } = await d.saveNewBranch(env);
    const r = await d.casOverwrite(fileId, await finalize({ ...structuredClone(env), bodyMarkdown: '# M2' }), etag);
    assert.notEqual(r.etag, etag);
  });
}

test('simulated Google Drive pins revisions with keepForever', async () => {
  const d = new SimulatedCloudDriver('google-drive');
  const env = await newRootEnvelope('K', '# K');
  const { fileId } = await d.saveNewBranch(env);
  await d.remoteEdit(fileId);
  assert.equal((await d.listVersions(fileId))[0].keepForever, true);
});
