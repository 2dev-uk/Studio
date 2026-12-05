// Connector drivers. Every integration is a Driver subclass declaring its credential fields and capabilities;
// the ConnectorManager is the only way features reach a driver and enforces connected + enabled + granted.
import { cleanKey, DEFAULT_GEMINI_MODEL } from './model-adapter.js';
import { signV4 } from './sigv4.js';
import { isChatModel, SUGGESTED } from './models.js';
import { fromGmail, fromOutlook } from './email.js';
import { guardedFetch, GuardError, API_POLICY, ASSET_POLICY } from './http-guard.js';

export class ConnectorError extends Error {
  constructor(code, message, extra = {}) { super(message); this.code = code; Object.assign(this, extra); }
}

export const CATEGORIES = { ai: 'AI models', office: 'Microsoft & Google', cloud: 'Cloud', dev: 'Developer & social', custom: 'Custom APIs' };

// Every driver request goes through here, and so through the HTTP guardrails (js/http-guard.js).
async function http(ctx, url, { method = 'GET', headers = {}, body, signal } = {}, policy = API_POLICY) {
  if (!ctx.mock && globalThis.navigator?.onLine === false) throw new ConnectorError('offline', `${ctx.label}: you are offline. Reconnect to use this service.`);
  const t0 = performance.now();
  const payload = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
  let r;
  try { r = await guardedFetch(ctx.fetch, policy)(url, { method, headers: { ...(payload && typeof body !== 'string' ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: payload, signal }); }
  catch (err) {
    if (err?.name === 'AbortError') throw err;
    if (err instanceof GuardError) throw new ConnectorError(err.code === 'timeout' ? 'timeout' : 'blocked', `${ctx.label}: ${err.message}`);
    // The browser gives no detail ("Failed to fetch"), so say what was being reached and the usual causes.
    let host = url; try { host = new URL(url).host; } catch { /* keep as given */ }
    throw new ConnectorError('network', `${ctx.label}: the browser could not reach ${host}. Usual causes: the service does not accept calls from web pages (CORS), an ad or privacy blocker stopped it, the address is wrong, or the connection dropped.`);
  }
  const text = await r.text();
  let data = text; try { data = JSON.parse(text); } catch { /* keep text (XML etc.) */ }
  const meta = { status: r.status, ms: Math.round(performance.now() - t0), bytes: payload ? new TextEncoder().encode(payload).length : 0, headers: r.headers, raw: data };
  if (!r.ok) throw new ConnectorError('http', `${ctx.label} ${r.status}: ${(typeof data === 'string' ? data : data?.error?.message || data?.message || JSON.stringify(data)).slice(0, 240)}`, meta);
  return { data, ...meta };
}

const decodeJwt = t => { try { return JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))); } catch { return null; } };

export class Driver {
  static type = ''; static label = ''; static category = 'custom'; static help = ''; static link = '';
  // Capability fields: `scope` is a RegExp matched against the scopes the credential reports, `needs` names the
  // scope for the UI, `request` (Google) is the scope asked for at sign-in. `authHint` explains a 401.
  static fields = []; static capabilities = []; static authHint = '';
  constructor(ctx) { this.ctx = ctx; this.c = ctx.creds; }
  // Returns { identity, scopes|null } so the UI can show what the credential is really allowed to do.
  async inspect() { return { identity: 'credential accepted', scopes: null }; }
  async run(cap, args) { throw new ConnectorError('unsupported', `${cap} not implemented`); }
}

/* ---------- AI ---------- */
const textOf = parts => parts.map(p => p.text || '').join('');
const usageOf = (i, o) => ({ in: i ?? null, out: o ?? null });

const GEMINI_MAX_REQUEST = 20 * 1024 * 1024;
const GEMINI_STOPS = {
  SAFETY: 'Gemini stopped: its safety filters blocked the reply.', RECITATION: 'Gemini stopped: the reply would have repeated protected text too closely.',
  PROHIBITED_CONTENT: 'Gemini stopped: the request or reply was flagged as prohibited content.', BLOCKLIST: 'Gemini stopped: the reply contained blocked terms.',
  SPII: 'Gemini stopped: the reply may have contained sensitive personal information.', MALFORMED_FUNCTION_CALL: 'Gemini stopped: it produced a malformed tool call.',
};
// The reply text (without the model's private "thought" parts), or the reason there is none.
function geminiText(data, maxTokens) {
  const c = data.candidates?.[0], text = textOf((c?.content?.parts || []).filter(p => !p.thought));
  if (data.promptFeedback?.blockReason) return `(Gemini refused the request: ${data.promptFeedback.blockReason}. Nothing was generated.)`;
  if (c?.finishReason === 'MAX_TOKENS') {
    const why = `Gemini ran out of output tokens${maxTokens ? ` (limit ${maxTokens})` : ''}. Thinking counts towards the limit: raise “Max output tokens” in the model settings.`;
    return text ? `${text}\n\n_(Cut short: ${why})_` : `(No reply: ${why})`;
  }
  if (text) return text;
  return `(${GEMINI_STOPS[c?.finishReason] || 'Model returned an empty response'})`;
}

