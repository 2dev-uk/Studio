// Storage drivers. UI code talks only to the StorageDriver contract.
// All drivers persist the serialized Markdown+JSON-LD file (see lineage-engine serialize/parse).
import { serialize, parse, sha256Hex } from './lineage-engine.js';
import { apiFetch } from './http-guard.js';

export class ConflictError extends Error {
  constructor(remoteEnvelope, remoteETag) {
    super('412 Precondition Failed: remote file changed');
    this.name = 'ConflictError';
    this.remoteEnvelope = remoteEnvelope;
    this.remoteETag = remoteETag;
  }
}

export class StorageDriver {
  async listNotes() { throw new Error('Not implemented'); }
  async loadNote(fileId) { throw new Error('Not implemented'); }
  async saveNewBranch(envelope) { throw new Error('Not implemented'); }
  async casOverwrite(fileId, envelope, expectedETag) { throw new Error('Not implemented'); }
  async listVersions(fileId) { throw new Error('Not implemented'); }
  async loadVersion(fileId, versionId) { throw new Error('Not implemented'); }
  async restoreVersion(fileId, versionId) { throw new Error('Not implemented'); }
}

const fileName = env => `${env.id.split(':').pop()}.2dev.md`;
const nowIso = () => new Date().toISOString();

function stamp(env, driver, fileId, etag, mode) {
  env.storageSync = { driver, remoteFileId: fileId, remoteETag: etag, writeMode: mode, lastSyncedAt: nowIso() };
  return env;
}

/* ---------- Local (localStorage, hash ETags, snapshot history) ---------- */
export class LocalStorageDriver extends StorageDriver {
  constructor(key = '2dev:local') { super(); this.key = key; }
  get db() { try { return JSON.parse(localStorage.getItem(this.key)) || {}; } catch { return {}; } }
  set db(v) { localStorage.setItem(this.key, JSON.stringify(v)); }

  async listNotes() {
    return Object.entries(this.db).map(([fileId, f]) => ({ fileId, title: f.title, etag: f.etag, env: parse(f.text) }));
  }
  async loadNote(fileId) {
    const f = this.db[fileId]; if (!f) throw new Error('Not found');
    return { envelope: parse(f.text), etag: f.etag };
  }
  async saveNewBranch(env) {
    const fileId = fileName(env);
    stamp(env, 'local', fileId, null, 'create-branch');
    const etag = await sha256Hex(serialize(env));
    env.storageSync.remoteETag = etag;
    const final = serialize(env);
    const db = this.db;
    db[fileId] = { title: env.title, text: final, etag, versions: [{ id: '1', at: nowIso(), text: final }] };
    this.db = db;
    return { fileId, etag, envelope: env };
  }
  async casOverwrite(fileId, env, expectedETag) {
    const db = this.db, f = db[fileId];
    if (!f) throw new Error('Not found');
    if (f.etag !== expectedETag) throw new ConflictError(parse(f.text), f.etag);
    return this.#write(db, fileId, env);
  }
  async forceOverwrite(fileId, env) { return this.#write(this.db, fileId, env); }
  async #write(db, fileId, env) {
    stamp(env, 'local', fileId, null, 'cas-overwrite');
    const etag = await sha256Hex(serialize(env) + nowIso() + Math.random());
    env.storageSync.remoteETag = etag;
    const text = serialize(env), f = db[fileId];
    f.text = text; f.etag = etag; f.title = env.title;
    f.versions.push({ id: String(f.versions.length + 1), at: nowIso(), text });
    this.db = db;
    return { fileId, etag, envelope: env };
  }
  async listVersions(fileId) {
    return (this.db[fileId]?.versions || []).map(v => ({ id: v.id, at: v.at })).reverse();
  }
  async loadVersion(fileId, versionId) {
    return parse(this.db[fileId].versions.find(v => v.id === versionId).text);
  }
  async restoreVersion(fileId, versionId) {
    return this.forceOverwrite(fileId, await this.loadVersion(fileId, versionId));
  }
  async remoteEdit(fileId) { // test hook, parity with the simulator
    const db = this.db, env = parse(db[fileId].text);
    env.bodyMarkdown += '\n\n_(edited elsewhere)_';
    return this.#write(db, fileId, env);
  }
}

