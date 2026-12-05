// Plain-text extraction from .docx (a zip of XML) with no dependencies.
const dec = new TextDecoder();
const MAX_ENTRY_BYTES = 200 * 1024 * 1024; // declared size of one unpacked entry: stops the obvious zip bombs

export async function unzipEntry(buf, name) {
  const b = new Uint8Array(buf), v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let e = b.length - 22;
  while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('Not a zip archive');
  let p = v.getUint32(e + 16, true);
  for (let n = v.getUint16(e + 10, true); n > 0; n--) {
    const method = v.getUint16(p + 10, true), size = v.getUint32(p + 20, true), nameLen = v.getUint16(p + 28, true), off = v.getUint32(p + 42, true);
    if (dec.decode(b.subarray(p + 46, p + 46 + nameLen)) === name) {
      if (v.getUint32(p + 24, true) > MAX_ENTRY_BYTES) throw new Error('The file expands to more than 200 MB');
      const start = off + 30 + v.getUint16(off + 26, true) + v.getUint16(off + 28, true), data = b.subarray(start, start + size);
      if (method === 0) return data;
      if (method !== 8) throw new Error('Unsupported zip compression');
      return new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
    }
    p += 46 + nameLen + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  return null;
}

const ENTITIES = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };
export async function docxText(buf) {
  const xml = await unzipEntry(buf, 'word/document.xml');
  if (!xml) throw new Error('No document body found');
  return dec.decode(xml)
    .replace(/<w:tab\/>/g, '\t').replace(/<w:br[^>]*\/>/g, '\n').replace(/<\/w:p>/g, '\n').replace(/<[^>]+>/g, '')
    .replace(/&(lt|gt|quot|apos|amp);/g, (_, k) => ENTITIES[k]).replace(/\n{3,}/g, '\n\n').trim();
}
