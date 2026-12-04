// Conversation model: roles, revisions, model mapping and MD/PDF export. Pure logic, no DOM.
export const ROLES = { customer: 'Customer', human: 'Human agent', ai: 'AI agent', user: 'You' };

let seq = 0;
export class Conversation {
  constructor() { this.messages = []; }

  add(role, content, extra = {}) {
    const m = { id: `m${Date.now().toString(36)}${seq++}`, role, revisions: [content], rev: 0, ts: new Date().toISOString(), ...extra };
    this.messages.push(m);
    return m;
  }
  get(id) { return this.messages.find(m => m.id === id); }
  text(m) { return m.revisions[m.rev]; }

  // Adds a new version of a message; later messages are dropped because they answered the old version.
  revise(id, content) {
    const i = this.messages.findIndex(m => m.id === id);
    if (i < 0) throw new Error('No such message');
    const m = this.messages[i];
    m.revisions.push(content); m.rev = m.revisions.length - 1; m.draft = m.role === 'ai' ? m.draft : false;
    this.messages.length = i + 1;
    return m;
  }
  selectRevision(id, rev) {
    const m = this.get(id);
    if (m && rev >= 0 && rev < m.revisions.length) m.rev = rev;
    return m;
  }
  clear() { this.messages = []; }

  // Customer/human lines are the user side of the model dialogue (labelled), AI lines are the assistant side.
  toModelMessages() {
    return this.messages.map(m => m.role === 'ai'
      ? { role: 'assistant', content: this.text(m) }
      : { role: 'user', content: m.role === 'user' ? this.text(m) : `[${ROLES[m.role]}] ${this.text(m)}` });
  }
  tokens(estimate) { return this.messages.reduce((n, m) => n + estimate(this.text(m)), 0); }
}

export function toMarkdown(conv, title = 'Conversation') {
  const out = [`# ${title}`, ''];
  for (const m of conv.messages) {
    out.push(`**${ROLES[m.role] || m.role}** · ${m.ts}${m.revisions.length > 1 ? ` · v${m.rev + 1}/${m.revisions.length}` : ''}`, '', conv.text(m), '');
  }
  return out.join('\n');
}

// Minimal dependency-free PDF (Helvetica, WinAnsi). Non-Latin-1 characters become '?'.
export function textToPdf(text, { title = 'Document' } = {}) {
  const W = 595, H = 842, M = 50, LH = 14, MAXC = 92;
  const clean = s => s.replace(/[^\x20-\x7E\xA0-\xFF]/g, c => ({ '\u2018': "'", '\u2019': "'", '\u201C': '"', '\u201D': '"', '\u2013': '-', '\u2014': '-', '\u2026': '...' }[c] || '?'));
  const esc = s => s.replace(/[\\()]/g, '\\$&');
  const lines = [];
  for (const raw of text.split('\n')) {
    let l = clean(raw.replace(/\t/g, "    "));
    if (!l) { lines.push(''); continue; }
    while (l.length > MAXC) {
      let cut = l.lastIndexOf(' ', MAXC); if (cut < 20) cut = MAXC;
      lines.push(l.slice(0, cut)); l = l.slice(cut).trimStart();
    }
    lines.push(l);
  }
  const perPage = Math.floor((H - 2 * M) / LH);
  const pages = [];
  for (let i = 0; i < lines.length || i === 0; i += perPage) pages.push(lines.slice(i, i + perPage));
  const objs = [];
  const add = s => objs.push(s) && objs.length;
  add('<< /Type /Catalog /Pages 2 0 R >>');
  add(''); // pages, filled below
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const kids = [];
  for (const pl of pages) {
    const stream = `BT /F1 10 Tf ${LH} TL ${M} ${H - M} Td ${pl.map(l => `(${esc(l)}) Tj T*`).join(' ')} ET`;
    const c = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${c} 0 R >>`));
  }
  objs[1] = `<< /Type /Pages /Kids [${kids.map(k => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  const info = add(`<< /Title (${esc(clean(title))}) >>`);
  let pdf = '%PDF-1.4\n'; const offs = [];
  objs.forEach((o, i) => { offs.push(pdf.length); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('')}`;
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Uint8Array.from(pdf, c => c.charCodeAt(0) & 255);
}
