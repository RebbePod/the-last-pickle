import { brandWords } from './scan-rules.js';

export function walmartSearchUrl({ baseName, name, brand }) {
  const product = baseName || name;
  const primaryBrand = brand?.split(',')[0].trim() || '';
  const key = brandWords(primaryBrand);
  const hasBrand = key && ` ${brandWords(product)} `.includes(` ${key} `);
  const query = key && !hasBrand ? `${primaryBrand} ${product}` : product;
  const url = new URL('https://www.walmart.com/search');
  url.searchParams.set('q', query);
  return url.href;
}

export function walmartItemId(value) {
  const url = URL.parse(value.trim());
  if (url?.protocol !== 'https:' || !['www.walmart.com', 'walmart.com'].includes(url.host)
    || url.username || url.password) return;
  return /^\/ip\/(?:[^/]+\/)?([1-9]\d{0,15})\/?$/.exec(url.pathname)?.[1];
}

export function walmartCartUrl(items) {
  const quantities = new Map();
  for (const { id, quantity } of items) {
    if (!/^[1-9]\d{0,15}$/.test(id) || !Number.isInteger(quantity) || quantity < 1) continue;
    quantities.set(id, (quantities.get(id) || 0) + quantity);
  }
  if (!quantities.size) return;
  const url = new URL('https://affil.walmart.com/cart/addToCart');
  url.searchParams.set('items', Array.from(quantities, ([id, quantity]) => `${id}|${quantity}`).join(','));
  return url.href;
}
