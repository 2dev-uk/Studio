import {
  newRootEnvelope, branchEnvelope, finalize, estimateTokens, titleFrom,
  renderMarkdown, applyDriftHighlight, diffLines
} from './lineage-engine.js';
import {
  ConflictError, LocalStorageDriver, SimulatedCloudDriver, GoogleDriveDriver, OneDriveGraphDriver,
  googleToken, msToken
} from './storage-driver.js';
import { LocalTaskDriver, GoogleTasksDriver, MicrosoftToDoDriver } from './task-driver.js';
import { mockGoogleTasksApi, mockToDoApi } from './mock-services.js';
import { Conversation, ROLES, toMarkdown, textToPdf } from './chat.js';
import { SimulatedConnector, TelegramConnector, HttpPollConnector } from './chat-connectors.js';
import { ModelAdapter, transcribeGemini, cleanKey, listModels, keyLinkFor, startOpenRouterAuth, finishOpenRouterAuth } from './model-adapter.js';

const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids); return n;
};

/* ---------- settings (BYOK vault) ---------- */
const settings = {
  get provider() { return localStorage.getItem('2dev:provider') || 'gemini'; },
  get model() { return localStorage.getItem('2dev:model') || ''; },
  get baseUrl() { return localStorage.getItem('2dev:base') || ''; },
  get gid() { return localStorage.getItem('2dev:gid') || ''; },
  get mid() { return localStorage.getItem('2dev:mid') || ''; },
  get apiKey() { return sessionStorage.getItem('2dev:key') || ''; }
};

const tokenCache = {};
async function cachedToken(name, fetcher) {
  const c = tokenCache[name];
  if (c && c.exp > Date.now()) return c.tok;
  const tok = await fetcher();
  tokenCache[name] = { tok, exp: Date.now() + 50 * 60 * 1000 };
  return tok;
}
const gToken = () => cachedToken('google', () => googleToken(settings.gid));
const mToken = () => cachedToken('ms', () => msToken(settings.mid));

const storageDrivers = {};
function makeStorage(name) {
  return storageDrivers[name] ||= ({
    local: () => new LocalStorageDriver(),
    'sim-google': () => new SimulatedCloudDriver('google-drive'),
    'sim-onedrive': () => new SimulatedCloudDriver('onedrive'),
    'google-drive': () => new GoogleDriveDriver(gToken),
    onedrive: () => new OneDriveGraphDriver(mToken)
  })[name]();
}
const taskDrivers = {};
function makeTasks(name) {
  return taskDrivers[name] ||= ({
    local: () => new LocalTaskDriver(),
    google: () => new GoogleTasksDriver(gToken),
    microsoft: () => new MicrosoftToDoDriver(mToken),
    // Mock data: the real drivers against an in-memory service, so no account or network is needed.
    'mock-google': () => new GoogleTasksDriver(async () => 'mock-token', mockGoogleTasksApi().fetch),
    'mock-microsoft': () => new MicrosoftToDoDriver(async () => 'mock-token', mockToDoApi().fetch)
  })[name]();
}

/* ---------- state ---------- */
const state = {
  driverName: 'local', cur: null, notes: [], envCache: {}, turns: [], pending: null,
  pins: JSON.parse(localStorage.getItem('2dev:pins') || '{}')
};
const driver = () => makeStorage(state.driverName);
const driverLabel = () => ({ local: 'local', 'sim-google': 'google-drive', 'sim-onedrive': 'onedrive' }[state.driverName] || state.driverName);

function status(msg, bad = false) {
  const s = $('status'); s.textContent = msg; s.style.color = bad ? 'var(--bad)' : '';
}
async function guard(fn) {
  try { return await fn(); } catch (e) { console.error(e); status(e.message || String(e), true); }
}

