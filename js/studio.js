// 2Dev Studio: chat workspace whose integrations are all drivers behind a permission-gated ConnectorManager.
import { SecureVault, MIN_PASSPHRASE, PIN_LENGTH, MAX_PIN_FAILS } from './securevault.js';
import { vendorLogo, CATEGORY_ICONS } from './icons.js';
import { ConnectorManager, CATEGORIES, googleSignInScopes } from './connectors.js';
import { googleToken } from './storage-driver.js';
import { saveDriveFiles, listDriveFiles } from './offline.js';
import { highlight, detectFormat } from './highlight.js';
import { md, esc } from './markdown.js';
import { readAttachments, pastedImageFiles, toDataUrl, dataUrlPart, toPart, chipsHtml, imagesHtml, acceptsMedia, dropUnaccepted } from './attachments.js';
import { formatOf, previewHtml, attachmentsHtml, youtubeHtml } from './preview.js';
import { downloadAsset, GuardError } from './http-guard.js';
import { emailsText } from './email.js';
import { sealBackup, openBackup, collectSettings, applySettings, backupFileName, MIN_BACKUP_PASSPHRASE } from './backup.js';
import { PLATFORMS, formatFor } from './platform-format.js';
import { initMarkup } from './markup.js';
import { diffHtml } from './diff.js';
import { loadChat, saveChat } from './chat-store.js';
import { initFileBrowser, SOURCES } from './file-browser.js';
import { isChatModel, modelInfo, settingsFor, estimateCost, fmtUsd, fmtTokens, SUGGESTED, PRICING_LINKS } from './models.js';

const $ = (id) => document.getElementById(id);
const vault = new SecureVault();
const mgr = new ConnectorManager({ vault });
const LEGACY_KEY = '2dev_proto05_byok_key';
const PREFS_KEY = '2dev:prefs:v1';
const REASONS = {
  'not-connected': 'Not connected: add credentials in Connections',
  disabled: 'Connector is switched off',
  offline: 'You are offline',
  'not-granted': 'Permission not granted in Connections',
  'provider-denied': 'The key itself lacks this scope'
};
const SYSTEM = 'You are a concise, technical engineering collaborator. Format replies in Markdown.';
const prefs = (() => { try { return JSON.parse(localStorage.getItem(PREFS_KEY)) || {}; } catch { return {}; } })();
const savePrefs = () => { try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* ignore */ } };

const state = {
  busy: false, abort: null,
  history: [],        // [{id, role, text, parts, pinned, files}]
  files: [],          // current context files [{name, mime, data(base64)|text, isImage}]
  pinnedId: null, nextId: 1
};

/* ---------- In-app confirm / prompt (replaces the browser's own pop-ups) ---------- */
// Resolves true/false, or with input: the entered string / null when cancelled.
function ask(message, { input = false, value = '', ok = 'OK' } = {}) {
  return new Promise((res) => {
    const d = $('ask-dlg'), i = $('ask-input');
    $('ask-msg').textContent = message; $('ask-ok').textContent = ok;
    i.hidden = !input; i.value = value;
    d.returnValue = '';
    d.onclose = () => res(d.returnValue === 'ok' ? (input ? i.value : true) : (input ? null : false));
    d.showModal(); (input ? i : $('ask-ok')).focus();
  });
}
$('ask-cancel').onclick = () => $('ask-dlg').close('');

