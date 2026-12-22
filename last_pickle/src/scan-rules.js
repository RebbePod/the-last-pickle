function brandWords(value) {
  return String(value || '').toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '')
    .replace(/['’]/g, '').replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function usableLabel(text) {
  return /\p{L}{3}/u.test(text) && text.length <= 90
    && !/^(nutrition facts|ingredients|best (?:before|by)|net wt|serving size|warning|distributed by|product of|www\.)/i.test(text)
    && !/^(organic|fresh|natural|original|premium|gluten free|non gmo|made with|new|family size)$/i.test(text);
}

export function combineScan({ product, ocr, photo }) {
  const google = photo?.google;
  const brand = product?.brand || google?.brand || '';
  const labels = (ocr?.lines || []).filter(line => line.confidence >= 54 && usableLabel(line.text)
    && (!brand || brandWords(line.text) !== brandWords(brand)));
  const label = labels[0]?.text || '';
  const clearGoogle = google?.certainty === 'clear' ? google.name : '';
  const name = product?.name || clearGoogle || label || photo?.preferred || '';
  const suggestions = [];
  for (const candidate of [clearGoogle, label, google?.name, ...labels.slice(1, 3).map(item => item.text), ...(photo?.suggestions || [])]) {
    if (candidate && !suggestions.some(value => brandWords(value) === brandWords(candidate))) suggestions.push(candidate);
  }
  return {
    name, suggestions: suggestions.slice(0, 4), brand,
    source: product?.name ? 'barcode' : clearGoogle ? 'photo' : label ? 'label' : 'photo',
  };
}

export function firstLocalMatch(product, labelResult, photoResult) {
  return new Promise(resolve => {
    const evidence = { product };
    let pending = 2;
    for (const [key, task] of [['ocr', labelResult], ['photo', photoResult]]) {
      Promise.resolve(task).catch(() => null).then(value => {
        evidence[key] = value;
        pending -= 1;
        if (combineScan(evidence).name || pending === 0) resolve({ ...evidence });
      });
    }
  });
}

export async function resolveScan(evidence, askGemini) {
  const local = combineScan(evidence);
  if (local.name || !askGemini) return local;
  const cloud = await askGemini();
  if (!cloud?.google?.name) return local;
  return combineScan({ ...evidence, photo: { ...evidence.photo, google: cloud.google } });
}
