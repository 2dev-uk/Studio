// Read-only previews of attachments in the chat. Pure string builders: every value from a file is escaped,
// HTML runs in a script-less sandbox that cannot load remote content, and video only loads after a click.
import { esc, md } from './markdown.js';
import { highlight } from './highlight.js';
import { parseCsv, splitSheets } from './sheets.js';

const MAX_ROWS = 200, MAX_COLS = 50, MAX_CHARS = 100_000;
const CODE = /^(js|mjs|cjs|jsx|ts|tsx|css|scss|less|py|rb|go|rs|java|kt|swift|c|h|cpp|hpp|cs|php|sh|bash|zsh|sql|yaml|yml|toml|ini|xml|vue|lua|pl|r|dart|gradle|dockerfile|makefile)$/;
const LABELS = { image: 'Image', pdf: 'PDF', sheet: 'Spreadsheet', csv: 'CSV', json: 'JSON', openapi: 'OpenAPI', markdown: 'Markdown', html: 'HTML', mhtml: 'Web archive', svg: 'SVG', document: 'Document', text: 'Text' };
const LANG_LABELS = { js: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript', ts: 'TypeScript', css: 'CSS', py: 'Python', yml: 'YAML', yaml: 'YAML', sh: 'Shell', xml: 'XML', sql: 'SQL' };

const isOpenApiJson = (text) => { try { const j = JSON.parse(text); return !!j && typeof j === 'object' && typeof (j.openapi ?? j.swagger) === 'string' && typeof j.paths === 'object'; } catch { return false; } };
const isOpenApiYaml = (text) => /^(openapi|swagger)\s*:/m.test(text) && /^paths\s*:/m.test(text);

// -> { id, label, lang? }. `f.format` is a hint from the source ('document' for a Google Doc, 'csv' for a Google Sheet);
// otherwise the name decides, with the content settling JSON/YAML that is really an OpenAPI description.
export function formatOf(f) {
  const of = (id, lang) => ({ id, lang, label: id === 'code' ? LANG_LABELS[lang] || lang.toUpperCase() : LABELS[id] });
  if (f.isImage) return of('image');
  if (f.isDoc) return of('pdf');
  const name = String(f.name || '').toLowerCase(), ext = /\.([a-z0-9]+)$/.exec(name)?.[1] || (/(^|\/)(dockerfile|makefile)$/.exec(name)?.[2] ?? ''), text = String(f.text ?? '');
  if (LABELS[f.format]) return of(f.format);
  if (ext === 'svg') return of('svg');
  if (ext === 'csv' || ext === 'tsv') return of('csv');
  if (ext === 'xlsx' || ext === 'xls') return of('sheet');
  if (ext === 'json') return of(isOpenApiJson(text) ? 'openapi' : 'json');
  if ((ext === 'yaml' || ext === 'yml') && isOpenApiYaml(text)) return of('openapi');
  if (ext === 'md' || ext === 'markdown') return of('markdown');
  if (ext === 'html' || ext === 'htm') return of('html');
  if (ext === 'mht' || ext === 'mhtml') return of('mhtml');
  if (ext === 'docx' || ext === 'doc' || ext === 'gdoc' || ext === 'rtf') return of('document');
  if (CODE.test(ext)) return of('code', ext);
  return of('text');
}

/* ---------- Building blocks ---------- */
const clip = (text) => { const s = String(text ?? ''); return s.length > MAX_CHARS ? { s: s.slice(0, MAX_CHARS), cut: true } : { s, cut: false }; };
const note = (msg) => `<p class="text-[10px] font-mono text-slate-400">${esc(msg)}</p>`;
const cutNote = (c) => (c.cut ? note(`Preview shows the first ${MAX_CHARS.toLocaleString('en-GB')} characters.`) : '');
const codeBlock = (text, lang) => { const c = clip(text); return `<pre class="code-view max-h-96 overflow-auto" tabindex="0"><code>${highlight(c.s, lang)}</code></pre>${cutNote(c)}`; };
const prose = (text) => { const c = clip(text); return `<div class="md-render text-sm text-slate-100 max-h-96 overflow-auto" tabindex="0">${c.s.split(/\n{2,}/).filter((p) => p.trim()).map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('')}</div>${cutNote(c)}`; };
const plain = (text) => { const c = clip(text); return `<pre class="whitespace-pre-wrap break-words text-xs text-slate-200 max-h-96 overflow-auto" tabindex="0">${esc(c.s)}</pre>${cutNote(c)}`; };

export function tableHtml(rows, caption) {
  if (!rows.length) return note('This sheet is empty.');
  const width = Math.min(MAX_COLS, Math.max(...rows.map((r) => r.length))), shown = rows.slice(0, MAX_ROWS + 1);
  const line = (r, tag, extra = '') => `<tr>${Array.from({ length: width }, (_, i) => `<${tag}${extra}>${esc(r[i] ?? '')}</${tag}>`).join('')}</tr>`;
  const cut = [rows.length > shown.length && `first ${MAX_ROWS} of ${rows.length - 1} rows`, Math.max(...rows.map((r) => r.length)) > width && `first ${MAX_COLS} columns`].filter(Boolean).join(', ');
  return `<div class="md-render max-h-96 overflow-auto" tabindex="0" role="region" aria-label="${esc(caption)}"><table><caption class="sr-only">${esc(caption)}</caption><thead>${line(shown[0], 'th', ' scope="col"')}</thead><tbody>${shown.slice(1).map((r) => line(r, 'td')).join('')}</tbody></table></div>${cut ? note(`Showing the ${cut}.`) : ''}`;
}
const sheetsHtml = (sheets, name) => sheets.map((s) => (sheets.length > 1 ? `<h4 class="text-[11px] font-mono text-sky-300 mt-1">${esc(s.name)}</h4>` : '') + tableHtml(s.rows, s.name ? `${name}: ${s.name}` : name)).join('') || note('This workbook is empty.');

// Scripts never run (empty sandbox) and nothing is fetched: only inline styles and data: images are allowed.
const FRAME_CSP = "default-src 'none'; img-src data:; media-src data:; font-src data:; style-src 'unsafe-inline'";
// The policy goes first (after any doctype, which keeps standards mode), so nothing in the page can precede it.
export function htmlFrame(html, title) {
  const head = `<meta http-equiv="Content-Security-Policy" content="${FRAME_CSP}"><base target="_blank">`;
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html)?.[0] || '';
  const doc = doctype + head + html.slice(doctype.length);
  return `<iframe sandbox="" referrerpolicy="no-referrer" title="${esc(title)}" class="w-full h-96 bg-white rounded-xl border border-slate-700" srcdoc="${esc(doc)}"></iframe>`;
}

