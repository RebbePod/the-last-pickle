import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkGeminiKey, normalizeGeminiKey } from '../gemini.mjs';

test('key setup accepts a provider key with punctuation and strips a copied assignment', async () => {
  const key = 'sample.authorization+key=';
  const pasted = ` export GEMINI_API_KEY="${key}" \n`;
  await checkGeminiKey(normalizeGeminiKey(pasted), async (_url, options) => {
    assert.equal(options.headers['x-goog-api-key'], key);
    return Response.json({ candidates: [] });
  });
  assert.equal(normalizeGeminiKey('a'.repeat(300)).length, 300);
});

test('key setup rejects empty and multiline input before it can be sent', () => {
  assert.throws(() => normalizeGeminiKey(' '), /Paste the key value/);
  assert.throws(() => normalizeGeminiKey('fake\r\nInjected-Header: a'), /line breaks/);
});

test('a provider quota error differs from a rejected key or request', async () => {
  const response = (status, body = {}) => async () => Response.json(body, { status });
  await assert.rejects(checkGeminiKey('sample', response(429)), { status: 429, message: /quota or rate limit/ });
  await assert.rejects(checkGeminiKey('sample', response(401)), { status: 400, message: /Google rejected this key/ });
  await assert.rejects(checkGeminiKey('sample', response(400, {
    error: { details: [{ reason: 'API_KEY_INVALID' }] },
  })), { status: 400, message: /Google rejected this key/ });
  await assert.rejects(checkGeminiKey('sample', response(400)), { status: 400, message: /did not accept the request/ });
});
