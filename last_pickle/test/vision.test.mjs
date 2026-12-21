import assert from 'node:assert/strict';
import { test } from 'node:test';
import sharp from 'sharp';
import { recognizePhoto } from '../vision.mjs';

test('photo scans leave a blank frame unnamed', async () => {
  const blank = await sharp({
    create: { width: 240, height: 180, channels: 3, background: '#999684' },
  }).jpeg().toBuffer();
  assert.deepEqual(await recognizePhoto(blank), { suggestions: [], preferred: '' });
});