/* ---------- £0 Cloud Simulator: Google Drive (version + keepForever) / OneDrive (If-Match ETag) ---------- */
export class SimulatedCloudDriver extends StorageDriver {
  constructor(flavor) { super(); this.flavor = flavor; this.key = `2dev:sim:${flavor}`; }
  get db() { try { return JSON.parse(localStorage.getItem(this.key)) || {}; } catch { return {}; } }
  set db(v) { localStorage.setItem(this.key, JSON.stringify(v)); }
  #etag(n) { return this.flavor === 'google-drive' ? String(n) : `"{sim-${n.toString(16)}-0000},${n}"`; }

  async listNotes() {
    return Object.entries(this.db).map(([fileId, f]) => ({ fileId, title: f.title, etag: this.#etag(f.version), env: parse(f.text) }));
  }
  async loadNote(fileId) {
    const f = this.db[fileId]; if (!f) throw new Error('Not found');
    return { envelope: parse(f.text), etag: this.#etag(f.version) };
  }
  async saveNewBranch(env) {
    const fileId = `${this.flavor === 'google-drive' ? 'gd' : 'od'}-${fileName(env)}`;
    const db = this.db;
    stamp(env, this.flavor, fileId, this.#etag(1), 'create-branch');
    const text = serialize(env);
    db[fileId] = { title: env.title, text, version: 1, revisions: [{ id: '1', at: nowIso(), text, keepForever: false }] };
    this.db = db;
    return { fileId, etag: this.#etag(1), envelope: env };
  }
  async casOverwrite(fileId, env, expectedETag) {
    const db = this.db, f = db[fileId];
    if (!f) throw new Error('Not found');
    if (this.#etag(f.version) !== expectedETag) throw new ConflictError(parse(f.text), this.#etag(f.version));
    return this.#write(db, fileId, env);
  }
  async forceOverwrite(fileId, env) { return this.#write(this.db, fileId, env); }
  #write(db, fileId, env) {
    const f = db[fileId]; f.version += 1;
    stamp(env, this.flavor, fileId, this.#etag(f.version), 'cas-overwrite');
    f.text = serialize(env); f.title = env.title;
    // Google: pin the head revision with keepForever, as the real driver does.
    f.revisions.push({ id: String(f.version), at: nowIso(), text: f.text, keepForever: this.flavor === 'google-drive' });
    this.db = db;
    return { fileId, etag: this.#etag(f.version), envelope: env };
  }
  async remoteEdit(fileId) {
    const db = this.db, env = parse(db[fileId].text);
    env.bodyMarkdown += '\n\n_(edited elsewhere)_';
    return this.#write(db, fileId, env);
  }
  async listVersions(fileId) {
    return this.db[fileId].revisions.map(r => ({ id: r.id, at: r.at, keepForever: r.keepForever })).reverse();
  }
  async loadVersion(fileId, versionId) {
    return parse(this.db[fileId].revisions.find(r => r.id === versionId).text);
  }
  async restoreVersion(fileId, versionId) {
    return this.forceOverwrite(fileId, await this.loadVersion(fileId, versionId));
  }
}

/* ---------- Google Drive (GIS token client, drive.file scope) ---------- */
export const GOOGLE_SCOPES = 'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/tasks';

export function loadScript(src) {
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src; s.async = true; s.onload = res; s.onerror = () => rej(new Error('Failed to load ' + src));
    document.head.appendChild(s);
  });
}

let gisLoading;
export async function googleToken(clientId, scope = GOOGLE_SCOPES) {
  if (!clientId) throw new Error('Google Client ID required');
  gisLoading ||= loadScript('https://accounts.google.com/gsi/client');
  await gisLoading;
  return new Promise((resolve, reject) => {
    google.accounts.oauth2.initTokenClient({
      client_id: clientId, scope,
      callback: r => r.error ? reject(new Error(r.error)) : resolve(r.access_token),
      error_callback: e => reject(new Error(e.type || 'oauth error'))
    }).requestAccessToken();
  });
}

export class GoogleDriveDriver extends StorageDriver {
  constructor(getToken, fetch = apiFetch) { super(); this.getToken = getToken; this.fetch = fetch; }
  async #f(url, opts = {}) {
    const r = await this.fetch(url, { ...opts, headers: { Authorization: `Bearer ${await this.getToken()}`, ...(opts.headers || {}) } });
    if (!r.ok) throw new Error(`Drive ${r.status}: ${(await r.text()).slice(0, 200)}`);
    return r;
  }
  #multipart(meta, text) {
    const b = '2dev' + Math.random().toString(36).slice(2);
    return {
      headers: { 'Content-Type': `multipart/related; boundary=${b}` },
      body: `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${b}\r\nContent-Type: text/markdown; charset=UTF-8\r\n\r\n${text}\r\n--${b}--`
    };
  }
  async listNotes() {
    const q = encodeURIComponent("name contains '.2dev.md' and trashed=false");
    const r = await (await this.#f(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,version)&pageSize=100`)).json();
    return r.files.map(f => ({ fileId: f.id, title: f.name.replace('.2dev.md', ''), etag: f.version }));
  }
  async loadNote(fileId) {
    const meta = await (await this.#f(`https://www.googleapis.com/drive/v3/files/${fileId}?fields=version`)).json();
    const text = await (await this.#f(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`)).text();
    return { envelope: parse(text), etag: meta.version };
  }
  async saveNewBranch(env) {
    const { headers, body } = this.#multipart({ name: fileName(env) }, serialize(env));
    const r = await (await this.#f('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,version', { method: 'POST', headers, body })).json();
    stamp(env, 'google-drive', r.id, r.version, 'create-branch');
    return { fileId: r.id, etag: r.version, envelope: env };
  }
  async casOverwrite(fileId, env, expectedETag) {
    const cur = await this.loadNote(fileId);
    if (String(cur.etag) !== String(expectedETag)) throw new ConflictError(cur.envelope, cur.etag);
    return this.forceOverwrite(fileId, env);
  }
  async forceOverwrite(fileId, env) {
    stamp(env, 'google-drive', fileId, null, 'cas-overwrite');
    const { headers, body } = this.#multipart({}, serialize(env));
    const r = await (await this.#f(`https://www.googleapis.com/upload/drive/v3/files/${fileId}?uploadType=multipart&fields=id,version`, { method: 'PATCH', headers, body })).json();
    env.storageSync.remoteETag = r.version;
    // Pin the new head so it survives Drive's 30-day purge of non-Doc blob revisions.
    try {
      const revs = await (await this.#f(`https://www.googleapis.com/drive/v3/files/${fileId}/revisions?fields=revisions(id)`)).json();
      await this.#f(`https://www.googleapis.com/drive/v3/files/${fileId}/revisions/${revs.revisions.at(-1).id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ keepForever: true })
      });
    } catch { /* non-fatal */ }
    return { fileId, etag: r.version, envelope: env };
  }
  async listVersions(fileId) {
    const r = await (await this.#f(`https://www.googleapis.com/drive/v3/files/${fileId}/revisions?fields=revisions(id,modifiedTime,keepForever)`)).json();
    return r.revisions.map(v => ({ id: v.id, at: v.modifiedTime, keepForever: v.keepForever })).reverse();
  }
  async loadVersion(fileId, versionId) {
    return parse(await (await this.#f(`https://www.googleapis.com/drive/v3/files/${fileId}/revisions/${versionId}?alt=media`)).text());
  }
  async restoreVersion(fileId, versionId) {
    return this.forceOverwrite(fileId, await this.loadVersion(fileId, versionId));
  }
}

/* ---------- OneDrive (MSAL.js + Graph v1.0, Files.ReadWrite) ---------- */
export const MS_SCOPES = ['Files.ReadWrite', 'Tasks.ReadWrite'];
let msalApp, msalLoading;

export async function msToken(clientId, scopes = MS_SCOPES) {
  if (!clientId) throw new Error('Microsoft Client ID required');
  msalLoading ||= loadScript('https://alcdn.msauth.net/browser/2.38.3/js/msal-browser.min.js');
  await msalLoading;
  if (!msalApp || msalApp.config.auth.clientId !== clientId) {
    msalApp = new msal.PublicClientApplication({
      auth: { clientId, authority: 'https://login.microsoftonline.com/common', redirectUri: location.origin + location.pathname },
      cache: { cacheLocation: 'sessionStorage' }
    });
    await msalApp.initialize();
  }
  const account = msalApp.getAllAccounts()[0];
  try {
    if (account) return (await msalApp.acquireTokenSilent({ scopes, account })).accessToken;
  } catch { /* fall through to popup */ }
  return (await msalApp.acquireTokenPopup({ scopes })).accessToken;
}

export class OneDriveGraphDriver extends StorageDriver {
  constructor(getToken, fetch = apiFetch) { super(); this.getToken = getToken; this.fetch = fetch; }
  async #f(path, opts = {}) {
    return this.fetch('https://graph.microsoft.com/v1.0' + path,
      { ...opts, headers: { Authorization: `Bearer ${await this.getToken()}`, ...(opts.headers || {}) } });
  }
  async #ok(r) { if (!r.ok) throw new Error(`Graph ${r.status}: ${(await r.text()).slice(0, 200)}`); return r; }
  async listNotes() {
    const r = await this.#f('/me/drive/root:/2DevHarness:/children?$select=id,name,eTag');
    if (r.status === 404) return [];
    return (await (await this.#ok(r)).json()).value.filter(f => f.name.endsWith('.2dev.md'))
      .map(f => ({ fileId: f.id, title: f.name.replace('.2dev.md', ''), etag: f.eTag }));
  }
  async loadNote(fileId) {
    const meta = await (await this.#ok(await this.#f(`/me/drive/items/${fileId}?$select=eTag`))).json();
    const text = await (await this.#ok(await this.#f(`/me/drive/items/${fileId}/content`))).text();
    return { envelope: parse(text), etag: meta.eTag };
  }
  async saveNewBranch(env) {
    const r = await (await this.#ok(await this.#f(`/me/drive/root:/2DevHarness/${fileName(env)}:/content`,
      { method: 'PUT', headers: { 'Content-Type': 'text/markdown' }, body: serialize(env) }))).json();
    stamp(env, 'onedrive', r.id, r.eTag, 'create-branch');
    return { fileId: r.id, etag: r.eTag, envelope: env };
  }
  async casOverwrite(fileId, env, expectedETag) { return this.#put(fileId, env, expectedETag); }
  async forceOverwrite(fileId, env) { return this.#put(fileId, env, null); }
  async #put(fileId, env, etag) {
    stamp(env, 'onedrive', fileId, null, 'cas-overwrite');
    const headers = { 'Content-Type': 'text/markdown' };
    if (etag) headers['If-Match'] = etag;
    const r = await this.#f(`/me/drive/items/${fileId}/content`, { method: 'PUT', headers, body: serialize(env) });
    if (r.status === 412) { const cur = await this.loadNote(fileId); throw new ConflictError(cur.envelope, cur.etag); }
    const j = await (await this.#ok(r)).json();
    env.storageSync.remoteETag = j.eTag;
    return { fileId, etag: j.eTag, envelope: env };
  }
  async listVersions(fileId) {
    const r = await (await this.#ok(await this.#f(`/me/drive/items/${fileId}/versions`))).json();
    return r.value.map(v => ({ id: v.id, at: v.lastModifiedDateTime }));
  }
  async loadVersion(fileId, versionId) {
    return parse(await (await this.#ok(await this.#f(`/me/drive/items/${fileId}/versions/${versionId}/content`))).text());
  }
  async restoreVersion(fileId, versionId) {
    await this.#ok(await this.#f(`/me/drive/items/${fileId}/versions/${versionId}/restoreVersion`, { method: 'POST' }));
    const cur = await this.loadNote(fileId);
    return { fileId, etag: cur.etag, envelope: cur.envelope };
  }
}
