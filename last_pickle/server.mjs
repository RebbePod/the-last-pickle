import { createServer } from 'node:http';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { recognizePhoto } from './vision.mjs';
import { checkGeminiKey, geminiPhoto, normalizeGeminiKey } from './gemini.mjs';
import { createHomeAssistant, isTodoEntity, sendToHomeAssistant, undoWindow } from './home-assistant.mjs';
import { brandWords, defaultRoutes, storeWebsite } from './src/scan-rules.js';

const root = dirname(fileURLToPath(import.meta.url));
const publicPath = resolve(root, 'dist');
const demo = process.argv.includes('--demo');
const dataFile = resolve(process.env.PANTRY_DATA_FILE || resolve(root, 'data', demo ? 'preview.json' : 'household.json'));
const host = process.env.HOST || (demo ? '0.0.0.0' : '127.0.0.1');
const port = Number(process.env.PORT || 3000);
const accessKey = process.env.PANTRY_ACCESS_KEY || '';
const ingressOnly = process.env.PANTRY_HA_INGRESS === '1';
const webSetupAllowed = Boolean(demo || accessKey || ingressOnly);
const haAddress = process.env.PANTRY_HA_URL || '';
const suggestedHaEntity = process.env.PANTRY_HA_ENTITY || '';
const environmentHaToken = process.env.PANTRY_HA_TOKEN || '';
const haFile = `${dataFile}.home-assistant`;
let storedHaToken = '';
if (haAddress && !environmentHaToken) {
  try {
    const saved = JSON.parse(await readFile(haFile, 'utf8'));
    if (saved.address === haAddress && typeof saved.token === 'string') storedHaToken = saved.token;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}
let homeAssistant = createHomeAssistant({ address: haAddress, token: environmentHaToken || storedHaToken });
const environmentGeminiKey = process.env.PANTRY_GEMINI_KEY || '';
const geminiFile = `${dataFile}.gemini`;
const frameOrigins = (process.env.PANTRY_FRAME_ORIGINS || '').split(',').map(value => {
  const link = storeWebsite(value.trim());
  return link ? new URL(link).origin : '';
}).filter(Boolean);
let websiteGeminiKey = environmentGeminiKey ? '' : await readFile(geminiFile, 'utf8').catch(error => {
  if (error.code !== 'ENOENT') throw error;
  return '';
});
const validCode = /^\d{8,14}$/;
const validSources = new Set(['barcode', 'label', 'photo', 'voice', 'manual']);
if (accessKey && Buffer.byteLength(accessKey) < 16) throw new Error('PANTRY_ACCESS_KEY needs at least 16 bytes.');

const sessionToken = accessKey ? createHmac('sha256', accessKey).update('pantry-drop household session v1').digest('hex') : '';
const matches = (first, second) => timingSafeEqual(
  createHash('sha256').update(first).digest(),
  createHash('sha256').update(second).digest(),
);
const initialState = {
  revision: 0,
  lists: [{ id: 'groceries', name: 'Groceries' }, { id: 'costco', name: 'Costco' }],
  items: demo ? [
    { name: 'Rolled oats', source: 'barcode' },
    { name: 'Oat milk', source: 'voice' },
    { name: 'Crushed tomatoes', source: 'label' },
    { name: 'Olive oil', source: 'manual' },
  ].map((item, index) => ({ ...item, id: `sample-${index}`, listId: 'groceries', checked: false })) : [],
  catalog: {},
};
let state;
try {
  state = JSON.parse(await readFile(dataFile, 'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
  state = initialState;
}

state.haBindings ??= {};
state.haSnapshots ??= {};
state.haErrors ??= {};
state.haQueue ??= [];
if (isTodoEntity(state.haEntity) && state.lists.some(list => list.id === 'groceries')) {
  state.haBindings.groceries = state.haEntity;
  state.haQueue = state.haQueue.flatMap(job => {
    const item = state.items.find(entry => entry.id === job.id);
    if (!item || job.entity !== state.haEntity) return [];
    return [{ ...job, type: 'add', listId: 'groceries', item: { ...item, listId: 'groceries' } }];
  });
  const migrated = new Set(state.haQueue.map(job => job.id));
  state.items = state.items.filter(item => !migrated.has(item.id));
}
delete state.haEntity;

function visibleItems(data) {
  const items = new Map(data.items.filter(item => !data.haBindings[item.listId]).map(item => [item.id, item]));
  for (const snapshot of Object.values(data.haSnapshots)) {
    for (const { uid, ...item } of snapshot) items.set(item.id, item);
  }
  for (const job of data.haQueue) {
    if (job.type === 'add') items.set(job.item.id, job.item);
    else if (job.type === 'remove') items.delete(job.itemId);
    else if (items.has(job.itemId)) items.set(job.itemId, { ...items.get(job.itemId), checked: job.checked });
  }
  return [...items.values()];
}

function replaceSnapshot(data, listId, remoteItems, addedUid, addedItem) {
  const previous = new Map((data.haSnapshots[listId] || []).map(item => [item.uid, item]));
  const snapshot = remoteItems.filter(item => typeof item?.uid === 'string' && item.uid && typeof item.summary === 'string').map(remote => {
    const existing = remote.uid === addedUid ? addedItem : previous.get(remote.uid);
    return {
      id: existing?.id || createHash('sha256').update(JSON.stringify([listId, data.haBindings[listId], remote.uid])).digest('hex'),
      listId, uid: remote.uid, name: remote.summary, checked: remote.status === 'completed',
      source: existing?.source || 'home-assistant', ...(existing?.code ? { code: existing.code } : {}),
    };
  });
  if (JSON.stringify(data.haSnapshots[listId]) === JSON.stringify(snapshot)) return false;
  data.haSnapshots[listId] = snapshot;
  return true;
}

const statusError = (status, message) => Object.assign(new Error(message), { status });
const cleanName = (value, limit) => typeof value === 'string' ? value.trim().replace(/\s+/gu, ' ').slice(0, limit) : '';
const publicState = () => ({
  revision: state.revision, lists: state.lists, items: visibleItems(state), routes: state.routes || defaultRoutes, demo,
  gemini: environmentGeminiKey ? 'managed' : websiteGeminiKey ? 'connected' : 'off',
  webSetup: webSetupAllowed,
  homeAssistant: {
    available: Boolean(haAddress),
    suggestedEntity: isTodoEntity(suggestedHaEntity) ? suggestedHaEntity : '',
    configured: Boolean(homeAssistant),
    managed: Boolean(environmentHaToken),
    entity: state.haBindings.groceries || '',
    bindings: state.haBindings,
    pending: state.haQueue.length,
    error: state.haQueue.find(job => job.error)?.error || state.haErrors.groceries || '',
    errors: Object.fromEntries(state.lists.map(({ id }) =>
      [id, state.haQueue.find(job => job.listId === id && job.error)?.error || state.haErrors[id] || ''])),
  },
});
let writeQueue = Promise.resolve();

function mutate(update) {
  const operation = writeQueue.then(async () => {
    const next = structuredClone(state);
    const result = update(next);
    if (result.changed === false) return result;
    next.revision += 1;
    await mkdir(dirname(dataFile), { recursive: true, mode: 0o700 });
    const temporary = `${dataFile}.next`;
    await writeFile(temporary, JSON.stringify(next, null, 2), { mode: 0o600 });
    await rename(temporary, dataFile);
    state = next;
    return result;
  });
  writeQueue = operation.catch(() => {});
  return operation;
}

async function readJson(request, limit = 4096) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw statusError(415, 'Send JSON to this endpoint.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) {
      request.resume();
      throw statusError(413, 'The request is too large.');
    }
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch { /* Invalid request data. */ }
  throw statusError(400, 'The request body is invalid.');
}

async function readPhoto(request) {
  const limit = 1_000_000;
  if (request.headers['content-type'] !== 'image/jpeg') {
    throw statusError(415, 'Send a JPEG image to this endpoint.');
  }
  if (Number(request.headers['content-length']) > limit) throw statusError(413, 'The photo is too large.');
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw statusError(413, 'The photo is too large.');
    chunks.push(chunk);
  }
  const photo = Buffer.concat(chunks);
  if (photo[0] !== 0xff || photo[1] !== 0xd8) throw statusError(400, 'Send a valid JPEG image.');
  return photo;
}

function respond(response, status, payload) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(payload));
}