/* ---------- vault ---------- */
async function refreshNotes() {
  state.notes = await driver().listNotes();
  for (const n of state.notes) if (n.env) state.envCache[n.fileId] = n.env;
  const ul = $('noteList'); ul.replaceChildren();
  for (const n of state.notes) {
    const env = state.envCache[n.fileId];
    const depth = env ? env.lineage.rehashDepth : null;
    const li = el('li', { className: state.cur?.fileId === n.fileId ? 'sel' : '' },
      el('span', { textContent: env?.title || n.title }),
      el('span', { className: 'muted', textContent: depth === null ? '' : `${depth}x` }));
    li.onclick = () => guard(() => openNote(n.fileId));
    ul.append(li);
  }
  updateGauge();
}

async function openNote(fileId) {
  const { envelope, etag } = await driver().loadNote(fileId);
  state.cur = { fileId, envelope, etag };
  state.envCache[fileId] = envelope;
  $('titleInput').value = envelope.title;
  $('editor').value = envelope.bodyMarkdown;
  await renderAll();
  await refreshNotes();
  await refreshVersions();
  status(`Opened ${envelope.title} (ETag ${etag})`);
}

async function createRoot() {
  const title = prompt('Title for new 0x Canonical Root', 'Untitled note');
  if (!title) return;
  const env = await newRootEnvelope(title, `# ${title}\n\n`, driverLabel());
  const r = await driver().saveNewBranch(env);
  await openNote(r.fileId);
}

/* ---------- pins / gauge ---------- */
function isPinned(fileId, env) {
  return fileId in state.pins ? state.pins[fileId] : !!env?.contextBudget?.pinInContext;
}
function anchorTokens() {
  let total = 0;
  for (const [fileId, env] of Object.entries(state.envCache)) {
    if (!isPinned(fileId, env)) continue;
    total += state.cur?.fileId === fileId ? estimateTokens($('editor').value) : env.contextBudget.estimatedTokens;
  }
  return total;
}
const conv = new Conversation();
const turnTokens = () => conv.tokens(estimateTokens);

function updateGauge() {
  const limit = +$('limitSel').value, a = anchorTokens(), t = turnTokens(), used = a + t;
  $('gAnchor').style.width = Math.min(100, (a / limit) * 100) + '%';
  $('gTurns').style.width = Math.min(100 - Math.min(100, (a / limit) * 100), (t / limit) * 100) + '%';
  $('gauge').classList.toggle('over', used > limit);
  $('aTok').textContent = a.toLocaleString();
  $('tTok').textContent = t.toLocaleString();
  $('gaugeText').textContent = `${used.toLocaleString()} / ${limit.toLocaleString()} tokens (${((used / limit) * 100).toFixed(1)}%)`;
  if (state.cur) $('pinToggle').checked = isPinned(state.cur.fileId, state.cur.envelope);
}

function savePins() { localStorage.setItem('2dev:pins', JSON.stringify(state.pins)); }

/* ---------- render ---------- */
async function renderAll() {
  const cur = state.cur;
  const depth = cur?.envelope.lineage.rehashDepth ?? 0;
  $('depthBadge').textContent = cur ? `${depth}x` : '';
  $('depthBadge').className = 'badge' + (depth >= 3 ? ' drift' : '');
  $('driftNote').textContent = depth >= 3 ? 'Drift warning: rehashDepth ≥ 3 ("JPEGing the JPEG"). Re-anchor to the 0x root.' : '';
  renderPreview();
  if (cur) {
    const view = { ...cur.envelope }; delete view.bodyMarkdown;
    $('envView').textContent = JSON.stringify({ ...view, bodyMarkdown: '(see editor)' }, null, 2);
  } else $('envView').textContent = '';
  updateGauge();
}
function renderPreview() {
  $('preview').innerHTML = renderMarkdown($('editor').value); // escaped by renderMarkdown
  applyDriftHighlight($('preview'), state.cur?.envelope.lineage.rehashDepth ?? 0);
}

async function refreshVersions() {
  const ul = $('versionList'); ul.replaceChildren();
  if (!state.cur) return;
  const vs = await driver().listVersions(state.cur.fileId);
  for (const v of vs) {
    const li = el('li', {},
      el('span', { textContent: `#${v.id} ${new Date(v.at).toLocaleString()}` }),
      el('span', { className: 'muted', textContent: v.keepForever ? 'pinned' : '' }));
    li.onclick = () => guard(() => previewVersion(v.id));
    ul.append(li);
  }
}