/* ---------- Message rendering ---------- */
const time = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
function actionsHtml(m) {
  return `<div class="flex flex-wrap gap-1 pt-1">
    <button class="act" data-a="copy">Copy</button>
    ${m.role === 'model' ? `<button class="act ${m.pinned ? 'on' : ''}" data-a="pin" title="Open in the file editor">${m.pinned ? '✎ Editing' : '✎ Edit'}</button>` : ''}
    <button class="act" data-a="export">Export</button>
    ${m.role === 'model' ? `<select class="act" data-fmt aria-label="Format this reply for another platform"><option value="">Format for…</option>${Object.entries(PLATFORMS).map(([id, p]) => `<option value="${id}">${p.label}</option>`).join('')}</select>` : ''}
    <button class="act" data-a="reset" title="End context here and revert files to this point">↺ Reset here</button>
  </div>`;
}
const ico = (d) => `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICONS = {
  copy: ico('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 012-2h9"/>'),
  export: ico('<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>'),
  del: ico('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>'),
  info: ico('<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.01"/>')
};
// Two overlapping pages, one removed (red) and one added (green).
const DIFF_ICON = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="inline-block align-[-2px]"><rect x="3" y="3" width="11" height="14" rx="2" stroke="#f87171"/><path d="M6 10h5" stroke="#f87171"/><rect x="10" y="7" width="11" height="14" rx="2" stroke="#4ade80" fill="#1e293b"/><path d="M13 14h5M15.5 11.5v5" stroke="#4ade80"/></svg>';
const iconBtn = (a, title, on) => `<button class="act ${on ? 'on' : ''}" data-a="${a}" title="${title}" aria-label="${title}">${ICONS[a === 'dinfo' ? 'info' : a === 'ddel' ? 'del' : a]}</button>`;
function docActionsHtml(m) {
  return `<div class="flex flex-wrap gap-1 pt-1">${iconBtn('copy', 'Copy')}${iconBtn('export', 'Export')}${iconBtn('dinfo', 'Info', m.showMeta)}${iconBtn('ddel', 'Delete document')}
    <button class="act on" data-a="pin" title="Leave single document mode">📄 ✓</button></div>`;
}
// Pinned box: every AI reply (or manual edit) becomes a new version; older versions stay viewable.
const vers = (m) => (m.versions ||= [{ text: m.text, time: m.time, by: m.by, prompt: m.lastPrompt || '' }]);
function addVersion(m, text, by, prompt) {
  vers(m).push({ text, time: time(), by, prompt: prompt || '' });
  Object.assign(m, { vi: undefined, text, parts: [{ text }], time: time(), by });
}
const shownText = (m) => m.pinned ? vers(m)[m.vi ?? vers(m).length - 1].text : m.text;
// Raw or rendered Markdown, HTML (sandboxed iframe) or a single code block, with syntax colouring in code mode.
function fileBody(text, code) {
  if (!text) return '<span class="text-slate-500">Empty: edit it, or ask the AI to write here.</span>';
  const f = detectFormat(text);
  if (code) return `<pre class="code-view">${highlight(f.source, f.lang)}</pre>`;
  if (f.kind === 'html') return `<iframe sandbox="allow-scripts" class="w-full h-96 bg-white rounded-xl border border-slate-700" srcdoc="${esc(f.source)}"></iframe>`;
  if (f.kind === 'code') return `<pre class="code-view">${highlight(f.source, f.lang)}</pre>`;
  return `<div class="md-render text-sm text-slate-100">${md(f.source)}</div>`;
}
function pinnedHtml(m) {
  const vs = vers(m), vi = m.vi ?? vs.length - 1, v = vs[vi], latest = vi === vs.length - 1, fmt = detectFormat(v.text);
  const body = m.editing
    ? `<textarea data-draft class="fld !font-sans !text-sm" rows="10">${esc(m.draft ?? v.text)}</textarea><div class="flex gap-2"><button class="act on" data-a="vsave">Save as new version</button><button class="act" data-a="vcancel">Cancel</button></div>`
    : m.json ? `<pre class="font-mono text-[11px] text-emerald-300 bg-[#05080f] border border-slate-800 rounded-xl p-3 max-h-72 overflow-auto whitespace-pre-wrap">${esc(JSON.stringify({ current: vi + 1, versions: vs.map((x, i) => ({ version: i + 1, ...x })) }, null, 2))}</pre>`
    : m.diff && vi > 0 ? diffHtml(vs[vi - 1].text, v.text)
    : fileBody(v.text, m.code);
  return `<div class="flex flex-wrap items-center gap-1.5"><span class="text-[11px] font-mono text-amber-300" title="Single document mode: later chat turns are condensed into this box">📄 Document · ${fmt.kind === 'html' ? 'HTML' : fmt.kind === 'code' ? esc(fmt.lang.toUpperCase()) : 'Markdown'}</span>
      <button class="act" data-a="vback" ${vi > 0 ? '' : 'disabled'} title="Previous version">◀ Back</button><span class="text-[10px] font-mono text-slate-400">v${vi + 1}/${vs.length}</span><button class="act" data-a="vfwd" ${latest ? 'disabled' : ''} title="Next version">▶</button>
      <div class="flex-1"></div><button class="act ${m.diff && vi > 0 ? 'on' : ''}" data-a="vdiff" ${vi > 0 ? '' : 'disabled'} aria-pressed="${!!(m.diff && vi > 0)}" title="Show what changed from the previous version: added in green, removed in red">${DIFF_ICON} Diff</button><button class="act ${m.code ? 'on' : ''}" data-a="vcode" title="Toggle between rendered view and highlighted source">&lt;/&gt; Code</button><button class="act ${m.json ? 'on' : ''}" data-a="vjson" title="Show all versions as JSON">{ } JSON</button><button class="act" data-a="vedit">✎ Edit</button></div>
    ${latest ? '' : `<div class="text-[11px] text-amber-200 bg-amber-500/10 border border-amber-500/30 rounded-lg px-2 py-1 flex items-center gap-2">Viewing an older version <button class="act" data-a="vrestore">↩ Restore as new version</button></div>`}
    ${body}
    ${m.showMeta ? `<div class="text-[10px] font-mono text-emerald-400/80">${esc((v.by || 'AI').toUpperCase())} · ${v.time}${v.prompt ? ` · “${esc(v.prompt.slice(0, 60))}”` : ''}</div>` : ''}`;
}
function bubbleEl(m) {
  const el = document.createElement('div');
  el.dataset.id = m.id;
  const imgs = imagesHtml(m.images);
  if (m.role === 'user') {
    el.className = 'self-end max-w-[88%] bg-sky-500/15 border border-sky-500/35 rounded-2xl rounded-br-sm px-3.5 py-2.5 space-y-1';
    el.innerHTML = `<div class="md-render text-sm text-slate-100">${md(m.text)}${imgs}</div>${youtubeHtml(m.text, m.yt)}
      ${m.filesSnapshot?.length ? `<div class="space-y-1">${attachmentsHtml(m.filesSnapshot, m.view)}</div>` : m.fileNames?.length ? `<div class="text-[10px] font-mono text-sky-300/75">📎 ${esc(m.fileNames.join(', '))}</div>` : ''}
      <div class="text-[10px] font-mono text-sky-300/75 text-right">USER · ${m.time}</div>${actionsHtml(m)}`;
  } else if (m.role === 'model' && m.variants) {
    el.className = 'self-stretch w-full bg-[#1e293b] border border-slate-700 rounded-2xl px-3 py-2.5 space-y-2';
    el.innerHTML = `<div class="text-[10px] font-mono text-slate-400">Compare ${m.variants.length} models · the highlighted answer is what later turns see as context</div>
      <div class="grid gap-2 ${m.variants.length > 1 ? 'md:grid-cols-2' : ''} ${m.variants.length > 2 ? 'xl:grid-cols-3' : ''}">${m.variants.map((v, i) => `
      <div class="min-w-0 rounded-xl border ${m.chosen === i ? 'border-sky-500/60 bg-sky-500/5' : 'border-slate-700'} p-2.5 space-y-1.5">
        <div class="flex items-center gap-1.5">${vendorLogo(v.type, 18)}<div class="min-w-0 flex-1"><div class="text-[11px] font-mono truncate">${esc(v.model)}</div><div class="text-[9px] font-mono text-slate-500 truncate">${esc(v.by)}</div></div></div>
        ${v.error ? `<div class="text-xs text-rose-300 font-mono break-words">${esc(v.error)}</div>` : `<div class="md-render text-sm text-slate-100 break-words">${md(v.text)}</div>`}
        <div class="text-[10px] font-mono text-slate-400">${v.error ? 'failed' : `${v.usage?.in ?? '--'} in / ${v.usage?.out ?? '--'} out · ${v.ms ?? '--'} ms · ${v.cost == null ? 'cost n/a' : '≈ ' + fmtUsd(v.cost)}`}</div>
        ${v.error ? '' : `<div class="flex gap-1"><button class="act ${m.chosen === i ? 'on' : ''}" data-a="usev" data-vi="${i}">${m.chosen === i ? '✓ In context' : 'Use as context'}</button><button class="act" data-a="copyv" data-vi="${i}">Copy</button></div>`}
      </div>`).join('')}</div><div class="text-[10px] font-mono text-emerald-400/80">${m.time}</div>`;
  } else if (m.role === 'model' && m.pinned && !m.variants) {
    el.className = 'self-stretch w-full bg-[#1e293b] border border-amber-500/50 rounded-2xl rounded-bl-sm px-3.5 py-2.5 space-y-1.5';
    el.innerHTML = pinnedHtml(m) + docActionsHtml(m);
  } else if (m.role === 'model') {
    el.className = 'self-start w-full max-w-[94%] bg-[#1e293b] border rounded-2xl rounded-bl-sm px-3.5 py-2.5 space-y-1.5 ' + (m.pinned ? 'border-amber-500/50' : 'border-slate-700');
    el.innerHTML = `${m.pinned && m.lastPrompt ? `<div class="text-[10px] font-mono text-sky-300/80 truncate">↳ ${esc(m.lastPrompt)}</div>` : ''}
      <div class="md-render text-sm text-slate-100">${md(m.text)}</div>${youtubeHtml(m.text, m.yt)}
      <div class="text-[10px] font-mono text-emerald-400/80">${esc((m.by || 'AI').toUpperCase())} · ${m.time}${m.pinned ? ' · live box' : ''}</div>${actionsHtml(m)}`;
  } else if (m.role === 'pending') {
    el.className = 'self-start w-full max-w-[94%] bg-[#1e293b] border border-sky-500/40 rounded-2xl rounded-bl-sm px-3.5 py-2.5 space-y-1.5';
    el.innerHTML = `<div class="flex items-center gap-2 text-xs font-mono text-sky-300"><span class="spin"></span><span>Waiting for ${esc(m.targets)}…</span><span data-elapsed class="text-slate-400">${fmtElapsed(Date.now() - m.started)}</span><div class="flex-1"></div>
      <button class="act ${m.showInfo ? 'on' : ''}" data-a="pinfo" title="Show the payload that was sent" aria-label="Show sent payload">ⓘ</button><button class="act !text-rose-300" data-a="stop" title="Stop waiting">■ Stop</button></div>`;
  } else {
    el.className = 'self-stretch bg-rose-500/15 border border-rose-500/35 rounded-xl px-3.5 py-2.5';
    el.innerHTML = `<div class="text-xs text-rose-200 font-mono">${esc(m.text)}</div><div class="text-[10px] font-mono text-rose-400/80">ERROR · ${m.time}</div>`;
  }
  return el;
}
function renderAll() {
  const log = $('chat-log');
  log.innerHTML = '';
  const visible = state.history.filter((m) => !m.hidden);
  const doc = visible.find((m) => m.id === state.pinnedId && m.role === 'model' && !m.variants);
  const chat = visible.filter((m) => m !== doc);
  if (!chat.length) {
    log.innerHTML = '<div class="my-auto text-center p-4 text-xs text-slate-400">Connect an AI key (top right), then say hi. Use File editor mode to keep one live document instead of a string of replies.</div>';
  }
  chat.forEach((m) => log.appendChild(bubbleEl(m)));
  log.scrollTop = log.scrollHeight;
  // The document lives in its own full-width section below the chat.
  $('doc-section').classList.toggle('hidden', !doc);
  $('doc-body').replaceChildren(...(doc ? [bubbleEl(doc)] : []));
  document.body.classList.toggle('doc-mode', !!doc);
  const nd = $('new-doc');
  nd.textContent = doc ? '💬 Chat mode' : '📄 File editor mode';
  nd.title = doc ? 'Back to chat mode: the document stays in the chat as a normal reply' : 'Switch to file editor mode: one document the AI revises instead of a string of replies';
  renderGauge(); persist();
}
const fmtElapsed = (ms) => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
setInterval(() => document.querySelectorAll('[data-elapsed]').forEach((n) => {
  const m = state.history.find((x) => x.id === +n.closest('[data-id]')?.dataset.id);
  if (m?.started) n.textContent = fmtElapsed(Date.now() - m.started);
}), 500);
// Base64 image data is elided so the payload stays readable.
const payloadView = (o) => JSON.stringify(o, (k, v) => k === 'data' && typeof v === 'string' && v.length > 80 ? `<${v.length} base64 chars>` : v, 2);
// Models known to be text-only cannot take images; unknown models are given the benefit of the doubt.
const canSee = (ai, model) => modelInfo(ai.type, model)?.vision !== false;
const stripImages = (contents) => contents.map((c) => ({ ...c, parts: c.parts.filter((p) => !p.inlineData) })).filter((c) => c.parts.length);
// Screen readers hear changes the eye would catch: errors, files attached or removed.
const announce = (text) => { const n = $('sr-status'); if (n) { n.textContent = ''; setTimeout(() => { n.textContent = text; }, 50); } };
function addError(text) { state.history.push({ id: state.nextId++, role: 'error', text, time: time() }); renderAll(); announce(`Error: ${text}`); }

/* ---------- Message actions ---------- */
function exportMsg(m) {
  const blob = new Blob([`# ${m.role.toUpperCase()} · ${m.time}\n\n${m.text}\n`], { type: 'text/markdown' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = `message-${m.id}.md`; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); return; } catch { /* insecure context or denied: fall back */ }
  const ta = document.createElement('textarea'); ta.value = t; ta.style.cssText = 'position:fixed;opacity:0';
  document.body.appendChild(ta); ta.select();
  try { document.execCommand('copy'); } catch (e) {}
  ta.remove();
}
const openTelemetry = (p) => {
  if (p) $('raw-json').textContent = p;
  $('tele-body').classList.remove('hidden');
  $('tele-body').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
};
const onLogClick = (e) => {
  const btn = e.target.closest('button[data-a]'); if (!btn) return;
  const id = +btn.closest('[data-id]').dataset.id;
  const idx = state.history.findIndex((m) => m.id === id), m = state.history[idx];
  if (btn.dataset.a === 'yt') { // swap the button for the player in place, so the chat does not jump
    (m.yt ||= {})[btn.dataset.yt] = true;
    btn.insertAdjacentHTML('afterend', youtubeHtml(`https://youtu.be/${btn.dataset.yt}`, m.yt)); btn.remove(); return;
  }
  if (btn.dataset.a === 'usev') { const v = m.variants[+btn.dataset.vi]; if (v?.text) { m.text = v.text; m.parts = [{ text: v.text }]; m.by = v.by; m.chosen = +btn.dataset.vi; renderAll(); } }
  else if (btn.dataset.a === 'copyv') { copyText(m.variants[+btn.dataset.vi].text); btn.textContent = 'Copied!'; setTimeout(renderAll, 1000); }
  else if (btn.dataset.a === 'vback') { m.vi = Math.max(0, (m.vi ?? vers(m).length - 1) - 1); renderAll(); }
  else if (btn.dataset.a === 'vfwd') { const n = (m.vi ?? vers(m).length - 1) + 1; m.vi = n >= vers(m).length - 1 ? undefined : n; renderAll(); }
  else if (btn.dataset.a === 'vdiff') { m.diff = !m.diff; m.code = m.json = false; renderAll(); }
  else if (btn.dataset.a === 'vcode') { m.code = !m.code; m.json = m.diff = false; renderAll(); }
  else if (btn.dataset.a === 'dinfo') openTelemetry(m.payload);
  else if (btn.dataset.a === 'ddel') {
    state.history.splice(idx, 1);
    if (state.pinnedId === m.id) state.pinnedId = null;
    renderAll();
  }
  else if (btn.dataset.a === 'stop') state.abort?.abort();
  else if (btn.dataset.a === 'pinfo') openTelemetry(m.payload);
  else if (btn.dataset.a === 'vjson') { m.json = !m.json; renderAll(); }
  else if (btn.dataset.a === 'vedit') { m.editing = true; m.json = false; m.draft = shownText(m); renderAll(); }
  else if (btn.dataset.a === 'vcancel') { m.editing = false; m.draft = undefined; renderAll(); }
  else if (btn.dataset.a === 'vsave') { if (m.draft !== undefined && m.draft !== m.text) addVersion(m, m.draft, 'You', 'manual edit'); m.editing = false; m.draft = undefined; renderAll(); }
  else if (btn.dataset.a === 'vrestore') { addVersion(m, shownText(m), 'You', `restored v${(m.vi ?? 0) + 1}`); renderAll(); }
  else if (btn.dataset.a === 'copy') { copyText(shownText(m)); btn.textContent = 'Copied!'; setTimeout(renderAll, 1000); }
  else if (btn.dataset.a === 'export') exportMsg(m);
  else if (btn.dataset.a === 'pin') {
    const was = m.pinned;
    state.history.forEach((x) => { x.pinned = false; });
    state.pinnedId = null;
    if (!was) { m.pinned = true; state.pinnedId = m.id; vers(m); }
    renderAll();
  } else if (btn.dataset.a === 'reset') {
    if (state.busy) state.abort?.abort();
    state.history = state.history.slice(0, idx + 1);
    // Revert context files to the snapshot taken at this point in the conversation
    const snap = [...state.history].reverse().find((x) => x.filesSnapshot);
    state.files = snap ? snap.filesSnapshot.map((f) => ({ ...f })) : [];
    if (!state.history.some((x) => x.id === state.pinnedId)) state.pinnedId = null;
    renderTray(); renderAll();
  }
};

