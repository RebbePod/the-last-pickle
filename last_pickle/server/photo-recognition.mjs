import { createHash } from 'node:crypto';
import { geminiPhoto } from '../gemini.mjs';
import { recognizePhoto } from '../vision.mjs';
import { statusError } from './http.mjs';

const cacheDuration = 5 * 60_000;
const cacheSize = 32;

export function createPhotoRecognizer({ local = recognizePhoto, google = geminiPhoto, now = Date.now } = {}) {
  const cache = new Map();
  let cacheKey;
  let recognizing = false;

  return async function recognize(photo, key) {
    if (recognizing) throw statusError(503, 'The station is already checking a photo.');
    if (cacheKey !== key) {
      cache.clear();
      cacheKey = key;
    }
    if (!key) return local(photo);

    const photoId = createHash('sha256').update(photo).digest('hex');
    const cached = cache.get(photoId);
    const hit = cached && cached.expiresAt > now();
    recognizing = true;
    try {
      const [localResult, googleResult] = await Promise.allSettled([
        local(photo),
        hit ? cached.value : google(key, photo),
      ]);
      if (!hit && googleResult.status === 'fulfilled') {
        cache.delete(photoId);
        if (cache.size >= cacheSize) cache.delete(cache.keys().next().value);
        cache.set(photoId, { value: googleResult.value, expiresAt: now() + cacheDuration });
      }
      if (localResult.status === 'rejected' && googleResult.status === 'rejected') throw localResult.reason;
      return {
        ...(localResult.status === 'fulfilled' ? localResult.value : { suggestions: [], preferred: '' }),
        ...(googleResult.status === 'fulfilled' ? { google: googleResult.value } : { googleUnavailable: true }),
      };
    } finally {
      recognizing = false;
    }
  };
}
