// HTTP guardrails. Every outbound request (AI, tasks, mail, files, chat bridges, URL downloads) passes through
// guardedFetch, which refuses what the policy forbids before anything leaves the device.
//   API_POLICY   calls to a service the user configured: https, or plain http only to this machine / the local network.
//   ASSET_POLICY downloading a URL that came from somewhere else (a link, a provider response): GET over https to a
//                public host only, no credentials or auth headers, with a size cap and a content-type allowlist.
export class GuardError extends Error {
  constructor(code, message) { super(message); this.name = 'GuardError'; this.code = code; }
}

const MB = 1024 * 1024;
export const API_POLICY = { methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], plainHttp: 'private', privateHosts: true, timeoutMs: 300_000 };
export const ASSET_POLICY = {
  methods: ['GET'], plainHttp: 'never', privateHosts: false, timeoutMs: 30_000, maxBytes: 20 * MB,
  redirect: 'error', // a redirect could lead to this machine or the local network before it can be checked
  forbidHeaders: ['authorization', 'cookie', 'proxy-authorization', 'x-api-key', 'x-goog-api-key'],
  types: /^(text\/|image\/(png|jpeg|gif|webp|svg\+xml|heic|heif)$|application\/(json|pdf|xml|xhtml\+xml|yaml|x-yaml|javascript|octet-stream|zip|msword|vnd\.ms-excel|vnd\.openxmlformats-officedocument\.)|multipart\/related$|message\/rfc822$)/i,
};

// Loopback, private, link-local (cloud metadata lives at 169.254.169.254) and intranet-style names.
export function isPrivateHost(hostname) {
  const h = String(hostname).toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (h === 'localhost' || /\.(localhost|local|internal|lan|home\.arpa)$/.test(h)) return true;
  if (!h.includes('.') && !h.includes(':')) return true; // single-label names only resolve on a local network
  const v4 = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(h) || /^::ffff:(\d+)\.(\d+)\.\d+\.\d+$/.exec(h);
  if (v4) { const a = +v4[1], b = +v4[2]; return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127); }
  return h.includes(':') && (h === '::1' || h === '::' || /^f[cd]/.test(h) || /^fe[89ab]/.test(h) || /^::ffff:/.test(h));
}

// -> URL when the address is allowed, otherwise throws GuardError.
export function checkUrl(url, policy = API_POLICY) {
  let u; try { u = new URL(String(url)); } catch { throw new GuardError('bad-url', `Not a valid web address: ${String(url).slice(0, 80)}`); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new GuardError('scheme', `Only http and https addresses can be requested (not ${u.protocol})`);
  if (u.username || u.password) throw new GuardError('credentials', `${u.host}: addresses that embed a user name or password are refused`);
  const priv = isPrivateHost(u.hostname);
  if (priv && !policy.privateHosts) throw new GuardError('private-host', `${u.host}: downloads from this machine or the local network are refused`);
  if (u.protocol === 'http:' && !(policy.plainHttp === 'private' && priv)) throw new GuardError('insecure', `${u.host}: plain http is refused, use https`);
  return u;
}

function checkHeaders(headers, policy) {
  for (const [k, v] of Object.entries(headers || {})) {
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(k) || /[\r\n\0]/.test(String(v))) throw new GuardError('header', `Header ${JSON.stringify(k).slice(0, 40)} is malformed`);
    if (policy.forbidHeaders?.includes(k.toLowerCase())) throw new GuardError('header', `The ${k} header may not be sent with a download`);
  }
}

// Wraps a fetch implementation. The request never carries cookies or a referrer, is cancelled after
// policy.timeoutMs, and a redirect that lands somewhere the policy forbids is rejected.
export function guardedFetch(fetchImpl, policy = API_POLICY) {
  return async (url, opts = {}) => {
    const u = checkUrl(url, policy), method = String(opts.method || 'GET').toUpperCase();
    if (!policy.methods.includes(method)) throw new GuardError('method', `${method} requests are not allowed here`);
    checkHeaders(opts.headers, policy);
    const ctl = new AbortController(); let timedOut = false;
    const onAbort = () => ctl.abort(opts.signal.reason);
    if (opts.signal?.aborted) onAbort(); else opts.signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, policy.timeoutMs);
    try {
      const r = await fetchImpl(u.href, { ...opts, method, signal: ctl.signal, credentials: 'omit', referrerPolicy: 'no-referrer', ...(policy.redirect ? { redirect: policy.redirect } : {}) });
      if (r.url && r.url !== u.href) checkUrl(r.url, policy);
      return r;
    } catch (err) {
      if (timedOut) throw new GuardError('timeout', `${u.host} did not answer within ${Math.round(policy.timeoutMs / 1000)} seconds`);
      throw err;
    } finally { clearTimeout(timer); opts.signal?.removeEventListener('abort', onAbort); }
  };
}

const fmtMb = (n) => `${(n / MB).toFixed(1)} MB`;
// Reads a response body, giving up as soon as it passes the cap (a server can omit or understate its length).
async function readCapped(r, max) {
  const tooLarge = () => new GuardError('too-large', `The download is larger than ${fmtMb(max)}`);
  const reader = r.body?.getReader?.();
  if (!reader) { const b = new Uint8Array(await r.arrayBuffer()); if (max && b.length > max) throw tooLarge(); return b; }
  const chunks = []; let size = 0;
  for (;;) {
    const { done, value } = await reader.read(); if (done) break;
    size += value.length;
    if (max && size > max) { reader.cancel().catch(() => {}); throw tooLarge(); }
    chunks.push(value);
  }
  const out = new Uint8Array(size); let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}
const TYPE_EXT = { 'text/html': '.html', 'application/json': '.json', 'text/csv': '.csv', 'text/markdown': '.md', 'text/css': '.css', 'text/javascript': '.js', 'application/pdf': '.pdf', 'image/svg+xml': '.svg', 'image/png': '.png', 'image/jpeg': '.jpg', 'multipart/related': '.mhtml' };
// Downloads one URL under ASSET_POLICY -> { bytes: Uint8Array, type, name }.
// The name gains an extension from the content type when the address has none.
export async function downloadAsset(fetchImpl, url, policy = ASSET_POLICY) {
  const r = await guardedFetch(fetchImpl, policy)(url);
  const host = new URL(String(url)).host;
  if (!r.ok) throw new GuardError('http', `${host} answered ${r.status}`);
  const type = String(r.headers?.get?.('content-type') || '').split(';')[0].trim().toLowerCase();
  if (type && policy.types && !policy.types.test(type)) throw new GuardError('type', `${host} sent ${type}, which cannot be added`);
  const declared = Number(r.headers?.get?.('content-length'));
  if (policy.maxBytes && declared > policy.maxBytes) throw new GuardError('too-large', `The download is ${fmtMb(declared)}; the limit is ${fmtMb(policy.maxBytes)}`);
  const bytes = await readCapped(r, policy.maxBytes);
  let last = ''; try { last = decodeURIComponent(new URL(r.url || String(url)).pathname.split('/').filter(Boolean).pop() || ''); } catch { /* odd escaping: fall back to the host */ }
  const name = last.replace(/[\\/:*?"<>|\0-\x1f]/g, '_').slice(0, 120) || host;
  return { bytes, type, name: /\.[A-Za-z0-9]{1,5}$/.test(name) ? name : name + (TYPE_EXT[type] || '') };
}

// For drivers that call the network directly; looks up globalThis.fetch at call time.
export const apiFetch = guardedFetch((...a) => globalThis.fetch(...a), API_POLICY);