$('chat-log').addEventListener('click', onLogClick);
// Attachment previews are built when first opened; which ones are open is remembered across re-renders.
$('chat-log').addEventListener('toggle', (e) => {
  const d = e.target; if (!d.matches?.('details[data-pv]')) return;
  const m = state.history.find((x) => x.id === +d.closest('[data-id]')?.dataset.id), f = m?.filesSnapshot?.[+d.dataset.pv]; if (!f) return;
  (m.view ||= {})[d.dataset.pv] = d.open;
  const body = d.querySelector('[data-pv-body]');
  if (d.open && !body.innerHTML) body.innerHTML = previewHtml(f);
}, true);
$('doc-body').addEventListener('click', onLogClick);
const onDraftInput = (e) => {
  if (e.target.dataset.draft === undefined) return;
  const m = state.history.find((x) => x.id === +e.target.closest('[data-id]').dataset.id); if (m) m.draft = e.target.value;
};
$('chat-log').addEventListener('input', onDraftInput);
$('doc-body').addEventListener('input', onDraftInput);
$('new-doc').onclick = () => {
  if (state.pinnedId !== null && state.history.some((x) => x.id === state.pinnedId && !x.variants)) {
    state.history.forEach((x) => { x.pinned = false; }); state.pinnedId = null; renderAll(); return;
  }
  state.history.forEach((x) => { x.pinned = false; });
  const m = { id: state.nextId++, role: 'model', text: '', parts: [{ text: '' }], pinned: true, by: 'You', time: time(), editing: true, draft: '' };
  state.history.push(m); state.pinnedId = m.id; vers(m); renderAll();
};

/* ---------- Composer: rich text -> markdown ---------- */
const editor = $('editor');
function htmlToMd(node) {
  let out = '';
  node.childNodes.forEach((n) => {
    if (n.nodeType === 3) { out += n.textContent; return; }
    if (n.nodeType !== 1) return;
    const tag = n.tagName.toLowerCase(), inner = () => htmlToMd(n);
    if (tag === 'b' || tag === 'strong') out += `**${inner()}**`;
    else if (tag === 'i' || tag === 'em') out += `*${inner()}*`;
    else if (tag === 'code') out += '`' + inner() + '`';
    else if (tag === 'pre') out += '\n```\n' + n.textContent.replace(/\n$/, '') + '\n```\n';
    else if (tag === 'ul') out += '\n' + [...n.children].map((li) => `- ${htmlToMd(li).trim()}`).join('\n') + '\n';
    else if (tag === 'ol') out += '\n' + [...n.children].map((li, i) => `${i + 1}. ${htmlToMd(li).trim()}`).join('\n') + '\n';
    else if (tag === 'br') out += '\n';
    else if (tag === 'img') { /* images collected separately */ }
    else if (tag === 'div' || tag === 'p') out += '\n' + inner() + '\n';
    else out += inner();
  });
  return out;
}
const composerText = () => htmlToMd(editor).replace(/\n{3,}/g, '\n\n').trim();
const composerImages = () => [...editor.querySelectorAll('img')].map((i) => i.src).filter(dataUrlPart);
const hasPayload = () => !!(composerText() || composerImages().length || state.files.length);

function syncSend() {
  const btn = $('btn-send');
  const show = state.busy || hasPayload();
  btn.classList.toggle('hidden', !show);
  btn.classList.toggle('flex', show);
  $('send-icon').textContent = state.busy ? '■' : '➤';
  btn.title = state.busy ? 'Stop' : 'Send';
  btn.className = btn.className.replace(/bg-(sky|rose)-\d+ hover:bg-(sky|rose)-\d+/, state.busy ? 'bg-rose-500 hover:bg-rose-400' : 'bg-sky-500 hover:bg-sky-400');
}
editor.addEventListener('input', syncSend);
editor.addEventListener('paste', (e) => {
  const imgs = pastedImageFiles(e.clipboardData?.items);
  if (imgs.length) {
    e.preventDefault();
    if (targets().length && !targets().some((t) => canSee(t.ai, t.model))) addError('The selected model is text-only: pasted images will not be sent. Choose a vision model.');
    readAttachments(imgs).then(({ items, problems }) => {
      items.forEach((f) => { const img = document.createElement('img'); img.src = toDataUrl(f); img.alt = 'Pasted image'; editor.appendChild(img); });
      problems.forEach(addError);
      if (items.length) announce(`${items.length} image${items.length > 1 ? 's' : ''} pasted`);
      syncSend();
    });
    return;
  }
  // Keep rich formatting but strip scripts/styles by re-inserting as sanitized text-level markup
  const html = e.clipboardData.getData('text/html');
  if (html) {
    e.preventDefault();
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const clean = (n) => {
      if (n.nodeType === 3) return document.createTextNode(n.textContent);
      if (n.nodeType !== 1) return document.createDocumentFragment();
      const t = n.tagName.toLowerCase();
      const frag = document.createDocumentFragment();
      n.childNodes.forEach((c) => frag.appendChild(clean(c)));
      if (['b', 'strong', 'i', 'em', 'code', 'pre', 'ul', 'ol', 'li', 'br', 'p', 'div'].includes(t)) {
        const el = document.createElement(t === 'strong' ? 'b' : t === 'em' ? 'i' : t); el.appendChild(frag); return el;
      }
      return frag;
    };
    const holder = document.createElement('div'); holder.appendChild(clean(doc.body));
    document.execCommand('insertHTML', false, holder.innerHTML);
    syncSend();
  }
});
editor.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); onSendClick(); }
});

document.querySelectorAll('#toolbar .tb').forEach((b) => b.addEventListener('mousedown', (e) => {
  e.preventDefault(); editor.focus();
  const c = b.dataset.cmd;
  if (c === 'code') {
    const sel = getSelection().toString() || 'code';
    document.execCommand('insertHTML', false, `<pre>${esc(sel)}</pre><div><br></div>`);
  } else document.execCommand(c);
  syncSend();
}));
$('btn-format').onclick = () => { const t = $('toolbar'); t.classList.toggle('hidden'); t.classList.toggle('flex'); };
$('btn-expand').onclick = () => {
  const big = editor.style.maxHeight !== '60dvh';
  editor.style.maxHeight = big ? '60dvh' : ''; editor.style.minHeight = big ? '40dvh' : '';
  if (big) { $('toolbar').classList.remove('hidden'); $('toolbar').classList.add('flex'); }
  $('btn-expand').textContent = big ? '⤡' : '⤢';
};

/* ---------- Context files ---------- */
$('btn-attach').onclick = () => $('file-input').click();
async function readFiles(list, into) {
  const { items, problems } = await readAttachments(list);
  into.push(...items);
  problems.forEach(addError);
  if (items.length) announce(`Added ${items.map((f) => f.name).join(', ')}`);
}
// Full preview of one attachment before it is sent. Images can be marked up from here.
let pvFile = null, pvCopies = [];
function openPreview(f) {
  if (!f) return;
  pvFile = f;
  $('pv-title').textContent = f.name; $('pv-kind').textContent = formatOf(f).label;
  $('pv-body').innerHTML = (f.isImage && canMarkUp(f.mime) ? '<div class="mb-2"><button type="button" class="act" data-markup>✎ Mark up</button></div>' : '') + previewHtml(f);
  $('pv-dlg').showModal();
}
// A reply rewritten with another platform's formatting rules (js/platform-format.js), ready to copy.
function openFormatted(platform, text) {
  const p = PLATFORMS[platform], r = formatFor(platform, text);
  pvFile = null; pvCopies = r.messages;
  $('pv-title').textContent = `Formatted for ${p.label}`; $('pv-kind').textContent = '';
  $('pv-body').innerHTML = `<p class="text-[11px] text-slate-400">${esc(p.summary)}</p>${r.notes.map((n) => `<p class="text-[11px] text-amber-300">${esc(n)}</p>`).join('')}`
    + r.messages.map((m, i) => `<div class="space-y-1 mt-2"><div class="flex items-center gap-2 text-[10px] font-mono text-slate-400"><span>${r.messages.length > 1 ? `Message ${i + 1} of ${r.messages.length} · ` : ''}${m.length.toLocaleString('en-GB')} characters</span><button type="button" class="act ml-auto" data-copy="${i}">Copy</button></div><pre class="whitespace-pre-wrap break-words text-xs text-slate-200 bg-[#0f172a] border border-slate-700 rounded-lg p-2 max-h-72 overflow-auto" tabindex="0">${esc(m)}</pre></div>`).join('');
  $('pv-dlg').showModal();
}
$('chat-log').addEventListener('change', (e) => {
  const sel = e.target; if (!sel.matches?.('select[data-fmt]') || !sel.value) return;
  const m = state.history.find((x) => x.id === +sel.closest('[data-id]')?.dataset.id);
  if (m) openFormatted(sel.value, shownText(m));
  sel.value = '';
});
/* ---------- Image mark-up (js/markup.js) ---------- */
const canMarkUp = (mime) => /^image\/(png|jpeg|gif|webp)$/.test(mime || '');
const markup = initMarkup({ dlg: $('mk-dlg'), canvas: $('mk-canvas'), tools: $('mk-tools'), status: $('mk-status'), save: $('mk-save'), cancel: $('mk-cancel'), ask: (msg) => ask(msg, { input: true, ok: 'Add' }) });
$('pv-body').addEventListener('click', async (e) => {
  const copy = e.target.closest('[data-copy]');
  if (copy) { copyText(pvCopies[+copy.dataset.copy]); copy.textContent = 'Copied'; announce('Copied'); return; }
  if (!e.target.closest('[data-markup]') || !pvFile) return;
  const f = pvFile; $('pv-dlg').close();
  const r = await markup.open(toDataUrl(f), f.name).catch((err) => { addError(`Could not open ${f.name} for mark-up: ${err.message}`); return null; });
  if (!r) return;
  Object.assign(f, { data: r.data, mime: r.mime }); // edits the attachment in place, wherever it is listed
  renderTray(); renderCtx(); announce(`Saved mark-up on ${f.name}`);
});
// Pasted pictures in the composer: click one to mark it up.
editor.addEventListener('click', async (e) => {
  const img = e.target.closest?.('img'), part = img && dataUrlPart(img.src);
  if (!part || !canMarkUp(part.inlineData.mimeType)) return;
  const r = await markup.open(img.src, 'pasted image').catch(() => null);
  if (r) { img.src = toDataUrl(r); announce('Saved mark-up on the pasted image'); }
});
$('pv-close').onclick = () => $('pv-dlg').close();
$('pv-dlg').addEventListener('close', () => { $('pv-body').innerHTML = ''; });
// After a chip is removed, keep keyboard focus in the list (or hand it to `fallback` when the list empties).
function removeChip(box, files, i, render, fallback) {
  const [gone] = files.splice(i, 1); render();
  const left = box.querySelectorAll('button');
  (left[Math.min(i, left.length - 1)] || fallback)?.focus();
  if (gone) announce(`Removed ${gone.name}`);
}
$('file-input').onchange = async (e) => { await readFiles(e.target.files, state.files); e.target.value = ''; renderTray(); syncSend(); };

