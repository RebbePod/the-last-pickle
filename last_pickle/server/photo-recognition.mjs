import { createHash } from 'node:crypto';
import { geminiPhoto } from '../gemini.mjs';
import { recognizePhoto } from '../vision.mjs';

const cacheDuration = 5 * 60_000;
const cacheSize = 32;

export function createPhotoRecognizer({ local = recognizePhoto, google = geminiPhoto, now = Date.now } = {}) {
  const cache = new Map();
  let cacheKey;
  let pendingGoogle = 0;

  return async function recognize(photo, key) {
    if (cacheKey !== key) {
      cache.clear();
      cacheKey = key;
    }
    if (!key) return local(photo);

    const photoId = createHash('sha256').update(photo).digest('hex');
    const cached = cache.get(photoId);
    const hit = cached && cached.expiresAt > now();
    let match = hit ? cached.value : null;
    let googleUnavailable = !hit && pendingGoogle >= 3;
    if (!hit && !googleUnavailable) {
      pendingGoogle++;
      try {
        match = await google(key, photo);
        if (cacheKey === key) {
          cache.delete(photoId);
          if (cache.size >= cacheSize) cache.delete(cache.keys().next().value);
          cache.set(photoId, { value: match, expiresAt: now() + cacheDuration });
        }
      } catch {
        googleUnavailable = true;
      } finally {
        pendingGoogle--;
      }
    }
    if (match?.name) return { google: match };

    const localResult = await local(photo).catch(error => {
      if (googleUnavailable) throw error;
      return { suggestions: [], preferred: '' };
    });
    return { ...localResult, ...(googleUnavailable ? { googleUnavailable } : { google: match }) };
  };
}
