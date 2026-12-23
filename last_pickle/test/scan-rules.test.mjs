import assert from 'node:assert/strict';
import { test } from 'node:test';
import { combineScan, firstRecognitionMatch } from '../src/scan-rules.js';
import { geminiPhoto } from '../gemini.mjs';

test('local recognition can show a name while the other recognizer is still running', async () => {
  const pending = new Promise(() => {});
  const label = { lines: [{ text: 'Rolled oats', confidence: 95 }] };
  const photo = { preferred: 'Carrot' };
  assert.equal((await firstRecognitionMatch(undefined, Promise.resolve(label), pending)).name, 'Rolled oats');
  assert.equal((await firstRecognitionMatch(undefined, pending, Promise.resolve(photo))).name, 'Carrot');
  const suggestions = { suggestions: ['Apple'] };
  const fallback = await firstRecognitionMatch(undefined, Promise.reject(new Error('OCR unavailable')), Promise.resolve(suggestions));
  assert.deepEqual(fallback.suggestions, ['Apple']);
});

test('Gemini can return a suggestion while label recognition is still running', async () => {
  const pending = new Promise(() => {});
  const photo = { google: { name: 'Green apple', certainty: 'uncertain' } };
  const result = await firstRecognitionMatch(undefined, pending, Promise.resolve(photo));
  assert.deepEqual(result.suggestions, ['Green apple']);
  assert.equal(result.name, '');
});

test('recognition can return available suggestions when a recognizer stalls', async () => {
  const controller = new AbortController();
  const pending = new Promise(() => {});
  const recognition = firstRecognitionMatch(undefined, pending, Promise.resolve({ suggestions: ['Apple'] }), controller.signal);
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  assert.deepEqual((await recognition).suggestions, ['Apple']);
});

test('barcode product and explicit brand take priority over OCR and appearance', () => {
  const match = combineScan({
    product: { name: 'Diced Tomatoes', brand: 'Great Value' },
    ocr: { text: 'Diced Tomatoes', lines: [{ text: 'Tomato sauce', confidence: 96 }] },
    photo: { preferred: 'Tomato' },
  });
  assert.equal(match.name, 'Diced Tomatoes');
  assert.equal(match.source, 'barcode');
  assert.equal(match.brand, 'Great Value');
});

test('a recognized brand is skipped when choosing the item name from a label', () => {
  const match = combineScan({
    ocr: {
      text: 'TRADER JOE’S\nBLACK BEANS\nNutrition Facts',
      lines: [
        { text: 'TRADER JOE’S', confidence: 99 },
        { text: 'Nutrition Facts', confidence: 98 },
        { text: 'BLACK BEANS', confidence: 91 },
      ],
    },
    photo: { preferred: 'Lentils', suggestions: ['Lentils'], google: { brand: "Trader Joe's" } },
  });
  assert.equal(match.name, 'BLACK BEANS');
  assert.equal(match.source, 'label');
  assert.deepEqual(match.suggestions, ['BLACK BEANS', 'Lentils']);
});

test('unreadable text can fall back to appearance', () => {
  const match = combineScan({
    ocr: { text: 'abc', lines: [{ text: 'abc', confidence: 31 }] },
    photo: { preferred: 'Broccoli', suggestions: ['Broccoli'] },
  });
  assert.equal(match.name, 'Broccoli');
  assert.equal(match.source, 'photo');
});

test('Google visual recognition sends the key in the header and reads structured results', async () => {
  const key = 'test-key-not-a-real-credential';
  const photo = Buffer.from('test photo bytes');
  const result = await geminiPhoto(key, photo, async (url, options) => {
    assert.equal(new URL(url).hostname, 'generativelanguage.googleapis.com');
    assert.ok(!url.includes(key));
    assert.equal(options.headers['x-goog-api-key'], key);
    const { contents } = JSON.parse(options.body);
    assert.deepEqual(contents[0].parts[1].inlineData, { mimeType: 'image/jpeg', data: photo.toString('base64') });
    return Response.json({ candidates: [{ content: { parts: [
      { text: '{"name":"Carrot","brand":"","certainty":"clear"}' },
    ] } }] });
  });
  assert.deepEqual(result, { name: 'Carrot', brand: '', certainty: 'clear' });
});
