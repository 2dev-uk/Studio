// Lineage engine: hashing, 2DevEnvelope v1, token estimates, safe rendering, drift highlights, diff.

export const CONTEXT = 'https://2dev.uk/ns/lineage/v1';

export async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export const estimateTokens = text => Math.ceil((text || '').length / 4);

export const escapeHtml = s => String(s).replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function slug(s) {
  return (s || 'untitled').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'untitled';
}

export function titleFrom(md) {
  const m = /^#\s+(.+)$/m.exec(md || '');
  return m ? m[1].trim() : ((md || '').split('\n').find(l => l.trim()) || 'Untitled').slice(0, 60);
}

export async function newRootEnvelope(title, bodyMarkdown, driver = 'local') {
  const id = `urn:2dev:artefact:${slug(title)}-${Date.now().toString(36)}`;
  return finalize({
    '@context': CONTEXT, id, title,
    lineage: { canonicalRootId: id, parentId: null, rehashDepth: 0, contentSha256: '' },
    storageSync: { driver, remoteFileId: null, remoteETag: null, writeMode: 'create-branch', lastSyncedAt: null },
    contextBudget: { pinInContext: true, estimatedTokens: 0 },
    bodyMarkdown
  });
}

export async function branchEnvelope(parent, bodyMarkdown, driver) {
  const id = `urn:2dev:artefact:${slug(parent.title)}-${Date.now().toString(36)}`;
  return finalize({
    '@context': CONTEXT, id, title: titleFrom(bodyMarkdown) || parent.title,
    lineage: {
      canonicalRootId: parent.lineage.canonicalRootId, parentId: parent.id,
      rehashDepth: parent.lineage.rehashDepth + 1, contentSha256: ''
    },
    storageSync: { driver, remoteFileId: null, remoteETag: null, writeMode: 'create-branch', lastSyncedAt: null },
    contextBudget: { pinInContext: false, estimatedTokens: 0 },
    bodyMarkdown
  });
}

export async function finalize(env) {
  env.lineage.contentSha256 = await sha256Hex(env.bodyMarkdown);
  env.contextBudget.estimatedTokens = estimateTokens(env.bodyMarkdown);
  return env;
}

// Self-contained Markdown file: body + JSON-LD sidecar in an HTML comment.
const OPEN = '<!-- 2DevEnvelope v1\n', CLOSE = '\n-->';

export function serialize(env) {
  const meta = { ...env }; delete meta.bodyMarkdown;
  const json = JSON.stringify(meta, null, 2).replace(/>/g, '\\u003e');
  return `${env.bodyMarkdown.replace(/\s+$/, '')}\n\n${OPEN}${json}${CLOSE}\n`;
}

export function parse(text) {
  const i = text.lastIndexOf(OPEN);
  if (i < 0) throw new Error('Missing 2DevEnvelope sidecar');
  const j = text.indexOf(CLOSE, i);
  const meta = JSON.parse(text.slice(i + OPEN.length, j));
  meta.bodyMarkdown = text.slice(0, i).replace(/\n+$/, '');
  return meta;
}

// Minimal safe Markdown: everything is escaped first, then a small subset is re-introduced.
export function renderMarkdown(md) {
  const out = [];
  let inCode = false, list = false;
  const inline = s => escapeHtml(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>');
  const closeList = () => { if (list) { out.push('</ul>'); list = false; } };
  for (const line of md.split('\n')) {
    if (line.startsWith('```')) { closeList(); out.push(inCode ? '</pre>' : '<pre>'); inCode = !inCode; continue; }
    if (inCode) { out.push(escapeHtml(line) + '\n'); continue; }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) { closeList(); out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`); continue; }
    const li = /^\s*[-*]\s+(.*)$/.exec(line);
    if (li) { if (!list) { out.push('<ul>'); list = true; } out.push(`<li>${inline(li[1])}</li>`); continue; }
    closeList();
    if (line.trim()) out.push(`<p>${inline(line)}</p>`);
  }
  closeList();
  if (inCode) out.push('</pre>');
  return out.join('\n');
}

// Zero-DOM-mutation drift squiggles via the CSS Custom Highlight API.
export function applyDriftHighlight(container, depth, threshold = 3) {
  if (!('highlights' in CSS) || typeof Highlight === 'undefined') return false;
  CSS.highlights.delete('drift');
  if (depth < threshold) return true;
  const ranges = [];
  for (const el of container.querySelectorAll('p, li')) {
    const r = new Range(); r.selectNodeContents(el); ranges.push(r);
  }
  CSS.highlights.set('drift', new Highlight(...ranges));
  return true;
}

// Line diff (LCS) -> [{t:'same'|'add'|'del', s}]
export function diffLines(a, b) {
  const x = a.split('\n'), y = b.split('\n');
  const n = x.length, m = y.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i][j] = x[i] === y[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const res = []; let i = 0, j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) { res.push({ t: 'same', s: x[i] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) res.push({ t: 'del', s: x[i++] });
    else res.push({ t: 'add', s: y[j++] });
  }
  while (i < n) res.push({ t: 'del', s: x[i++] });
  while (j < m) res.push({ t: 'add', s: y[j++] });
  return res;
}
