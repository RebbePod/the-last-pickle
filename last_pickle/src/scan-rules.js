export const defaultRoutes = [
  { brand: 'Great Value', store: 'Walmart', website: 'https://www.walmart.com/' },
  { brand: "Trader Joe's", store: "Trader Joe's", website: 'https://www.traderjoes.com/' },
  { brand: 'Kirkland Signature', store: 'Costco', website: 'https://www.costco.com/' },
  { brand: 'Good & Gather', store: 'Target', website: 'https://www.target.com/' },
  { brand: '365 by Whole Foods Market', store: 'Whole Foods Market', website: 'https://www.wholefoodsmarket.com/' },
];

export function brandWords(value) {
  return String(value || '').toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '')
    .replace(/['’]/g, '').replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function findStore(routes, ...clues) {
  const text = ` ${brandWords(clues.join(' '))} `;
  return routes.find(rule => text.includes(` ${brandWords(rule.brand)} `));
}

export function storeWebsite(value) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
  } catch { /* Optional link. */ }
  return '';
}

export function parseRoutes(value) {
  return value.split(/\r?\n/u).map(line => line.trim()).filter(Boolean).map(line => {
    const [pair, website = '', ...extra] = line.split('|').map(part => part.trim());
    const [brand, store, ...extraPair] = pair.split('=').map(part => part.trim());
    if (!brandWords(brand) || !store || brand.length > 60 || store.length > 50 || extra.length || extraPair.length
      || (website && !storeWebsite(website))) {
      throw new Error('Use Brand = Store | https://store.example on each line.');
    }
    return { brand, store, website: website ? storeWebsite(website) : '' };
  });
}

function usableLabel(text) {
  return /\p{L}{3}/u.test(text) && text.length <= 90
    && !/^(nutrition facts|ingredients|best (?:before|by)|net wt|serving size|warning|distributed by|product of|www\.)/i.test(text)
    && !/^(organic|fresh|natural|original|premium|gluten free|non gmo|made with|new|family size)$/i.test(text);
}

export function combineScan({ product, ocr, photo, routes }) {
  const google = photo?.google;
  const route = findStore(routes, product?.brand, product?.name, google?.brand, google?.name, ocr?.text);
  const brand = route?.brand || product?.brand || google?.brand || '';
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
    name, suggestions: suggestions.slice(0, 4), route, brand,
    source: product?.name ? 'barcode' : clearGoogle ? 'photo' : label ? 'label' : 'photo',
  };
}

export async function resolveScan(evidence, askGemini) {
  const local = combineScan(evidence);
  if (local.name || !askGemini) return local;
  const cloud = await askGemini();
  if (!cloud?.google?.name) return local;
  return combineScan({ ...evidence, photo: { ...evidence.photo, google: cloud.google } });
}