const productCache = new Map();
async function lookup(code) {
  if (state.catalog[code]) {
    const item = state.catalog[code];
    return typeof item === 'string' ? { name: item } : item;
  }
  if (demo && code === '3017620422003') return { name: 'Nutella' };
  if (demo) return { lookupInBrowser: true };
  if (productCache.has(code)) return productCache.get(code);
  const result = await fetch(`https://world.openfoodfacts.org/api/v2/product/${code}?fields=product_name,product_name_en,brands`, {
    headers: { 'User-Agent': 'PantryDrop/0.1 (household barcode lookup)' },
    signal: AbortSignal.timeout(4800),
  });
  if (result.status !== 404 && !result.ok) throw statusError(502, 'Product lookup is unavailable.');
  const product = result.ok ? (await result.json()).product : null;
  const name = [product?.product_name_en, product?.product_name].map(value => cleanName(value, 120)).find(Boolean);
  const brand = cleanName(product?.brands, 60);
  const output = { name: name || null, ...(brand ? { brand } : {}) };
  if (productCache.size >= 250) productCache.delete(productCache.keys().next().value);
  productCache.set(code, output);
  return output;
}

const syncingLists = new Map();
const nextPoll = new Map();
const pollInterval = 6_000;
let updatingHomeAssistant = false;
let updatingListId;

