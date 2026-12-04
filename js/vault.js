// Credential vault. Entries survive browser restarts: written to localStorage, mirrored to IndexedDB
// (restores if localStorage is cleared) and the origin is asked for persistent storage so the
// browser does not evict it under storage pressure. Entries with remember=false live in sessionStorage only.
const KEY = '2dev:vault:v1';
const IDB = { db: '2dev-vault', store: 'kv' };

function idbOpen() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(IDB.db, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(IDB.store);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function idbGet() {
  if (typeof indexedDB === 'undefined') return null;
  try {
    const db = await idbOpen();
    return await new Promise((res, rej) => { const q = db.transaction(IDB.store).objectStore(IDB.store).get(KEY); q.onsuccess = () => res(q.result ?? null); q.onerror = () => rej(q.error); });
  } catch { return null; }
}
async function idbPut(value) {
  if (typeof indexedDB === 'undefined') return;
  try {
    const db = await idbOpen();
    await new Promise((res, rej) => { const t = db.transaction(IDB.store, 'readwrite'); t.objectStore(IDB.store).put(value, KEY); t.oncomplete = res; t.onerror = () => rej(t.error); });
  } catch { /* mirror is best-effort */ }
}

const parse = raw => { try { return JSON.parse(raw)?.entries || {}; } catch { return {}; } };

export class Vault {
  constructor({ durable = globalThis.localStorage, session = globalThis.sessionStorage, mirror = true } = {}) {
    this.durable = durable; this.session = session; this.mirror = mirror; this.entries = {};
  }

  async init() {
    let durable = parse(this.#read(this.durable));
    if (!Object.keys(durable).length && this.mirror) {
      const m = await idbGet();
      if (m) { durable = parse(m); if (Object.keys(durable).length) this.#write(this.durable, JSON.stringify({ v: 1, entries: durable })); }
    }
    this.entries = { ...durable, ...parse(this.#read(this.session)) };
    try { await navigator.storage?.persist?.(); } catch { /* optional */ }
    return this;
  }

  get(id) { return this.entries[id]; }
  all() { return { ...this.entries }; }
  set(id, entry) { this.entries[id] = entry; this.#save(); }
  delete(id) { delete this.entries[id]; this.#save(); }

  #read(s) { try { return s?.getItem(KEY); } catch { return null; } }
  #write(s, v) { try { s?.setItem(KEY, v); } catch { /* quota or blocked */ } }
  #save() {
    const d = {}, s = {};
    for (const [id, e] of Object.entries(this.entries)) (e.remember === false ? s : d)[id] = e;
    const durable = JSON.stringify({ v: 1, entries: d });
    this.#write(this.durable, durable);
    this.#write(this.session, JSON.stringify({ v: 1, entries: s }));
    if (this.mirror) idbPut(durable);
  }
}
