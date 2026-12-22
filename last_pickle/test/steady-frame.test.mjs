import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSteadyFrameDetector } from '../src/steady-frame.js';

test('live recognition waits for a steady item and re-arms after a sustained change', () => {
  const detector = createSteadyFrameDetector();
  const first = Float32Array.of(20, 140, 65, 160);
  const second = Float32Array.of(160, 30, 150, 60);
  assert.equal(detector.observe(first, 0), false);
  assert.equal(detector.observe(first, 599), false);
  assert.equal(detector.observe(first, 600), true);
  detector.pause();
  assert.equal(detector.observe(first, 4000), false);
  assert.equal(detector.observe(second, 4300), false);
  assert.equal(detector.observe(first, 4600), false);
  assert.equal(detector.observe(second, 4900), false);
  assert.equal(detector.observe(second, 5250), false);
  assert.equal(detector.observe(second, 5849), false);
  assert.equal(detector.observe(second, 5850), true);
});

test('flat or dark frames do not trigger live recognition', () => {
  const detector = createSteadyFrameDetector();
  const flat = Float32Array.of(100, 100, 100, 100);
  assert.equal(detector.observe(flat, 0), false);
  assert.equal(detector.observe(flat, 900), false);
  assert.equal(detector.observe(flat, 2000), false);
  detector.reset();
  const dark = Float32Array.of(0, 0, 0, 40);
  assert.equal(detector.observe(dark, 0), false);
  assert.equal(detector.observe(dark, 900), false);
});