function syncHomeAssistant() {
  if (!homeAssistant || updatingHomeAssistant) return;
  for (const [listId, entity] of Object.entries(state.haBindings)) {
    if (syncingLists.has(listId)) continue;
    const earlierNames = new Set();
    const earlierItems = new Set();
    const job = state.haQueue.find(entry => {
      if (entry.listId !== listId) return false;
      const key = cleanName(entry.name, 120).toLowerCase();
      const itemId = entry.itemId || entry.id;
      const blocked = earlierNames.has(key) || earlierItems.has(itemId);
      earlierNames.add(key);
      earlierItems.add(itemId);
      return !blocked && entry.readyAt <= Date.now();
    });
    if (!job && (nextPoll.get(listId) || 0) > Date.now()) continue;
    const task = syncHomeAssistantList(homeAssistant, listId, entity, job)
      .catch(() => console.error('Could not save Home Assistant sync state.'))
      .finally(() => {
        nextPoll.set(listId, Date.now() + pollInterval);
        syncingLists.delete(listId);
      });
    syncingLists.set(listId, task);
  }
}

async function syncHomeAssistantList(client, listId, entity, job) {
  try {
    let snapshot;
    let addedUid;
    if (job?.type === 'add') {
      const sent = await sendToHomeAssistant(job, client, baseline => mutate(next => {
        const pending = next.haQueue.find(entry => entry.id === job.id);
        if (!pending) return { changed: false };
        pending.baseline = baseline;
        return {};
      }).then(result => result.changed !== false), () => state.haQueue.some(entry => entry.id === job.id));
      if (!sent) return;
      ({ snapshot, uid: addedUid } = sent);
    } else {
      snapshot = await client.items(entity);
      if (job) {
        const uid = job.uid || (state.haSnapshots[listId] || []).find(item => item.id === job.itemId)?.uid;
        const current = uid && snapshot.find(item => item.uid === uid);
        if (current && (job.type === 'remove' || (current.status === 'completed') !== job.checked)) {
          if (job.type === 'remove') await client.remove(entity, uid);
          else await client.check(entity, uid, job.checked);
          snapshot = await client.items(entity);
          const updated = snapshot.find(item => item.uid === uid);
          if (job.type === 'remove' ? updated : updated && (updated.status === 'completed') !== job.checked) {
            throw new Error('Home Assistant has not confirmed the change yet.');
          }
        }
      }
    }
    await mutate(next => {
      const changed = replaceSnapshot(next, listId, snapshot, addedUid, job?.item);
      const hadError = Boolean(next.haErrors[listId]);
      delete next.haErrors[listId];
      if (job) next.haQueue = next.haQueue.filter(entry => entry.id !== job.id);
      if (addedUid) {
        for (const pending of next.haQueue) if (pending.itemId === job.id) pending.uid = addedUid;
      }
      return { changed: changed || hadError || Boolean(job) };
    });
  } catch (error) {
    await mutate(next => {
      if (!job) {
        const changed = next.haErrors[listId] !== error.message;
        next.haErrors[listId] = error.message;
        return { changed };
      }
      const pending = next.haQueue.find(entry => entry.id === job.id);
      if (!pending) return { changed: false };
      pending.attempts = (pending.attempts || 0) + 1;
      pending.error = error.message;
      pending.readyAt = Date.now() + Math.min(300_000, 30_000 * pending.attempts);
      return {};
    });
  }
}