// Persistent context: sent with every request until removed.
const ctxFiles = [];
function renderCtx() {
  $('ctx-list').innerHTML = chipsHtml(ctxFiles, 'data-crm');
  $('ctx-count').textContent = ctxFiles.length ? `· ${ctxFiles.length} file${ctxFiles.length > 1 ? 's' : ''} in context` : '';
  persist();
}
const addCtx = async (list) => { await readFiles(list, ctxFiles); renderCtx(); renderGauge(); };
$('ctx-pick').onclick = () => $('ctx-input').click();
$('ctx-input').onchange = async (e) => { await addCtx(e.target.files); e.target.value = ''; };
$('ctx-list').addEventListener('click', (e) => { if (e.target.dataset.view !== undefined) { openPreview(ctxFiles[+e.target.dataset.view]); return; } const i = e.target.dataset.crm; if (i === undefined) return; removeChip($('ctx-list'), ctxFiles, +i, () => { renderCtx(); renderGauge(); }, $('ctx-pick')); });

/* Browse GitHub, Google Drive and OneDrive in a selectable file tree (js/file-browser.js). */
const MAX_CTX = 200_000;
// Google Docs and Sheets arrive as plain text and CSV under names with no extension: say what they are.
const driveFormat = (mimeType) => (/google-apps\.document$/.test(mimeType || '') ? { format: 'document' } : /google-apps\.spreadsheet$/.test(mimeType || '') ? { format: 'csv' } : {});
const browser = initFileBrowser({
  mgr, box: $('ctx-browse'), esc, reasons: REASONS,
  onAdd: (f) => ctxFiles.push({ name: f.name, mime: 'text/plain', text: String(f.text).slice(0, MAX_CTX), ...driveFormat(f.mimeType) }),
  onDone: () => { renderCtx(); renderGauge(); },
  onError: (msg) => addError(msg),
});
$('ctx-sources').innerHTML = SOURCES.map((x) => `<button type="button" data-src="${x.type}" class="chip">${x.label}</button>`).join('');
function renderSources() {
  $('ctx-sources').querySelectorAll('[data-src]').forEach((b) => {
    const g = mgr.can(b.dataset.src, SOURCES.find((x) => x.type === b.dataset.src).cap);
    b.disabled = !g.ok; b.title = g.ok ? 'Browse and add files' : (REASONS[g.reason] || g.reason);
  });
}
mgr.onChange(renderSources); renderSources();
$('ctx-sources').addEventListener('click', (e) => { const b = e.target.closest('[data-src]'); if (b && !b.disabled) browser.open(b.dataset.src); });

// Add a file by web address. The download is held to the asset guardrails (js/http-guard.js).
$('ctx-url').onclick = async () => {
  const url = (await ask('Web address of a file to add (https only)', { input: true, value: 'https://', ok: 'Add' }))?.trim(); if (!url) return;
  try {
    const a = await downloadAsset((u, o) => fetch(u, o), url);
    await addCtx([new File([a.bytes], a.name, { type: a.type })]);
  } catch (err) {
    addError(err instanceof GuardError ? `Not downloaded: ${err.message}` : `Could not download ${url}. Most sites do not let other web pages read their files (CORS), and addresses that redirect are refused: use the final address. (${err.message})`);
  }
};

const zone = $('ctx-drop');
['dragenter', 'dragover'].forEach((ev) => zone.addEventListener(ev, (e) => { e.preventDefault(); zone.classList.add('border-sky-400'); }));
['dragleave', 'drop'].forEach((ev) => zone.addEventListener(ev, (e) => { e.preventDefault(); zone.classList.remove('border-sky-400'); }));
zone.addEventListener('drop', (e) => addCtx(e.dataTransfer.files));
function renderTray() {
  const t = $('attach-tray');
  t.classList.toggle('hidden', !state.files.length); t.classList.toggle('flex', !!state.files.length);
  t.innerHTML = '<span class="text-[10px] font-mono text-slate-500 self-center">This message only:</span><span role="list" aria-label="Files attached to this message" class="flex flex-wrap gap-2">' + chipsHtml(state.files, 'data-rm') + '</span>';
  syncSend();
}
$('attach-tray').addEventListener('click', (e) => {
  if (e.target.dataset.view !== undefined) { openPreview(state.files[+e.target.dataset.view]); return; }
  const i = e.target.dataset.rm; if (i === undefined) return;
  removeChip($('attach-tray'), state.files, +i, renderTray, $('btn-attach'));
});

/* ---------- Mic ---------- */
let recog = null;
$('btn-mic').onclick = () => {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { addError('Speech recognition is not supported in this browser.'); return; }
  if (recog) { recog.stop(); return; }
  recog = new SR(); recog.interimResults = false; recog.continuous = true;
  $('btn-mic').classList.add('bg-rose-500/30');
  recog.onresult = (ev) => {
    for (let i = ev.resultIndex; i < ev.results.length; i++) if (ev.results[i].isFinal) { editor.append(document.createTextNode(ev.results[i][0].transcript + ' ')); }
    syncSend();
  };
  recog.onend = recog.onerror = () => { recog = null; $('btn-mic').classList.remove('bg-rose-500/30'); };
  recog.start();
};



/* ---------- AI selection ---------- */
function aiOptions() { return mgr.available('chat'); }
// Every selected (connector, model) pair that can currently run; falls back to the first AI connector.
function targets() {
  const opts = aiOptions();
  const sel = (prefs.selected || []).map(t => ({ ai: opts.find(o => o.id === t.conn), model: t.model })).filter(t => t.ai && isChatModel(t.ai.type, t.model));
  if (sel.length) return sel;
  const ai = opts.find(o => o.id === prefs.ai) || opts[0];
  return ai ? [{ ai, model: prefs.models?.[ai.id] || SUGGESTED[ai.type]?.[0] || '' }] : [];
}
const currentAi = () => targets()[0]?.ai || null;
const chatSettings = () => ({ ...(prefs.temp !== '' && prefs.temp != null ? { temperature: Number(prefs.temp) } : {}), ...(prefs.maxTok ? { maxTokens: Number(prefs.maxTok) } : {}) });
function renderAi() {
  const t = targets();
  $('ai-none').classList.toggle('hidden', !!t.length);
  if (!t.length) { $('model-logo').innerHTML = ''; $('model-name').textContent = 'No model'; }
  else if (t.length === 1) { $('model-logo').innerHTML = vendorLogo(t[0].ai.type, 18); $('model-name').textContent = t[0].model || 'default'; $('btn-model').title = `${t[0].ai.name} · ${t[0].model}: click to change`; }
  else { $('model-logo').innerHTML = t.slice(0, 3).map(x => vendorLogo(x.ai.type, 18)).join(''); $('model-name').textContent = `${t.length} models`; $('btn-model').title = t.map(x => `${x.ai.name} · ${x.model}`).join('\n'); }
  syncSend();
}