class GeminiDriver extends Driver {
  static type = 'gemini'; static label = 'Google Gemini'; static category = 'ai';
  static help = 'Google AI Studio API key'; static link = 'https://aistudio.google.com/apikey';
  static fields = [{ id: 'apiKey', label: 'API key', secret: true, placeholder: 'AIza…' }];
  static capabilities = [
    { id: 'chat', label: 'Chat completions' },
    { id: 'models', label: 'List models' },
    { id: 'transcribe', label: 'Audio transcription' }
  ];
  get h() { return { 'x-goog-api-key': cleanKey(this.c.apiKey) }; }
  async inspect() { const m = await this.run('models'); return { identity: `${m.length} models available`, scopes: null }; }
  async run(cap, a = {}) {
    if (cap === 'models') {
      const { data } = await http(this.ctx, 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: this.h });
      return (data.models || []).filter(m => (m.supportedGenerationMethods || []).includes('generateContent')).map(m => m.name.replace(/^models\//, '')).filter(id => isChatModel('gemini', id));
    }
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(a.model || DEFAULT_GEMINI_MODEL)}:generateContent`;
    if (cap === 'transcribe') {
      const { data } = await http(this.ctx, url, { method: 'POST', headers: this.h, body: { contents: [{ role: 'user', parts: [{ text: 'Transcribe this audio verbatim. Output only the transcript.' }, { inline_data: { mime_type: a.mime, data: a.base64 } }] }] } });
      return textOf(data.candidates?.[0]?.content?.parts || []).trim();
    }
    const body = { contents: a.contents };
    const gc = {}; if (a.temperature != null) gc.temperature = a.temperature; if (a.maxTokens) gc.maxOutputTokens = a.maxTokens;
    if (Object.keys(gc).length) body.generationConfig = gc;
    if (a.system) body.systemInstruction = { parts: [{ text: a.system }] };
    // Inline images and PDFs count towards Gemini's 20 MB request limit; say so here instead of a bare HTTP 400.
    const inlineChars = a.contents.reduce((n, c) => n + c.parts.reduce((k, p) => k + (p.inlineData?.data.length || 0), 0), 0);
    if (inlineChars > GEMINI_MAX_REQUEST) throw new ConnectorError('too-large', `${this.ctx.label}: the attached images and PDFs come to ${(inlineChars / 1048576).toFixed(1)} MB once encoded; Gemini accepts 20 MB per request. Remove or shrink an attachment.`);
    const r = await http(this.ctx, url, { method: 'POST', headers: this.h, body, signal: a.signal });
    const u = r.data.usageMetadata || {};
    // Thinking tokens are billed as output but reported separately.
    const out = u.candidatesTokenCount == null && u.thoughtsTokenCount == null ? null : (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0);
    return { text: geminiText(r.data, a.maxTokens), usage: usageOf(u.promptTokenCount, out), ...pick(r) };
  }
}
const pick = r => ({ status: r.status, ms: r.ms, bytes: r.bytes, raw: r.raw });

class OpenAIDriver extends Driver {
  static type = 'openai'; static label = 'OpenAI-compatible'; static category = 'ai';
  static help = 'OpenAI, OpenRouter, Groq, Ollama… any /v1/chat/completions endpoint (key optional for local).'; static link = 'https://platform.openai.com/api-keys';
  static fields = [
    { id: 'apiKey', label: 'API key', secret: true, optional: true, placeholder: 'sk-…' },
    { id: 'baseUrl', label: 'Base URL', optional: true, default: 'https://api.openai.com/v1' }
  ];
  static capabilities = [{ id: 'chat', label: 'Chat completions' }, { id: 'models', label: 'List models' }];
  get base() { return (this.c.baseUrl || 'https://api.openai.com/v1').replace(/\/$/, ''); }
  get h() { const k = cleanKey(this.c.apiKey); return k ? { Authorization: `Bearer ${k}` } : {}; }
  #body(a, messages) {
    const b = { model: a.model || SUGGESTED.openai[0], messages };
    if (a.temperature != null) b.temperature = a.temperature;
    if (a.maxTokens) b[/api\.openai\.com/.test(this.base) ? 'max_completion_tokens' : 'max_tokens'] = a.maxTokens;
    return b;
  }
  async inspect() { const m = await this.run('models'); return { identity: `${m.length} models available`, scopes: null }; }
  async run(cap, a = {}) {
    if (cap === 'models') return ((await http(this.ctx, `${this.base}/models`, { headers: this.h })).data.data || []).map(m => m.id).filter(id => !/api\.openai\.com/.test(this.base) || isChatModel('openai', id));
    const messages = [];
    if (a.system) messages.push({ role: 'system', content: a.system });
    for (const m of a.contents) {
      const imgs = m.parts.filter(p => p.inlineData);
      messages.push({ role: m.role === 'model' ? 'assistant' : 'user', content: imgs.length
        ? m.parts.map(p => !p.inlineData ? { type: 'text', text: p.text } : p.inlineData.mimeType === 'application/pdf'
          ? { type: 'file', file: { filename: 'document.pdf', file_data: `data:application/pdf;base64,${p.inlineData.data}` } }
          : { type: 'image_url', image_url: { url: `data:${p.inlineData.mimeType};base64,${p.inlineData.data}` } })
        : textOf(m.parts) });
    }
    const r = await http(this.ctx, `${this.base}/chat/completions`, { method: 'POST', headers: this.h, body: this.#body(a, messages), signal: a.signal });
    const u = r.data.usage || {};
    return { text: r.data.choices?.[0]?.message?.content || '(Model returned an empty response)', usage: usageOf(u.prompt_tokens, u.completion_tokens), ...pick(r) };
  }
}

class AnthropicDriver extends Driver {
  static type = 'anthropic'; static label = 'Anthropic Claude'; static category = 'ai';
  static help = 'Anthropic API key (called directly from the browser)'; static link = 'https://console.anthropic.com/settings/keys';
  static fields = [{ id: 'apiKey', label: 'API key', secret: true, placeholder: 'sk-ant-…' }];
  static capabilities = [{ id: 'chat', label: 'Chat completions' }, { id: 'models', label: 'List models' }];
  get h() { return { 'x-api-key': cleanKey(this.c.apiKey), 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' }; }
  async inspect() { const m = await this.run('models'); return { identity: `${m.length} models available`, scopes: null }; }
  async run(cap, a = {}) {
    if (cap === 'models') return ((await http(this.ctx, 'https://api.anthropic.com/v1/models?limit=100', { headers: this.h })).data.data || []).map(m => m.id);
    const messages = a.contents.map(m => ({ role: m.role === 'model' ? 'assistant' : 'user', content: m.parts.map(p => p.inlineData
      ? { type: p.inlineData.mimeType === 'application/pdf' ? 'document' : 'image', source: { type: 'base64', media_type: p.inlineData.mimeType, data: p.inlineData.data } } : { type: 'text', text: p.text }) }));
    const r = await http(this.ctx, 'https://api.anthropic.com/v1/messages', { method: 'POST', headers: this.h, body: { model: a.model || SUGGESTED.anthropic[0], max_tokens: a.maxTokens || 4096, system: a.system, messages, ...(a.temperature != null ? { temperature: a.temperature } : {}) }, signal: a.signal });
    const u = r.data.usage || {};
    return { text: (r.data.content || []).map(p => p.text || '').join('') || '(Model returned an empty response)', usage: usageOf(u.input_tokens, u.output_tokens), ...pick(r) };
  }
}

/* ---------- Microsoft & Google ---------- */
async function googleScopes(ctx, token) {
  const { data } = await http(ctx, `https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(cleanKey(token))}`);
  return { identity: data.email || data.sub || 'token valid', scopes: String(data.scope || '').split(' ').filter(Boolean) };
}

const G_DRIVE = /auth\/drive(\.readonly)?$/, G_TASKS = /auth\/tasks(\.readonly)?$/;
const G_MAIL = /auth\/gmail\.(readonly|modify|metadata)$|mail\.google\.com/, G_CAL = /auth\/calendar(\.readonly|\.events(\.readonly)?)?$/;
// Read-only scopes for exactly the permissions that are switched on (all read permissions before the first save).
export function googleSignInScopes(grants) {
  const on = GoogleDriver.capabilities.filter(c => grants?.[c.id] ?? !c.write).map(c => c.request);
  return [...new Set(on)].map(s => `https://www.googleapis.com/auth/${s}`).join(' ');
}
const GDOC = 'application/vnd.google-apps.document', GSHEET = 'application/vnd.google-apps.spreadsheet';
// Encrypted backups held in the cloud: fixed name pattern, and a size the simple upload calls accept.
const BACKUP_PREFIX = '2dev-backup', BACKUP_FOLDER = '2DevStudio';
function checkBackup(ctx, a, maxMb) {
  if (!new RegExp(`^${BACKUP_PREFIX}[\\w.-]*\\.ldjson$`).test(a.name || '')) throw new ConnectorError('args', 'Bad backup file name');
  if (typeof a.text !== 'string' || !a.text) throw new ConnectorError('args', 'Nothing to back up');
  if (a.text.length > maxMb * 1048576) throw new ConnectorError('too-large', `${ctx.label}: the backup is ${(a.text.length / 1048576).toFixed(1)} MB; up to ${maxMb} MB can be saved here. Leave the conversation out, or download the file instead.`);
}
const OFFLINE_MAX = 25, OFFLINE_BYTES = 200_000;

