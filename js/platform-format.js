// Formatting rules for the places a reply gets pasted: GitHub, Jira, WhatsApp, Messenger and Instagram.
// Replies are Markdown; each platform below says how every Markdown construct is written there and how long one
// message may be. formatFor() reads the Markdown once and writes it out with the chosen platform's rules.
// Limits are the platforms' published ones at the time of writing: check them if a post is refused.
const bare = (t, u) => (!t || t === u ? u : `${t} (${u})`);
const cellsRow = (r) => r.join(' | ');

export const PLATFORMS = {
  github: {
    label: 'GitHub', limit: 65_536, unit: 'comment or issue body',
    summary: 'GitHub Flavored Markdown: the reply is used as written (headings, lists, tables, task lists, fenced code).',
    passthrough: true,
  },
  jira: {
    label: 'Jira', limit: 32_767, unit: 'comment or description',
    summary: 'Jira wiki markup: h1. headings, *bold*, _italic_, -strike-, {{code}}, {code} blocks, [label|url] links, * and # lists, ||header|| tables.',
    bold: (s) => `*${s}*`, italic: (s) => `_${s}_`, strike: (s) => `-${s}-`, code: (s) => `{{${s}}}`,
    link: (t, u) => (t === u ? `[${u}]` : `[${t}|${u}]`), image: (alt, u) => `!${u}!`,
    heading: (level, s) => `h${level}. ${s}`, bullet: (depth, s) => `${'*'.repeat(depth + 1)} ${s}`, numbered: (depth, n, s) => `${'#'.repeat(depth + 1)} ${s}`,
    quote: (s) => `bq. ${s}`, codeBlock: (lang, code) => `{code${lang ? `:${lang}` : ''}}\n${code}\n{code}`, hr: '----',
    table: (rows) => rows.map((r, i) => (i ? `|${r.join('|')}|` : `||${r.join('||')}||`)).join('\n'),
    escape: (s) => s.replace(/[{[]/g, '\\$&'),
  },
  whatsapp: {
    label: 'WhatsApp', limit: 65_536, unit: 'message', split: true,
    summary: '*bold*, _italic_, ~strike~, `code`, ``` blocks, "- " and "1. " lists, "> " quotes. No headings, tables or named links.',
    bold: (s) => `*${s}*`, italic: (s) => `_${s}_`, strike: (s) => `~${s}~`, code: (s) => `\`${s}\``,
    link: bare, image: bare, heading: (level, s) => `*${s}*`, bullet: (depth, s) => `${'  '.repeat(depth)}- ${s}`, numbered: (depth, n, s) => `${'  '.repeat(depth)}${n}. ${s}`,
    quote: (s) => `> ${s}`, codeBlock: (lang, code) => `\`\`\`\n${code}\n\`\`\``, hr: '———',
    table: (rows) => rows.map((r, i) => (i ? cellsRow(r) : `*${cellsRow(r)}*`)).join('\n'),
  },
  messenger: {
    label: 'Messenger', limit: 2000, unit: 'message', split: true,
    summary: '*bold*, _italic_, ~strike~, `code` and ``` blocks. Lists, quotes, headings and tables become plain lines.',
    bold: (s) => `*${s}*`, italic: (s) => `_${s}_`, strike: (s) => `~${s}~`, code: (s) => `\`${s}\``,
    link: bare, image: bare, heading: (level, s) => `*${s}*`, bullet: (depth, s) => `${'  '.repeat(depth)}• ${s}`, numbered: (depth, n, s) => `${'  '.repeat(depth)}${n}. ${s}`,
    quote: (s) => `“${s}”`, codeBlock: (lang, code) => `\`\`\`\n${code}\n\`\`\``, hr: '———',
    table: (rows) => rows.map(cellsRow).join('\n'),
  },
  instagram: {
    label: 'Instagram', limit: 2200, unit: 'caption', maxHashtags: 30,
    summary: 'Plain text only: no bold, italics, code or clickable links. Up to 2,200 characters and 30 hashtags in a caption.',
    bold: (s) => s, italic: (s) => s, strike: (s) => s, code: (s) => s,
    link: bare, image: bare, heading: (level, s) => s.toUpperCase(), bullet: (depth, s) => `${'  '.repeat(depth)}• ${s}`, numbered: (depth, n, s) => `${'  '.repeat(depth)}${n}. ${s}`,
    quote: (s) => `“${s}”`, codeBlock: (lang, code) => code, hr: '· · ·',
    table: (rows) => rows.map(cellsRow).join('\n'),
    notes: (md) => (/\]\(https?:|https?:\/\//.test(md) ? ['Links are not clickable in Instagram captions.'] : []),
  },
};

// Inline Markdown -> platform text. Converted pieces are parked behind markers so later rules cannot touch them.
function inline(text, r) {
  const held = [], hold = (s) => `\u0000${held.push(s) - 1}\u0000`;
  const esc = r.escape || ((s) => s);
  const em = (s) => esc(s
    .replace(/~~(.+?)~~/g, (_, x) => hold(r.strike(em(x))))
    .replace(/\*\*(.+?)\*\*|__(.+?)__/g, (_, a, b) => hold(r.bold(em(a ?? b))))
    .replace(/\*([^*\s](?:[^*]*[^*\s])?)\*|(?<!\w)_([^_\s](?:[^_]*[^_\s])?)_(?!\w)/g, (_, a, b) => hold(r.italic(em(a ?? b)))));
  let s = String(text)
    .replace(/`([^`]+)`/g, (_, c) => hold(r.code(c)))
    .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, u) => hold(r.image(alt, u)))
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, t, u) => hold(r.link(t, u)))
    .replace(/https?:\/\/[^\s<>]+/g, (u) => hold(u)); // bare addresses: underscores in them are not italics
  s = em(s);
  for (let i = 0; i < 20 && s.includes('\u0000'); i++) s = s.replace(/\u0000(\d+)\u0000/g, (_, n) => held[+n]);
  return s;
}
const plainInline = (text) => inline(text, { ...PLATFORMS.instagram, link: (t) => t, image: (alt) => alt });

const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const cells = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());

function convert(md, r) {
  const lines = String(md ?? '').replace(/\r\n?/g, '\n').split('\n'), out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i], fence = /^\s*```\s*([\w+-]*)\s*$/.exec(line);
    if (fence) {
      const code = []; i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) code.push(lines[i++]);
      out.push(r.codeBlock(fence[1], code.join('\n'))); continue;
    }
    if (line.includes('|') && TABLE_SEP.test(lines[i + 1] || '') && lines[i + 1].includes('-')) {
      const rows = [cells(line)]; i++;
      while (i + 1 < lines.length && lines[i + 1].includes('|') && lines[i + 1].trim()) rows.push(cells(lines[++i]));
      out.push(r.table(rows.map((row) => row.map((c) => inline(c, r))))); continue;
    }
    const h = /^(#{1,6})\s+(.*?)\s*#*$/.exec(line), li = /^(\s*)([-*+]|(\d+)[.)])\s+(.*)$/.exec(line), q = /^\s*>\s?(.*)$/.exec(line);
    // Heading text is taken plain: a platform that writes headings as bold cannot nest bold inside them.
    if (h) out.push(r.heading(h[1].length, plainInline(h[2])));
    else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) out.push(r.hr);
    else if (li) { const depth = Math.min(5, Math.floor(li[1].replace(/\t/g, '  ').length / 2)), s = inline(li[4], r); out.push(li[3] ? r.numbered(depth, +li[3], s) : r.bullet(depth, s)); }
    else if (q) out.push(q[1].trim() ? r.quote(inline(q[1], r)) : '');
    else out.push(inline(line, r));
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// Breaks text into messages of at most `limit` characters: at a blank line if possible, then a line, then a space.
export function splitMessage(text, limit) {
  const out = []; let rest = text;
  while (rest.length > limit) {
    const head = rest.slice(0, limit + 1);
    let cut = head.lastIndexOf('\n\n'); if (cut < limit / 2) cut = head.lastIndexOf('\n'); if (cut < limit / 2) cut = head.lastIndexOf(' '); if (cut < 1) cut = limit;
    out.push(rest.slice(0, cut).trimEnd()); rest = rest.slice(cut).trimStart();
  }
  if (rest) out.push(rest);
  return out;
}

// -> { messages: [text], notes: [what the reader should know: splits, limits, things the platform cannot show] }.
export function formatFor(platform, markdown) {
  const p = PLATFORMS[platform];
  if (!p) throw new Error(`Unknown platform "${platform}"`);
  const text = p.passthrough ? String(markdown ?? '').trim() : convert(markdown, p), notes = [...(p.notes?.(String(markdown ?? '')) || [])];
  const n = text.length, max = p.limit.toLocaleString('en-GB');
  let messages = [text];
  if (n > p.limit && p.split) { messages = splitMessage(text, p.limit); notes.push(`Split into ${messages.length} messages: ${p.label} allows ${max} characters in one ${p.unit}.`); }
  else if (n > p.limit) notes.push(`${n.toLocaleString('en-GB')} characters: over the ${max} allowed in one ${p.label} ${p.unit}. Shorten it before posting.`);
  const tags = (text.match(/(^|\s)#[\p{L}\p{N}_]+/gu) || []).length;
  if (p.maxHashtags && tags > p.maxHashtags) notes.push(`${tags} hashtags: ${p.label} allows ${p.maxHashtags}.`);
  return { messages, notes };
}
