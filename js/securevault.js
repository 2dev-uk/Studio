// Encrypted credential vault (replaces the plaintext vault for the app). Same sync API as Vault:
// init() async, get/all/set/delete sync, writes are encrypted and persisted in the background.
//
// Modes (credentials are AES-GCM encrypted at rest in every mode except 'none'):
//  - device:     random non-extractable CryptoKey kept in IndexedDB. No prompt. Stops casual reads of the
//                stored blob (backups, copied localStorage, devtools snooping); it does NOT stop scripts running
//                on this origin, which can ask the browser to decrypt.
//  - passphrase: key derived with PBKDF2 and kept only in memory. Locked until unlocked; while locked,
//                credentials are absent so every feature is greyed out and no API call can be made.
//  - none:       IndexedDB unavailable; stored as plaintext (reported to the UI as degraded).
const KEY = '2dev:secure:v1', LEGACY_KEY = '2dev:vault:v1';
const DB = '2dev-secure';
export const MIN_PASSPHRASE = 8;
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('keys'); r.result.createObjectStore('kv'); };
    // Some browsers never settle open() (private mode, blocked storage): fail instead of hanging start-up.
    const t = setTimeout(() => rej(new Error('IndexedDB timed out')), 3000);
    r.onsuccess = () => { clearTimeout(t); res(r.result); }; r.onerror = () => { clearTimeout(t); rej(r.error); };
  });
}
const idbStore = (store) => ({
  async get(k) { const db = await idb(); return new Promise((res, rej) => { const q = db.transaction(store).objectStore(store).get(k); q.onsuccess = () => res(q.result ?? null); q.onerror = () => rej(q.error); }); },
  async set(k, v) { const db = await idb(); return new Promise((res, rej) => { const t = db.transaction(store, 'readwrite'); t.objectStore(store).put(v, k); t.oncomplete = res; t.onerror = () => rej(t.error); }); },
});
export const idbKeyStore = () => (typeof indexedDB === 'undefined' ? null : idbStore('keys'));
const idbBlobStore = () => (typeof indexedDB === 'undefined' ? null : idbStore('kv'));

async function deriveKey(pass, salt, iterations) {
  const base = await crypto.subtle.importKey('raw', enc.encode(pass), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function seal(key, value) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return { iv: b64(iv), ct: b64(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(value)))) };
}
async function open(key, box) {
  return JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(box.iv) }, key, unb64(box.ct))));
}
const parse = raw => { try { const j = JSON.parse(raw); return { meta: j?.meta || null, entries: j?.entries || {} }; } catch { return { meta: null, entries: {} }; } };

export class SecureVault {
  constructor({ durable = globalThis.localStorage, session = globalThis.sessionStorage, keyStore = idbKeyStore(), blobStore = idbBlobStore(), iterations = 600000 } = {}) {
    Object.assign(this, { durable, session, keyStore, blobStore, iterations });
    this.entries = {}; this.meta = null; this.key = null; this.sealed = {}; this.queue = Promise.resolve(); this.keyLost = false;
  }

  get mode() { return this.meta?.mode || 'none'; }
  get locked() { return this.mode === 'passphrase' && !this.key; }

