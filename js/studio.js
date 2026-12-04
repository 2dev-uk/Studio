// 2Dev Studio: chat workspace whose integrations are all drivers behind a permission-gated ConnectorManager.
import { Vault } from './vault.js';
import { ConnectorManager, CATEGORIES } from './connectors.js';
import { DEFAULT_GEMINI_MODEL } from './model-adapter.js';

const $ = (id) => document.getElementById(id);
const vault = new Vault();
const mgr = new ConnectorManager({ vault });
const LEGACY_KEY = '2dev_proto05_byok_key';
const PREFS_KEY = '2dev:prefs:v1';
const DEFAULT_MODELS = { gemini: DEFAULT_GEMINI_MODEL, openai: 'gpt-4o-mini', anthropic: 'claude-sonnet-4-5' };
const REASONS = {
  'not-connected': 'Not connected: add credentials in Connections',
  disabled: 'Connector is switched off',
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

/* ---------- Safe markdown ---------- */
const esc = (r) => String(r).replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function md(text) {
  const blocks = [];
  let s = esc(text);
  s = s.replace(/```([a-zA-Z0-9_-]*)\n?([\s\S]*?)```/g, (_, l, c) => { blocks.push(`<pre><code>${c.trim()}</code></pre>`); return `@@B${blocks.length - 1}@@`; });
  s = s.replace(/^### (.+)$/gm, '<h3>$1</h3>').replace(/^## (.+)$/gm, '<h2>$1</h2>').replace(/^# (.+)$/gm, '<h1>$1</h1>');
  s = s.replace(/^&gt; (.+)$/gm, '<blockquote>$1</blockquote>');
  s = s.replace(/^\d+\. (.+)$/gm, '<oli>$1</oli>').replace(/(<oli>.*<\/oli>\n?)+/g, (m) => `<ol>${m.trim().replace(/oli>/g, 'li>')}</ol>`);
  s = s.replace(/^[-*] (.+)$/gm, '<li>$1</li>').replace(/(<li>.*<\/li>\n?)+/g, (m) => `<ul>${m.trim()}</ul>`);
  s = s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\*(.+?)\*/g, '<em>$1</em>').replace(/`([^`]+)`/g, '<code>$1</code>');
  s = s.split(/\n{2,}/).map((c) => {
    const t = c.trim(); if (!t) return '';
    return /^<(h[1-3]|ul|ol|blockquote|pre)|^@@B/.test(t) ? t : `<p>${t.replace(/\n/g, '<br />')}</p>`;
  }).join('');
  return s.replace(/@@B(\d+)@@/g, (_, i) => blocks[+i]);
}

/* ---------- Message rendering ---------- */
const time = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
function actionsHtml(m) {
  return `<div class="flex flex-wrap gap-1 pt-1">
    <button class="act" data-a="copy">Copy</button>
    ${m.role === 'model' ? `<button class="act ${m.pinned ? 'on' : ''}" data-a="pin">${m.pinned ? '📌 Pinned' : '📌 Pin'}</button>` : ''}
    <button class="act" data-a="export">Export</button>
    <button class="act" data-a="reset" title="End context here and revert files to this point">↺ Reset here</button>
  </div>`;
}
function bubbleEl(m) {
  const el = document.createElement('div');
  el.dataset.id = m.id;
  const imgs = (m.images || []).map((u) => `<img src="${u}" class="max-h-32 rounded-lg mt-1" />`).join('');
  if (m.role === 'user') {
    el.className = 'self-end max-w-[88%] bg-sky-500/15 border border-sky-500/35 rounded-2xl rounded-br-sm px-3.5 py-2.5 space-y-1';
    el.innerHTML = `<div class="md-render text-sm text-slate-100">${md(m.text)}${imgs}</div>
      ${m.fileNames?.length ? `<div class="text-[10px] font-mono text-sky-300/75">📎 ${esc(m.fileNames.join(', '))}</div>` : ''}
      <div class="text-[10px] font-mono text-sky-300/75 text-right">USER · ${m.time}</div>${actionsHtml(m)}`;
  } else if (m.role === 'model') {
    el.className = 'self-start w-full max-w-[94%] bg-[#1e293b] border rounded-2xl rounded-bl-sm px-3.5 py-2.5 space-y-1.5 ' + (m.pinned ? 'border-amber-500/50' : 'border-slate-700');
    el.innerHTML = `${m.pinned && m.lastPrompt ? `<div class="text-[10px] font-mono text-sky-300/80 truncate">↳ ${esc(m.lastPrompt)}</div>` : ''}
      <div class="md-render text-sm text-slate-100">${md(m.text)}</div>
      <div class="text-[10px] font-mono text-emerald-400/80">${esc((m.by || 'AI').toUpperCase())} · ${m.time}${m.pinned ? ' · live box' : ''}</div>${actionsHtml(m)}`;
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
  if (!visible.length) {
    log.innerHTML = '<div class="my-auto text-center p-4 text-xs text-slate-400">Connect an AI key (top right), then say hi. Pin a reply to keep a single live box.</div>';
  }
  visible.forEach((m) => log.appendChild(bubbleEl(m)));
  log.scrollTop = log.scrollHeight;
  renderGauge();
}
function addError(text) { state.history.push({ id: state.nextId++, role: 'error', text, time: time() }); renderAll(); }

/* ---------- Message actions ---------- */
function exportMsg(m) {
  const blob = new Blob([`# ${m.role.toUpperCase()} · ${m.time}\n\n${m.text}\n`], { type: 'text/markdown' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = `message-${m.id}.md`; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function copyText(t) {
  const ta = document.createElement('textarea'); ta.value = t; ta.style.cssText = 'position:fixed;opacity:0';
  document.body.appendChild(ta); ta.select();
  try { document.execCommand('copy'); } catch (e) {}
  ta.remove();
}
$('chat-log').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-a]'); if (!btn) return;
  const id = +btn.closest('[data-id]').dataset.id;
  const idx = state.history.findIndex((m) => m.id === id), m = state.history[idx];
  if (btn.dataset.a === 'copy') { copyText(m.text); btn.textContent = 'Copied!'; setTimeout(renderAll, 1000); }
  else if (btn.dataset.a === 'export') exportMsg(m);
  else if (btn.dataset.a === 'pin') {
    const was = m.pinned;
    state.history.forEach((x) => { x.pinned = false; });
    state.pinnedId = null;
    if (!was) { m.pinned = true; state.pinnedId = m.id; }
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
});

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
const composerImages = () => [...editor.querySelectorAll('img')].map((i) => i.src);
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
  const items = [...(e.clipboardData?.items || [])];
  const imgs = items.filter((i) => i.type.startsWith('image/'));
  if (imgs.length) {
    e.preventDefault();
    imgs.forEach((it) => {
      const r = new FileReader();
      r.onload = () => { const img = document.createElement('img'); img.src = r.result; editor.appendChild(img); syncSend(); };
      r.readAsDataURL(it.getAsFile());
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
$('file-input').onchange = async (e) => {
  for (const f of e.target.files) {
    const isImage = f.type.startsWith('image/');
    const isText = f.type.startsWith('text/') || /\.(md|json|js|ts|css|html|py|txt|csv|yml|yaml|xml)$/i.test(f.name);
    if (isImage) {
      const data = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result.split(',')[1]); fr.readAsDataURL(f); });
      state.files.push({ name: f.name, mime: f.type, data, isImage: true });
    } else if (isText) state.files.push({ name: f.name, mime: 'text/plain', text: await f.text() });
    else { addError(`Unsupported context file type: ${f.name}`); }
  }
  e.target.value = ''; renderTray(); syncSend();
};
function renderTray() {
  const t = $('attach-tray');
  t.classList.toggle('hidden', !state.files.length); t.classList.toggle('flex', !!state.files.length);
  t.innerHTML = state.files.map((f, i) => `<span class="text-[11px] font-mono bg-slate-800 border border-slate-700 rounded-lg px-2 py-1">${f.isImage ? '🖼' : '📄'} ${esc(f.name)} <button data-rm="${i}" class="ml-1 text-slate-400 hover:text-rose-300">×</button></span>`).join('');
  syncSend();
}
$('attach-tray').addEventListener('click', (e) => {
  const i = e.target.dataset.rm; if (i === undefined) return;
  state.files.splice(+i, 1); renderTray();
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
function currentAi() {
  const opts = aiOptions();
  return opts.find(o => o.id === prefs.ai) || opts[0] || null;
}
function modelId(ai) { return $('ai-model').value.trim() || DEFAULT_MODELS[ai.type] || ''; }
function renderAi() {
  const opts = aiOptions(), ai = currentAi();
  $('ai-none').classList.toggle('hidden', !!opts.length);
  $('ai-row').classList.toggle('hidden', !opts.length);
  $('ai-conn').innerHTML = opts.map(o => `<option value="${esc(o.id)}" ${ai && o.id === ai.id ? 'selected' : ''}>${esc(o.name)}</option>`).join('');
  if (ai) {
    $('ai-model').value = prefs.models?.[ai.id] || '';
    $('ai-model').placeholder = DEFAULT_MODELS[ai.type] || 'Model ID';
  }
  $('ai-load').disabled = !ai || !mgr.can(ai.id, 'models').ok;
  $('ai-load').classList.toggle('opacity-40', $('ai-load').disabled);
  syncSend();
}
$('ai-conn').onchange = (e) => { prefs.ai = e.target.value; savePrefs(); renderAi(); };
$('ai-model').onchange = () => { const ai = currentAi(); if (!ai) return; (prefs.models ||= {})[ai.id] = $('ai-model').value.trim(); savePrefs(); };
$('ai-load').onclick = async () => {
  const ai = currentAi(); if (!ai) return;
  try {
    const list = await mgr.call(ai.id, 'models');
    $('ai-models').innerHTML = list.map(m => `<option value="${esc(m)}"></option>`).join('');
    $('ai-load').textContent = `${list.length} models ✓`; setTimeout(() => { $('ai-load').textContent = 'Load models'; }, 1800);
  } catch (e) { addError(e.message); }
};

/* ---------- Context budget ---------- */
const estimate = (parts = []) => parts.reduce((n, p) => n + (p.inlineData ? 800 : Math.ceil((p.text || '').length / 4)), 0);
const systemPrompt = () => $('canvas').value.trim() ? `${SYSTEM}\n\nThe user's working document (canvas):\n"""\n${$('canvas').value}\n"""` : SYSTEM;
const windowSize = () => Number($('win').value);
const turnTokens = (m) => estimate(m.parts || [{ text: m.text }]);

// Newest turns that fit the window; the pinned reply and the latest turn are always kept.
function selectTurns() {
  const turns = state.history.filter(m => m.role === 'user' || m.role === 'model');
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
  $('n-free').textContent = `Free ${Math.max(0, w - pin - turns).toLocaleString()}`;
}
const canvas = { etag: 1 };
const bumpEtag = () => { canvas.etag++; $('etag').textContent = `etag 0x${canvas.etag.toString(16)}`; };
$('win').value = prefs.win || '32768';
$('win').onchange = () => { prefs.win = $('win').value; savePrefs(); renderGauge(); };
$('canvas').addEventListener('input', () => { bumpEtag(); renderGauge(); });

/* ---------- Chat request ---------- */
function telemetry(r, bytes) {
  $('st-http').textContent = r.status ? `${r.status} ${r.status < 400 ? 'OK' : 'ERR'}` : 'NETWORK ERR';
  if (r.ms !== undefined) { $('st-lat').textContent = r.ms + ' ms'; $('tele-tag').textContent = `${r.status} · ${r.ms}ms`; }
  if (bytes !== undefined) $('st-pay').textContent = (bytes / 1024).toFixed(2) + ' KB';
  if (r.raw !== undefined) $('raw-json').textContent = typeof r.raw === 'string' ? r.raw : JSON.stringify(r.raw, null, 2);
}
async function send(rawText) {
  const ai = currentAi();
  if (!ai) { addError('No AI connector available: open Connections, add a key and allow “Chat completions”.'); return; }
  const images = rawText === undefined ? composerImages() : [];
  const text = rawText === undefined ? composerText() : rawText;
  const outbound = text === 'Test Markdown'
    ? 'Demonstrate Markdown in a concise response: ## Heading, > blockquote, **bold**, *italic*, a 3-item bullet list, a numbered list and a short ```js code block.'
    : text;

  const parts = [];
  state.files.forEach((f) => parts.push(f.isImage ? { inlineData: { mimeType: f.mime, data: f.data } } : { text: `File: ${f.name}\n\`\`\`\n${f.text}\n\`\`\`` }));
  images.forEach((u) => { const m = u.match(/^data:(.+?);base64,(.*)$/); if (m) parts.push({ inlineData: { mimeType: m[1], data: m[2] } }); });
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
  renderAll();

  state.busy = true; state.abort = new AbortController(); syncSend();
  try {
    const r = await mgr.call(ai.id, 'chat', { contents, system: systemPrompt(), model: modelId(ai), signal: state.abort.signal });
    telemetry(r, r.bytes);
    $('st-tok').textContent = `${r.usage.in ?? '--'} / ${r.usage.out ?? '--'}`;
    if (!state.history.includes(userMsg)) return; // reset away while waiting
    const live = state.history.find((m) => m.id === state.pinnedId);
    if (live) { Object.assign(live, { text: r.text, parts: [{ text: r.text }], time: time(), lastPrompt: userMsg.text, by: ai.name }); state.history.push(state.history.splice(state.history.indexOf(live), 1)[0]); }
    else state.history.push({ id: state.nextId++, role: 'model', text: r.text, parts: [{ text: r.text }], time: time(), by: ai.name });
    renderAll();
  } catch (err) {
    if (err.name === 'AbortError') $('st-http').textContent = 'CANCELLED';
    else { telemetry(err); addError(err.code === 'http' ? err.message : `${err.code || 'Network'} failure: ${err.message}`); }
  } finally { state.busy = false; state.abort = null; syncSend(); }
}
function onSendClick() {
  if (state.busy) { state.abort?.abort(); return; }
  if (hasPayload()) send();
}
$('btn-send').onclick = onSendClick;

/* ---------- Canvas AI write (CAS-guarded) ---------- */
let pendingAi = '';
function applyCanvas(text) { $('canvas').value = text; bumpEtag(); renderGauge(); }
$('canvas-go').onclick = async () => {
  const ai = currentAi(); if (!ai) { addError('No AI connector available for canvas writes.'); return; }
  const ask = $('canvas-ask').value.trim(); if (!ask) return;
  const etag = canvas.etag, doc = $('canvas').value;
  $('canvas-go').disabled = true; $('canvas-go').textContent = '…';
  try {
    const r = await mgr.call(ai.id, 'chat', { model: modelId(ai), system: 'You edit documents. Return only the complete revised document in Markdown, no commentary.',
      contents: [{ role: 'user', parts: [{ text: `Document:\n"""\n${doc}\n"""\n\nInstruction: ${ask}` }] }] });
    if (canvas.etag === etag) applyCanvas(r.text);
    else { pendingAi = r.text; $('cf-mine').textContent = $('canvas').value; $('cf-ai').textContent = r.text; $('conflict').showModal(); }
  } catch (e) { addError(e.message); }
  finally { $('canvas-go').disabled = false; $('canvas-go').textContent = 'AI write'; }
};
$('cf-keep').onclick = () => $('conflict').close();
$('cf-force').onclick = () => { applyCanvas(pendingAi); $('conflict').close(); };
$('cf-branch').onclick = () => { applyCanvas(`${$('canvas').value}\n\n---\n<!-- AI branch -->\n${pendingAi}`); $('conflict').close(); };

/* ---------- Connected actions (every one is permission-gated) ---------- */
function actionList() {
  const out = [];
  for (const i of mgr.instances().filter(x => x.driver.category !== 'ai')) {
    for (const c of i.driver.capabilities) if (!c.write) out.push({ id: i.id, cap: c.id, label: `${i.name} · ${c.label}`, ask: i.type === 'custom' });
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
    if (a.ask) { const path = prompt('Request path (relative to base URL)', '/'); if (path === null) return; args = { path }; }
    if (a.cap === 'issue.create') {
      const last = [...state.history].reverse().find(m => m.role === 'model');
      if (!last) { addError('No reply to turn into an issue yet.'); return; }
      const repo = prompt('Repository (owner/name)'); if (!repo) return;
      const r = await mgr.call(a.id, a.cap, { repo, title: last.text.split('\n')[0].replace(/^#+\s*/, '').slice(0, 120) || 'From 2Dev Studio', body: last.text });
      state.history.push({ id: state.nextId++, role: 'model', text: `Created issue: ${r.html_url}`, by: 'GitHub', time: time() }); renderAll(); return;
    }
    const data = await mgr.call(a.id, a.cap, args);
    state.files.push({ name: `${a.id}-${a.cap}.json`, mime: 'text/plain', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) });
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
      <input type="checkbox" class="sw" data-grant="${c.id}" ${e?.grants?.[c.id] && !denied ? 'checked' : ''} ${configured && !denied ? '' : 'disabled'} />
      <span class="flex-1">${esc(c.label)}</span>${c.write ? badge('WRITE', 'border-rose-500/40 text-rose-300') : ''}
      ${remote === true ? badge('✓ key allows', 'border-emerald-500/40 text-emerald-300') : denied ? badge('✗ key lacks scope', 'border-rose-500/40 text-rose-300') : ''}</label>`;
  }).join('');
  const r = e?.remote, note = testNotes.get(i.id);
  return `<details data-id="${esc(i.id)}" class="bg-[#1e293b]/70 border border-slate-700 rounded-xl" ${openCards.has(i.id) ? 'open' : ''}>
    <summary class="flex items-center gap-2 px-3 py-2.5 cursor-pointer list-none">
      <span class="flex-1 text-sm font-semibold truncate">${esc(i.name)}</span>${status}
      <input type="checkbox" class="sw" data-enable ${e?.enabled ? 'checked' : ''} ${configured ? '' : 'disabled'} title="Master switch: off means no API calls" />
    </summary>
    <div class="px-3 pb-3 space-y-2.5 border-t border-slate-700/70 pt-2.5">
      <p class="text-[11px] text-slate-400">${esc(d.help)} ${d.link ? `<a class="underline text-sky-300" target="_blank" rel="noopener" href="${esc(d.link)}">Get a key ↗</a>` : ''}</p>
      ${i.type === 'custom' ? `<label class="block text-[10px] font-mono text-slate-400">Name<input class="fld mt-1" data-name value="${esc(e?.name || '')}" /></label>` : ''}
      ${fields}
      <label class="flex items-center gap-2 text-[11px] text-slate-400"><input type="checkbox" data-remember ${e?.remember === false ? '' : 'checked'} /> Remember on this device (uncheck: forgotten when the tab closes)</label>
      <div class="flex flex-wrap gap-2"><button data-act="save" class="px-3 py-1.5 rounded-lg bg-sky-500 text-slate-950 text-xs font-semibold">Save &amp; verify</button>
        <button data-act="test" class="act !text-xs" ${configured && e.enabled ? '' : 'disabled'}>Re-verify</button>
        ${e ? `<button data-act="remove" class="act !text-xs hover:!text-rose-300">${i.type === 'custom' ? 'Delete' : 'Forget key'}</button>` : ''}</div>
      <div class="text-[11px] font-mono ${note?.err ? 'text-rose-300' : 'text-emerald-300'}">${esc(note?.msg || (r ? `Verified as ${r.identity}` : ''))}</div>
      ${r?.scopes ? `<div class="text-[10px] font-mono text-slate-500 break-words">Key scopes: ${esc(r.scopes.join(', ') || '(none)')}</div>` : ''}
      <div><div class="text-[10px] font-mono uppercase tracking-wider text-slate-400 border-b border-slate-700/70 pb-1 mb-1">App permissions</div>${caps}</div>
    </div></details>`;
}
function renderConnections() {
  const inst = mgr.instances(), parts = [];
  for (const [cat, label] of Object.entries(CATEGORIES)) {
    const items = inst.filter(i => i.driver.category === cat);
    if (!items.length && cat !== 'custom') continue;
    parts.push(`<section><h3 class="text-[10px] font-mono uppercase tracking-wider text-slate-400 mb-1.5">${label}</h3><div class="space-y-2">${items.map(cardHtml).join('')}</div>
      ${cat === 'custom' ? '<button data-act="add-custom" class="mt-2 act !text-xs">+ Add custom API</button>' : ''}</section>`);
  }
  $('conn-body').innerHTML = parts.join('');
}
$('conn-body').addEventListener('toggle', (e) => { const d = e.target.closest?.('details[data-id]'); if (d) d.open ? openCards.add(d.dataset.id) : openCards.delete(d.dataset.id); }, true);
$('conn-body').addEventListener('change', (e) => {
  const id = e.target.closest('details')?.dataset.id; if (!id) return;
  if (e.target.matches('[data-enable]')) mgr.setEnabled(id, e.target.checked);
  else if (e.target.dataset.grant) mgr.setGrant(id, e.target.dataset.grant, e.target.checked);
});
$('conn-body').addEventListener('click', async (e) => {
  if (e.target.closest('[data-enable]')) { e.stopPropagation(); return; }
  const b = e.target.closest('button[data-act]'); if (!b) return;
  if (b.dataset.act === 'add-custom') { const n = prompt('Name for this API'); if (n?.trim()) openCards.add(mgr.addCustom(n.trim())); return; }
  const card = b.closest('details'), id = card.dataset.id;
  if (b.dataset.act === 'remove') { if (confirm('Remove this connector and its saved key?')) { mgr.remove(id); testNotes.delete(id); } return; }
  if (b.dataset.act === 'save') {
    const credentials = {};
    card.querySelectorAll('input[data-f]').forEach(i => { if (i.value.trim() || !i.dataset.secret) credentials[i.dataset.f] = i.value; });
    const name = card.querySelector('[data-name]')?.value.trim();
    mgr.save(id, { credentials, name: name || undefined, remember: card.querySelector('[data-remember]').checked });
    if (!mgr.isConfigured(id)) { testNotes.set(id, { err: true, msg: 'Missing required fields' }); renderConnections(); return; }
    mgr.setEnabled(id, true);
  }
  testNotes.set(id, { msg: 'Verifying…' }); renderConnections();
  try { const r = await mgr.test(id); testNotes.set(id, { msg: `Verified as ${r.identity}` }); }
  catch (err) { testNotes.set(id, { err: true, msg: err.message }); }
  renderConnections();
});
const setPanel = (open) => { $('conn-panel').classList.toggle('translate-x-full', !open); $('conn-overlay').classList.toggle('hidden', !open); };
$('open-conn').onclick = () => setPanel(true);
$('close-conn').onclick = $('conn-overlay').onclick = () => setPanel(false);

function renderPill() {
  const n = mgr.instances().filter(i => mgr.isConfigured(i.id) && i.entry.enabled).length;
  $('vault-dot').className = 'w-2 h-2 rounded-full ' + (n ? 'bg-emerald-400' : 'bg-amber-400');
  $('vault-text').textContent = n ? `${n} connection${n > 1 ? 's' : ''} active` : 'Connect a key';
}
async function renderStorageNote() {
  let p = null; try { p = await navigator.storage?.persisted?.(); } catch { /* unsupported */ }
  $('storage-note').textContent = `Stored in localStorage with an IndexedDB backup · persistent storage ${p ? 'granted: the browser will not evict keys' : 'not granted (browser may evict under pressure)'}.`;
}

function renderConnectors() { renderAi(); renderActions(); renderPill(); renderConnections(); renderGauge(); }
mgr.onChange(renderConnectors);

/* ---------- Wiring ---------- */
$('clear').onclick = () => { state.history = []; state.pinnedId = null; renderAll(); };
document.querySelectorAll('.quick').forEach((b) => b.onclick = () => { if (!state.busy) send(b.dataset.q); });
$('tele-toggle').onclick = () => $('tele-body').classList.toggle('hidden');
$('copy-json').onclick = (e) => { copyText($('raw-json').textContent); e.target.textContent = 'Copied!'; setTimeout(() => e.target.textContent = 'Copy JSON', 1200); };

async function boot() {
  await vault.init();
  try { // pick up a key stored by prototype 05
    const legacy = localStorage.getItem(LEGACY_KEY) || sessionStorage.getItem(LEGACY_KEY);
    if (legacy && !vault.get('gemini')) mgr.save('gemini', { credentials: { apiKey: legacy }, remember: !!localStorage.getItem(LEGACY_KEY) });
    localStorage.removeItem(LEGACY_KEY); sessionStorage.removeItem(LEGACY_KEY);
  } catch { /* storage blocked */ }
  renderConnectors(); renderAll(); syncSend(); renderStorageNote();
}
boot();
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('./sw.js').catch(() => {});