/* ---------- diff modal ---------- */
function showDiff({ title, msg, leftT, rightT, left, right, buttons }) {
  $('diffTitle').textContent = title; $('diffMsg').textContent = msg;
  $('diffLeftT').textContent = leftT; $('diffRightT').textContent = rightT;
  const L = $('diffLeft'), R = $('diffRight'); L.replaceChildren(); R.replaceChildren();
  for (const d of diffLines(left, right)) {
    if (d.t !== 'add') L.append(el('span', { className: d.t, textContent: d.s || ' ' }));
    if (d.t !== 'del') R.append(el('span', { className: d.t, textContent: d.s || ' ' }));
  }
  const bar = $('diffBtns'); bar.replaceChildren();
  for (const b of buttons) {
    const btn = el('button', { className: b.cls || '', textContent: b.label });
    btn.onclick = async () => { $('diffModal').close(); if (b.fn) await guard(b.fn); };
    bar.append(btn);
  }
  $('diffModal').showModal();
}

/* ---------- write governance ---------- */
async function commitBranch(body) {
  const env = await branchEnvelope(state.cur.envelope, body, driverLabel());
  const r = await driver().saveNewBranch(env);
  status(`Saved branch ${env.lineage.rehashDepth}x`);
  await openNote(r.fileId);
}

async function commitOverwrite(body, force = false) {
  const draft = await finalize({ ...structuredClone(state.cur.envelope), title: titleFrom(body), bodyMarkdown: body });
  const d = driver();
  try {
    const r = force ? await d.forceOverwrite(state.cur.fileId, draft) : await d.casOverwrite(state.cur.fileId, draft, state.cur.etag);
    status(`Overwrote with CAS (new ETag ${r.etag})`);
    await openNote(state.cur.fileId);
  } catch (e) {
    if (!(e instanceof ConflictError)) throw e;
    showDiff({
      title: '412 Precondition Failed — remote changed',
      msg: `Remote ETag is now ${e.remoteETag}; yours was ${state.cur.etag}. Nothing was written.`,
      leftT: 'Remote (current)', rightT: 'Your write',
      left: e.remoteEnvelope.bodyMarkdown, right: body,
      buttons: [
        { label: 'Save as new branch (+1x)', cls: 'primary', fn: () => commitBranch(body) },
        { label: 'Force overwrite', cls: 'danger', fn: () => commitOverwrite(body, true) },
        { label: 'Cancel' }
      ]
    });
  }
}

function proposeWrite(body, source) {
  if (!state.cur) return status('Open or create a note first', true);
  showDiff({
    title: `Review write (${source})`,
    msg: 'Default is a new branch. Overwrite checks the remote ETag (If-Match / version) first.',
    leftT: 'Before (stored)', rightT: 'After (proposed)',
    left: state.cur.envelope.bodyMarkdown, right: body,
    buttons: [
      { label: `Save as new branch (${state.cur.envelope.lineage.rehashDepth + 1}x)`, cls: 'primary', fn: () => commitBranch(body) },
      { label: 'CAS overwrite', cls: 'danger', fn: () => commitOverwrite(body) },
      { label: 'Cancel' }
    ]
  });
}

async function previewVersion(versionId) {
  const env = await driver().loadVersion(state.cur.fileId, versionId);
  showDiff({
    title: `Version #${versionId}`, msg: 'Restoring creates a new head version.',
    leftT: 'Current', rightT: `Version #${versionId}`,
    left: state.cur.envelope.bodyMarkdown, right: env.bodyMarkdown,
    buttons: [
      { label: 'Restore', cls: 'primary', fn: async () => { await driver().restoreVersion(state.cur.fileId, versionId); await openNote(state.cur.fileId); } },
      { label: 'Close' }
    ]
  });
}