  async init() {
    let d = parse(this.#read(this.durable));
    if (!d.meta && !Object.keys(d.entries).length && this.blobStore) { try { const m = await this.blobStore.get(KEY); if (m) d = parse(m); } catch { /* mirror is best-effort */ } }
    const s = parse(this.#read(this.session));
    let migrate = false;
    // One-off migration of the old plaintext vault.
    const legacy = parse(this.#read(this.durable, LEGACY_KEY)), legacyS = parse(this.#read(this.session, LEGACY_KEY));
    const legacyEntries = { ...legacy.entries, ...legacyS.entries };
    if (!d.meta && !s.meta && Object.keys(legacyEntries).length) { d = { meta: null, entries: legacy.entries }; s.entries = legacyS.entries; migrate = true; }

    this.meta = d.meta || s.meta;
    this.entries = { ...d.entries, ...s.entries };
    if (!this.meta) {
      this.meta = { mode: 'none' };
      if (this.keyStore) { try { this.key = await this.#deviceKey(true); this.meta = { mode: 'device' }; } catch { /* stays 'none' */ } }
      migrate = true;
    } else if (this.meta.mode === 'device') {
      try { this.key = await this.#deviceKey(false); } catch { this.key = null; }
      if (!this.key) this.keyLost = true;
    }

    for (const [id, e] of Object.entries(this.entries)) {
      const box = e._enc, plain = migrate ? e.credentials : null; delete e._enc;
      if (this.mode === 'none') continue;
      if (this.mode === 'passphrase' && !this.key) { if (box) this.sealed[id] = box; e.credentials = null; continue; }
      e.credentials = null;
      if (box && this.key) { try { e.credentials = await open(this.key, box); } catch { e.credentials = null; } }
      else if (!box && plain) e.credentials = plain;
    }
    if (migrate) {
      this.#save(); await this.flush();
      for (const s2 of [this.durable, this.session]) try { s2?.removeItem(LEGACY_KEY); } catch { /* ignore */ }
    }
    // Not awaited: some browsers hold this promise open behind a permission prompt.
    try { navigator.storage?.persist?.()?.catch?.(() => {}); } catch { /* optional */ }
    return this;
  }

  async #deviceKey(create) {
    let k = await this.keyStore.get('device');
    if (!k && create) { k = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']); await this.keyStore.set('device', k); }
    return k;
  }

  get(id) { return this.entries[id]; }
  all() { return { ...this.entries }; }
  set(id, entry) { this.#guard(); this.entries[id] = entry; this.#save(); }
  delete(id) { this.#guard(); delete this.entries[id]; this.#save(); }
  flush() { return this.queue; }
  #guard() { if (this.locked) throw new Error('Vault is locked'); }

  // Upgrade to (or change) a passphrase. Re-encrypts everything under the new key.
  async setPassphrase(pass) {
    this.#guard();
    if (String(pass).length < MIN_PASSPHRASE) throw new Error(`Passphrase must be at least ${MIN_PASSPHRASE} characters`);
    const salt = crypto.getRandomValues(new Uint8Array(16));
    this.key = await deriveKey(pass, salt, this.iterations);
    this.meta = { mode: 'passphrase', salt: b64(salt), iterations: this.iterations, check: await seal(this.key, 'ok') };
    this.#save(); return this.flush();
  }
  // Back to the no-prompt device key.
  async removePassphrase() {
    this.#guard();
    if (this.mode !== 'passphrase') return;
    this.key = await this.#deviceKey(true); this.meta = { mode: 'device' };
    this.#save(); return this.flush();
  }
  async unlock(pass) {
    if (!this.locked) return;
    const key = await deriveKey(pass, unb64(this.meta.salt), this.meta.iterations);
    try { if (await open(key, this.meta.check) !== 'ok') throw 0; } catch { throw new Error('Wrong passphrase'); }
    for (const [id, box] of Object.entries(this.sealed)) if (this.entries[id]) { try { this.entries[id].credentials = await open(key, box); } catch { /* corrupt entry */ } }
    this.sealed = {}; this.key = key;
  }
  async lock() {
    if (this.mode !== 'passphrase' || this.locked) return;
    await this.flush();
    this.key = null; this.sealed = {};
    const stored = { ...parse(this.#read(this.durable)).entries, ...parse(this.#read(this.session)).entries };
    for (const [id, e] of Object.entries(this.entries)) { e.credentials = null; if (stored[id]?._enc) this.sealed[id] = stored[id]._enc; }
  }
  // Forgotten passphrase or lost device key: discard the unreadable keys and start clean.
  async reset() {
    await this.flush();
    this.entries = {}; this.sealed = {}; this.key = null; this.meta = null; this.keyLost = false;
    this.#write(this.durable, ''); this.#write(this.session, '');
    try { await this.blobStore?.set(KEY, ''); } catch { /* best-effort */ }
    return this.init();
  }

  #read(s, k = KEY) { try { return s?.getItem(k); } catch { return null; } }
  #write(s, v) { try { s?.setItem(KEY, v); } catch { /* quota or blocked */ } }

  // Serialised so encrypted writes never interleave.
  #save() {
    const meta = this.meta, key = this.key, mode = this.mode, entries = Object.entries(this.entries).map(([id, e]) => [id, { ...e }]);
    this.queue = this.queue.then(async () => {
      const d = {}, s = {};
      for (const [id, e] of entries) {
        const out = { ...e };
        if (mode !== 'none') { out.credentials = null; if (key && e.credentials) out._enc = await seal(key, e.credentials); }
        (e.remember === false ? s : d)[id] = out;
      }
      const durable = JSON.stringify({ v: 3, meta, entries: d });
      this.#write(this.durable, durable);
      this.#write(this.session, JSON.stringify({ v: 3, meta, entries: s }));
      try { await this.blobStore?.set(KEY, durable); } catch { /* best-effort mirror */ }
    }).catch(() => { /* keep the chain alive */ });
  }
}
