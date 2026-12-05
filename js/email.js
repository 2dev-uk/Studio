// Turns provider mail records into one plain shape and a readable text listing.
// Header text is attacker-controlled, so it is flattened before display or use as model context:
// no line breaks (forged extra headers), no control or direction-override characters (spoofed senders), bounded length.
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]+/g;
export const cleanHeader = (s, max = 200) => String(s ?? '').replace(UNSAFE, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'", nbsp: ' ' };
const unescapeHtml = (s) => String(s ?? '').replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (_, k) => ENT[k]);
// -> 'YYYY-MM-DD HH:MM UTC', or '' when the value is not a date.
export function mailDate(v) {
  const d = new Date(typeof v === 'string' && /^\d+$/.test(v) ? +v : v);
  return v == null || v === '' || isNaN(d) ? '' : d.toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
}
const mail = (id, from, subject, date, snippet) => ({ id: cleanHeader(id, 120), from: cleanHeader(from), subject: cleanHeader(subject) || '(no subject)', date: mailDate(date), snippet: cleanHeader(snippet, 300) });

// Gmail users.messages.get (format=metadata).
export function fromGmail(m) {
  const h = (name) => (m?.payload?.headers || []).find((x) => String(x.name).toLowerCase() === name)?.value;
  return mail(m?.id, h('from'), h('subject'), m?.internalDate ?? h('date'), unescapeHtml(m?.snippet));
}
// Microsoft Graph message. The address is always shown, so a display name cannot pose as another sender.
export function fromOutlook(m) {
  const a = m?.from?.emailAddress || {}, name = cleanHeader(a.name), addr = cleanHeader(a.address);
  return mail(m?.id, name && addr && name !== addr ? `${name} <${addr}>` : addr || name, m?.subject, m?.receivedDateTime, m?.bodyPreview);
}

export function emailsText(list, title = 'Inbox') {
  const rows = (list || []).map((m, i) => [`${i + 1}. ${m.subject}`, `   From: ${m.from || '(unknown sender)'}`, m.date && `   Date: ${m.date}`, m.snippet && `   ${m.snippet}`].filter(Boolean).join('\n'));
  return `${title}: ${rows.length} message${rows.length === 1 ? '' : 's'}\n\n${rows.join('\n\n')}`.trim() + '\n';
}