/* ---------- assistant ---------- */
function systemPrompt() {
  const anchors = Object.entries(state.envCache).filter(([f, e]) => isPinned(f, e))
    .map(([f, e]) => `## ${e.title}\n${state.cur?.fileId === f ? $('editor').value : e.bodyMarkdown}`);
  return 'You are a writing assistant. Pinned canonical anchors follow.\n\n' + anchors.join('\n\n');
}

const modelCfg = () => ({ provider: settings.provider, apiKey: settings.apiKey, model: settings.model, baseUrl: settings.baseUrl, oauthToken: sessionStorage.getItem('2dev:gtoken') || '' });
let connector = null, editingId = null;

function renderChat() {
  const box = $('chat'); box.replaceChildren();
  for (const m of conv.messages) {
    const head = el('div', { className: 'mhead' }, el('strong', { textContent: ROLES[m.role] + (m.draft ? ' (draft)' : '') }));
    if (m.revisions.length > 1) {
      const prev = el('button', { textContent: '‹', title: 'Older version', disabled: m.rev === 0 });
      const next = el('button', { textContent: '›', title: 'Newer version', disabled: m.rev === m.revisions.length - 1 });
      prev.onclick = () => { conv.selectRevision(m.id, m.rev - 1); renderChat(); };
      next.onclick = () => { conv.selectRevision(m.id, m.rev + 1); renderChat(); };
      head.append(prev, el('span', { className: 'muted', textContent: `v${m.rev + 1}/${m.revisions.length}` }), next);
    }
    const edit = el('button', { textContent: 'Edit', title: 'Revise this message' });
    edit.onclick = () => { editingId = m.id; renderChat(); };
    head.append(edit);
    if (m.role === 'ai' && m.draft && connector && m.thread) {
      const sendBtn = el('button', { className: 'primary', textContent: 'Send to customer' });
      sendBtn.onclick = () => guard(async () => { await connector.send(m.thread, conv.text(m)); m.draft = false; renderChat(); status('Reply sent'); });
      head.append(sendBtn);
    }
    const div = el('div', { className: `msg ${m.role}` }, head);
    if (editingId === m.id) {
      const ta = el('textarea', { value: conv.text(m), rows: 3 });
      const save = el('button', { className: 'primary', textContent: 'Save revision' });
      const cancel = el('button', { textContent: 'Cancel' });
      cancel.onclick = () => { editingId = null; renderChat(); };
      save.onclick = () => guard(async () => {
        const t = ta.value.trim(); if (!t) return;
        conv.revise(m.id, t); editingId = null; renderChat(); updateGauge();
        if (m.role === 'user' || m.role === 'customer') await generate(m.thread);
      });
      div.append(ta, el('div', { className: 'row' }, save, cancel));
    } else div.append(el('div', { textContent: conv.text(m) }));
    box.append(div);
  }
  box.scrollTop = box.scrollHeight;
}

async function generate(thread) {
  const limit = +$('limitSel').value;
  let dropped = 0;
  while (anchorTokens() + turnTokens() > limit && conv.messages.length > 1) { conv.messages.shift(); dropped++; }
  if (dropped) status(`Context full: evicted ${dropped} oldest turn(s) (FIFO). Pinned anchors are never evicted.`, true);
  updateGauge(); status('Thinking…');
  const reply = await new ModelAdapter(modelCfg()).send([{ role: 'system', content: systemPrompt() }, ...conv.toModelMessages()]);
  conv.add('ai', reply, thread ? { thread, draft: true } : {});
  state.pending = reply; renderChat(); renderGate(); updateGauge(); status('Done');
}

async function send() {
  const text = $('chatInput').value.trim(); if (!text) return;
  $('chatInput').value = '';
  if ($('sendAs').value === 'human') {
    if (!connector) return status('Connect a chat system first', true);
    const last = [...conv.messages].reverse().find(m => m.thread);
    if (!last) return status('No customer thread yet', true);
    await connector.send(last.thread, text);
    conv.add('human', text, { thread: last.thread }); renderChat(); updateGauge(); return;
  }
  conv.add('user', text); renderChat();
  await generate();
}

