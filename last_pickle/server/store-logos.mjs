import sharp from 'sharp';
import { statusError } from './http.mjs';

const normalize = name => name.normalize('NFKC').toLowerCase().replace(/['’]/g, '').trim().replace(/\s+/g, ' ');

export async function findStoreLogo(name) {
  const signal = AbortSignal.timeout(4500);
  async function wikidata(params) {
    const url = new URL('https://www.wikidata.org/w/api.php');
    url.search = new URLSearchParams({ format: 'json', ...params });
    const response = await fetch(url, {
      signal,
      headers: { 'User-Agent': 'TheLastPickle/1 (https://github.com/RebbePod/the-last-pickle)' },
    });
    if (!response.ok) throw new Error('Wikidata lookup failed.');
    return response.json();
  }

  const { search } = await wikidata({ action: 'wbsearchentities', search: name, language: 'en', limit: 8 });
  const ids = (search || []).filter(result => /^Q\d+$/.test(result.id)
    && [result.label, result.match?.text].some(label => label && normalize(label) === normalize(name)))
    .map(result => result.id);
  if (!ids.length) return;
  const { entities } = await wikidata({ action: 'wbgetentities', ids: ids.join('|'), props: 'claims' });
  for (const id of ids) {
    const logos = (entities?.[id]?.claims?.P154 || []).filter(claim => claim.rank !== 'deprecated');
    logos.sort((a, b) => Number(b.rank === 'preferred') - Number(a.rank === 'preferred'));
    const file = logos.map(claim => claim.mainsnak?.datavalue?.value)
      .find(value => typeof value === 'string' && /^[^/#?\\]{1,240}\.(svg|png|jpe?g|webp|gif)$/i.test(value));
    if (file) return file;
  }
}

export async function readStoreLogo(value) {
  if (value === undefined || value === null || value === 'auto') return value;
  if (typeof value !== 'string' || value.length > 54_000 || !/^data:image\/(webp|png);base64,[\w+/]+=*$/.test(value)) {
    throw statusError(400, 'Choose a valid logo image.');
  }
  try {
    const bytes = Buffer.from(value.split(',')[1], 'base64');
    const image = sharp(bytes, { limitInputPixels: 192 * 192 });
    if (!['webp', 'png'].includes((await image.metadata()).format)) throw new Error('Invalid format');
    const logo = await image.resize(96, 96, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 80 }).toBuffer();
    return 'data:image/webp;base64,' + logo.toString('base64');
  } catch {
    throw statusError(400, 'Choose a valid logo image.');
  }
}