const dlg = $('model-dlg');
const isSel = (conn, model) => (prefs.selected || []).some(t => t.conn === conn && t.model === model);
function modelRow(ai, id) {
  const info = modelInfo(ai.type, id), on = isSel(ai.id, id) || (!(prefs.selected || []).length && targets()[0]?.ai.id === ai.id && targets()[0]?.model === id);
  const tags = info ? [`In ${fmtUsd(info.in)} · Out ${fmtUsd(info.out)} /1M`, `Context ${fmtTokens(info.ctx)}`, `Max out ${fmtTokens(info.max)}`, info.vision ? '👁 images' : 'text only', info.reasoning ? '🧠 reasoning' : ''].filter(Boolean) : [];
  return `<label class="flex items-start gap-2 p-2 rounded-lg border ${on ? 'border-sky-500/60 bg-sky-500/5' : 'border-slate-700'} cursor-pointer">
    <input type="checkbox" class="sw mt-0.5" data-conn="${esc(ai.id)}" data-model="${esc(id)}" ${on ? 'checked' : ''} />
    <div class="min-w-0"><div class="text-xs font-mono break-all">${esc(id)}</div>
    ${info ? `<div class="text-[10px] font-mono text-slate-400">${tags.join(' · ')}</div><div class="text-[10px] text-slate-500">${esc(info.note || '')}</div>` : '<div class="text-[10px] text-slate-500">Pricing and limits not listed: check your provider.</div>'}</div></label>`;
}
let dlgMsg = '';
const opts0 = (id) => mgr.driverOf(id)?.type;
function renderModelDialog() {
  const q = $('model-filter').value.trim().toLowerCase(), keep = $('model-body').scrollTop;
  $('model-body').innerHTML = aiOptions().map(ai => {
    const ids = [...new Set([...(prefs.known?.[ai.id] || []), ...(SUGGESTED[ai.type] || []), ...(prefs.selected || []).filter(t => t.conn === ai.id).map(t => t.model)])].filter(id => isChatModel(ai.type, id) && (!q || id.toLowerCase().includes(q)));
    const link = PRICING_LINKS[ai.type];
    return `<section data-section="${esc(ai.id)}"><div class="flex items-center gap-2 mb-1.5">${vendorLogo(ai.type, 22)}<h3 class="text-xs font-mono font-semibold flex-1 truncate">${esc(ai.name)}</h3>
      ${link ? `<a class="text-[10px] underline text-sky-300" target="_blank" rel="noopener" href="${link}">Pricing ↗</a>` : ''}
      <button data-load="${esc(ai.id)}" class="act !text-[10px]" ${mgr.can(ai.id, 'models').ok ? '' : 'disabled'}>Load live list</button></div>
      <div class="space-y-1.5">${ids.map(id => modelRow(ai, id)).join('') || '<div class="text-[11px] text-slate-500">No match.</div>'}</div>
      <div class="flex gap-2 mt-1.5"><input class="fld" data-custom="${esc(ai.id)}" placeholder="Other model ID…" /><button data-add="${esc(ai.id)}" class="act !text-xs shrink-0">Add</button></div></section>`;
  }).join('') || '<div class="text-xs text-amber-300">No AI connector is active. Open Connections first.</div>';
  $('model-body').scrollTop = keep;
  $('set-temp').value = prefs.temp ?? ''; $('set-max').value = prefs.maxTok ?? '';
  renderModelSummary();
}
function renderModelSummary() {
  const t = targets(), { included, sysTokens } = selectTurns();
  const tokensIn = sysTokens + included.reduce((n, m) => n + turnTokens(m), 0);
  const costs = t.map(x => estimateCost(modelInfo(x.ai.type, x.model), tokensIn, 0));
  const known = costs.filter(c => c != null), total = known.reduce((a, b) => a + b, 0);
  $('model-summary').innerHTML = `${t.length ? `Sending to <b>${t.length}</b> model${t.length > 1 ? 's' : ''}${t.length > 1 ? ': your prompt and context are sent once to each, so cost is multiplied' : ''}.` : 'No model selected.'}
    <br><span class="text-slate-400">Next message ≈ ${tokensIn.toLocaleString()} input tokens → ${known.length ? `≈ ${fmtUsd(total)} input cost${known.length < t.length ? ' (some models unpriced)' : ''}` : 'cost unknown'}, plus output at each model's rate.</span>
    ${dlgMsg ? `<br><span class="text-rose-300">${esc(dlgMsg)}</span>` : ''}`;
}
const openModelDialog = () => { dlgMsg = ''; $('model-filter').value = ''; renderModelDialog(); dlg.showModal(); };
$('btn-wizard').onclick = $('btn-model').onclick = openModelDialog;
$('model-close').onclick = $('model-done').onclick = () => dlg.close();
dlg.addEventListener('close', () => { renderAi(); renderGauge(); });
$('model-filter').oninput = renderModelDialog;
$('set-temp').onchange = () => { const v = $('set-temp').value.trim(); prefs.temp = v === '' ? '' : Math.min(2, Math.max(0, Number(v))); savePrefs(); renderModelDialog(); };
$('set-max').onchange = () => { const v = Math.floor(Number($('set-max').value)); prefs.maxTok = v > 0 ? v : ''; savePrefs(); renderModelDialog(); };
$('model-body').addEventListener('change', (e) => {
  const c = e.target.closest('input[data-conn]'); if (!c) return;
  // The first explicit choice replaces the implicit default selection.
  if (!(prefs.selected || []).length) prefs.selected = targets().map(x => ({ conn: x.ai.id, model: x.model }));
  const rest = prefs.selected.filter(t => !(t.conn === c.dataset.conn && t.model === c.dataset.model));
  prefs.selected = c.checked ? [...rest, { conn: c.dataset.conn, model: c.dataset.model }] : rest;
  savePrefs(); c.closest('label').classList.toggle('border-sky-500/60', c.checked); renderModelSummary();
});
$('model-body').addEventListener('click', async (e) => {
  const load = e.target.closest('[data-load]'), add = e.target.closest('[data-add]');
  if (load) {
    load.textContent = 'Loading…';
    try { (prefs.known ||= {})[load.dataset.load] = await mgr.call(load.dataset.load, 'models'); savePrefs(); dlgMsg = ''; }
    catch (err) { dlgMsg = err.message; }
    renderModelDialog();
  } else if (add) {
    const id = add.dataset.add, v = add.parentElement.querySelector('input').value.trim(); if (!v) return;
    if (!isChatModel(opts0(id), v)) { dlgMsg = `${v} is not a text-chat model (speech, image or embedding models cannot answer chat).`; renderModelDialog(); return; }
    ((prefs.known ||= {})[id] ||= []).includes(v) || prefs.known[id].push(v); savePrefs(); renderModelDialog();
  }
});

/* ---------- Context budget ---------- */
const estimate = (parts = []) => parts.reduce((n, p) => n + (p.inlineData ? 800 : Math.ceil((p.text || '').length / 4)), 0);
const systemPrompt = () => SYSTEM;
const windowSize = () => Number($('win').value);
const turnTokens = (m) => estimate(m.parts || [{ text: m.text }]);

// Newest turns that fit the window; the pinned reply and the latest turn are always kept.
function selectTurns() {
  const turns = state.history.filter(m => (m.role === 'user' || m.role === 'model') && (m.role === 'user' || m.text));
  const sysTokens = Math.ceil(systemPrompt().length / 4);
  let budget = windowSize() - sysTokens - 1024; // headroom for the reply
  const keep = new Set();
  [turns[turns.length - 1], turns.find(m => m.id === state.pinnedId)].filter(Boolean).forEach(m => { keep.add(m); budget -= turnTokens(m); });
  for (let i = turns.length - 1; i >= 0; i--) {
    const m = turns[i]; if (keep.has(m)) continue;
    if (turnTokens(m) > budget) break;
    keep.add(m); budget -= turnTokens(m);
  }
  return { included: turns.filter(m => keep.has(m)), sysTokens };
}
function renderGauge() {
  const { included, sysTokens } = selectTurns();
  const pin = included.filter(m => m.id === state.pinnedId).reduce((n, m) => n + turnTokens(m), 0) + sysTokens;
  const turns = included.filter(m => m.id !== state.pinnedId).reduce((n, m) => n + turnTokens(m), 0);
  const w = windowSize();
  $('tok-total').textContent = `${(pin + turns).toLocaleString()} / ${w.toLocaleString()}`;
  $('g-pin').style.width = Math.min(100, pin / w * 100) + '%';
  $('g-turn').style.width = Math.min(100 - pin / w * 100, turns / w * 100) + '%';
  $('n-pin').textContent = pin.toLocaleString(); $('n-turn').textContent = turns.toLocaleString();
  $('word-count').textContent = state.history.filter(m => m.role === 'user' || m.role === 'model').reduce((n, m) => n + String(m.text || '').trim().split(/\s+/).filter(Boolean).length, 0).toLocaleString();
  $('n-free').textContent = `Free ${Math.max(0, w - pin - turns).toLocaleString()}`;
}
$('win').value = prefs.win || '32768';
$('win').onchange = () => { prefs.win = $('win').value; savePrefs(); renderGauge(); };

/* ---------- Chat request ---------- */
function telemetry(r, bytes) {
  $('st-http').textContent = r.status ? `${r.status} ${r.status < 400 ? 'OK' : 'ERR'}` : 'NETWORK ERR';
  if (r.ms !== undefined) { $('st-lat').textContent = r.ms + ' ms'; $('tele-tag').textContent = `${r.status} · ${r.ms}ms`; }
  if (bytes !== undefined) $('st-pay').textContent = (bytes / 1024).toFixed(2) + ' KB';
  if (r.raw !== undefined) $('raw-json').textContent = typeof r.raw === 'string' ? r.raw : JSON.stringify(r.raw, null, 2);
}
async function send(rawText) {
  const ts = targets();
  if (!ts.length) { addError('No AI connector available: open Connections, add a key and allow “Chat completions”.'); return; }
  const images = rawText === undefined ? composerImages() : [];
  const text = rawText === undefined ? composerText() : rawText;
  const outbound = text === 'Test Markdown'
    ? 'Demonstrate Markdown in a concise response: ## Heading, > blockquote, **bold**, *italic*, a 3-item bullet list, a numbered list and a short ```js code block.'
    : text;

  const parts = [...ctxFiles, ...state.files].map(toPart);
  images.forEach((u) => parts.push(dataUrlPart(u)));
  if (outbound) parts.push({ text: outbound });

  const userMsg = {
    id: state.nextId++, role: 'user', text: text || '(attachment)', parts, images, time: time(),
    fileNames: state.files.map((f) => f.name), filesSnapshot: state.files.map((f) => ({ ...f }))
  };
  const pinned = state.history.find((m) => m.id === state.pinnedId);
  if (pinned) userMsg.hidden = true; // with a pinned live box, user turns stay in context but are not rendered
  state.history.push(userMsg);
  editor.innerHTML = ''; state.files = []; renderTray();
  if (pinned) pinned.lastPrompt = userMsg.text;
  const contents = selectTurns().included.map((m) => ({ role: m.role, parts: m.parts || [{ text: m.text }] }));
  const hasImg = contents.some((c) => c.parts.some((p) => p.inlineData));
  const blind = hasImg ? ts.filter((t) => !canSee(t.ai, t.model)) : [];
  if (blind.length === ts.length) { addError(`Images and PDFs can't be sent: ${blind.map((t) => t.model || t.ai.name).join(', ')} ${blind.length > 1 ? 'are' : 'is'} text-only. Pick a vision model or remove the attachment.`); state.history.splice(state.history.indexOf(userMsg), 1); renderAll(); return; }
  if (blind.length) addError(`Images and PDFs skipped for text-only model(s): ${blind.map((t) => t.model).join(', ')}.`);
  if (ts.some((t) => t.ai.type !== 'gemini') && contents.some((c) => c.parts.some((p) => p.inlineData && !acceptsMedia('openai', p.inlineData.mimeType)))) addError('HEIC photos are only sent to Gemini: other models do not accept them. Convert to JPEG to send them everywhere.');
  const pending = { id: state.nextId++, role: 'pending', started: Date.now(), targets: ts.map((t) => t.model || t.ai.name).join(', '), payload: payloadView({ models: ts.map((t) => t.model), system: systemPrompt(), ...chatSettings(), contents }) };
  state.history.push(pending);
  renderAll();

  state.busy = true; state.abort = new AbortController(); syncSend();
  const run = async ({ ai, model }) => {
    const sent = dropUnaccepted(ai.type, canSee(ai, model) ? contents : stripImages(contents));
    const r = await mgr.call(ai.id, 'chat', { contents: sent, system: systemPrompt(), model, ...settingsFor(ai.type, model, chatSettings()), signal: state.abort.signal });
    return { r, ai, model };
  };
  try {
    if (ts.length === 1) {
      const { r, ai } = await run(ts[0]);
      telemetry(r, r.bytes);
      $('st-tok').textContent = `${r.usage.in ?? '--'} / ${r.usage.out ?? '--'}`;
      if (!state.history.includes(userMsg)) return; // reset away while waiting
      const live = state.history.find((m) => m.id === state.pinnedId);
      if (live) { addVersion(live, r.text, ai.name, userMsg.text); live.lastPrompt = userMsg.text; state.history.push(state.history.splice(state.history.indexOf(live), 1)[0]); }
      else state.history.push({ id: state.nextId++, role: 'model', text: r.text, parts: [{ text: r.text }], time: time(), by: ai.name });
    } else {
      const results = await Promise.allSettled(ts.map(run));
      if (!state.history.includes(userMsg)) return;
      const variants = results.map((x, i) => {
        const { ai, model } = ts[i], base = { type: ai.type, by: ai.name, model };
        if (x.status === 'rejected') return x.reason?.name === 'AbortError' ? { ...base, error: 'Cancelled' } : { ...base, error: x.reason?.message || 'Request failed' };
        const r = x.value.r;
        return { ...base, text: r.text, usage: r.usage, ms: r.ms, cost: estimateCost(modelInfo(ai.type, model), r.usage.in, r.usage.out) };
      });
      const first = variants.findIndex(v => !v.error), ok = first >= 0;
      if (ok) { const okRes = results.find(x => x.status === 'fulfilled'); telemetry(okRes.value.r, okRes.value.r.bytes); $('st-tok').textContent = `${variants[first].usage.in ?? '--'} / ${variants[first].usage.out ?? '--'}`; }
      state.history.push({ id: state.nextId++, role: 'model', variants, chosen: ok ? first : -1, text: ok ? variants[first].text : '(no model answered)', parts: [{ text: ok ? variants[first].text : '(no model answered)' }], by: ok ? variants[first].by : 'AI', time: time() });
    }
    renderAll();
  } catch (err) {
    if (err.name === 'AbortError') $('st-http').textContent = 'CANCELLED';
    else { telemetry(err); addError(err.code ? err.message : `Request failed: ${err.message}`); }
  } finally {
    state.busy = false; state.abort = null;
    const pi = state.history.indexOf(pending); if (pi >= 0) state.history.splice(pi, 1);
    renderAll(); syncSend();
  }
}
function onSendClick() {
  if (state.busy) { state.abort?.abort(); return; }
  if (hasPayload()) send();
}
$('btn-send').onclick = onSendClick;