function onInbound({ threadId, from, text }) {
  conv.add('customer', text, { thread: threadId, from }); renderChat();
  guard(() => generate(threadId));
}

function connect() {
  connector?.stop();
  const type = $('connType').value, cfg = $('connCfg').value.trim();
  if (type === 'none') { connector = null; renderChat(); return status('Disconnected'); }
  if (type === 'sim') connector = new SimulatedConnector();
  else if (type === 'telegram') connector = new TelegramConnector(cleanKey(cfg));
  else { const [pollUrl, sendUrl] = cfg.split('|').map(x => x.trim()); connector = new HttpPollConnector({ pollUrl, sendUrl }); }
  connector.start(onInbound);
  $('simCustBtn').hidden = type !== 'sim';
  status(`Connected: ${type}`); renderChat();
}

function download(name, data, type) {
  const a = el('a', { href: URL.createObjectURL(new Blob([data], { type })), download: name });
  document.body.append(a); a.click(); a.remove();
}
function exportAs(kind, what) {
  const text = what === 'chat' ? toMarkdown(conv, 'Conversation') : $('editor').value;
  const base = what === 'chat' ? 'conversation' : (state.cur?.envelope.title || 'note').replace(/\W+/g, '-');
  if (kind === 'md') download(`${base}.md`, text, 'text/markdown');
  else download(`${base}.pdf`, textToPdf(text, { title: base }), 'application/pdf');
}

/* chat microphone: default = browser speech; a chosen device = record it and transcribe with Gemini */
let chatRec, chatSR;
async function loadMics() {
  try {
    (await navigator.mediaDevices.getUserMedia({ audio: true })).getTracks().forEach(t => t.stop());
    const devs = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput');
    $('micSel').replaceChildren(el('option', { value: '', textContent: 'Default (browser speech)' }),
      ...devs.map(d => el('option', { value: d.deviceId, textContent: d.label || 'Microphone' })));
  } catch (e) { status('Microphone access denied or unavailable', true); }
}
async function toggleChatMic() {
  const btn = $('chatMic');
  if (chatRec || chatSR) { (chatRec || chatSR).stop(); return; }
  const dev = $('micSel').value;
  if (!dev) {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return status('Speech recognition unsupported; pick a microphone to use Gemini transcription', true);
    chatSR = new SR(); chatSR.interimResults = false; chatSR.continuous = true;
    chatSR.onresult = e => { for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) $('chatInput').value += ($('chatInput').value ? ' ' : '') + e.results[i][0].transcript.trim(); };
    chatSR.onend = () => { chatSR = null; btn.setAttribute('aria-pressed', 'false'); };
    chatSR.onerror = e => status('Speech error: ' + e.error, true);
    chatSR.start(); btn.setAttribute('aria-pressed', 'true'); return;
  }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: dev } } });
  const chunks = []; chatRec = new MediaRecorder(stream);
  chatRec.ondataavailable = e => chunks.push(e.data);
  chatRec.onstop = () => guard(async () => {
    stream.getTracks().forEach(t => t.stop()); chatRec = null; btn.setAttribute('aria-pressed', 'false');
    const blob = new Blob(chunks, { type: chunks[0]?.type || 'audio/webm' });
    const bytes = new Uint8Array(await blob.arrayBuffer()); let bin = '';
    for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
    status('Transcribing…');
    const t = await transcribeGemini(modelCfg(), btoa(bin), blob.type.split(';')[0]);
    $('chatInput').value += ($('chatInput').value ? ' ' : '') + t; status('Transcribed');
  });
  chatRec.start(); btn.setAttribute('aria-pressed', 'true');
}

function renderGate() {
  const g = $('gate'); g.replaceChildren();
  if (!state.pending) { g.textContent = 'No pending AI write.'; return; }
  const review = el('button', { className: 'primary', textContent: 'Review as note write' });
  review.onclick = () => proposeWrite(state.pending, 'AI synthesis');
  const reject = el('button', { textContent: 'Reject' });
  reject.onclick = () => { state.pending = null; renderGate(); };
  g.append(el('div', { textContent: `AI proposes replacing the note body (${estimateTokens(state.pending)} tokens). Nothing is written without approval.` }),
    el('div', { className: 'gate-actions' }, review, reject));
}

