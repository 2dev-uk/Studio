// BYOK model adapter: Gemini REST or any OpenAI-compatible /v1/chat/completions endpoint.
// messages: [{ role: 'system'|'user'|'assistant', content }]
// Header values must be Latin-1; reject pasted smart quotes, ellipses, zero-width chars etc.
import { apiFetch } from './http-guard.js';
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
  const r = await apiFetch('https://openrouter.ai/api/v1/auth/keys', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: 'S256' })
  });
  if (!r.ok) throw new Error(`OpenRouter ${r.status}`);
  return cleanKey((await r.json()).key);
}

// Alias that Google keeps pointing at the current Flash model, so retired versions don't break the app.
export const DEFAULT_GEMINI_MODEL = 'gemini-flash-latest';

export const KEY_LINKS = {
  gemini: { label: 'Get a Gemini API key (Google AI Studio) ↗', url: 'https://aistudio.google.com/apikey' },
  openai: { label: 'Get an OpenAI API key ↗', url: 'https://platform.openai.com/api-keys' },
  openrouter: { label: 'Or sign in with OpenRouter (button below)', url: 'https://openrouter.ai/keys' },
  ollama: { label: 'Ollama needs no key (local) ↗', url: 'https://ollama.com/download' }
};

export function keyLinkFor(provider, baseUrl = '') {
  if (provider === 'gemini') return KEY_LINKS.gemini;
  if (baseUrl.includes('openrouter.ai')) return KEY_LINKS.openrouter;
  if (/localhost|127\.0\.0\.1/.test(baseUrl)) return KEY_LINKS.ollama;
  return KEY_LINKS.openai;
}

export async function listModels({ provider, apiKey, baseUrl }) {
  const key = cleanKey(apiKey);
  if (provider === 'gemini') {
    if (!key) throw new Error('Enter a Gemini API key first');
    const r = await apiFetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': key } });
    if (!r.ok) throw new Error(`Gemini ${r.status}`);
    return ((await r.json()).models || [])
      .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
      .map(m => m.name.replace(/^models\//, ''));
  }
  const headers = key ? { Authorization: `Bearer ${key}` } : {};
  const r = await apiFetch(`${(baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '')}/models`, { headers });
  if (!r.ok) throw new Error(`Model list ${r.status}`);
  return ((await r.json()).data || []).map(m => m.id);
}

// Gemini audio transcription for a specific microphone (Web Speech API cannot choose a device).
export async function transcribeGemini({ apiKey, oauthToken, model }, base64, mime) {
  const key = cleanKey(apiKey);
  const headers = { 'Content-Type': 'application/json', ...(key ? { 'x-goog-api-key': key } : { Authorization: `Bearer ${cleanKey(oauthToken)}` }) };
  const r = await apiFetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model || DEFAULT_GEMINI_MODEL)}:generateContent`, {
    method: 'POST', headers,
    body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'Transcribe this audio verbatim. Output only the transcript.' }, { inline_data: { mime_type: mime, data: base64 } }] }] })
  });
  if (!r.ok) throw new Error(`Transcription ${r.status}`);
  return ((await r.json()).candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('').trim();
}

export class ModelAdapter {
  constructor(cfg) { this.cfg = cfg; }

  async send(messages) {
    const { provider, model, baseUrl } = this.cfg;
    const apiKey = cleanKey(this.cfg.apiKey);
    if (provider === 'gemini') return this.#gemini(messages, apiKey, model || DEFAULT_GEMINI_MODEL);
    return this.#openai(messages, apiKey, model, baseUrl || 'https://api.openai.com/v1');
  }

  async #gemini(messages, key, model) {
    const bearer = this.cfg.oauthToken;
    if (!key && !bearer) throw new Error('Gemini API key or Google sign-in required');
    const system = messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n');
    const body = {
      contents: messages.filter(m => m.role !== 'system')
        .map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }))
    };
    if (system) body.systemInstruction = { parts: [{ text: system }] };
    const r = await apiFetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...(key ? { 'x-goog-api-key': key } : { Authorization: `Bearer ${cleanKey(bearer)}` }) }, body: JSON.stringify(body)
    });
    if (!r.ok) {
      const hint = r.status === 404 ? ' Model unavailable: click "Load available models" in Settings or use gemini-flash-latest.' : '';
      throw new Error(`Gemini ${r.status}: ${(await r.text()).slice(0, 200)}${hint}`);
    }
    const j = await r.json();
    return (j.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
  }

  async #openai(messages, key, model, baseUrl) {
    const headers = { 'Content-Type': 'application/json' };
    if (key) headers.Authorization = `Bearer ${key}`;
    const r = await apiFetch(`${baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST', headers, body: JSON.stringify({ model: model || 'gpt-4o-mini', messages })
    });
    if (!r.ok) throw new Error(`Model API ${r.status}: ${(await r.text()).slice(0, 200)}`);
    const j = await r.json();
    return j.choices?.[0]?.message?.content || '';
  }
}