/* ---------- Connected actions (every one is permission-gated) ---------- */
function actionList() {
  const out = [];
  for (const i of mgr.instances().filter(x => x.driver.category !== 'ai')) {
    for (const c of i.driver.capabilities) if (!c.write && !c.browse && !c.hidden) out.push({ id: i.id, cap: c.id, label: `${i.name} · ${c.label}`, ask: i.type === 'custom' });
    if (i.type === 'github') out.push({ id: i.id, cap: 'issue.create', label: `${i.name} · Create issue from last reply`, write: true });
  }
  return out;
}
function renderActions() {
  $('actions').innerHTML = actionList().map((a, n) => {
    const g = mgr.can(a.id, a.cap);
    return `<button class="chip" data-n="${n}" ${g.ok ? '' : 'disabled'} title="${esc(g.ok ? (a.write ? 'Writes to the service' : 'Attach result as context') : REASONS[g.reason] || g.reason)}">${a.write ? '✎ ' : ''}${esc(a.label)}</button>`;
  }).join('');
}
$('actions').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-n]'); if (!b || b.disabled) return;
  const a = actionList()[+b.dataset.n];
  try {
    let args = {};
    if (a.ask) { const path = await ask('Request path (relative to base URL)', { input: true, value: '/' }); if (path === null) return; args = { path }; }
    if (a.cap === 'issue.create') {
      const last = [...state.history].reverse().find(m => m.role === 'model');
      if (!last) { addError('No reply to turn into an issue yet.'); return; }
      const repo = (await ask('Repository (owner/name)', { input: true, ok: 'Create issue' }))?.trim(); if (!repo) return;
      const r = await mgr.call(a.id, a.cap, { repo, title: last.text.split('\n')[0].replace(/^#+\s*/, '').slice(0, 120) || 'From 2Dev Studio', body: last.text });
      state.history.push({ id: state.nextId++, role: 'model', text: `Created issue: ${r.html_url}`, by: 'GitHub', time: time() }); renderAll(); return;
    }
    const data = await mgr.call(a.id, a.cap, args);
    if (a.cap === 'drive.sync') {
      await saveDriveFiles(data);
      state.history.push({ id: state.nextId++, role: 'model', text: `Saved ${data.length} Google Drive file${data.length === 1 ? '' : 's'} on this device. They appear in the offline bar when you have no connection.`, by: 'Google Drive', time: time() }); renderAll(); return;
    }
    if (a.cap === 'gmail.list' || a.cap === 'mail.list') state.files.push({ name: `${a.id}-inbox.txt`, mime: 'text/plain', text: emailsText(data, a.label) });
    else state.files.push({ name: `${a.id}-${a.cap}.json`, mime: 'text/plain', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) });
    renderTray();
  } catch (err) { addError(err.message); }
});

