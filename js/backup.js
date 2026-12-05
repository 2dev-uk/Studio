// Backup of everything the app holds: preferences, connectors with their keys, and (optionally) the conversation.
// The contents are written as LDJSON (one JSON record per line), then that whole text is encrypted with a
// passphrase chosen at export time (PBKDF2-SHA256 -> AES-GCM). The file is LDJSON too: a header line, then the
// ciphertext in lines. The same file is downloaded, or held in Google Drive / OneDrive, and decrypted with the
// passphrase when it is loaded back. The vault's own stored data cannot be moved to another browser (its device
// key never leaves this one), which is why the keys are re-encrypted under the backup passphrase instead.
export const BACKUP_FORMAT = '2dev-backup', BACKUP_VERSION = 2, MIN_BACKUP_PASSPHRASE = 8;
export const backupFileName = (d = new Date()) => `2dev-backup-${d.toISOString().slice(0, 19).replace(/[:T]/g, '-')}.ldjson`;
const MAX_ITERATIONS = 5_000_000, CHUNK = 48_000; // bytes of ciphertext per line
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

async function deriveKey(pass, salt, iterations) {
  const base = await crypto.subtle.importKey('raw', enc.encode(pass), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
// The header is authenticated too, so a file cannot be relabelled as another format or version.
const aad = (v) => enc.encode(`${BACKUP_FORMAT}:${v}`);

/* ---------- Contents <-> LDJSON records ---------- */
// data: { prefs, connectors: { id: entry }, chat?: { history, ctxFiles, pinnedId, nextId } }
export function toRecords(data) {
  const out = [{ kind: 'prefs', value: data.prefs || {} }];
  for (const [id, value] of Object.entries(data.connectors || {})) out.push({ kind: 'connector', id, value });
  if (data.chat) {
    out.push({ kind: 'chat', value: { pinnedId: data.chat.pinnedId ?? null, nextId: data.chat.nextId || 1 } });
    for (const value of data.chat.history || []) out.push({ kind: 'message', value });
    for (const value of data.chat.ctxFiles || []) out.push({ kind: 'context-file', value });
  }
  return out;
}
export function fromRecords(records) {
  const data = { prefs: {}, connectors: Object.create(null) };
  for (const r of records) {
    if (!isObj(r)) continue;
    if (r.kind === 'prefs' && isObj(r.value)) data.prefs = r.value;
    else if (r.kind === 'connector' && typeof r.id === 'string') data.connectors[r.id] = r.value;
    else if (r.kind === 'chat' && isObj(r.value)) data.chat = { history: [], ctxFiles: [], ...data.chat, pinnedId: r.value.pinnedId ?? null, nextId: r.value.nextId || 1 };
    else if (r.kind === 'message' || r.kind === 'context-file') { data.chat ||= { history: [], ctxFiles: [], pinnedId: null, nextId: 1 }; data.chat[r.kind === 'message' ? 'history' : 'ctxFiles'].push(r.value); }
  }
  return { ...data, connectors: { ...data.connectors } };
}
const toLines = (records) => records.map((r) => JSON.stringify(r)).join('\n');
const fromLines = (text) => text.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));

/* ---------- Encrypt / decrypt ---------- */
// -> text of the backup file (LDJSON).
export async function sealBackup(data, passphrase, { iterations = 600_000 } = {}) {
  if (String(passphrase ?? '').length < MIN_BACKUP_PASSPHRASE) throw new Error(`The backup passphrase must be at least ${MIN_BACKUP_PASSPHRASE} characters`);
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12)), records = toRecords(data);
  const key = await deriveKey(passphrase, salt, iterations);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(BACKUP_VERSION) }, key, enc.encode(toLines(records))));
  const lines = [JSON.stringify({ format: BACKUP_FORMAT, v: BACKUP_VERSION, created: new Date().toISOString(), kdf: { name: 'PBKDF2-SHA256', iterations, salt: b64(salt) }, iv: b64(iv), records: records.length })];
  for (let i = 0; i < ct.length; i += CHUNK) lines.push(JSON.stringify({ data: b64(ct.subarray(i, i + CHUNK)) }));
  return lines.join('\n') + '\n';
}