/* ---------- tasks ---------- */
async function refreshTasks() {
  const ul = $('taskList'); ul.replaceChildren();
  const d = makeTasks($('taskDriverSel').value);
  for (const t of await d.listTasks()) {
    const li = el('li', {}, el('span', { textContent: `${t.title}${t.dueDate ? ' · ' + t.dueDate : ''}` }));
    const done = el('button', { textContent: '✓' });
    done.onclick = ev => { ev.stopPropagation(); guard(async () => { await d.completeTask(t.id); await refreshTasks(); }); };
    li.append(done); ul.append(li);
  }
}

/* ---------- voice ---------- */
let rec;
function toggleMic() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) return status('Speech recognition is not supported in this browser', true);
  if (rec) { rec.stop(); return; }
  rec = new SR(); rec.continuous = true; rec.interimResults = true;
  rec.onresult = e => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) {
        const ed = $('editor');
        ed.value += (ed.value && !ed.value.endsWith('\n') ? ' ' : '') + r[0].transcript.trim();
        onEdit();
      } else interim += r[0].transcript;
    }
    $('voiceText').textContent = interim || 'Listening…';
  };
  rec.onend = () => { rec = null; $('micBtn').setAttribute('aria-pressed', 'false'); $('voiceText').textContent = 'Speech appends to the current note.'; };
  rec.onerror = e => status('Speech error: ' + e.error, true);
  rec.start(); $('micBtn').setAttribute('aria-pressed', 'true');
}

/* ---------- wiring ---------- */
let t;
function onEdit() { clearTimeout(t); t = setTimeout(() => { renderPreview(); updateGauge(); }, 150); }

