import test from 'node:test';
import assert from 'node:assert/strict';
import { isChatModel, modelInfo, estimateCost } from '../js/models.js';
import { ConnectorManager } from '../js/connectors.js';
import { SecureVault } from '../js/securevault.js';

const store = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: k => m.delete(k) }; };

test('non-chat models are rejected, chat models kept', () => {
  for (const id of ['gemini-2.5-flash-preview-tts', 'gemini-2.5-flash-image', 'gemini-2.0-flash-live-001', 'text-embedding-004', 'gemma-3-27b-it', 'gemini-2.5-flash-preview-native-audio-dialog']) assert.equal(isChatModel('gemini', id), false, id);
  for (const id of ['gemini-2.5-pro', 'gemini-flash-latest', 'gemini-2.5-flash-lite']) assert.equal(isChatModel('gemini', id), true, id);
  for (const id of ['whisper-1', 'tts-1', 'dall-e-3', 'text-embedding-3-small', 'gpt-4o-realtime-preview', 'gpt-4o-transcribe']) assert.equal(isChatModel('openai', id), false, id);
  for (const id of ['gpt-4o-mini', 'gpt-4.1', 'o4-mini']) assert.equal(isChatModel('openai', id), true, id);
});

test('pricing lookup prefers the specific model and estimates cost', () => {
  assert.equal(modelInfo('openai', 'gpt-4o-mini').in, 0.15);
  assert.equal(modelInfo('gemini', 'gemini-2.5-flash-lite').out, 0.40);
  assert.equal(modelInfo('openai', 'unknown-model'), null);
  assert.equal(estimateCost(modelInfo('openai', 'gpt-4o-mini'), 1e6, 1e6), 0.75);
  assert.equal(estimateCost(null, 5, 5), null);
});

test('Gemini live model list drops TTS/image/embedding models', async () => {
  const body = { models: ['gemini-2.5-flash', 'gemini-2.5-flash-preview-tts', 'gemini-2.5-flash-image'].map(n => ({ name: `models/${n}`, supportedGenerationMethods: ['generateContent'] })) };
  const fetch = async () => ({ ok: true, status: 200, text: async () => JSON.stringify(body), headers: { get: () => null } });
  const mgr = new ConnectorManager({ vault: await new SecureVault({ durable: store(), session: store(), keyStore: null, blobStore: null }).init(), fetch });
  mgr.save('gemini', { credentials: { apiKey: 'AIzaX' } });
  assert.deepEqual(await mgr.call('gemini', 'models'), ['gemini-2.5-flash']);
});

test('settingsFor clamps shared chat settings to what each model accepts', async () => {
  const { settingsFor, modelInfo } = await import('../js/models.js');
  const max = modelInfo('gemini', 'gemini-2.5-flash').max;
  assert.deepEqual(settingsFor('gemini', 'gemini-2.5-flash', { temperature: 1.6, maxTokens: 10_000_000 }), { temperature: 1.6, maxTokens: max });
  assert.deepEqual(settingsFor('anthropic', 'claude-x', { temperature: 1.6, maxTokens: 500 }), { temperature: 1, maxTokens: 500 });
  assert.deepEqual(settingsFor('openai', 'unknown-model', { temperature: -3, maxTokens: 999_999 }), { temperature: 0, maxTokens: 999_999 });
  assert.deepEqual(settingsFor('gemini', 'gemini-2.5-flash', {}), {});
  assert.deepEqual(settingsFor('gemini', 'gemini-2.5-flash'), {});
});
