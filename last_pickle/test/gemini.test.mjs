import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkGeminiKey, normalizeGeminiKey } from '../gemini.mjs';
import { createPhotoRecognizer } from '../server/photo-recognition.mjs';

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

test('identical photos reuse Gemini results until the key changes or the result expires', async () => {
  let requests = 0;
  let time = 0;
  const recognize = createPhotoRecognizer({
    local: async () => ({ suggestions: [], preferred: '' }),
    google: async () => (++requests === 1 ? null : { name: 'Milk', brand: '', certainty: 'clear' }),
    now: () => time,
  });
  const jpeg = Buffer.from([1, 2, 3]);
  assert.equal((await recognize(jpeg, 'key-a')).google, null);
  assert.equal((await recognize(Buffer.from(jpeg), 'key-a')).google, null);
  assert.equal(requests, 1);
  assert.equal((await recognize(jpeg, 'key-b')).google.name, 'Milk');
  assert.equal(requests, 2);
  time += 5 * 60_000;
  await recognize(jpeg, 'key-b');
  assert.equal(requests, 3);
});

test('a failed Gemini request leaves local suggestions and can be retried', async () => {
  let requests = 0;
  const recognize = createPhotoRecognizer({
    local: async () => ({ suggestions: ['Apple'], preferred: 'Apple' }),
    google: async () => {
      if (++requests === 1) throw new Error('provider unavailable');
      return { name: 'Apple', brand: '', certainty: 'clear' };
    },
  });
  const jpeg = Buffer.from([1, 2, 3]);
  assert.equal((await recognize(jpeg, 'key')).googleUnavailable, true);
  assert.equal((await recognize(jpeg, 'key')).google.name, 'Apple');
  assert.equal(requests, 2);
});

test('a Gemini match returns without running local image recognition', async () => {
  let localCalls = 0;
  const recognize = createPhotoRecognizer({
    local: async () => { localCalls++; },
    google: async () => ({ name: 'Milk', certainty: 'clear' }),
  });
  assert.equal((await recognize(Buffer.from([1, 2, 3]), 'key')).google.name, 'Milk');
  assert.equal(localCalls, 0);
});
