// Keeps the current conversation on this device (IndexedDB) so a reload does not lose it.
const DB = '2dev-chat', STORE = 'kv', KEY = 'current';
let dbp;
const open = () => dbp ||= new Promise((res) => {
  if (!globalThis.indexedDB) return res(null);
  const r = indexedDB.open(DB, 1), t = setTimeout(() => res(null), 3000);
  r.onupgradeneeded = () => r.result.createObjectStore(STORE);
  r.onsuccess = () => { clearTimeout(t); res(r.result); };
  r.onerror = () => { clearTimeout(t); res(null); };
});
const run = async (mode, fn) => {
  const db = await open(); if (!db) return null;
  return new Promise((res) => { const t = db.transaction(STORE, mode), r = fn(t.objectStore(STORE)); t.oncomplete = () => res(r?.result ?? null); t.onerror = t.onabort = () => res(null); });
};
export const loadChat = () => run('readonly', (s) => s.get(KEY));
export const saveChat = (data) => run('readwrite', (s) => s.put(data, KEY));