/* ---------- OpenAPI ---------- */
const METHODS = ['get', 'put', 'post', 'delete', 'patch', 'options', 'head', 'trace'];
const unquote = (s) => String(s ?? '').trim().replace(/^(['"])(.*)\1$/, '$2');
// Just enough YAML for the outline: info, servers' urls, and each path's methods with their summaries.
function openApiFromYaml(text) {
  const spec = { info: {}, paths: {}, servers: [] }; let top = '', path = null, method = null, pathIndent = -1, methodIndent = -1;
  for (const raw of String(text).split('\n')) {
    if (!raw.trim() || /^\s*#/.test(raw)) continue;
    const indent = raw.search(/\S/), m = /^\s*(?:-\s+)?(?:"([^"]+)"|'([^']+)'|([^\s:#][^:]*?))\s*:(?:\s+(.*))?$/.exec(raw);
    if (!m) continue;
    const key = m[1] ?? m[2] ?? m[3], value = unquote(m[4]);
    if (indent === 0) { top = key; if (key === 'openapi' || key === 'swagger') spec[key] = value; pathIndent = -1; continue; }
    if (top === 'info' && ['title', 'version', 'description'].includes(key) && spec.info[key] === undefined) spec.info[key] = value;
    else if (top === 'servers' && key === 'url') spec.servers.push({ url: value });
    else if (top === 'paths') {
      if (pathIndent < 0) pathIndent = indent;
      if (indent === pathIndent) { path = key; spec.paths[path] = {}; method = null; methodIndent = -1; continue; }
      if (!path) continue;
      if (methodIndent < 0) methodIndent = indent;
      if (indent === methodIndent) { method = METHODS.includes(key.toLowerCase()) ? key.toLowerCase() : null; if (method) spec.paths[path][method] = {}; }
      else if (method && key === 'summary' && spec.paths[path][method].summary === undefined) spec.paths[path][method].summary = value;
    }
  }
  return spec;
}
function openApiHtml(text, name) {
  let spec; try { spec = JSON.parse(text); } catch { spec = openApiFromYaml(text); }
  const info = spec.info || {}, ops = [];
  for (const [p, item] of Object.entries(spec.paths || {})) for (const m of METHODS) if (item?.[m]) ops.push([m.toUpperCase(), p, item[m].summary || item[m].operationId || '']);
  const servers = (spec.servers || []).map((s) => s?.url).filter(Boolean);
  return `<div class="space-y-1"><div class="text-sm font-semibold text-slate-100">${esc(info.title || name)} <span class="text-[10px] font-mono text-slate-400">${esc([info.version && `v${info.version}`, `${spec.openapi ? 'OpenAPI' : 'Swagger'} ${spec.openapi || spec.swagger || ''}`.trim()].filter(Boolean).join(' · '))}</span></div>
    ${info.description ? `<p class="text-xs text-slate-300">${esc(String(info.description).slice(0, 400))}</p>` : ''}${servers.length ? `<p class="text-[11px] font-mono text-slate-400">Servers: ${esc(servers.join(', '))}</p>` : ''}
    ${ops.length ? tableHtml([['Method', 'Path', 'Summary'], ...ops], `${info.title || name}: ${ops.length} operation${ops.length === 1 ? '' : 's'}`) : note('No operations found under paths.')}
    <details><summary class="cursor-pointer text-[11px] font-mono text-slate-400">Source</summary>${codeBlock(text, /^\s*[{[]/.test(text) ? 'json' : 'yaml')}</details></div>`;
}

/* ---------- MHTML (web archive: a MIME multipart file) ---------- */
const bytesOf = (s) => Uint8Array.from(s, (ch) => ch.charCodeAt(0) & 255);
function decodePart(body, encoding, charset) {
  const enc = String(encoding || '').toLowerCase();
  const decode = (bytes) => { try { return new TextDecoder(charset || 'utf-8').decode(bytes); } catch { return new TextDecoder().decode(bytes); } };
  if (enc === 'base64') { try { return decode(bytesOf(atob(body.replace(/\s+/g, '')))); } catch { return ''; } }
  if (enc === 'quoted-printable') return decode(bytesOf(body.replace(/=\r?\n/g, '').replace(/=([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))));
  return body;
}
// -> [{ type, location, id, encoding, charset, body }] or null when the text is not a multipart archive.
export function mhtmlParts(text) {
  const s = String(text ?? ''), boundary = /boundary="?([^";\r\n]+)"?/i.exec(s.slice(0, 4000))?.[1];
  if (!boundary) return null;
  return s.split(`--${boundary}`).slice(1).filter((p) => !p.startsWith('--')).map((p) => {
    const part = p.replace(/^\r?\n/, ''), cut = part.search(/\r?\n\r?\n/), head = (cut < 0 ? part : part.slice(0, cut)).replace(/\r?\n[ \t]+/g, ' ');
    const h = (name) => new RegExp(`^${name}:\\s*(.*)$`, 'im').exec(head)?.[1].trim() || '';
    return { type: h('Content-Type').split(';')[0].trim().toLowerCase(), charset: /charset="?([\w-]+)"?/i.exec(h('Content-Type'))?.[1], encoding: h('Content-Transfer-Encoding'), location: h('Content-Location'), id: h('Content-ID').replace(/^<|>$/g, ''), body: cut < 0 ? '' : part.slice(cut).replace(/^\r?\n\r?\n/, '').replace(/\r?\n$/, '') };
  });
}
// The archive's page with its own images inlined as data: URLs, or null.
export function mhtmlHtml(text) {
  const parts = mhtmlParts(text), page = parts?.find((p) => p.type === 'text/html');
  if (!page) return null;
  let html = decodePart(page.body, page.encoding, page.charset);
  for (const p of parts) {
    if (!/^image\/(png|jpeg|gif|webp|svg\+xml)$/.test(p.type) || String(p.encoding).toLowerCase() !== 'base64') continue;
    const data = `data:${p.type};base64,${p.body.replace(/\s+/g, '')}`;
    for (const ref of [p.location, p.id && `cid:${p.id}`].filter(Boolean)) html = html.split(`"${ref}"`).join(`"${data}"`).split(`"${esc(ref)}"`).join(`"${data}"`);
  }
  return html;
}

/* ---------- One attachment ---------- */
export function previewHtml(f) {
  const { id, lang } = formatOf(f), name = f.name || 'file', text = String(f.text ?? '');
  if (id === 'image') return `<img src="data:${esc(f.mime)};base64,${esc(f.data)}" alt="${esc(name)}" class="max-h-96 max-w-full rounded-lg" />`;
  if (id === 'pdf') return `<iframe src="data:application/pdf;base64,${esc(f.data)}" title="${esc(name)}" class="w-full h-[32rem] bg-white rounded-xl border border-slate-700"></iframe><p class="text-[11px] text-slate-400">Not showing? <a class="underline text-sky-300" href="data:application/pdf;base64,${esc(f.data)}" download="${esc(name)}">Download ${esc(name)}</a> to open it in a PDF reader.</p>`;
  if (id === 'svg') return `<img src="data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}" alt="${esc(name)}" class="max-h-96 max-w-full rounded-lg bg-white p-2" /><details><summary class="cursor-pointer text-[11px] font-mono text-slate-400">Source</summary>${codeBlock(text, 'svg')}</details>`;
  if (id === 'csv') return tableHtml(parseCsv(text, /\.tsv$/i.test(name) ? '\t' : undefined), name);
  if (id === 'sheet') return sheetsHtml(splitSheets(text), name);
  if (id === 'openapi') return openApiHtml(text, name);
  if (id === 'json') { let pretty = text; try { pretty = JSON.stringify(JSON.parse(text), null, 2); } catch { /* shown as written */ } return codeBlock(pretty, 'json'); }
  if (id === 'markdown') { const c = clip(text); return `<div class="md-render text-sm text-slate-100 max-h-96 overflow-auto" tabindex="0">${md(c.s)}</div>${cutNote(c)}`; }
  if (id === 'html') return htmlFrame(clip(text).s, name);
  if (id === 'mhtml') { const html = mhtmlHtml(text); return html ? htmlFrame(html, name) : note('No web page was found in this archive.') + plain(text); }
  if (id === 'document') return prose(text);
  if (id === 'code') return codeBlock(text, lang);
  return plain(text);
}

const ICON = { image: '🖼', pdf: '📕', sheet: '📊', csv: '📊', svg: '🖼' };
// Attachments of one message: pictures are shown straight away, everything else opens on demand.
// `open` holds the indexes of opened previews; a closed one costs nothing to render.
export function attachmentsHtml(files, open = {}) {
  return (files || []).map((f, i) => {
    const fmt = formatOf(f), name = esc(f.name || 'file');
    if (fmt.id === 'image') return `<figure class="inline-block align-top mr-1"><img src="data:${esc(f.mime)};base64,${esc(f.data)}" alt="${name}" class="max-h-40 max-w-full rounded-lg" /><figcaption class="text-[10px] font-mono text-sky-300/75">${name}</figcaption></figure>`;
    return `<details data-pv="${i}" ${open[i] ? 'open' : ''} class="rounded-lg border border-slate-700 bg-[#0f172a]/60"><summary class="cursor-pointer px-2 py-1 text-[11px] font-mono text-sky-200"><span aria-hidden="true">${ICON[fmt.id] || '📄'}</span> ${name} <span class="text-slate-400">· ${esc(fmt.label)} preview</span></summary><div data-pv-body class="p-2">${open[i] ? previewHtml(f) : ''}</div></details>`;
  }).join('');
}

/* ---------- YouTube ---------- */
const YT = /https?:\/\/(?:www\.|m\.|music\.)?(?:youtube(?:-nocookie)?\.com\/(?:watch\?(?:[^\s#]*?&)?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([\w-]{11})(?![\w-])/g;
export const youtubeIds = (text) => [...new Set([...String(text ?? '').matchAll(YT)].map((m) => m[1]))];
// Nothing is requested from YouTube until the button is pressed; `open` holds the ids already playing.
export const youtubeHtml = (text, open = {}) => youtubeIds(text).map((id) => (open[id]
  ? `<iframe src="https://www.youtube-nocookie.com/embed/${id}" title="YouTube video ${id}" sandbox="allow-scripts allow-same-origin allow-presentation allow-popups" allow="encrypted-media; picture-in-picture; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin" class="w-full aspect-video rounded-xl border border-slate-700"></iframe>`
  : `<button type="button" class="act" data-a="yt" data-yt="${id}" title="Loads the player from youtube-nocookie.com"><span aria-hidden="true">▶</span> Play YouTube video ${id}</button>`)).join('');
