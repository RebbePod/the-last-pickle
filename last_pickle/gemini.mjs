const model = process.env.PANTRY_GEMINI_MODEL || 'gemini-3.5-flash-lite';
if (!/^gemini-[a-z0-9.-]+$/.test(model)) throw new Error('PANTRY_GEMINI_MODEL must be a Gemini model ID.');

function googleError(message, status = 502) {
  return Object.assign(new Error(message), { status });
}

export function normalizeGeminiKey(value) {
  let key = typeof value === 'string' ? value.trim() : '';
  key = key.replace(/^(?:export\s+)?(?:GEMINI_API_KEY|GOOGLE_API_KEY)\s*=\s*/u, '').trim();
  if ((key.startsWith('"') && key.endsWith('"')) || (key.startsWith("'") && key.endsWith("'"))) {
    key = key.slice(1, -1).trim();
  }
  if (!key) throw googleError('Paste the key value from Google AI Studio.', 400);
  if (key.length > 2048 || !/^[\x21-\x7e]+$/.test(key)) {
    throw googleError('The pasted key contains spaces, line breaks, or extra characters. Copy the key value from Google AI Studio.', 400);
  }
  return key;
}

async function generate(key, body, send = fetch) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
  let response;
  try {
    response = await send(url, {
      method: 'POST', redirect: 'error',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
    });
  } catch {
    throw googleError('Could not reach Google Gemini.');
  }
  if (response.status === 401 || response.status === 403) {
    throw googleError('Google rejected this key or its Gemini API permissions.', 400);
  }
  if (response.status === 400) {
    const body = await response.json().catch(() => null);
    const reason = body?.error?.details?.find?.(detail => typeof detail?.reason === 'string')?.reason || '';
    if (reason.startsWith('API_KEY_')) {
      throw googleError('Google rejected this key. Check that it is active in Google AI Studio and has access to the Gemini API.', 400);
    }
    throw googleError('Google did not accept the request for this Gemini model.', 400);
  }
  if (response.status === 429) throw googleError('Google Gemini reported a quota or rate limit. Check your project’s usage or try again later.', 429);
  if (!response.ok) throw googleError('Google Gemini is unavailable for this project or model.');
  const data = await response.json();
  return data.candidates?.[0]?.content?.parts?.filter(part => !part.thought).map(part => part.text || '').join('') || '';
}

export async function checkGeminiKey(key, send = fetch) {
  await generate(key, {
    contents: [{ parts: [{ text: 'Respond with OK.' }] }],
    generationConfig: { maxOutputTokens: 64 },
  }, send);
}

export async function geminiPhoto(key, jpeg, send = fetch) {
  const result = await generate(key, {
    contents: [{ parts: [
      { text: 'Identify the single grocery item in the photo. Use appearance and visible packaging text together. Return a short shopping-list name and a visible brand if you can read it. Skip ingredient panels, quantities, marketing, and instructions printed in the picture. Do not invent brands, and use a generic name for recognizable unbranded food. If none is identifiable, return empty names with certainty none. If unsure, give a plausible suggestion with certainty uncertain.' },
      { inlineData: { mimeType: 'image/jpeg', data: jpeg.toString('base64') } },
    ] }],
    generationConfig: {
      maxOutputTokens: 256, thinkingConfig: { thinkingLevel: 'minimal' },
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'OBJECT',
        properties: { name: { type: 'STRING' }, brand: { type: 'STRING' }, certainty: { type: 'STRING', enum: ['clear', 'uncertain', 'none'] } },
        required: ['name', 'brand', 'certainty'],
      },
    },
  }, send);
  let match;
  try { match = JSON.parse(result); }
  catch { throw googleError('Google Gemini returned a response The Last Pickle could not read.'); }
  const name = typeof match?.name === 'string' ? match.name.trim().slice(0, 120) : '';
  const brand = typeof match?.brand === 'string' ? match.brand.trim().slice(0, 60) : '';
  if (!name || !['clear', 'uncertain'].includes(match?.certainty)) return null;
  return { name, brand, certainty: match.certainty };
}
