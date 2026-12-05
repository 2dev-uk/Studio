// Encrypted credential vault (replaces the plaintext vault for the app). Same sync API as Vault:
// init() async, get/all/set/delete sync, writes are encrypted and persisted in the background.
//
// Modes (credentials are AES-GCM encrypted at rest in every mode except 'none'):
//  - device:     random non-extractable CryptoKey kept in IndexedDB. No prompt. Stops casual reads of the
//                stored blob (backups, copied localStorage, devtools snooping); it does NOT stop scripts running
//                on this origin, which can ask the browser to decrypt.
//  - passphrase: key derived with PBKDF2 and kept only in memory. Locked until unlocked; while locked,
//                credentials are absent so every feature is greyed out and no API call can be made.
//                A 4-digit PIN is a variant (meta.pin): ten thousand PINs are trivial to try, so the key is derived
//                from the PIN plus a random secret sealed by the device key (a copy of the stored data cannot be
//                guessed offline without this browser's key store), and MAX_PIN_FAILS wrong PINs in a row erase
//                every saved key. The count lives in this origin's storage: it stops guessing through the app,
//                not someone who can already run code on this origin.
//  - none:       IndexedDB unavailable; stored as plaintext (reported to the UI as degraded).
const KEY = '2dev:secure:v1', LEGACY_KEY = '2dev:vault:v1';
const DB = '2dev-secure';
export const MIN_PASSPHRASE = 8, PIN_LENGTH = 4, MAX_PIN_FAILS = 10;
const FAILS_KEY = '2dev:secure:fails', isPin = (p) => new RegExp(`^\\d{${PIN_LENGTH}}$`).test(String(p));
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
    this.entries = {}; this.meta = null; this.key = null; this.sealed = {}; this.queue = Promise.resolve(); this.keyLost = false; this.failsMem = 0;
  }

  get mode() { return this.meta?.mode || 'none'; }
  get locked() { return this.mode === 'passphrase' && !this.key; }
  get pin() { return this.mode === 'passphrase' && !!this.meta.pin; }
  // Wrong PINs still allowed before the saved keys are erased.
  get failsLeft() { return Math.max(0, MAX_PIN_FAILS - this.#fails()); }
  #fails() { return Math.max(this.failsMem, parseInt(this.#read(this.durable, FAILS_KEY), 10) || 0); }
  // The count is kept in localStorage and in the key store, so clearing one of them does not reset it.
  #setFails(n) {
    this.failsMem = n;
    try { n ? this.durable?.setItem(FAILS_KEY, String(n)) : this.durable?.removeItem(FAILS_KEY); } catch { /* kept in memory */ }
    try { this.keyStore?.set('pin-fails', n)?.catch?.(() => {}); } catch { /* best-effort */ }
  }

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
    if (this.pin && this.keyStore) { try { this.failsMem = Math.max(this.failsMem, Number(await this.keyStore.get('pin-fails')) || 0); } catch { /* localStorage copy still counts */ } }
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
    this.#setFails(0); this.#save(); return this.flush();
  }
  // Lock with a 4-digit PIN instead: see the note on modes above for what this does and does not protect.
  async setPin(pin) {
    this.#guard();
    if (!isPin(pin)) throw new Error(`The PIN must be exactly ${PIN_LENGTH} digits`);
    if (!this.keyStore) throw new Error('A PIN needs this browser\'s key storage (IndexedDB), which is unavailable');
    const device = await this.#deviceKey(true), salt = crypto.getRandomValues(new Uint8Array(16)), pepper = b64(crypto.getRandomValues(new Uint8Array(32)));
    this.key = await deriveKey(`${pin}:${pepper}`, salt, this.iterations);
    this.meta = { mode: 'passphrase', pin: true, salt: b64(salt), iterations: this.iterations, pepper: await seal(device, pepper), check: await seal(this.key, 'ok') };
    this.#setFails(0); this.#save(); return this.flush();
  }
  // Back to the no-prompt device key.
  async removePassphrase() {
    this.#guard();
    if (this.mode !== 'passphrase') return;
    this.key = await this.#deviceKey(true); this.meta = { mode: 'device' };
    this.#setFails(0); this.#save(); return this.flush();
  }
  async unlock(pass) {
    if (!this.locked) return;
    let secret = pass;
    if (this.pin) {
      if (!isPin(pass)) throw new Error(`Enter the ${PIN_LENGTH}-digit PIN`);
      let pepper; try { pepper = await open(await this.#deviceKey(false), this.meta.pepper); } catch { pepper = null; }
      if (!pepper) throw new Error('This browser\'s device key is gone, so the PIN can no longer unlock the saved keys. Erase them to start again.');
      secret = `${pass}:${pepper}`;
      this.#setFails(this.#fails() + 1); // counted before the check, so abandoning an attempt half-way does not skip it
    }
    const key = await deriveKey(secret, unb64(this.meta.salt), this.meta.iterations);
    try { if (await open(key, this.meta.check) !== 'ok') throw 0; }
    catch {
      if (!this.pin) throw new Error('Wrong passphrase');
      const left = this.failsLeft;
      if (left > 0) throw new Error(`Wrong PIN: ${left} attempt${left === 1 ? '' : 's'} left before the saved keys are erased`);
      await this.reset();
      throw Object.assign(new Error(`Wrong PIN ${MAX_PIN_FAILS} times: the saved keys were erased`), { code: 'wiped' });
    }
    this.#setFails(0);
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
    this.entries = {}; this.sealed = {}; this.key = null; this.meta = null; this.keyLost = false; this.#setFails(0);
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
