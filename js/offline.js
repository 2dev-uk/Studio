// On-device copy of Google Drive files so they stay readable in airplane mode (IndexedDB, in-memory fallback).
const DB = '2dev-offline', STORE = 'drive';
let mem = new Map(), dbp;

const open = () => dbp ||= new Promise((res) => {
  if (!globalThis.indexedDB) return res(null);
  const r = indexedDB.open(DB, 1);
  r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id' });
  r.onsuccess = () => res(r.result);
  r.onerror = () => res(null);
});
const run = async (mode, fn) => {
  const db = await open(); if (!db) return null;
  return new Promise((res, rej) => { const t = db.transaction(STORE, mode), r = fn(t.objectStore(STORE)); t.oncomplete = () => res(r?.result ?? null); t.onerror = () => rej(t.error); });
};

export async function saveDriveFiles(files) {
  files.forEach((f) => mem.set(f.id, f));
  await run('readwrite', (s) => { files.forEach((f) => s.put(f)); });
}
export async function listDriveFiles() {
  const all = (await run('readonly', (s) => s.getAll())) || [...mem.values()];
  return all.sort((a, b) => (b.modifiedTime || '').localeCompare(a.modifiedTime || ''));
}
export const clearDriveFiles = async () => { mem = new Map(); await run('readwrite', (s) => s.clear()); };