/* ---------- Connections panel ---------- */
const openCards = new Set();
const testNotes = new Map();
const badge = (t, c) => `<span class="px-1.5 py-0.5 rounded text-[9px] font-mono border ${c}">${t}</span>`;
function cardHtml(i) {
  const e = i.entry, d = i.driver, configured = mgr.isConfigured(i.id);
  const status = !configured ? badge('NOT CONNECTED', 'border-slate-600 text-slate-400') : e.enabled ? badge('ACTIVE', 'border-emerald-500/40 text-emerald-300 bg-emerald-500/10') : badge('OFF', 'border-amber-500/40 text-amber-300');
  const fields = d.fields.map(f => {
    const saved = e?.credentials?.[f.id];
    return `<label class="block text-[10px] font-mono text-slate-400">${esc(f.label)}${f.optional ? ' (optional)' : ''}
      <input class="fld mt-1" data-f="${f.id}" data-secret="${f.secret ? 1 : ''}" type="${f.secret ? 'password' : 'text'}" autocomplete="off" value="${f.secret ? '' : esc(saved || '')}" placeholder="${f.secret && saved ? '•••••• saved (leave blank to keep)' : esc(f.placeholder || f.default || '')}" /></label>`;
  }).join('');
  const caps = d.capabilities.map(c => {
    const remote = mgr.remoteAllows(i.id, c.id), denied = remote === false;
    return `<label class="flex items-center gap-2 py-1 text-xs ${configured ? '' : 'cap-off'}">
      <input type="checkbox" class="sw" data-grant="${c.id}" ${configured && mgr.granted(i.id, c.id) && !denied ? 'checked' : ''} ${configured && !denied ? '' : 'disabled'} />
      <span class="flex-1">${esc(c.label)}</span>${c.write ? badge('WRITE', 'border-rose-500/40 text-rose-300') : ''}
      ${remote === true ? badge('✓ key allows', 'border-emerald-500/40 text-emerald-300') : denied ? badge(`✗ key lacks ${esc(c.needs || 'scope')}`, 'border-rose-500/40 text-rose-300') : ''}</label>`;
  }).join('');
  const r = e?.remote, note = testNotes.get(i.id);
  return `<details data-id="${esc(i.id)}" class="bg-[#1e293b]/70 border border-slate-700 rounded-xl" ${openCards.has(i.id) ? 'open' : ''}>
    <summary class="flex items-center gap-2 px-3 py-2.5 cursor-pointer list-none">
      ${vendorLogo(i.type)}<span class="flex-1 text-sm font-semibold truncate">${esc(i.name)}</span>${status}
      <input type="checkbox" class="sw" data-enable ${e?.enabled ? 'checked' : ''} ${configured ? '' : 'disabled'} title="Master switch: off means no API calls" />
    </summary>
    <div class="px-3 pb-3 space-y-2.5 border-t border-slate-700/70 pt-2.5">
      <p class="text-[11px] text-slate-400">${esc(d.help)} ${d.link ? `<a class="underline text-sky-300" target="_blank" rel="noopener" href="${esc(d.link)}">Get a key ↗</a>` : ''}</p>
      ${i.type === 'custom' ? `<label class="block text-[10px] font-mono text-slate-400">Name<input class="fld mt-1" data-name value="${esc(e?.name || '')}" /></label>` : ''}
      ${fields}
      <label class="flex items-center gap-2 text-[11px] text-slate-400"><input type="checkbox" data-remember ${e?.remember === false ? '' : 'checked'} /> Remember on this device (uncheck: forgotten when the tab closes)</label>
      <div class="flex flex-wrap gap-2"><button data-act="save" class="px-3 py-1.5 rounded-lg bg-sky-500 text-slate-950 text-xs font-semibold">Save &amp; verify</button>
        <button data-act="test" class="act !text-xs" ${configured && e.enabled ? '' : 'disabled'}>Re-verify</button>
        ${i.type === 'google' ? '<button data-act="gsignin" class="act !text-xs">Sign in with Google</button>' : ''}
        ${e ? `<button data-act="remove" class="act !text-xs hover:!text-rose-300">${i.type === 'custom' ? 'Delete' : 'Forget key'}</button>` : ''}</div>
      <div class="text-[11px] font-mono ${note?.err ? 'text-rose-300' : 'text-emerald-300'}">${esc(note?.msg || (r ? `Verified as ${r.identity}` : ''))}</div>
      ${r?.scopes ? `<div class="text-[10px] font-mono text-slate-500 break-words">Key scopes: ${esc(r.scopes.join(', ') || '(none)')}</div>` : ''}
      <div><div class="text-[10px] font-mono uppercase tracking-wider text-slate-400 border-b border-slate-700/70 pb-1 mb-1">App permissions</div>${caps}</div>
    </div></details>`;
}
const VAULT_MODES = { device: 'Encrypted · device key', passphrase: 'Encrypted · passphrase', none: 'Not encrypted (IndexedDB unavailable)' };
let vaultMsg = '';
const vaultModeLabel = () => (vault.pin ? `Encrypted · ${PIN_LENGTH}-digit PIN` : VAULT_MODES[vault.mode]);
function vaultBarHtml() {
  const m = vault.mode, inp = (ph) => `<input id="vault-pass" type="password" autocomplete="off" class="fld" placeholder="${ph}" aria-label="${ph}" />`;
  const pinInp = (id, label) => `<input id="${id}" type="password" inputmode="numeric" maxlength="${PIN_LENGTH}" autocomplete="off" class="fld !w-32" placeholder="${label}" aria-label="${label}" />`;
  const wipeNote = `${MAX_PIN_FAILS} wrong PINs in a row erase the saved keys.`;
  let body;
  if (vault.locked && vault.pin) body = `<p class="text-[11px] text-amber-300">Locked with a PIN. ${vault.failsLeft} wrong attempt${vault.failsLeft === 1 ? '' : 's'} left before the saved keys are erased.</p>${pinInp('vault-pass', `${PIN_LENGTH}-digit PIN`)}<div class="flex flex-wrap gap-2"><button data-vact="unlock" class="px-3 py-1.5 rounded-lg bg-sky-500 text-slate-950 text-xs font-semibold">Unlock</button><button data-vact="reset" class="act !text-xs hover:!text-rose-300">Forgot? Erase keys</button></div>`;
  else if (vault.locked) body = `<p class="text-[11px] text-amber-300">Locked. Keys stay encrypted and no connector can be used until you unlock.</p>${inp('Passphrase')}<div class="flex flex-wrap gap-2"><button data-vact="unlock" class="px-3 py-1.5 rounded-lg bg-sky-500 text-slate-950 text-xs font-semibold">Unlock</button><button data-vact="reset" class="act !text-xs hover:!text-rose-300">Forgot? Erase keys</button></div>`;
  else if (vault.keyLost) body = `<p class="text-[11px] text-rose-300">The device key is gone (browser data was cleared), so saved keys cannot be decrypted.</p><button data-vact="reset" class="act !text-xs hover:!text-rose-300">Erase unreadable keys</button>`;
  else if (vault.pin) body = `<p class="text-[11px] text-slate-400">Protected by a ${PIN_LENGTH}-digit PIN. ${wipeNote}</p><div class="flex flex-wrap gap-2"><button data-vact="lock" class="act !text-xs">Lock now</button><button data-vact="remove-pass" class="act !text-xs">Switch to device key</button></div><div class="flex flex-wrap items-center gap-2">${pinInp('vault-pin', 'New PIN')}<button data-vact="set-pin" class="act !text-xs">Change PIN</button></div>`;
  else if (m === 'passphrase') body = `<div class="flex flex-wrap gap-2"><button data-vact="lock" class="act !text-xs">Lock now</button><button data-vact="remove-pass" class="act !text-xs">Switch to device key</button></div>${inp(`New passphrase (min ${MIN_PASSPHRASE}) to change`)}<button data-vact="set-pass" class="act !text-xs">Change passphrase</button>`;
  else body = `<p class="text-[11px] text-slate-400">${m === 'device' ? 'Keys are encrypted with a non-extractable key held by this browser. Add a passphrase for stronger protection: nothing can decrypt them until you unlock.' : 'This browser cannot encrypt, so keys are stored as plain text.'}</p>${m === 'device' ? inp(`Passphrase (min ${MIN_PASSPHRASE})`) + '<button data-vact="set-pass" class="act !text-xs">Protect with passphrase</button>' + `<div class="flex flex-wrap items-center gap-2 pt-1">${pinInp('vault-pin', `${PIN_LENGTH}-digit PIN`)}<button data-vact="set-pin" class="act !text-xs">Protect with PIN</button><span class="text-[10px] text-slate-500">Quicker, weaker: ${wipeNote}</span></div>` : ''}`;
  return `<section id="vault-bar" class="bg-[#1e293b]/70 border border-slate-700 rounded-xl p-3 space-y-2"><h3 class="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-slate-400">${VAULT_ICON}Key vault <span class="ml-auto ${m === 'none' ? 'text-rose-300' : 'text-emerald-300'}">${vaultModeLabel()}</span></h3>${body}<div class="text-[11px] font-mono text-rose-300" role="alert">${esc(vaultMsg)}</div></section>`;
}
const VAULT_ICON = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 018 0v4"/></svg>';
let idleTimer;
function armAutoLock() {
  clearTimeout(idleTimer);
  if (vault.mode === 'passphrase' && !vault.locked) idleTimer = setTimeout(async () => { await vault.lock(); renderConnectors(); setPanel(true); }, 15 * 60 * 1000);
}
['pointerdown', 'keydown'].forEach(ev => addEventListener(ev, armAutoLock, { passive: true }));
$('conn-body').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-vact]'); if (!b) return;
  e.stopImmediatePropagation();
  const pass = $('vault-pass')?.value || '';
  vaultMsg = '';
  try {
    if (b.dataset.vact === 'unlock') await vault.unlock(pass);
    else if (b.dataset.vact === 'set-pass') await vault.setPassphrase(pass);
    else if (b.dataset.vact === 'set-pin') await vault.setPin($('vault-pin')?.value || '');
    else if (b.dataset.vact === 'remove-pass') await vault.removePassphrase();
    else if (b.dataset.vact === 'lock') await vault.lock();
    else if (b.dataset.vact === 'reset' && await ask('Permanently erase all saved keys?', { ok: 'Erase keys' })) await vault.reset();
  } catch (err) { vaultMsg = err.message; }
  armAutoLock(); renderConnectors(); renderStorageNote();
}, true);
/* ---------- Mock data: every connector answers with samples (js/mock-data.js); nothing is sent ---------- */
let mockOn = false;
async function setMock(on, remember = true) {
  mockOn = !!on;
  if (remember) { prefs.mock = mockOn; savePrefs(); }
  $('mock-bar').classList.toggle('hidden', !mockOn);
  mgr.setMock(mockOn ? (await import('./mock-data.js')).mockProvider() : null);
  announce(mockOn ? 'Mock data is on' : 'Mock data is off');
}
const mockBarHtml = () => `<section class="bg-[#1e293b]/70 border ${mockOn ? 'border-violet-400/60' : 'border-slate-700'} rounded-xl p-3 space-y-1"><label class="flex items-center gap-2 text-[11px] font-mono text-slate-200"><input type="checkbox" class="sw" data-mock ${mockOn ? 'checked' : ''} /> Mock data</label><p class="text-[11px] text-slate-400">Try every connector without keys: AI replies, files, mail, tasks and calendars are samples. While this is on, saved keys are not used and connector requests never leave this device.</p></section>`;
$('mock-off').onclick = () => setMock(false);
$('mock-try').onclick = () => setMock(true);
/* ---------- Backup: one encrypted LDJSON file, downloaded or held in Google Drive / OneDrive (js/backup.js) ---------- */
let backupMsg = { text: '', err: false }, restorePass = '', backupChat = true;
const CLOUDS = [['google', 'Google Drive'], ['microsoft', 'OneDrive']];
function backupBarHtml() {
  const cloud = (cap, verb) => CLOUDS.map(([id, label]) => {
    const g = mgr.can(id, cap);
    return `<button type="button" data-bk="${cap}" data-cloud="${id}" class="act !text-xs" ${g.ok ? '' : 'disabled'} title="${esc(g.ok ? `${verb} ${label}` : g.reason === 'not-granted' ? `Switch on “${mgr.driverOf(id).capabilities.find((c) => c.id === cap).label}” for this connector first` : REASONS[g.reason] || g.reason)}">${verb} ${label}</button>`;
  }).join('');
  return `<section id="backup-bar" class="bg-[#1e293b]/70 border border-slate-700 rounded-xl p-3 space-y-2"><h3 class="text-[10px] font-mono uppercase tracking-wider text-slate-400">Backup &amp; restore</h3>
  <p class="text-[11px] text-slate-400">Everything is put in one file and encrypted with the passphrase before it leaves this page: connectors, their keys and your preferences, plus the conversation if ticked. The same passphrase decrypts it when you restore. It cannot be recovered if forgotten.</p>
  <input id="bk-pass" type="password" autocomplete="off" class="fld" placeholder="Backup passphrase (min ${MIN_BACKUP_PASSPHRASE})" aria-label="Backup passphrase" />
  <label class="flex items-center gap-2 text-[11px] text-slate-300"><input type="checkbox" data-bk-chat ${backupChat ? 'checked' : ''} /> Include the conversation and its context files</label>
  <div class="flex flex-wrap items-center gap-2"><span class="text-[10px] font-mono text-slate-500 w-14">Save</span><button type="button" data-bk="download" class="act !text-xs">Download file</button>${cloud('backup.save', 'To')}</div>
  <div class="flex flex-wrap items-center gap-2"><span class="text-[10px] font-mono text-slate-500 w-14">Restore</span><button type="button" data-bk="restore" class="act !text-xs">From file…</button>${cloud('backup.load', 'From')}</div>
  <div class="text-[11px] font-mono ${backupMsg.err ? 'text-rose-300' : 'text-emerald-300'}" role="status">${esc(backupMsg.text)}</div></section>`;
}
const setBackupMsg = (text, err = false) => { backupMsg = { text, err }; renderConnections(); };
const chatSnapshot = () => ({ history: state.history.filter((m) => m.role !== 'pending').map(({ editing, draft, view, yt, ...m }) => m), pinnedId: state.pinnedId, nextId: state.nextId, ctxFiles });
// Decrypt, confirm, then put everything back and reload so every panel re-reads it.
async function restoreBackup(text, pass, source) {
  const data = await openBackup(text, pass);
  const n = Object.keys(data.connectors || {}).length, turns = data.chat?.history?.length;
  const what = `${n} connector${n === 1 ? '' : 's'} and your preferences${data.chat ? `, and replace the current conversation with the saved one (${turns} message${turns === 1 ? '' : 's'})` : ''}`;
  if (!await ask(`Restore ${what} from ${source}? Connectors of the same name are replaced; others are kept.`, { ok: 'Restore' })) return;
  const r = applySettings(data, { vault, types: Object.keys(mgr.drivers) });
  for (const k of Object.keys(prefs)) delete prefs[k];
  Object.assign(prefs, r.prefs); savePrefs();
  if (r.chat) { restored = false; clearTimeout(saveTimer); await saveChat(r.chat); } // stop this page saving over it
  await vault.flush();
  location.reload();
}
$('conn-body').addEventListener('change', (e) => { if (e.target.matches('[data-bk-chat]')) backupChat = e.target.checked; });
$('conn-body').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-bk]'); if (!b || b.disabled) return;
  const pass = $('bk-pass').value, act = b.dataset.bk, cloud = CLOUDS.find(([id]) => id === b.dataset.cloud);
  try {
    if (act === 'restore' || act === 'backup.load') {
      if (!pass) { setBackupMsg('Enter the passphrase the backup was made with first.', true); return; }
      if (act === 'restore') { restorePass = pass; $('bk-file').click(); return; }
      setBackupMsg(`Loading the latest backup from ${cloud[1]}…`);
      const f = await mgr.call(cloud[0], 'backup.load');
      await restoreBackup(f.text, pass, `${f.name} in ${cloud[1]}`);
      setBackupMsg('');
      return;
    }
    const text = await sealBackup(collectSettings({ vault, prefs, chat: backupChat ? chatSnapshot() : null }), pass), name = backupFileName();
    if (act === 'download') {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([text], { type: 'application/x-ndjson' })); a.download = name; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      setBackupMsg('Backup downloaded. Keep the passphrase: the file cannot be opened without it.');
    } else {
      setBackupMsg(`Saving to ${cloud[1]}…`);
      await mgr.call(cloud[0], 'backup.save', { name, text });
      setBackupMsg(`Saved ${name} to ${cloud[1]}, encrypted. Keep the passphrase: the file cannot be opened without it.`);
    }
  } catch (err) { setBackupMsg(err.message, true); }
});
$('bk-file').onchange = async (e) => {
  const f = e.target.files[0], pass = restorePass; e.target.value = ''; restorePass = '';
  if (!f) return;
  try {
    if (f.size > 200 * 1024 * 1024) throw new Error('This file is too large to be a backup');
    await restoreBackup(await f.text(), pass, f.name);
  } catch (err) { setBackupMsg(err.message, true); }
};
function renderConnections() {
  // Locked or undecryptable: nothing can be saved yet, so only the vault controls are offered.
  if (vault.locked || vault.keyLost) { $('conn-body').innerHTML = vaultBarHtml() + mockBarHtml(); return; }
  const inst = mgr.instances(), parts = [vaultBarHtml(), mockBarHtml(), backupBarHtml()];
  for (const [cat, label] of Object.entries(CATEGORIES)) {
    const items = inst.filter(i => i.driver.category === cat);
    if (!items.length && cat !== 'custom') continue;
    parts.push(`<section><h3 class="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-slate-400 mb-1.5">${CATEGORY_ICONS[cat] || ''}${label}</h3><div class="space-y-2">${items.map(cardHtml).join('')}</div>
      ${cat === 'custom' ? '<button data-act="add-custom" class="mt-2 act !text-xs">+ Add custom API</button>' : ''}</section>`);
  }
  $('conn-body').innerHTML = parts.join('');
}
$('conn-body').addEventListener('toggle', (e) => { const d = e.target.closest?.('details[data-id]'); if (d) d.open ? openCards.add(d.dataset.id) : openCards.delete(d.dataset.id); }, true);
$('conn-body').addEventListener('change', (e) => {
  if (e.target.matches('[data-mock]')) { setMock(e.target.checked); return; }
  const id = e.target.closest('details')?.dataset.id; if (!id) return;
  if (e.target.matches('[data-enable]')) mgr.setEnabled(id, e.target.checked);
  else if (e.target.dataset.grant) mgr.setGrant(id, e.target.dataset.grant, e.target.checked);
});
$('conn-body').addEventListener('click', async (e) => {
  if (e.target.closest('[data-enable]')) { e.stopPropagation(); return; }
  const b = e.target.closest('button[data-act]'); if (!b) return;
  if (b.dataset.act === 'add-custom') { const n = await ask('Name for this API', { input: true, ok: 'Add' }); if (n?.trim()) openCards.add(mgr.addCustom(n.trim())); return; }
  const card = b.closest('details'), id = card.dataset.id;
  if (b.dataset.act === 'remove') { if (await ask('Remove this connector and its saved key?', { ok: 'Remove' })) { mgr.remove(id); testNotes.delete(id); } return; }
  if (b.dataset.act === 'gsignin') {
    const clientId = card.querySelector('[data-f="clientId"]').value.trim();
    if (!clientId) { testNotes.set(id, { err: true, msg: 'Enter your OAuth Client ID first' }); renderConnections(); return; }
    testNotes.set(id, { msg: 'Waiting for Google sign-in…' }); renderConnections();
    try { mgr.save(id, { credentials: { accessToken: await googleToken(clientId, googleSignInScopes(mgr.vault.get(id)?.grants)), clientId } }); mgr.setEnabled(id, true); }
    catch (err) { testNotes.set(id, { err: true, msg: `Google sign-in failed: ${err.message}` }); renderConnections(); return; }
  }
  if (b.dataset.act === 'save') {
    const credentials = {};
    card.querySelectorAll('input[data-f]').forEach(i => { if (i.value.trim() || !i.dataset.secret) credentials[i.dataset.f] = i.value; });
    const name = card.querySelector('[data-name]')?.value.trim();
    mgr.save(id, { credentials, name: name || undefined, remember: card.querySelector('[data-remember]').checked });
    if (!mgr.isConfigured(id)) { testNotes.set(id, { err: true, msg: 'Missing required fields' }); renderConnections(); return; }
    mgr.setEnabled(id, true);
  }
  if (mockOn) { testNotes.set(id, { msg: 'Saved. Not checked with the provider while mock data is on.' }); renderConnections(); return; }
  testNotes.set(id, { msg: 'Verifying…' }); renderConnections();
  try { const r = await mgr.test(id); testNotes.set(id, { msg: `Verified as ${r.identity}` }); }
  catch (err) { testNotes.set(id, { err: true, msg: err.message }); }
  renderConnections();
});
const panel = $('conn-panel');
const setPanel = (open) => { if (!open) panel.close(); else if (!panel.open) panel.showModal(); };
$('open-conn').onclick = () => setPanel(true);
document.querySelectorAll('[data-open-conn]').forEach((b) => b.onclick = () => setPanel(true));
$('close-conn').onclick = () => setPanel(false);
// Close on a backdrop press, but not when a text selection drag merely ends there.
panel.addEventListener('pointerdown', (e) => { if (e.target === panel) setPanel(false); });

