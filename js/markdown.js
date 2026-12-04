// Safe Markdown renderer: everything is HTML-escaped first, then a small set of block and inline rules is applied.
import { highlight } from './highlight.js';

export const esc = (r) => String(r).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const link = (href, label) => `<a href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`;
// Input is already escaped. Only http(s) and mailto links become anchors; remote images are never loaded.
function inline(s) {
  const keep = [];
  const hold = (html) => { keep.push(html); return `@@I${keep.length - 1}@@`; };
  s = s.replace(/`([^`]+)`/g, (_, c) => hold(`<code>${c}</code>`));
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, t, u) => /^(https?:\/\/|mailto:)/i.test(u) ? hold(link(u, t)) : m);
  s = s.replace(/(^|[\s(])(https?:\/\/[^\s<]+?)(?=[.,;:!?)]*(\s|$))/g, (_, pre, u) => pre + hold(link(u, u)));
  s = s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\*(.+?)\*/g, '<em>$1</em>');
  return s.replace(/@@I(\d+)@@/g, (_, i) => keep[+i]);
}

const LIST = /^(\s*)([-*+]|\d+[.)]) (.+)$/;
const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const cells = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());

function listHtml(items) {
  let html = '';
  const stack = [];
  for (const it of items) {
    while (stack.length && it.indent < stack.at(-1).indent) html += `</li></${stack.pop().tag}>`;
    if (stack.length && it.indent === stack.at(-1).indent) html += '</li>';
    else { stack.push({ indent: it.indent, tag: it.ordered ? 'ol' : 'ul' }); html += `<${stack.at(-1).tag}>`; }
    html += `<li>${inline(it.text)}`;
  }
  while (stack.length) html += `</li></${stack.pop().tag}>`;
  return html;
}

function tableHtml(head, sep, rows) {
  const align = cells(sep).map((c) => c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : '');
  const row = (cs, tag) => `<tr>${cs.map((c, i) => `<${tag}${align[i] ? ` style="text-align:${align[i]}"` : ''}>${inline(c)}</${tag}>`).join('')}</tr>`;
  return `<table><thead>${row(cells(head), 'th')}</thead><tbody>${rows.map((r) => row(cells(r), 'td')).join('')}</tbody></table>`;
}

export function md(text) {
  const blocks = [];
  const src = String(text).replace(/```([a-zA-Z0-9_-]*)\n?([\s\S]*?)```/g, (_, l, c) => { blocks.push(`<pre><code>${highlight(c.trim(), l)}</code></pre>`); return `@@B${blocks.length - 1}@@`; });
  const lines = esc(src).replace(/\t/g, '    ').split('\n');
  const out = [];
  let para = [];
  const flush = () => { if (para.length) out.push(`<p>${inline(para.join('<br />'))}</p>`); para = []; };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i], t = line.trim();
    let m;
    if (!t) flush();
    else if (/^@@B\d+@@$/.test(t)) { flush(); out.push(t); }
    else if ((m = /^(#{1,6}) (.+)$/.exec(t))) { flush(); const h = Math.min(3, m[1].length); out.push(`<h${h}>${inline(m[2])}</h${h}>`); }
    else if (/^(-{3,}|\*{3,})$/.test(t)) { flush(); out.push('<hr />'); }
    else if (/^&gt;/.test(t)) {
      flush(); const q = [];
      for (; i < lines.length && /^&gt;/.test(lines[i].trim()); i++) q.push(lines[i].trim().replace(/^&gt; ?/, ''));
      i--; out.push(`<blockquote>${inline(q.join('<br />'))}</blockquote>`);
    } else if (t.includes('|') && lines[i + 1]?.includes('-') && TABLE_SEP.test(lines[i + 1]) && cells(lines[i + 1]).length === cells(t).length) {
      flush(); const rows = []; let j = i + 2;
      for (; j < lines.length && lines[j].trim() && lines[j].includes('|'); j++) rows.push(lines[j]);
      out.push(tableHtml(t, lines[i + 1], rows)); i = j - 1;
    } else if (LIST.test(line)) {
      flush(); const items = [];
      for (; i < lines.length && (m = LIST.exec(lines[i])); i++) items.push({ indent: m[1].length, ordered: /\d/.test(m[2]), text: m[3] });
      i--; out.push(listHtml(items));
    } else para.push(t);
  }
  flush();
  return out.join('').replace(/@@B(\d+)@@/g, (_, i) => blocks[+i]);
}