// -> the data given to sealBackup. Throws when the file is not a backup, is damaged, or the passphrase is wrong.
export async function openBackup(text, passphrase) {
  let lines; try { lines = fromLines(String(text ?? '')); } catch { lines = []; }
  const f = lines[0];
  if (!isObj(f) || f.format !== BACKUP_FORMAT) throw new Error('This file is not a 2Dev Studio backup');
  if (f.v !== BACKUP_VERSION) throw new Error(`This backup uses format ${f.v}, which this version cannot read`);
  const n = f.kdf?.iterations, damaged = () => new Error('This backup file is damaged');
  if (f.kdf?.name !== 'PBKDF2-SHA256' || !Number.isInteger(n) || n < 1 || n > MAX_ITERATIONS) throw damaged();
  let salt, iv, parts;
  try { salt = unb64(f.kdf.salt); iv = unb64(f.iv); parts = lines.slice(1).map((l) => unb64(l.data)); } catch { throw damaged(); }
  const ct = new Uint8Array(parts.reduce((k, p) => k + p.length, 0)); let o = 0;
  for (const p of parts) { ct.set(p, o); o += p.length; }
  let plain;
  try { plain = dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad(f.v) }, await deriveKey(String(passphrase ?? ''), salt, n), ct)); }
  catch { throw new Error('Wrong passphrase, or the backup file is damaged'); }
  return fromRecords(fromLines(plain));
}

/* ---------- App state <-> backup contents ---------- */
// Connectors whose keys cannot be read (lost device key) are left out. Pass `chat` to include the conversation.
export function collectSettings({ vault, prefs, chat }) {
  const connectors = {};
  for (const [id, e] of Object.entries(vault.all())) {
    if (!isObj(e?.credentials)) continue;
    connectors[id] = { type: e.type, name: e.name, credentials: { ...e.credentials }, enabled: !!e.enabled, grants: { ...e.grants }, remember: e.remember !== false };
  }
  return { prefs: { ...prefs }, connectors, ...(chat ? { chat } : {}) };
}

const strings = (o) => Object.fromEntries(Object.entries(isObj(o) ? o : {}).filter(([, v]) => typeof v === 'string'));
// A backup file is untrusted input: only messages and files of the expected shape are taken.
function cleanChat(chat) {
  if (!isObj(chat)) return null;
  const history = (Array.isArray(chat.history) ? chat.history : []).filter((m) => isObj(m) && Number.isInteger(m.id) && ['user', 'model', 'error'].includes(m.role) && typeof m.text === 'string');
  const ctxFiles = (Array.isArray(chat.ctxFiles) ? chat.ctxFiles : []).filter((f) => isObj(f) && typeof f.name === 'string' && typeof f.mime === 'string' && (typeof f.text === 'string' || typeof f.data === 'string'));
  const top = history.reduce((n, m) => Math.max(n, m.id), 0);
  return { history, ctxFiles, pinnedId: history.some((m) => m.id === chat.pinnedId) ? chat.pinnedId : null, nextId: Math.max(Number.isInteger(chat.nextId) ? chat.nextId : 1, top + 1) };
}
// Writes a backup's connectors into the vault (same id replaces, others are kept)
// -> { connectors: ids written, prefs, chat: the conversation to store, or null when the backup has none }.
// Only known connector types and plain fields are taken.
export function applySettings(data, { vault, types }) {
  if (!isObj(data) || !isObj(data.connectors)) throw new Error('This backup holds no settings');
  const written = [];
  for (const [id, e] of Object.entries(data.connectors)) {
    if (!isObj(e) || !types.includes(e.type) || (e.type === 'custom' ? !/^custom:[a-z0-9-]+$/.test(id) : id !== e.type)) continue;
    vault.set(id, {
      type: e.type, name: typeof e.name === 'string' ? e.name.slice(0, 120) : undefined, credentials: strings(e.credentials), enabled: e.enabled === true,
      grants: Object.fromEntries(Object.entries(isObj(e.grants) ? e.grants : {}).map(([k, v]) => [k, v === true])), remember: e.remember !== false, savedAt: Date.now(),
    });
    written.push(id);
  }
  return { connectors: written, prefs: isObj(data.prefs) ? data.prefs : {}, chat: cleanChat(data.chat) };
}
