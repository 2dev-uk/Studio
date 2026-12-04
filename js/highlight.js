// Dependency-free syntax colouring and reply-format detection. Output is always HTML-escaped.
const esc = (r) => String(r).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const span = (cls, t) => `<span class="tk-${cls}">${esc(t)}</span>`;

const KW = 'abstract|as|async|await|break|case|catch|class|const|continue|def|default|del|do|elif|else|enum|except|export|extends|false|finally|fn|for|from|func|function|if|import|in|interface|is|lambda|let|match|new|none|None|null|package|pass|pub|raise|return|self|static|struct|super|switch|this|throw|true|True|False|try|type|undefined|use|var|void|while|with|yield';
const HASH_LANGS = /^(py|python|sh|bash|shell|zsh|yaml|yml|toml|rb|ruby|r|ini|dockerfile)$/;

function scan(code, re, classify) {
  let out = '', last = 0, m;
  re.lastIndex = 0;
  while ((m = re.exec(code))) {
    if (m[0] === '') { re.lastIndex++; continue; }
    out += esc(code.slice(last, m.index)) + classify(m);
    last = m.index + m[0].length;
  }
  return out + esc(code.slice(last));
}

function htmlTag(tag) {
  if (tag.startsWith('<!--')) return span('c', tag);
  const m = tag.match(/^(<\/?)([^\s>\/]*)([\s\S]*?)(\/?>)$/);
  if (!m) return esc(tag);
  const attrs = scan(m[3], /("[^"]*"|'[^']*')|([^\s=]+)(?==)/g, (a) => a[1] ? span('s', a[0]) : span('a', a[0]));
  return esc(m[1]) + span('t', m[2]) + attrs + esc(m[4]);
}
const htmlHl = (code) => scan(code, /<!--[\s\S]*?-->|<\/?[a-zA-Z!][^>]*>/g, (m) => htmlTag(m[0]));

function mdHl(code) {
  let fence = false;
  return code.split('\n').map((line) => {
    if (/^\s*```/.test(line)) { fence = !fence; return span('k', line); }
    if (fence) return span('s', line);
    if (/^#{1,6}\s/.test(line)) return span('t', line);
    if (/^\s*>/.test(line)) return span('c', line);
    const marker = line.match(/^(\s*(?:[-*+]|\d+\.)\s)([\s\S]*)$/);
    const body = marker ? marker[2] : line;
    const inline = scan(body, /(`[^`]+`)|(\*\*[^*]+\*\*)|(\[[^\]]*\]\([^)]*\))/g, (m) => m[1] ? span('s', m[0]) : m[2] ? span('k', m[0]) : span('a', m[0]));
    return (marker ? span('k', marker[1]) : '') + inline;
  }).join('\n');
}

function genericHl(code, lang) {
  const comment = HASH_LANGS.test(lang) ? '#[^\\n]*' : (lang === 'css' ? '' : '\\/\\/[^\\n]*|') + '\\/\\*[\\s\\S]*?\\*\\/';
  const re = new RegExp(`(${comment})|("(?:\\\\.|[^"\\\\\\n])*"|'(?:\\\\.|[^'\\\\\\n])*'|\`(?:\\\\.|[^\`\\\\])*\`)|(\\b\\d+(?:\\.\\d+)?\\b)|(\\b(?:${KW})\\b)`, 'g');
  return scan(code, re, (m) => span(m[1] ? 'c' : m[2] ? 's' : m[3] ? 'n' : 'k', m[0]));
}

export function highlight(code, lang = '') {
  const l = String(lang).toLowerCase();
  if (/^(html?|xml|svg|vue)$/.test(l)) return htmlHl(code);
  if (/^(md|markdown)$/.test(l)) return mdHl(code);
  return genericHl(code, l);
}

// Works out how an agent reply should be displayed.
// kind: 'html' (full page or ```html fence), 'md' (default) or 'code' (a single fenced block in another language).
export function detectFormat(text) {
  const t = String(text ?? '').trim();
  const fence = t.match(/^```([a-zA-Z0-9_+-]*)[ \t]*\n([\s\S]*?)\n?```$/);
  if (fence && !/\n```/.test(fence[2])) {
    const lang = fence[1].toLowerCase();
    if (/^html?$/.test(lang)) return { kind: 'html', lang: 'html', source: fence[2] };
    if (/^(md|markdown)$/.test(lang)) return { kind: 'md', lang: 'md', source: fence[2] };
    return { kind: 'code', lang: lang || 'text', source: fence[2] };
  }
  if (/^(<!doctype\s+html|<html[\s>])/i.test(t)) return { kind: 'html', lang: 'html', source: t };
  return { kind: 'md', lang: 'md', source: String(text ?? '') };
}