async function writeHomeAssistantToken(token) {
  if (!token) {
    await rm(haFile, { force: true });
    return;
  }
  await mkdir(dirname(haFile), { recursive: true, mode: 0o700 });
  const temporary = `${haFile}.${randomUUID()}.next`;
  try {
    await writeFile(temporary, JSON.stringify({ address: haAddress, token }), { mode: 0o600, flag: 'wx' });
    await rename(temporary, haFile);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function updateHomeAssistant(request, response) {
  if (!haAddress) throw statusError(503, 'Configure the Home Assistant URL on the The Last Pickle server first.');
  if (!webSetupAllowed) throw statusError(403, 'Set a household access key before choosing a Home Assistant list here.');
  if (updatingHomeAssistant) throw statusError(409, 'Another Home Assistant settings change is in progress.');
  updatingHomeAssistant = true;
  try {
    const body = await readJson(request);
    const listId = body.listId ?? 'groceries';
    if (!state.lists.some(list => list.id === listId)) throw statusError(400, 'Select a store list.');
    updatingListId = listId;
    const connecting = request.method === 'PUT';
    const entity = connecting ? body.entity : '';
    const suppliedToken = connecting && typeof body.token === 'string' ? body.token.trim() : '';
    const otherLinks = Object.keys(state.haBindings).some(id => id !== listId);
    const nextToken = environmentHaToken || (connecting || otherLinks ? suppliedToken || storedHaToken : '');
    const nextClient = createHomeAssistant({ address: haAddress, token: nextToken });
    const previousEntity = state.haBindings[listId];
    await syncingLists.get(listId);
    let remoteItems;
    if (connecting) {
      if (!isTodoEntity(entity)) throw statusError(400, 'Enter a Home Assistant entity ID such as todo.groceries.');
      if (Object.entries(state.haBindings).some(([id, bound]) => id !== listId && bound === entity)) {
        throw statusError(409, 'That Home Assistant list is already connected to another store.');
      }
      if (!nextClient || (suppliedToken && !/^[a-zA-Z0-9._-]{16,2048}$/.test(suppliedToken))) {
        throw statusError(400, 'Enter a Home Assistant long-lived access token.');
      }
      try { remoteItems = await nextClient.items(entity); }
      catch (error) { throw statusError(422, error.message); }
    }
    const tokenChanged = !environmentHaToken && nextToken !== storedHaToken;
    if (tokenChanged) await writeHomeAssistantToken(nextToken);
    try {
      await mutate(next => {
        if (entity !== previousEntity) {
          delete next.haSnapshots[listId];
          next.haQueue = next.haQueue.filter(job => job.listId !== listId);
        }
        if (connecting) {
          next.haBindings[listId] = entity;
          replaceSnapshot(next, listId, remoteItems);
        } else {
          delete next.haBindings[listId];
        }
        delete next.haErrors[listId];
        return {};
      });
    } catch (error) {
      if (tokenChanged) await writeHomeAssistantToken(storedHaToken);
      throw error;
    }
    if (!environmentHaToken) storedHaToken = nextToken;
    homeAssistant = nextClient;
    nextPoll.delete(listId);
    return respond(response, 200, publicState());
  } finally {
    updatingListId = undefined;
    updatingHomeAssistant = false;
  }
}

let googleSetup = false;
async function updateGemini(request, response) {
  if (environmentGeminiKey) throw statusError(409, 'This key is managed by the server.');
  if (!webSetupAllowed) throw statusError(403, 'Set a household access key before configuring Gemini here.');
  if (googleSetup) throw statusError(409, 'Another Gemini settings change is in progress.');
  googleSetup = true;
  try {
    const body = await readJson(request);
    if (request.method === 'DELETE') {
      await rm(geminiFile, { force: true });
      websiteGeminiKey = '';
    } else {
      const key = normalizeGeminiKey(body.key);
      await checkGeminiKey(key);
      await mkdir(dirname(geminiFile), { recursive: true, mode: 0o700 });
      const temporary = `${geminiFile}.${randomUUID()}.next`;
      try {
        await writeFile(temporary, key, { mode: 0o600, flag: 'wx' });
        await rename(temporary, geminiFile);
      } finally {
        await rm(temporary, { force: true });
      }
      websiteGeminiKey = key;
    }
    return respond(response, 200, publicState());
  } finally {
    googleSetup = false;
  }
}

let recognizing = false;
async function getImageEvidence(photo) {
  if (recognizing) throw statusError(503, 'The station is already checking a photo.');
  const key = environmentGeminiKey || websiteGeminiKey;
  if (!key) return recognizePhoto(photo);
  recognizing = true;
  try {
    const [local, google] = await Promise.allSettled([recognizePhoto(photo), geminiPhoto(key, photo)]);
    if (local.status === 'rejected' && google.status === 'rejected') throw local.reason;
    return {
      ...(local.status === 'fulfilled' ? local.value : { suggestions: [], preferred: '' }),
      ...(google.status === 'fulfilled' ? { google: google.value } : { googleUnavailable: true }),
    };
  } finally {
    recognizing = false;
  }
}

const dataWrite = async (request, response, path) => {
  const body = await readJson(request, path === '/api/routes' ? 8192 : 4096);
  const result = await mutate(next => {
    if (path === '/api/routes' && request.method === 'PUT') {
      if (!Array.isArray(body.routes) || body.routes.length > 20) throw statusError(400, 'Save up to 20 brand rules.');
      const brands = new Set();
      next.routes = body.routes.map(rule => {
        const brand = cleanName(rule?.brand, 60);
        const normalized = brandWords(brand);
        const store = cleanName(rule?.store, 50);
        const website = storeWebsite(rule?.website);
        if (!normalized || !store || brands.has(normalized) || (rule?.website && !website)) {
          throw statusError(400, 'Each rule needs a unique brand, a store, and optionally an HTTPS website.');
        }
        brands.add(normalized);
        return { brand, store, website };
      });
      return {};
    }

    if (path === '/api/lists' && request.method === 'POST') {
      const name = cleanName(body.name, 50);
      if (!name) throw statusError(400, 'Enter a list name.');
      if (next.lists.some(list => list.name.toLowerCase() === name.toLowerCase())) {
        throw statusError(409, 'That shopping list already exists.');
      }
      const website = storeWebsite(body.website);
      if (body.website && !website) throw statusError(400, 'Enter a store link beginning with https://.');
      const list = { id: randomUUID(), name, ...(website ? { website } : {}) };
      next.lists.push(list);
      return { list };
    }

    if (path === '/api/items' && request.method === 'POST') {
      const name = cleanName(body.name, 120);
      let list = next.lists.find(entry => entry.id === body.listId);
      const route = body.routeBrand && (next.routes || defaultRoutes).find(rule => brandWords(rule.brand) === brandWords(body.routeBrand));
      if (name && route) {
        list = next.lists.find(entry => brandWords(entry.name) === brandWords(route.store));
        if (!list) {
          list = { id: randomUUID(), name: route.store, website: route.website };
          next.lists.push(list);
        }
      }
      if (!name || !list) throw statusError(400, 'Enter an item and select a shopping list.');
      if (list.id === updatingListId) throw statusError(409, 'This list connection is being updated. Try again shortly.');
      const code = typeof body.code === 'string' && validCode.test(body.code) ? body.code : null;
      const duplicate = visibleItems(next).find(item => item.listId === list.id && !item.checked
        && (item.name.toLowerCase() === name.toLowerCase() || (code && item.code === code)));
      if (duplicate) return { item: duplicate, duplicate: true, changed: false };
      const item = {
        id: randomUUID(), listId: list.id, name, checked: false,
        source: validSources.has(body.source) ? body.source : 'manual',
        ...(code ? { code } : {}),
      };
      const entity = next.haBindings[list.id];
      if (entity) next.haQueue.push({ id: item.id, type: 'add', listId: list.id, entity, name, item, readyAt: Date.now() + undoWindow });
      else next.items.unshift(item);
      if (code) {
        const brand = cleanName(body.brand, 60);
        next.catalog[code] = brand ? { name, brand } : name;
      }
      return { item, duplicate: false };
    }

    const match = /^\/api\/items\/([a-z0-9-]+)$/.exec(path);
    if (match && (request.method === 'PATCH' || request.method === 'DELETE')) {
      const item = visibleItems(next).find(entry => entry.id === match[1]);
      if (!item) throw statusError(404, 'This item is no longer on the list.');
      if (item.listId === updatingListId) throw statusError(409, 'This list connection is being updated. Try again shortly.');
      if (request.method === 'PATCH' && typeof body.checked !== 'boolean') {
        throw statusError(400, 'Provide the purchased status.');
      }
      const entity = next.haBindings[item.listId];
      if (entity) {
        const removing = request.method === 'DELETE';
        const pendingAdd = next.haQueue.find(job => job.type === 'add' && job.id === item.id);
        if (removing && pendingAdd && !pendingAdd.baseline) {
          next.haQueue = next.haQueue.filter(job => job.id !== item.id && job.itemId !== item.id);
        } else {
          const uid = next.haSnapshots[item.listId]?.find(entry => entry.id === item.id)?.uid;
          next.haQueue.push({
            id: randomUUID(), type: removing ? 'remove' : 'check', itemId: item.id,
            listId: item.listId, entity, uid, name: item.name, checked: body.checked, readyAt: Date.now(),
          });
        }
        return removing ? {} : { item: { ...item, checked: body.checked } };
      }
      if (request.method === 'DELETE') {
        next.items = next.items.filter(entry => entry.id !== item.id);
        return {};
      }
      if (!body.checked && next.items.some(other => other.id !== item.id && !other.checked
        && other.listId === item.listId && (other.name.toLowerCase() === item.name.toLowerCase()
          || (item.code && other.code === item.code)))) {
        throw statusError(409, 'This item is already on the list.');
      }
      item.checked = body.checked;
      return { item };
    }

    throw statusError(404, 'This endpoint was not found.');
  });
  respond(response, 200, { ...result, state: publicState() });
};

const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.webp': 'image/webp',
  '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.webmanifest': 'application/manifest+json', '.wasm': 'application/wasm',
  '.gz': 'application/gzip',
};

const server = createServer(async (request, response) => {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Permissions-Policy', 'camera=(self), microphone=(self)');
  try {
    const peer = request.socket.remoteAddress;
    if (ingressOnly && peer !== '172.30.32.2' && peer !== '::ffff:172.30.32.2') {
      throw statusError(403, 'Open The Last Pickle through Home Assistant.');
    }
    const url = new URL(request.url, 'http://localhost');
    const path = decodeURIComponent(url.pathname);
    if (path.startsWith('/api/')) {
      if (request.headers['sec-fetch-site'] === 'cross-site') throw statusError(403, 'This request must come from The Last Pickle.');
      if (path === '/api/session' && request.method === 'POST') {
        const body = await readJson(request);
        if (accessKey && (typeof body.key !== 'string' || !matches(body.key, accessKey))) {
          throw statusError(401, 'That access key did not match.');
        }
        if (accessKey) {
          const secure = request.socket.encrypted || request.headers['x-forwarded-proto'] === 'https';
          response.setHeader('Set-Cookie', `pantry_session=${sessionToken}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000${secure ? '; Secure' : ''}`);
        }
        return respond(response, 200, publicState());
      }

      const token = /(?:^|;\s*)pantry_session=([a-f0-9]{64})(?:;|$)/.exec(request.headers.cookie || '')?.[1];
      if (accessKey && (!token || !matches(token, sessionToken))) throw statusError(401, 'Enter your household access key.');
      if (path === '/api/state' && request.method === 'GET') return respond(response, 200, publicState());
      if (path === '/api/gemini' && ['PUT', 'DELETE'].includes(request.method)) return await updateGemini(request, response);
      if (path === '/api/home-assistant' && ['PUT', 'DELETE'].includes(request.method)) return await updateHomeAssistant(request, response);
      if (path === '/api/recognize' && request.method === 'POST') {
        return respond(response, 200, await getImageEvidence(await readPhoto(request)));
      }
      const barcode = /^\/api\/products\/(\d{8,14})$/.exec(path)?.[1];
      if (barcode && request.method === 'GET') {
        try {
          return respond(response, 200, await lookup(barcode));
        } catch {
          throw statusError(502, 'Product lookup is unavailable right now.');
        }
      }
      return await dataWrite(request, response, path);
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') throw statusError(405, 'Method not allowed.');
    const entry = path === '/' || path === '/index.html';
    if (entry) {
      const ancestors = ingressOnly ? "'self'"
        : url.searchParams.get('embed') === '1' ? ["'self'", ...frameOrigins].join(' ') : "'none'";
      response.setHeader('Content-Security-Policy', `frame-ancestors ${ancestors}`);
    }
    const file = resolve(publicPath, `.${path === '/' ? '/index.html' : path}`);
    if (!file.startsWith(publicPath + sep)) throw statusError(404, 'File not found.');
    const details = await stat(file).catch(() => null);
    if (!details?.isFile()) throw statusError(404, 'File not found.');
    if (entry && ingressOnly) {
      const prefix = request.headers['x-ingress-path'] || request.headers['x-forwarded-prefix'];
      if (typeof prefix !== 'string' || !/^\/api\/hassio_ingress\/[A-Za-z0-9_-]+\/?$/.test(prefix)) {
        throw statusError(400, 'Open The Last Pickle from its Home Assistant sidebar entry.');
      }
      const base = prefix.endsWith('/') ? prefix : `${prefix}/`;
      const page = (await readFile(file, 'utf8')).replace('<head>', () => `<head>\n  <base href="${base}">`);
      response.writeHead(200, { 'Content-Type': mime['.html'], 'Content-Length': Buffer.byteLength(page), 'Cache-Control': 'no-store' });
      return response.end(request.method === 'HEAD' ? undefined : page);
    }
    response.writeHead(200, {
      'Content-Type': mime[extname(file)] || 'application/octet-stream',
      'Content-Length': details.size,
      'Cache-Control': path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    if (request.method === 'HEAD') return response.end();
    createReadStream(file).on('error', error => response.destroy(error)).pipe(response);
  } catch (error) {
    if (!error.status) console.error(error);
    if (!response.headersSent) respond(response, error.status || 500, { error: error.status ? error.message : 'The Last Pickle could not finish that request.' });
  }
});

if (haAddress) setInterval(syncHomeAssistant, 1500).unref();
server.requestTimeout = 12000;
server.listen(port, host, () => console.log(`The Last Pickle listening on ${host}:${server.address().port}`));
