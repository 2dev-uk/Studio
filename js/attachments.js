// Attachment intake with no DOM: decides what a picked, dropped or pasted file really is and turns it into
// the { name, mime, data | text, isImage, isDoc } shape the chat sends. Images and PDFs go to the model as they
// are; Word documents and Excel workbooks are converted to text (CSV for sheets) on the device. The format comes from the file's
// first bytes, not from its name or the MIME type the browser reports (often blank or wrong).
import { docxText } from './docx.js';
import { xlsxSheets, xlsSheets, sheetsText } from './sheets.js';
import { esc } from './markdown.js';

export const MAX_BINARY_BYTES = 20 * 1024 * 1024; // images and PDFs travel inline as base64
export const MAX_TEXT_CHARS = 200_000;
const HEAD = 8192;

const ascii = (b, from, to) => String.fromCharCode(...b.subarray(from, to));
const starts = (b, sig) => sig.every((x, i) => b[i] === x);

// -> MIME type recognised from the leading bytes, or null.
export function sniff(b) {
  if (starts(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (starts(b, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (/^GIF8[79]a$/.test(ascii(b, 0, 6))) return 'image/gif';
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP') return 'image/webp';
  if (ascii(b, 4, 8) === 'ftyp') {
    const brand = ascii(b, 8, 12);
    if (/^hei[cx]|^hev[cx]/.test(brand)) return 'image/heic';
    if (/^m[is]f1/.test(brand)) return 'image/heif';
  }
  if (ascii(b, 0, 5) === '%PDF-') return 'application/pdf';
  if (starts(b, [0x50, 0x4b, 0x03, 0x04])) return 'application/zip';
  if (starts(b, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return 'application/x-cfb'; // Office 97-2003 container
  return null;
}

const IMAGE_HINT = 'use PNG, JPEG, GIF or WebP';
const utf16 = (b) => (b[0] === 0xff && b[1] === 0xfe ? 'utf-16le' : b[0] === 0xfe && b[1] === 0xff ? 'utf-16be' : null);
// UTF-16 by its byte-order mark, else UTF-8; bytes that are not valid UTF-8 are read as Windows-1252 (old exports).
// stream: true lets a file that was cut mid-character still count as valid.
function decodeText(buf, encoding) {
  if (encoding) return new TextDecoder(encoding).decode(buf);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf, { stream: true }); } catch { return new TextDecoder('windows-1252').decode(buf); }
}
// HEIC/HEIF photos are only understood by Gemini; other providers reject the whole request.
export const acceptsMedia = (aiType, mime) => !/^image\/hei[cf]$/.test(mime) || aiType === 'gemini';
export const dropUnaccepted = (aiType, contents) => contents.map((c) => ({ ...c, parts: c.parts.filter((p) => !p.inlineData || acceptsMedia(aiType, p.inlineData.mimeType)) })).filter((c) => c.parts.length);
const isSvg = (f) => f.type === 'image/svg+xml' || /\.svg$/i.test(f.name);

// -> { kind: 'image' | 'pdf' | 'docx' | 'xlsx' | 'xls' | 'text', mime } or { error }.
export function classify(file, head) {
  const sig = sniff(head), name = file.name || 'file', type = file.type || '';
  if (sig?.startsWith('image/')) return { kind: 'image', mime: sig };
  if (sig === 'application/pdf') return { kind: 'pdf', mime: sig };
  if (/\.docx$/i.test(name) || /wordprocessingml/.test(type)) return { kind: 'docx', mime: 'text/plain' };
  if (/\.xlsx$/i.test(name) || /spreadsheetml/.test(type)) return { kind: 'xlsx', mime: 'text/plain' };
  if (sig === 'application/zip') return { error: `Unsupported file type: ${name} (archives and Office files other than .docx and .xlsx cannot be read)` };
  if (sig === 'application/x-cfb') {
    if (/\.xls$/i.test(name) || type === 'application/vnd.ms-excel') return { kind: 'xls', mime: 'text/plain' };
    return { error: `Unsupported file type: ${name} (${/\.doc$/i.test(name) ? 'save old Word documents as .docx' : 'only .xls is read from this older Office format'})` };
  }
  if (type === 'application/pdf' || /\.pdf$/i.test(name)) return { error: `${name} is not a valid PDF` };
  // SVG is XML, so models read it as text; other image formats they cannot decode are refused here.
  if (!isSvg(file) && (type.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp|tiff?|ico|avif|heic|heif)$/i.test(name))) {
    return { error: `Unsupported image format: ${name} (${IMAGE_HINT})` };
  }
  if (utf16(head)) return { kind: 'text', mime: 'text/plain', encoding: utf16(head) };
  if (head.includes(0)) return { error: `Unsupported file type: ${name} (not text, an image, PDF or .docx)` };
  return { kind: 'text', mime: 'text/plain' };
}

function base64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
const fmtMb = (n) => `${(n / 1048576).toFixed(1)} MB`;

// Reads File/Blob objects one by one. A file that fails never stops the rest:
// -> { items: [attachment], problems: [message] }. A truncated text file yields both an item and a message.
export async function readAttachments(files, { maxBytes = MAX_BINARY_BYTES, maxText = MAX_TEXT_CHARS } = {}) {
  const items = [], problems = [];
  for (const f of files || []) {
    const name = f?.name || 'file';
    try {
      if (!f || !f.size) { problems.push(`${name} is empty`); continue; }
      const c = classify(f, new Uint8Array(await f.slice(0, HEAD).arrayBuffer()));
      if (c.error) { problems.push(c.error); continue; }
      const binary = c.kind === 'image' || c.kind === 'pdf';
      if (c.kind !== 'text' && f.size > maxBytes) { problems.push(`${name} is too large (${fmtMb(f.size)}; the limit is ${fmtMb(maxBytes)})`); continue; }
      // Plain text is cut anyway, so only its start is read: a huge log never has to fit in memory.
      const clipped = c.kind === 'text' && f.size > maxText * 4;
      const buf = await (clipped ? f.slice(0, maxText * 4) : f).arrayBuffer();
      if (binary) { items.push({ name, mime: c.mime, data: base64(new Uint8Array(buf)), ...(c.kind === 'image' ? { isImage: true } : { isDoc: true }) }); continue; }
      let text = c.kind === 'docx' ? await docxText(buf) : c.kind === 'xlsx' ? sheetsText(await xlsxSheets(buf)) : c.kind === 'xls' ? sheetsText(xlsSheets(buf)) : decodeText(buf, c.encoding);
      if (clipped || text.length > maxText) { text = text.slice(0, maxText); problems.push(`${name} was cut to the first ${maxText.toLocaleString('en-GB')} characters`); }
      items.push({ name, mime: 'text/plain', text });
    } catch (err) { problems.push(`Could not read ${name}: ${err?.message || err}`); }
  }
  return { items, problems };
}

// Image files among clipboard items (DataTransferItemList).
export const pastedImageFiles = (items) => [...(items || [])].filter((i) => i.kind === 'file' && i.type.startsWith('image/')).map((i) => i.getAsFile()).filter(Boolean);

export const toDataUrl = (f) => `data:${f.mime};base64,${f.data}`;
// Only inline base64 images qualify; anything else (remote URLs, other schemes) is null.
export function dataUrlPart(url) {
  const m = /^data:(image\/[\w.+-]+);base64,([A-Za-z0-9+/]+=*)$/.exec(url || '');
  return m ? { inlineData: { mimeType: m[1], data: m[2] } } : null;
}
export const toPart = (f) => (f.isImage || f.isDoc
  ? { inlineData: { mimeType: f.mime, data: f.data } }
  : { text: `File: ${f.name}\n\`\`\`\n${f.text}\n\`\`\`` });

export const kindLabel = (f) => (f.isImage ? 'Image' : f.isDoc ? 'PDF' : 'File');
const ICON = { Image: '🖼', PDF: '📕', File: '📄' };
// Removable chips: the name opens a preview. The emoji is decorative; screen readers get the kind in words and named buttons.
export const chipsHtml = (files, attr) => files.map((f, i) => {
  const k = kindLabel(f), n = esc(f.name);
  return `<span role="listitem" class="text-[11px] font-mono bg-slate-800 border border-slate-700 rounded-lg px-2 py-1"><span aria-hidden="true">${ICON[k]}</span><span class="sr-only">${k}: </span> <button type="button" data-view="${i}" class="underline decoration-dotted hover:text-sky-300" title="Preview" aria-label="Preview ${n}">${n}</button> <button type="button" ${attr}="${i}" class="ml-1 px-1 text-slate-400 hover:text-rose-300" aria-label="Remove ${n}">×</button></span>`;
}).join('');
// Chat thumbnails: inline images only, each with a text alternative.
export const imagesHtml = (urls) => (urls || []).filter(dataUrlPart).map((u, i, all) => `<img src="${u}" alt="Attached image${all.length > 1 ? ` ${i + 1} of ${all.length}` : ''}" class="max-h-32 rounded-lg mt-1" />`).join('');