function renderPill() {
  const n = mgr.instances().filter(i => mgr.isConfigured(i.id) && i.entry.enabled).length;
  $('vault-dot').className = 'w-2 h-2 rounded-full ' + (vault.locked ? 'bg-rose-400' : n ? 'bg-emerald-400' : 'bg-amber-400');
  $('vault-text').textContent = mockOn ? 'Mock data on' : vault.locked ? 'Vault locked' : n ? `${n} connection${n > 1 ? 's' : ''} active` : 'Connect a key';
}
async function renderStorageNote() {
  let p = null; try { p = await navigator.storage?.persisted?.(); } catch { /* unsupported */ }
  $('storage-note').textContent = `${vaultModeLabel()} · stored in localStorage with an IndexedDB backup · persistent storage ${p ? 'granted: the browser will not evict keys' : 'not granted (browser may evict under pressure)'}.`;
}

function renderConnectors() { renderAi(); renderActions(); renderPill(); renderConnections(); renderGauge(); }
mgr.onChange(renderConnectors);

/* ---------- Wiring ---------- */
$('clear').onclick = async () => {
  if (!state.history.length || !await ask('Clear this conversation? This cannot be undone.', { ok: 'Clear' })) return;
  if (state.busy) state.abort?.abort();
  state.history = []; state.pinnedId = null; renderAll();
};

/* ---------- Conversation persistence ---------- */
let restored = false, saveTimer;
function persist() {
  if (!restored) return; // never overwrite the saved chat before it has been read
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => saveChat({
    history: state.history.filter((m) => m.role !== 'pending').map(({ editing, draft, view, yt, ...m }) => m),
    pinnedId: state.pinnedId, nextId: state.nextId, ctxFiles
  }).catch(() => {}), 400);
}
async function restoreChat() {
  try {
    const s = await loadChat();
    if (Array.isArray(s?.history)) { Object.assign(state, { history: s.history, pinnedId: s.pinnedId ?? null, nextId: s.nextId || 1 }); ctxFiles.push(...(s.ctxFiles || [])); }
  } catch { /* start empty */ }
  restored = true;
}

/* ---------- Offline bar ---------- */
let offlineFiles = [];
async function renderOffline() {
  const off = navigator.onLine === false;
  $('offline-bar').classList.toggle('hidden', !off);
  if (!off) return;
  offlineFiles = await listDriveFiles().catch(() => []);
  $('offline-list').innerHTML = offlineFiles.map((f, i) => `<button type="button" class="chip" data-of="${i}" title="Add to context files">📄 ${esc(f.name)}</button>`).join('')
    || '<span class="text-amber-200/70">None saved yet. While online, run “Drive: save recent files for offline use” under Connected actions.</span>';
}
addEventListener('online', renderOffline); addEventListener('offline', renderOffline);
$('offline-list').addEventListener('click', (e) => {
  const f = offlineFiles[e.target.closest('[data-of]')?.dataset.of]; if (!f) return;
  ctxFiles.push({ name: f.name, mime: 'text/plain', text: String(f.text || '').slice(0, MAX_CTX), ...driveFormat(f.mimeType) }); renderCtx(); renderGauge();
  $('ctx-area').open = true;
});
document.querySelectorAll('.quick').forEach((b) => b.onclick = () => { if (!state.busy) send(b.dataset.q); });
$('tele-toggle').onclick = () => $('tele-body').classList.toggle('hidden');
$('copy-json').onclick = (e) => { copyText($('raw-json').textContent); e.target.textContent = 'Copied!'; setTimeout(() => e.target.textContent = 'Copy JSON', 1200); };

async function boot() {
  try { await vault.init(); } catch (err) { console.error(err); vaultMsg = `Key vault failed to start: ${err.message}`; }
  try { // pick up a key stored by prototype 05
    const legacy = localStorage.getItem(LEGACY_KEY) || sessionStorage.getItem(LEGACY_KEY);
    if (legacy && !vault.locked && !vault.get('gemini')) mgr.save('gemini', { credentials: { apiKey: legacy }, remember: !!localStorage.getItem(LEGACY_KEY) });
    localStorage.removeItem(LEGACY_KEY); sessionStorage.removeItem(LEGACY_KEY);
  } catch { /* storage blocked */ }
  try { if (!vault.locked && vault.get('githubmodels')) mgr.remove('githubmodels'); } catch { /* retired connector: nothing to clean */ }
  await restoreChat();
  if (prefs.mock || new URLSearchParams(location.search).has('mock')) await setMock(true, false).catch((err) => console.error(err));
  renderConnectors(); renderCtx(); renderAll(); syncSend(); renderStorageNote(); armAutoLock(); renderOffline();
  if (vault.locked || vault.keyLost) setPanel(true);
}
boot();
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('./sw.js').catch(() => {});
