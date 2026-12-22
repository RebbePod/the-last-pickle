import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSteadyFrameDetector, hasSharpDetail } from '../src/steady-frame.js';

const sharp = () => true;

test('live recognition waits for a steady item and re-arms after a sustained change', () => {
  const detector = createSteadyFrameDetector();
  const first = Float32Array.of(20, 140, 65, 160);
  const second = Float32Array.of(160, 30, 150, 60);
  assert.equal(detector.observe(first, 0, sharp), false);
  assert.equal(detector.observe(second, 100, sharp), false);
  assert.equal(detector.observe(second, 299, sharp), false);
  assert.equal(detector.observe(second, 300, sharp), true);
  detector.pause();
  assert.equal(detector.observe(second, 500, sharp), false);
  assert.equal(detector.observe(first, 600, sharp), false);
  assert.equal(detector.observe(second, 750, sharp), false);
  assert.equal(detector.observe(first, 800, sharp), false);
  assert.equal(detector.observe(first, 1000, sharp), false);
  assert.equal(detector.observe(first, 1200, sharp), true);
});

test('a steady blurred frame can trigger as soon as it comes into focus', () => {
  const detector = createSteadyFrameDetector();
  const item = Float32Array.of(20, 140, 65, 160);
  assert.equal(detector.observe(item, 0, sharp), false);
  assert.equal(detector.observe(item, 250, () => false), false);
  assert.equal(detector.observe(item, 375, sharp), true);
  assert.equal(detector.observe(item, 500, sharp), false);
});

test('flat or dark frames do not trigger live recognition', () => {
  const detector = createSteadyFrameDetector();
  const flat = Float32Array.of(100, 100, 100, 100);
  assert.equal(detector.observe(flat, 0, sharp), false);
  assert.equal(detector.observe(flat, 900, sharp), false);
  detector.reset();
  const dark = Float32Array.of(0, 0, 0, 40);
  assert.equal(detector.observe(dark, 0, sharp), false);
  assert.equal(detector.observe(dark, 900, sharp), false);
});

test('the focus check distinguishes a crisp outline from a blurred one', () => {
  const width = 128;
  const sample = intensity => Float32Array.from({ length: width ** 2 }, (_, i) => intensity(i % width));
  assert.equal(hasSharpDetail(sample(x => x < 64 ? 25 : 225), width), true);
  assert.equal(hasSharpDetail(sample(x => Math.min(225, Math.max(25, (x - 54) * 10))), width), false);
  assert.equal(hasSharpDetail(sample(x => 100 + x % 2), width), false);
});
