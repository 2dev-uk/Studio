// BYOK model adapter: Gemini REST or any OpenAI-compatible /v1/chat/completions endpoint.
// messages: [{ role: 'system'|'user'|'assistant', content }]
export class ModelAdapter {
  constructor(cfg) { this.cfg = cfg; }

  async send(messages) {
    const { provider, apiKey, model, baseUrl } = this.cfg;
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
