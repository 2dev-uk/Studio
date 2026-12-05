// Indicative model catalogue used by the model picker. Prices are USD per 1M tokens and only a guide:
// providers change them, so always confirm on the vendor's pricing page (links below).
// Models not matched here are still usable; the picker shows "not listed".
export const PRICING_LINKS = {
  gemini: 'https://ai.google.dev/gemini-api/docs/pricing',
  openai: 'https://openai.com/api/pricing/',
  anthropic: 'https://www.anthropic.com/pricing#api',
};

const M = 1048576, K = 1000;
// First matching pattern wins, so more specific names come first.
const CATALOG = {
  gemini: [
    [/gemini-2\.5-flash-lite/, { in: 0.10, out: 0.40, ctx: M, max: 65536, vision: true, reasoning: true, note: 'Cheapest and fastest; light tasks.' }],
    [/gemini-2\.5-flash|gemini-flash-latest/, { in: 0.30, out: 2.50, ctx: M, max: 65536, vision: true, reasoning: true, note: 'Balanced speed, price and quality.' }],
    [/gemini-2\.5-pro|gemini-pro-latest/, { in: 1.25, out: 10, ctx: M, max: 65536, vision: true, reasoning: true, note: 'Strongest Gemini; price rises above 200k tokens.' }],
    [/gemini-2\.0-flash-lite/, { in: 0.075, out: 0.30, ctx: M, max: 8192, vision: true, note: 'Low cost, no thinking.' }],
    [/gemini-2\.0-flash/, { in: 0.10, out: 0.40, ctx: M, max: 8192, vision: true, note: 'Fast general model.' }],
    [/gemini-1\.5-pro/, { in: 1.25, out: 5, ctx: 2 * M, max: 8192, vision: true, note: 'Older; 2M context.' }],
    [/gemini-1\.5-flash/, { in: 0.075, out: 0.30, ctx: M, max: 8192, vision: true, note: 'Older and cheap.' }],
  ],
  openai: [
    [/gpt-4\.1-nano/, { in: 0.10, out: 0.40, ctx: 1047576, max: 32768, vision: true, note: 'Smallest 4.1; cheap and quick.' }],
    [/gpt-4\.1-mini/, { in: 0.40, out: 1.60, ctx: 1047576, max: 32768, vision: true, note: 'Good value, long context.' }],
    [/gpt-4\.1/, { in: 2, out: 8, ctx: 1047576, max: 32768, vision: true, note: 'Strong coding and long context.' }],
    [/gpt-4o-mini/, { in: 0.15, out: 0.60, ctx: 128 * K, max: 16384, vision: true, note: 'Cheap default.' }],
    [/gpt-4o/, { in: 2.50, out: 10, ctx: 128 * K, max: 16384, vision: true, note: 'Multimodal flagship (previous gen).' }],
    [/o4-mini|o3-mini/, { in: 1.10, out: 4.40, ctx: 200 * K, max: 100 * K, reasoning: true, note: 'Reasoning; hidden thinking tokens are billed as output. Fixed temperature.' }],
    [/gpt-3\.5-turbo/, { in: 0.50, out: 1.50, ctx: 16385, max: 4096, note: 'Legacy.' }],
  ],
  anthropic: [
    [/claude-opus-4/, { in: 15, out: 75, ctx: 200 * K, max: 32 * K, vision: true, reasoning: true, note: 'Most capable, most expensive.' }],
    [/claude-sonnet-4/, { in: 3, out: 15, ctx: 200 * K, max: 64 * K, vision: true, reasoning: true, note: 'Best all-rounder.' }],
    [/claude-haiku-4/, { in: 1, out: 5, ctx: 200 * K, max: 64 * K, vision: true, note: 'Fast and low cost.' }],
    [/claude-3-7-sonnet/, { in: 3, out: 15, ctx: 200 * K, max: 64 * K, vision: true, reasoning: true, note: 'Previous gen.' }],
    [/claude-3-5-sonnet/, { in: 3, out: 15, ctx: 200 * K, max: 8192, vision: true, note: 'Previous gen.' }],
    [/claude-3-5-haiku/, { in: 0.80, out: 4, ctx: 200 * K, max: 8192, note: 'Previous gen, no vision.' }],
    [/claude-3-opus/, { in: 15, out: 75, ctx: 200 * K, max: 4096, vision: true, note: 'Legacy.' }],
    [/claude-3-haiku/, { in: 0.25, out: 1.25, ctx: 200 * K, max: 4096, vision: true, note: 'Legacy, cheapest Claude.' }],
  ],
};

// Suggested models shown before a provider's live list is loaded.
export const SUGGESTED = {
  gemini: ['gemini-flash-latest', 'gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.5-flash-lite'],
  openai: ['gpt-4o-mini', 'gpt-4.1', 'gpt-4.1-mini', 'o4-mini'],
  anthropic: ['claude-sonnet-4-5', 'claude-haiku-4-5', 'claude-opus-4-1'],
};

// Text-chat models only: drops speech, image/video generation, embeddings, moderation and realtime variants
// that accept the chat endpoint but cannot return text (e.g. Gemini "-tts" needs AUDIO output).
const NON_CHAT = {
  gemini: /(^|[-_/])(tts|image|imagen|veo|embedding|embed|aqa|live|native-audio|audio|robotics|computer-use|learnlm|gemma)([-_.]|$)|text-embedding|image-generation/i,
  openai: /whisper|tts|dall-e|gpt-image|embedding|moderation|davinci|babbage|realtime|audio|transcribe|sora|search-preview|codex-mini|computer-use|^text-/i,
  anthropic: /^$/,
};
export function isChatModel(type, id) {
  const re = NON_CHAT[type];
  return !re || !re.test(String(id));
}

export function modelInfo(type, id) {
  const hit = (CATALOG[type] || []).find(([re]) => re.test(String(id).toLowerCase()));
  return hit ? hit[1] : null;
}

// The chat settings are shared by every model, so each request is clamped to what its own model accepts:
// Anthropic takes a temperature of 0-1 (Gemini and OpenAI 0-2), and no model takes more output tokens than its maximum.
export function settingsFor(type, id, { temperature, maxTokens } = {}) {
  const max = modelInfo(type, id)?.max, out = {};
  if (temperature != null && !Number.isNaN(temperature)) out.temperature = Math.min(Math.max(0, temperature), type === 'anthropic' ? 1 : 2);
  if (maxTokens > 0) out.maxTokens = max ? Math.min(maxTokens, max) : maxTokens;
  return out;
}

export function estimateCost(info, tokensIn, tokensOut) {
  if (!info || info.in == null) return null;
  return ((tokensIn || 0) * info.in + (tokensOut || 0) * info.out) / 1e6;
}

export const fmtUsd = (n) => n == null ? '—' : n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`;
export const fmtTokens = (n) => n >= 1e6 ? `${+(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n);
