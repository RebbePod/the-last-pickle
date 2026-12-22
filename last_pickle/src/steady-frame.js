const stableDifference = 6;
const sceneDifference = 14;
const stableTime = 850;
const changeTime = 500;

function difference(first, second) {
  return first.reduce((sum, value, index) => sum + Math.abs(value - second[index]), 0) / first.length;
}

export function createSteadyFrameDetector() {
  let anchor;
  let stableSince;
  let captured;
  let changedSince;

  return {
    observe(frame, time) {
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
      captured = frame;
      const mean = frame.reduce((sum, value) => sum + value, 0) / frame.length;
      return mean > 15 && difference(frame, new Float32Array(frame.length).fill(mean)) >= 10;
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
