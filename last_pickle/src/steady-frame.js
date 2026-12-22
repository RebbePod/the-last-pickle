const stableDifference = 6;
const sceneDifference = 14;
const stableTime = 200;
const changeTime = 200;

function difference(first, second) {
  return first.reduce((sum, value, index) => sum + Math.abs(value - second[index]), 0) / first.length;
}

export function createSteadyFrameDetector() {
  let anchor;
  let stableSince;
  let captured;
  let changedSince;

  return {
    observe(frame, time, isSharp) {
      if (captured) {
        if (difference(frame, captured) < sceneDifference) {
          changedSince = undefined;
          return false;
        }
        changedSince ??= time;
        if (time - changedSince < changeTime) return false;
        captured = changedSince = anchor = undefined;
      }
      if (!anchor || difference(frame, anchor) > stableDifference) {
        anchor = frame;
        stableSince = time;
        return false;
      }
      if (time - stableSince < stableTime) return false;
      const mean = frame.reduce((sum, value) => sum + value, 0) / frame.length;
      const contrast = frame.reduce((sum, value) => sum + Math.abs(value - mean), 0) / frame.length;
      if (mean <= 15 || contrast < 10 || !isSharp()) return false;
      captured = frame;
      return true;
    },
    pause() {
      anchor = changedSince = undefined;
    },
    hold(frame) {
      captured = frame;
      anchor = changedSince = undefined;
    },
    reset() {
      anchor = captured = changedSince = undefined;
    },
  };
}

export function sampleFrame(frame, sample) {
  const context = sample.getContext('2d', { willReadFrequently: true });
  context.drawImage(frame, 0, 0, sample.width, sample.height);
  const { data } = context.getImageData(0, 0, sample.width, sample.height);
  return Float32Array.from({ length: data.length / 4 }, (_, index) => {
    const offset = index * 4;
    return .299 * data[offset] + .587 * data[offset + 1] + .114 * data[offset + 2];
  });
}

export function hasSharpDetail(frame, width) {
  let detail = 0;
  let edges = 0;
  for (let y = 1; y < frame.length / width - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const center = frame[i];
      const dx = center - frame[i + 1];
      const dy = center - frame[i + width];
      edges += Math.max(0, Math.abs(dx) - 3) + Math.max(0, Math.abs(dy) - 3);
      detail += Math.max(0, Math.abs(dx + dy + (center - frame[i - 1]) + (center - frame[i - width])) - 6);
    }
  }
  // Broad edges can have plenty of contrast, but their intensity changes gradually.
  return edges >= frame.length * 0.65 && detail >= edges * 0.55;
}