function bind() {
  $('driverSel').onchange = e => guard(async () => {
    state.driverName = e.target.value; state.cur = null; state.envCache = {};
    $('editor').value = ''; $('titleInput').value = ''; $('versionList').replaceChildren();
    $('simEditBtn').disabled = false;
    await renderAll(); await refreshNotes();
    status(`Switched to ${e.target.value}`);
  });
  $('newBtn').onclick = () => guard(createRoot);
  $('editor').oninput = onEdit;
  $('limitSel').onchange = updateGauge;
  $('pinToggle').onchange = e => {
    if (!state.cur) return;
    state.pins[state.cur.fileId] = e.target.checked; savePins(); updateGauge();
  };
  $('pruneBtn').onclick = () => { conv.clear(); renderChat(); updateGauge(); status('Rolling turns pruned'); };
  $('reanchorBtn').onclick = () => guard(async () => {
    if (!state.cur) return;
    const rootId = state.cur.envelope.lineage.canonicalRootId;
    const rootEntry = state.notes.find(n => (state.envCache[n.fileId]?.id) === rootId);
    if (!rootEntry) return status('0x root not found in this storage driver', true);
    for (const f of Object.keys(state.envCache)) state.pins[f] = f === rootEntry.fileId;
    savePins(); conv.clear(); renderChat();
    await openNote(rootEntry.fileId);
    status('Re-anchored to 0x root; turns cleared');
  });
  $('saveBranchBtn').onclick = () => guard(async () => {
    if (!state.cur) return status('Open or create a note first', true);
    await commitBranch($('editor').value);
  });
  $('overwriteBtn').onclick = () => proposeWrite($('editor').value, 'manual edit');
  $('simEditBtn').onclick = () => guard(async () => {
    const d = driver();
    if (!state.cur || !d.remoteEdit) return status('Open a note on Local or Simulator storage first', true);
    const r = await d.remoteEdit(state.cur.fileId);
    status(`Remote edited elsewhere → ETag now ${r.etag}. Your next overwrite will conflict.`);
  });
  $('chatMic').onclick = () => guard(toggleChatMic);
  $('micSel').onfocus = () => guard(loadMics);
  $('connType').onchange = () => { $('connCfg').hidden = !['telegram', 'http'].includes($('connType').value); };
  $('connBtn').onclick = () => guard(async () => connect());
  $('simCustBtn').onclick = () => connector?.inject?.(prompt('Customer message', 'Hi, where is my order?') || '');
  $('expChatMd').onclick = () => exportAs('md', 'chat'); $('expChatPdf').onclick = () => exportAs('pdf', 'chat');
  $('expNoteMd').onclick = () => exportAs('md', 'note'); $('expNotePdf').onclick = () => exportAs('pdf', 'note');
  $('sendBtn').onclick = () => guard(send);
  $('chatInput').onkeydown = e => { if (e.key === 'Enter') guard(send); };
  $('micBtn').onclick = toggleMic;
  $('taskDriverSel').onchange = () => guard(refreshTasks);
  $('taskAdd').onclick = () => guard(async () => {
    const title = $('taskTitle').value.trim(); if (!title) return;
    await makeTasks($('taskDriverSel').value).createTask({
      title, notes: state.cur ? `Linked artefact: ${state.cur.envelope.id}` : '', dueDate: $('taskDue').value || null
    });
    $('taskTitle').value = ''; await refreshTasks();
  });
  $('settingsBtn').onclick = () => {
    $('provSel').value = settings.provider; $('modelIn').value = settings.model; $('baseIn').value = settings.baseUrl;
    $('keyIn').value = settings.apiKey; $('gidIn').value = settings.gid; $('midIn').value = settings.mid;
    refreshLink(); $('settingsModal').showModal();
  };
  const refreshLink = () => {
    const l = keyLinkFor($('provSel').value, $('baseIn').value);
    $('keyLink').textContent = l.label; $('keyLink').href = l.url;
  };
  $('provSel').onchange = $('baseIn').oninput = refreshLink;
  $('loadModelsBtn').onclick = () => guard(async () => {
    const ids = await listModels({ provider: $('provSel').value, apiKey: $('keyIn').value, baseUrl: $('baseIn').value.trim() });
    $('modelList').replaceChildren(...ids.map(id => el('option', { value: id })));
    status(`Loaded ${ids.length} models; pick one in the Model field`);
  });
  $('gSignBtn').onclick = () => guard(async () => {
    const tok = await googleToken($('gidIn').value.trim() || settings.gid, 'https://www.googleapis.com/auth/generative-language.retriever');
    sessionStorage.setItem('2dev:gtoken', tok); $('provSel').value = 'gemini'; refreshLink();
    status('Signed in with Google; token held in sessionStorage (expires in about 1 hour)');
  });
  $('orBtn').onclick = () => guard(startOpenRouterAuth);
  $('settingsClose').onclick = () => { try { cleanKey($('keyIn').value); } catch (e) { return status(e.message, true); }

    localStorage.setItem('2dev:provider', $('provSel').value); localStorage.setItem('2dev:model', $('modelIn').value.trim());
    localStorage.setItem('2dev:base', $('baseIn').value.trim()); localStorage.setItem('2dev:gid', $('gidIn').value.trim());
    localStorage.setItem('2dev:mid', $('midIn').value.trim()); sessionStorage.setItem('2dev:key', cleanKey($('keyIn').value));
    $('settingsModal').close(); status('Settings saved');
  };
}

bind();
guard(async () => {
  const key = await finishOpenRouterAuth();
  if (!key) return;
  sessionStorage.setItem('2dev:key', key);
  localStorage.setItem('2dev:provider', 'openai');
  localStorage.setItem('2dev:base', 'https://openrouter.ai/api/v1');
  if (!settings.model || !settings.model.includes('/')) localStorage.setItem('2dev:model', 'openai/gpt-4o-mini');
  status('OpenRouter key received (kept in sessionStorage)');
});
guard(async () => { await refreshNotes(); await refreshTasks(); await renderAll(); renderGate(); });
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
