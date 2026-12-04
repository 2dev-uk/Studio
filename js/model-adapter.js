// BYOK model adapter: Gemini REST or any OpenAI-compatible /v1/chat/completions endpoint.
// messages: [{ role: 'system'|'user'|'assistant', content }]
// Header values must be Latin-1; reject pasted smart quotes, ellipses, zero-width chars etc.
export function cleanKey(key) {
  const k = String(key || '').trim();
  if (/[^\x21-\x7E]/.test(k)) throw new Error('API key contains invalid characters (spaces or non-ASCII). Re-paste it as plain text.');
  return k;
}

// OpenRouter OAuth PKCE: redirect out, then exchange ?code= for an API key.
const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export async function startOpenRouterAuth() {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  sessionStorage.setItem('2dev:or_verifier', verifier);
  const cb = location.origin + location.pathname;
  location.href = `https://openrouter.ai/auth?callback_url=${encodeURIComponent(cb)}&code_challenge=${challenge}&code_challenge_method=S256`;
}
export async function finishOpenRouterAuth() {
  const code = new URLSearchParams(location.search).get('code');
  const verifier = sessionStorage.getItem('2dev:or_verifier');
  if (!code || !verifier) return null;
  history.replaceState(null, '', location.pathname);
  sessionStorage.removeItem('2dev:or_verifier');
  const r = await fetch('https://openrouter.ai/api/v1/auth/keys', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: 'S256' })
  });
  if (!r.ok) throw new Error(`OpenRouter ${r.status}`);
  return cleanKey((await r.json()).key);
}

export class ModelAdapter {
  constructor(cfg) { this.cfg = cfg; }

  async send(messages) {
    const { provider, model, baseUrl } = this.cfg;
    const apiKey = cleanKey(this.cfg.apiKey);
    if (provider === 'gemini') return this.#gemini(messages, apiKey, model || 'gemini-2.0-flash');
    return this.#openai(messages, apiKey, model, baseUrl || 'https://api.openai.com/v1');
  }

  async #gemini(messages, key, model) {
    if (!key) throw new Error('Gemini API key required');
    const system = messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n');
    const body = {
      contents: messages.filter(m => m.role !== 'system')
        .map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }))
    };
    if (system) body.systemInstruction = { parts: [{ text: system }] };
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify(body)
    });
    if (!r.ok) throw new Error(`Gemini ${r.status}: ${(await r.text()).slice(0, 200)}`);
    const j = await r.json();
    return (j.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
  }

  async #openai(messages, key, model, baseUrl) {
    const headers = { 'Content-Type': 'application/json' };
    if (key) headers.Authorization = `Bearer ${key}`;
    const r = await fetch(`${baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST', headers, body: JSON.stringify({ model: model || 'gpt-4o-mini', messages })
    });
    if (!r.ok) throw new Error(`Model API ${r.status}: ${(await r.text()).slice(0, 200)}`);
    const j = await r.json();
    return j.choices?.[0]?.message?.content || '';
  }
}
