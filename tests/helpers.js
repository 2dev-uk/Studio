export function installBrowserShims() {
  const mk = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; };
  globalThis.localStorage = mk();
  globalThis.sessionStorage = mk();
}
export function mockFetch(handler) {
  const calls = [];
  globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), opts });
    const { status = 200, body = {} } = await handler(String(url), opts);
    return { ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) };
  };
  return calls;
}
