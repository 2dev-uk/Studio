import test from 'node:test';
import assert from 'node:assert/strict';
import { installBrowserShims, mockFetch } from './helpers.js';
installBrowserShims();
const { ModelAdapter, cleanKey, listModels, keyLinkFor, DEFAULT_GEMINI_MODEL } = await import('../js/model-adapter.js');

test('cleanKey rejects smart quotes, ellipsis and spaces, trims edges', () => {
  assert.equal(cleanKey('  AIza-abc_123 '), 'AIza-abc_123');
  for (const bad of ['key…', 'ke y', 'k\u2013y', '\u201Ckey\u201D']) assert.throws(() => cleanKey(bad), /invalid characters/);
});

test('default Gemini model is the -latest alias, not a pinned retired version', async () => {
  const calls = mockFetch(() => ({ body: { candidates: [{ content: { parts: [{ text: 'hi' }] } }] } }));
  const out = await new ModelAdapter({ provider: 'gemini', apiKey: 'k' }).send([{ role: 'user', content: 'x' }]);
  assert.equal(out, 'hi');
  assert.ok(calls[0].url.includes(`models/${DEFAULT_GEMINI_MODEL}:generateContent`));
  assert.equal(calls[0].opts.headers['x-goog-api-key'], 'k');
});

test('Gemini uses Bearer token when only OAuth is available', async () => {
  const calls = mockFetch(() => ({ body: { candidates: [] } }));
  await new ModelAdapter({ provider: 'gemini', apiKey: '', oauthToken: 'tok' }).send([{ role: 'user', content: 'x' }]);
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer tok');
});

test('Gemini 404 error tells the user how to recover', async () => {
  mockFetch(() => ({ status: 404, body: { error: 'no longer available' } }));
  await assert.rejects(() => new ModelAdapter({ provider: 'gemini', apiKey: 'k', model: 'old' }).send([{ role: 'user', content: 'x' }]), /Load available models/);
});

test('listModels filters Gemini to generateContent models and strips prefix', async () => {
  mockFetch(() => ({ body: { models: [
    { name: 'models/gemini-a', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/embed', supportedGenerationMethods: ['embedContent'] }] } }));
  assert.deepEqual(await listModels({ provider: 'gemini', apiKey: 'k' }), ['gemini-a']);
});

test('OpenAI-compatible request and key links per vendor', async () => {
  const calls = mockFetch(() => ({ body: { choices: [{ message: { content: 'ok' } }] } }));
  await new ModelAdapter({ provider: 'openai', apiKey: 'k', baseUrl: 'http://localhost:11434/v1/' }).send([{ role: 'user', content: 'x' }]);
  assert.equal(calls[0].url, 'http://localhost:11434/v1/chat/completions');
  assert.match(keyLinkFor('gemini').url, /aistudio\.google\.com/);
  assert.match(keyLinkFor('openai', 'https://openrouter.ai/api/v1').url, /openrouter/);
  assert.match(keyLinkFor('openai', '').url, /platform\.openai\.com/);
});
