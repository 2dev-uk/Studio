// Visual diff between two versions of a text: whole lines first, then the changed words inside lines that were
// rewritten. Output is escaped HTML where every change carries a +/− marker and words for screen readers,
// so colour is never the only signal.
import { esc } from './markdown.js';

const MAX_CELLS = 4_000_000, CONTEXT = 3;

// Longest-common-subsequence diff of two arrays -> [[op, item]] with op ' ' (same), '-' (only in a), '+' (only in b).
export function diffItems(a, b) {
  let start = 0, endA = a.length, endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const x = a.slice(start, endA), y = b.slice(start, endB), mid = [];
  if (x.length * y.length > MAX_CELLS) mid.push(...x.map((v) => ['-', v]), ...y.map((v) => ['+', v])); // too large to align: old then new
  else {
    const w = y.length + 1, t = new Uint32Array((x.length + 1) * w);
    for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) t[i * w + j] = x[i] === y[j] ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
    let i = 0, j = 0;
    while (i < x.length && j < y.length) {
      if (x[i] === y[j]) { mid.push([' ', x[i]]); i++; j++; }
      else if (t[(i + 1) * w + j] >= t[i * w + j + 1]) mid.push(['-', x[i++]]);
      else mid.push(['+', y[j++]]);
    }
    while (i < x.length) mid.push(['-', x[i++]]);
    while (j < y.length) mid.push(['+', y[j++]]);
  }
  return [...a.slice(0, start).map((v) => [' ', v]), ...mid, ...a.slice(endA).map((v) => [' ', v])];
}

const words = (s) => s.match(/\s+|\w+|[^\s\w]/g) || [];
// -> [{ op, text, parts? }]. A removed line directly replaced by a new one gets `parts`: [[op, words]] for that line.
export function diffLines(before, after) {
  const ops = diffItems(String(before ?? '').split('\n'), String(after ?? '').split('\n')).map(([op, text]) => ({ op, text }));
  for (let i = 0; i < ops.length;) {
    if (ops[i].op !== '-') { i++; continue; }
    let d = i; while (ops[d]?.op === '-') d++;
    let p = d; while (ops[p]?.op === '+') p++;
    if (d - i === p - d) {
      for (let k = 0; k < d - i; k++) {
        const w = diffItems(words(ops[i + k].text), words(ops[d + k].text));
        if (w.filter(([op]) => op === ' ').length * 2 < w.length) continue; // little in common: show as plain remove and add
        ops[i + k].parts = w.filter(([op]) => op !== '+'); ops[d + k].parts = w.filter(([op]) => op !== '-');
      }
    }
    i = p;
  }
  return ops;
}

export const diffStats = (ops) => ({ added: ops.filter((o) => o.op === '+').length, removed: ops.filter((o) => o.op === '-').length });

const WORD = { '+': 'Added', '-': 'Removed' }, MARK = { '+': '+', '-': '−', ' ': ' ' }, TAG = { '+': 'ins', '-': 'del' };
function lineHtml(o) {
  const body = o.parts ? o.parts.map(([op, t]) => (op === ' ' ? esc(t) : `<${TAG[op]}>${esc(t)}</${TAG[op]}>`)).join('') : esc(o.text);
  const cls = o.op === '+' ? 'df-add' : o.op === '-' ? 'df-del' : 'df-same';
  return `<div class="${cls}"><span class="df-mark" aria-hidden="true">${MARK[o.op]}</span>${o.op === ' ' ? '' : `<span class="sr-only">${WORD[o.op]}: </span>`}${body || ' '}</div>`;
}
// Unchanged stretches longer than the context on both sides are folded to one line.
export function diffHtml(before, after) {
  const ops = diffLines(before, after), { added, removed } = diffStats(ops);
  if (!added && !removed) return '<p class="text-xs text-slate-400">No differences from the previous version.</p>';
  const out = [];
  for (let i = 0; i < ops.length;) {
    if (ops[i].op !== ' ') { out.push(lineHtml(ops[i++])); continue; }
    let e = i; while (ops[e]?.op === ' ') e++;
    const head = i === 0 ? 0 : CONTEXT, tail = e === ops.length ? 0 : CONTEXT, hidden = e - i - head - tail;
    if (hidden > 1) out.push(...ops.slice(i, i + head).map(lineHtml), `<div class="df-skip">⋯ ${hidden} unchanged lines</div>`, ...ops.slice(e - tail, e).map(lineHtml));
    else out.push(...ops.slice(i, e).map(lineHtml));
    i = e;
  }
  const n = (k, w) => `${k} line${k === 1 ? '' : 's'} ${w}`;
  return `<div role="group" aria-label="Changes from the previous version"><p class="text-[10px] font-mono text-slate-400"><span class="text-emerald-300">+ ${n(added, 'added')}</span> · <span class="text-rose-300">− ${n(removed, 'removed')}</span></p><pre class="code-view diff-view" tabindex="0">${out.join('')}</pre></div>`;
}
