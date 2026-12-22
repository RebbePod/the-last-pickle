import assert from 'node:assert/strict';
import { test } from 'node:test';
import { combineScan, firstLocalMatch, resolveScan } from '../src/scan-rules.js';
import { geminiPhoto } from '../gemini.mjs';

test('local recognition can show a name while the other recognizer is still running', async () => {
  const pending = new Promise(() => {});
  const label = { lines: [{ text: 'Rolled oats', confidence: 95 }] };
  const photo = { preferred: 'Carrot' };
  assert.equal(combineScan(await firstLocalMatch(undefined, Promise.resolve(label), pending)).name, 'Rolled oats');
  assert.equal(combineScan(await firstLocalMatch(undefined, pending, Promise.resolve(photo))).name, 'Carrot');
  const suggestions = { suggestions: ['Apple'] };
  const fallback = await firstLocalMatch(undefined, Promise.reject(new Error('OCR unavailable')), Promise.resolve(suggestions));
  assert.deepEqual(combineScan(fallback).suggestions, ['Apple']);
});

test('Gemini runs only when local recognition cannot name the item', async () => {
  const evidence = { photo: { suggestions: ['Apple'] } };
  let calls = 0;
  const ask = async () => {
    calls++;
    return { google: { name: 'Green apple', certainty: 'clear' } };
  };
  const local = await resolveScan({ ...evidence, photo: { preferred: 'Apple' } }, ask);
  assert.equal(local.name, 'Apple');
  assert.equal(calls, 0);
  assert.equal((await resolveScan(evidence, ask)).name, 'Green apple');
  assert.equal(calls, 1);
  assert.deepEqual((await resolveScan(evidence, async () => null)).suggestions, ['Apple']);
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