class GoogleDriver extends Driver {
  static type = 'google'; static label = 'Google Workspace'; static category = 'office';
  static help = 'Easiest: add your OAuth Client ID once, then press “Sign in with Google”; it asks Google for read-only access to the permissions switched on below. The Client ID must list this site under Authorised JavaScript origins, and the Drive, Tasks, Gmail and Calendar APIs must be enabled in that Google Cloud project. Or paste an access token from the OAuth Playground. Tokens last about an hour.';
  static authHint = 'The Google token has expired or was revoked: press “Sign in with Google” again.'; static link = 'https://console.cloud.google.com/apis/credentials';
  static fields = [
    { id: 'accessToken', label: 'OAuth access token (filled by Sign in)', secret: true, placeholder: 'ya29…' },
    { id: 'clientId', label: 'OAuth Client ID (for Sign in)', optional: true, placeholder: '123-abc.apps.googleusercontent.com' }
  ];
  static capabilities = [
    { id: 'drive.list', label: 'Drive: list files', scope: G_DRIVE, needs: 'drive.readonly', request: 'drive.readonly' },
    { id: 'drive.read', label: 'Drive: read a chosen file', scope: G_DRIVE, needs: 'drive.readonly', request: 'drive.readonly', browse: true },
    { id: 'drive.sync', label: 'Drive: save recent files for offline use', scope: G_DRIVE, needs: 'drive.readonly', request: 'drive.readonly' },
    // Docs and Sheets are found and exported through the Drive API, so they need the Drive scope too.
    { id: 'docs.recent', label: 'Docs: read recent documents', scope: G_DRIVE, needs: 'drive.readonly', request: 'drive.readonly' },
    { id: 'sheets.recent', label: 'Sheets: read recent spreadsheets', scope: G_DRIVE, needs: 'drive.readonly', request: 'drive.readonly' },
    { id: 'tasks.list', label: 'Tasks: open tasks', scope: G_TASKS, needs: 'tasks.readonly', request: 'tasks.readonly' },
    { id: 'gmail.list', label: 'Gmail: list messages', scope: G_MAIL, needs: 'gmail.readonly', request: 'gmail.readonly' },
    { id: 'calendar.list', label: 'Calendar: upcoming events', scope: G_CAL, needs: 'calendar.readonly', request: 'calendar.readonly' },
    // Encrypted backups (js/backup.js). `hidden` keeps them out of the Connected actions list: the Backup panel uses them.
    { id: 'backup.save', label: 'Drive: save an encrypted backup', write: true, hidden: true, scope: /auth\/drive(\.file)?$/, needs: 'drive.file', request: 'drive.file' },
    { id: 'backup.load', label: 'Drive: load the latest backup', hidden: true, scope: /auth\/drive(\.readonly|\.file)?$/, needs: 'drive.readonly', request: 'drive.readonly' }
  ];
  get h() { return { Authorization: `Bearer ${cleanKey(this.c.accessToken)}` }; }
  inspect() { return googleScopes(this.ctx, this.c.accessToken); }
  #g(u) { return http(this.ctx, u, { headers: this.h }).then(r => r.data); }
  #recent(mime, n) {
    const q = encodeURIComponent(`mimeType='${mime}' and trashed=false`);
    return this.#g(`https://www.googleapis.com/drive/v3/files?q=${q}&orderBy=modifiedTime desc&pageSize=${n}&fields=files(id,name,mimeType,modifiedTime)`).then(r => r.files || []);
  }
  async #body(f) {
    const base = `https://www.googleapis.com/drive/v3/files/${f.id}`;
    const url = f.mimeType === GDOC ? `${base}/export?mimeType=text/plain` : f.mimeType === GSHEET ? `${base}/export?mimeType=text/csv`
      : /^text\/|json$|markdown$/.test(f.mimeType) ? `${base}?alt=media` : null;
    if (!url) return null;
    const t = await this.#g(url);
    return (typeof t === 'string' ? t : JSON.stringify(t, null, 2)).slice(0, OFFLINE_BYTES);
  }
  async #read(mime, n) {
    const out = [];
    for (const f of await this.#recent(mime, n)) out.push({ ...f, text: await this.#body(f) });
    return out;
  }
  // Returns documents ready to store on the device; the caller owns the storage.
  async sync() {
    const q = encodeURIComponent('trashed=false and mimeType != \'application/vnd.google-apps.folder\'');
    const files = (await this.#g(`https://www.googleapis.com/drive/v3/files?q=${q}&orderBy=modifiedTime desc&pageSize=${OFFLINE_MAX}&fields=files(id,name,mimeType,modifiedTime)`)).files || [];
    const out = [];
    for (const f of files) { try { const text = await this.#body(f); if (text !== null) out.push({ ...f, text, syncedAt: Date.now() }); } catch { /* skip unreadable file */ } }
    return out;
  }
  async run(cap, a = {}) {
    if (cap === 'backup.save') {
      checkBackup(this.ctx, a, 5);
      const b = `2dev${Math.random().toString(36).slice(2)}`;
      const body = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name: a.name })}\r\n--${b}\r\nContent-Type: application/x-ndjson\r\n\r\n${a.text}\r\n--${b}--`;
      const { data } = await http(this.ctx, 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name', { method: 'POST', headers: { ...this.h, 'Content-Type': `multipart/related; boundary=${b}` }, body });
      return { id: data.id, name: data.name };
    }
    if (cap === 'backup.load') {
      const q = encodeURIComponent(`name contains '${BACKUP_PREFIX}' and trashed=false`);
      const f = (await this.#g(`https://www.googleapis.com/drive/v3/files?q=${q}&orderBy=modifiedTime desc&pageSize=1&fields=files(id,name,modifiedTime)`)).files?.[0];
      if (!f) throw new ConnectorError('not-found', `${this.ctx.label}: no backup was found in Google Drive`);
      const t = await this.#g(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(f.id)}?alt=media`);
      return { name: f.name, modifiedTime: f.modifiedTime, text: typeof t === 'string' ? t : JSON.stringify(t) };
    }
    if (cap === 'drive.list' && a.parent) { // one folder's contents, for the file tree ('root' is My Drive)
      if (!/^[\w-]+$/.test(a.parent)) throw new ConnectorError('args', 'Bad folder id');
      const q = encodeURIComponent(`'${a.parent}' in parents and trashed=false`);
      return (await this.#g(`https://www.googleapis.com/drive/v3/files?q=${q}&orderBy=folder,name&pageSize=200&fields=files(id,name,mimeType,size)`)).files || [];
    }
    if (cap === 'drive.list') return (await this.#g('https://www.googleapis.com/drive/v3/files?pageSize=25&fields=files(id,name,mimeType,modifiedTime)')).files;
    if (cap === 'drive.sync') return this.sync();
    if (cap === 'drive.read') { if (!/^[\w-]+$/.test(a.id || '')) throw new ConnectorError('args', 'Bad file id'); return { name: a.name, text: await this.#body({ id: a.id, mimeType: a.mimeType }) }; }
    if (cap === 'docs.recent') return this.#read(GDOC, 5);
    if (cap === 'sheets.recent') return this.#read(GSHEET, 3);
    if (cap === 'tasks.list') return (await this.#g('https://tasks.googleapis.com/tasks/v1/lists/@default/tasks?showCompleted=false')).items || [];
    if (cap === 'gmail.list') { // ids first, then each message's headers: -> [{ id, from, subject, date, snippet }]
      const base = 'https://gmail.googleapis.com/gmail/v1/users/me/messages', ids = (await this.#g(`${base}?maxResults=10`)).messages || [];
      return Promise.all(ids.map(async m => fromGmail(await this.#g(`${base}/${encodeURIComponent(m.id)}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`))));
    }
    return (await this.#g(`https://www.googleapis.com/calendar/v3/calendars/primary/events?maxResults=10&singleEvents=true&orderBy=startTime&timeMin=${encodeURIComponent(new Date().toISOString())}`)).items;
  }
}

class MicrosoftDriver extends Driver {
  static type = 'microsoft'; static label = 'Microsoft 365'; static category = 'office';
  static help = 'Microsoft Graph access token (e.g. from Graph Explorer). In Graph Explorer open “Modify permissions” and consent to Files.Read, Mail.Read and Calendars.Read first: a fresh token only carries User.Read. Tokens last about an hour.';
  static authHint = 'The Microsoft token has expired or is invalid: paste a fresh one from Graph Explorer.'; static link = 'https://developer.microsoft.com/graph/graph-explorer';
  static fields = [{ id: 'accessToken', label: 'Graph access token', secret: true, placeholder: 'eyJ0…' }];
  static capabilities = [
    { id: 'files.list', label: 'OneDrive: list files', scope: /^(Files|Sites)\.Read/i, needs: 'Files.Read' },
    { id: 'files.children', label: 'OneDrive: browse folders', scope: /^(Files|Sites)\.Read/i, needs: 'Files.Read', browse: true },
    { id: 'files.read', label: 'OneDrive: read a chosen file', scope: /^(Files|Sites)\.Read/i, needs: 'Files.Read', browse: true },
    { id: 'mail.list', label: 'Outlook: list messages', scope: /^Mail\.Read/i, needs: 'Mail.Read' },
    { id: 'calendar.list', label: 'Calendar: upcoming events', scope: /^Calendars\.Read/i, needs: 'Calendars.Read' },
    { id: 'backup.save', label: 'OneDrive: save an encrypted backup', write: true, hidden: true, scope: /^Files\.ReadWrite/i, needs: 'Files.ReadWrite' },
    { id: 'backup.load', label: 'OneDrive: load the latest backup', hidden: true, scope: /^(Files|Sites)\.Read/i, needs: 'Files.Read' }
  ];
  get h() { return { Authorization: `Bearer ${cleanKey(this.c.accessToken)}` }; }
  async inspect() {
    const { data } = await http(this.ctx, 'https://graph.microsoft.com/v1.0/me', { headers: this.h });
    const scp = decodeJwt(cleanKey(this.c.accessToken))?.scp;
    return { identity: data.userPrincipalName || data.displayName, scopes: scp ? scp.split(' ') : null };
  }
  async run(cap, a = {}) {
    if (cap === 'backup.save') {
      checkBackup(this.ctx, a, 50);
      const { data } = await http(this.ctx, `https://graph.microsoft.com/v1.0/me/drive/root:/${BACKUP_FOLDER}/${a.name}:/content`, { method: 'PUT', headers: { ...this.h, 'Content-Type': 'text/plain' }, body: a.text });
      return { id: data.id, name: data.name };
    }
    if (cap === 'backup.load') {
      const none = () => new ConnectorError('not-found', `${this.ctx.label}: no backup was found in OneDrive`);
      const list = await http(this.ctx, `https://graph.microsoft.com/v1.0/me/drive/root:/${BACKUP_FOLDER}:/children?$select=id,name,lastModifiedDateTime,@microsoft.graph.downloadUrl&$top=200`, { headers: this.h }).catch((err) => { if (err.status === 404) throw none(); throw err; });
      const f = (list.data.value || []).filter(x => x.name?.startsWith(BACKUP_PREFIX) && x['@microsoft.graph.downloadUrl']).sort((x, y) => String(y.lastModifiedDateTime).localeCompare(String(x.lastModifiedDateTime)))[0];
      if (!f) throw none();
      const t = (await http(this.ctx, f['@microsoft.graph.downloadUrl'], {}, ASSET_POLICY)).data;
      return { name: f.name, modifiedTime: f.lastModifiedDateTime, text: typeof t === 'string' ? t : JSON.stringify(t) };
    }
    if (cap === 'files.children' || cap === 'files.read') {
      if (a.id && !/^[\w!-]+$/.test(a.id)) throw new ConnectorError('args', 'Bad item id');
      if (cap === 'files.children') return (await http(this.ctx, `https://graph.microsoft.com/v1.0/me/drive/${a.id ? `items/${a.id}` : 'root'}/children?$top=100&$select=id,name,size,folder`, { headers: this.h })).data.value;
      // Not /content: it answers with a cross-origin redirect, which browsers refuse for requests carrying Authorization.
      // The pre-authenticated download URL is fetched without the token instead.
      const item = (await http(this.ctx, `https://graph.microsoft.com/v1.0/me/drive/items/${a.id}?$select=id,name,@microsoft.graph.downloadUrl`, { headers: this.h })).data;
      const dl = item['@microsoft.graph.downloadUrl'];
      if (!dl) throw new ConnectorError('args', `${a.name || 'This item'} has no downloadable content (is it a folder?)`);
      const t = (await http(this.ctx, dl, {}, ASSET_POLICY)).data;
      return { name: a.name, text: typeof t === 'string' ? t : JSON.stringify(t, null, 2) };
    }
    const g = u => http(this.ctx, `https://graph.microsoft.com/v1.0${u}`, { headers: this.h }).then(r => r.data.value);
    if (cap === 'files.list') return g('/me/drive/root/children?$top=25&$select=id,name,size,lastModifiedDateTime');
    if (cap === 'mail.list') return (await g('/me/messages?$top=10&$select=id,subject,from,receivedDateTime,bodyPreview')).map(fromOutlook);
    return g('/me/events?$top=10&$select=subject,start,end&$orderby=start/dateTime');
  }
}

/* ---------- Cloud ---------- */
class AwsDriver extends Driver {
  static type = 'aws'; static label = 'Amazon Web Services'; static category = 'cloud';
  static help = 'IAM access key (use a least-privilege read-only user). Browsers may block AWS endpoints without CORS; calls fail cleanly if so.'; static link = 'https://console.aws.amazon.com/iam/home#/security_credentials';
  static fields = [
    { id: 'accessKeyId', label: 'Access key ID', placeholder: 'AKIA…' },
    { id: 'secretAccessKey', label: 'Secret access key', secret: true },
    { id: 'sessionToken', label: 'Session token', secret: true, optional: true },
    { id: 'region', label: 'Region', optional: true, default: 'us-east-1' }
  ];
  static capabilities = [{ id: 'identity', label: 'STS: who am I' }, { id: 's3.buckets', label: 'S3: list buckets' }];
  get region() { return this.c.region || 'us-east-1'; }
  sign(o) { return signV4({ ...o, region: this.region, accessKeyId: cleanKey(this.c.accessKeyId), secretAccessKey: cleanKey(this.c.secretAccessKey), sessionToken: this.c.sessionToken && cleanKey(this.c.sessionToken) }); }
  async inspect() { return { identity: (await this.run('identity')).Arn, scopes: null }; }
  async run(cap) {
    if (cap === 'identity') {
      const body = 'Action=GetCallerIdentity&Version=2011-06-15';
      const headers = await this.sign({ method: 'POST', url: `https://sts.${this.region}.amazonaws.com/`, service: 'sts', body, headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' } });
      const { data } = await http(this.ctx, `https://sts.${this.region}.amazonaws.com/`, { method: 'POST', headers, body });
      return data.GetCallerIdentityResponse?.GetCallerIdentityResult || data;
    }
    const url = `https://s3.${this.region}.amazonaws.com/`;
    const { data } = await http(this.ctx, url, { headers: await this.sign({ url, service: 's3', s3: true }) });
    return [...String(data).matchAll(/<Name>([^<]+)<\/Name>/g)].map(m => m[1]);
  }
}

class GcpDriver extends Driver {
  static type = 'gcp'; static label = 'Google Cloud'; static category = 'cloud';
  static help = 'Access token from `gcloud auth print-access-token` (short-lived) or an OAuth token.'; static link = 'https://cloud.google.com/sdk/gcloud/reference/auth/print-access-token';
  static fields = [
    { id: 'accessToken', label: 'Access token', secret: true, placeholder: 'ya29…' },
    { id: 'projectId', label: 'Project ID', optional: true }
  ];
  static capabilities = [
    { id: 'project.get', label: 'Resource Manager: project details', scope: /cloud-platform|cloudplatformprojects/, needs: 'cloud-platform' },
    { id: 'storage.buckets', label: 'Cloud Storage: list buckets', scope: /cloud-platform|devstorage/, needs: 'devstorage.read_only' }
  ];
  get h() { return { Authorization: `Bearer ${cleanKey(this.c.accessToken)}` }; }
  inspect() { return googleScopes(this.ctx, this.c.accessToken); }
  async run(cap) {
    if (!this.c.projectId) throw new ConnectorError('config', 'Set a Project ID for this connector');
    const p = encodeURIComponent(this.c.projectId);
    if (cap === 'project.get') return (await http(this.ctx, `https://cloudresourcemanager.googleapis.com/v1/projects/${p}`, { headers: this.h })).data;
    return ((await http(this.ctx, `https://storage.googleapis.com/storage/v1/b?project=${p}`, { headers: this.h })).data.items || []).map(b => b.name);
  }
}

/* ---------- Developer & social ---------- */
class GithubDriver extends Driver {
  static type = 'github'; static label = 'GitHub'; static category = 'dev';
  static help = 'Personal access token. Reading works on public repositories with any token; private repositories need the classic “repo” scope, or a fine-grained token with Contents and Issues access to those repositories. Creating issues needs “repo” (or “public_repo”), or fine-grained Issues: Read and write.';
  static authHint = 'GitHub rejected the token: it may have expired or been revoked.'; static link = 'https://github.com/settings/tokens';
  static fields = [{ id: 'token', label: 'Personal access token', secret: true, placeholder: 'ghp_… / github_pat_…' }];
  static capabilities = [
    { id: 'user.read', label: 'Read profile' },
    // Reads need no scope for public data, so they are never locked here; GitHub itself limits private access.
    { id: 'repos.list', label: 'List repositories' },
    { id: 'contents.list', label: 'Browse repository files', browse: true },
    { id: 'contents.read', label: 'Read a chosen repository file', browse: true },
    { id: 'issues.list', label: 'List assigned issues' },
    { id: 'issue.create', label: 'Create issues', write: true, scope: /^(repo|public_repo)$/, needs: 'repo' }
  ];
  get h() { return { Authorization: `Bearer ${cleanKey(this.c.token)}`, Accept: 'application/vnd.github+json' }; }
  async inspect() {
    const r = await http(this.ctx, 'https://api.github.com/user', { headers: this.h });
    const s = r.headers.get('x-oauth-scopes');
    return { identity: r.data.login, scopes: s === null ? null : s.split(',').map(x => x.trim()).filter(Boolean) };
  }
  async run(cap, a = {}) {
    const g = u => http(this.ctx, `https://api.github.com${u}`, { headers: this.h }).then(r => r.data);
    if (cap === 'contents.list' || cap === 'contents.read') {
      if (!/^[\w-][\w.-]*\/(?!\.{1,2}$)[\w.-]+$/.test(a.repo || '')) throw new ConnectorError('args', 'Bad repository name');
      const path = String(a.path || '').split('/').filter(Boolean).map(encodeURIComponent).join('/'), u = `https://api.github.com/repos/${a.repo}/contents/${path}`;
      if (cap === 'contents.list' && a.recursive) { // whole repository in one call, for the file tree
        const ref = a.ref || 'HEAD';
        if (!/^[\w./-]+$/.test(ref) || ref.includes('..')) throw new ConnectorError('args', 'Bad branch name');
        const d = await g(`/repos/${a.repo}/git/trees/${ref}?recursive=1`);
        return { truncated: !!d.truncated, items: (d.tree || []).filter(x => x.type === 'blob').map(x => ({ path: x.path, size: x.size })) };
      }
      if (cap === 'contents.list') { const d = await g(`/repos/${a.repo}/contents/${path}`); return Array.isArray(d) ? d.map(x => ({ name: x.name, path: x.path, type: x.type, size: x.size })) : []; }
      const t = (await http(this.ctx, u, { headers: { ...this.h, Accept: 'application/vnd.github.raw+json' } })).data;
      return { name: a.path, text: typeof t === 'string' ? t : JSON.stringify(t, null, 2) };
    }
    if (cap === 'user.read') return g('/user');
    if (cap === 'repos.list') return (await g('/user/repos?per_page=100&sort=updated')).map(r => ({ full_name: r.full_name, private: r.private, description: r.description, default_branch: r.default_branch }));
    if (cap === 'issues.list') return (await g('/issues?per_page=30')).map(i => ({ repo: i.repository?.full_name, number: i.number, title: i.title, url: i.html_url }));
    return (await http(this.ctx, `https://api.github.com/repos/${a.repo}/issues`, { method: 'POST', headers: this.h, body: { title: a.title, body: a.body || '' } })).data;
  }
}

class MetaDriver extends Driver {
  static type = 'meta'; static label = 'Meta (Facebook / Instagram)'; static category = 'dev';
  static help = 'Graph API access token from the Meta Graph API Explorer.'; static link = 'https://developers.facebook.com/tools/explorer/';
  static fields = [{ id: 'accessToken', label: 'Graph access token', secret: true, placeholder: 'EAA…' }];
  static capabilities = [
    { id: 'profile', label: 'Read profile', scope: /^public_profile$/, needs: 'public_profile' },
    { id: 'pages.list', label: 'List managed pages', scope: /^pages_show_list$/, needs: 'pages_show_list' }
  ];
  q(u) { return http(this.ctx, `https://graph.facebook.com/v21.0${u}${u.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(cleanKey(this.c.accessToken))}`).then(r => r.data); }
  async inspect() {
    const me = await this.q('/me?fields=id,name');
    const p = await this.q('/me/permissions').catch(() => null);
    return { identity: me.name || me.id, scopes: p ? p.data.filter(x => x.status === 'granted').map(x => x.permission) : null };
  }
  async run(cap) { return cap === 'profile' ? this.q('/me?fields=id,name') : (await this.q('/me/accounts?fields=id,name')).data; }
}

class CustomDriver extends Driver {
  static type = 'custom'; static label = 'Custom API'; static category = 'custom';
  static help = 'Any REST API authenticated by a header. Add as many as you need.';
  static fields = [
    { id: 'baseUrl', label: 'Base URL', placeholder: 'https://api.example.com' },
    { id: 'apiKey', label: 'API key', secret: true },
    { id: 'headerName', label: 'Header name', optional: true, default: 'Authorization' },
    { id: 'headerPrefix', label: 'Value prefix (default Bearer for Authorization)', optional: true }
  ];
  static capabilities = [{ id: 'get', label: 'GET requests' }, { id: 'post', label: 'POST requests', write: true }];
  get h() {
    const name = this.c.headerName || 'Authorization';
    const prefix = this.c.headerPrefix || (name.toLowerCase() === 'authorization' ? 'Bearer' : '');
    return { [name]: (prefix ? prefix + ' ' : '') + cleanKey(this.c.apiKey) };
  }
  url(path = '') { return this.c.baseUrl.replace(/\/$/, '') + (path && !path.startsWith('/') ? '/' : '') + path; }
  async inspect() { const r = await http(this.ctx, this.url(''), { headers: this.h }); return { identity: `HTTP ${r.status}`, scopes: null }; }
  async run(cap, a = {}) { return (await http(this.ctx, this.url(a.path), { method: cap === 'get' ? 'GET' : 'POST', headers: this.h, body: cap === 'post' ? a.body ?? {} : undefined })).data; }
}

export const DRIVERS = [GeminiDriver, OpenAIDriver, AnthropicDriver, MicrosoftDriver, GoogleDriver, AwsDriver, GcpDriver, GithubDriver, MetaDriver, CustomDriver];

/* ---------- Manager ---------- */
const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'api';

export class ConnectorManager {
  constructor({ vault, fetch = globalThis.fetch?.bind(globalThis), drivers = DRIVERS, mock = null } = {}) {
    this.vault = vault; this.fetch = fetch; this.drivers = Object.fromEntries(drivers.map(d => [d.type, d])); this.listeners = new Set(); this.mock = mock;
  }
  // Mock mode: pass { credentials(type), fetch(type) } (js/mock-data.js) and every capability of every connector
  // answers with sample data. Saved keys are not read and nothing is sent; pass null to go back to live calls.
  setMock(mock) { this.mock = mock || null; this.#emit(); }
  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  #emit() { this.listeners.forEach(fn => fn()); }

  // Every built-in driver plus any user-added custom connectors.
  instances() {
    const out = Object.values(this.drivers).filter(d => d.type !== 'custom').map(d => ({ id: d.type, type: d.type }));
    for (const [id, e] of Object.entries(this.vault.all())) if (e.type === 'custom') out.push({ id, type: 'custom' });
    return out.map(i => ({ ...i, driver: this.drivers[i.type], entry: this.vault.get(i.id), name: this.vault.get(i.id)?.name || this.drivers[i.type].label }));
  }
  driverOf(id) { const e = this.vault.get(id); return this.drivers[e?.type || id]; }

  isConfigured(id) {
    const d = this.driverOf(id), e = this.vault.get(id);
    return !!(d && e && d.fields.every(f => f.optional || String(e.credentials?.[f.id] || '').trim()));
  }

  save(id, { credentials, name, remember } = {}) {
    const d = this.driverOf(id); if (!d) throw new ConnectorError('unknown', `Unknown connector ${id}`);
    const prev = this.vault.get(id);
    const creds = {};
    for (const f of d.fields) creds[f.id] = String(credentials?.[f.id] ?? prev?.credentials?.[f.id] ?? '').trim();
    const grants = { ...prev?.grants };
    for (const c of d.capabilities) if (!(c.id in grants)) grants[c.id] = !c.write; // writes are opt-in
    this.vault.set(id, { type: d.type, name: name ?? prev?.name, credentials: creds, enabled: prev?.enabled ?? true, grants, remember: remember ?? prev?.remember ?? true, remote: JSON.stringify(creds) === JSON.stringify(prev?.credentials) ? prev?.remote : undefined, savedAt: Date.now() });
    this.#emit();
  }
  addCustom(name) {
    let id = `custom:${slug(name)}`; for (let n = 2; this.vault.get(id); n++) id = `custom:${slug(name)}-${n}`;
    this.vault.set(id, { type: 'custom', name, credentials: {}, enabled: false, grants: { get: true, post: false }, remember: true });
    this.#emit(); return id;
  }
  remove(id) { this.vault.delete(id); this.#emit(); }
  #patch(id, fn) { const e = this.vault.get(id); if (!e) return; fn(e); this.vault.set(id, e); this.#emit(); }
  setEnabled(id, on) { this.#patch(id, e => { e.enabled = !!on; }); }
  setGrant(id, cap, on) { this.#patch(id, e => { (e.grants ||= {})[cap] = !!on; }); }

  // true/false when the provider reported scopes, null when unknown.
  remoteAllows(id, capId) {
    const cap = this.driverOf(id)?.capabilities.find(c => c.id === capId), scopes = this.vault.get(id)?.remote?.scopes;
    if (!cap?.scope || !Array.isArray(scopes)) return null;
    return scopes.some(x => cap.scope.test(x));
  }
  // A permission added after the connector was saved has no stored switch yet: reads default on, writes off.
  granted(id, capId) {
    const cap = this.driverOf(id)?.capabilities.find(c => c.id === capId);
    return !!cap && (this.vault.get(id)?.grants?.[capId] ?? !cap.write);
  }

  can(id, capId) {
    const e = this.vault.get(id);
    if (!this.driverOf(id)?.capabilities.some(c => c.id === capId)) return { ok: false, reason: 'unknown-capability' };
    if (this.mock) return { ok: true };
    if (!e || !this.isConfigured(id)) return { ok: false, reason: 'not-connected' };
    if (!e.enabled) return { ok: false, reason: 'disabled' };
    if (!this.granted(id, capId)) return { ok: false, reason: 'not-granted' };
    if (this.remoteAllows(id, capId) === false) return { ok: false, reason: 'provider-denied' };
    return { ok: true };
  }
  // Connectors of a given capability that are currently usable.
  available(capId) { return this.instances().filter(i => i.driver.capabilities.some(c => c.id === capId) && this.can(i.id, capId).ok); }

  #driver(id) {
    const D = this.driverOf(id), e = this.vault.get(id), label = e?.name || D.label;
    if (this.mock) return new D({ creds: this.mock.credentials(D.type), fetch: this.mock.fetch(D.type), label, mock: true });
    return new D({ creds: this.#withDefaults(id, e.credentials), fetch: this.fetch, label });
  }
  #withDefaults(id, c) { const o = { ...c }; for (const f of this.driverOf(id).fields) if (!o[f.id] && f.default !== undefined) o[f.id] = f.default; return o; }

  async call(id, capId, args) {
    const g = this.can(id, capId);
    if (!g.ok) throw new ConnectorError(g.reason, `${capId} on ${id} is unavailable (${g.reason})`);
    try { return await this.#driver(id).run(capId, args); }
    catch (err) {
      const hint = this.driverOf(id).authHint;
      if (err.status === 401 && hint) err.message = `${hint} (${err.message})`;
      throw err;
    }
  }
  // Diagnostics only: validates the credential and records the provider-reported scopes.
  async test(id) {
    const e = this.vault.get(id);
    if (this.mock) return this.#driver(id).inspect(); // sample identity; the saved connector is left untouched
    if (!this.isConfigured(id)) throw new ConnectorError('not-connected', 'Fill in the required credentials first');
    if (!e.enabled) throw new ConnectorError('disabled', 'Enable the connector to test it');
    const r = await this.#driver(id).inspect();
    this.#patch(id, x => { x.remote = { ...r, at: Date.now() }; });
    return r;
  }
}
