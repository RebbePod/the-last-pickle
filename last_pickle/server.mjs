import { createServer } from 'node:http';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, rm, stat } from 'node:fs/promises';
import { dirname, extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkGeminiKey, normalizeGeminiKey } from './gemini.mjs';
import { createHomeAssistant, deleteSharedHeading, isTodoEntity, keepMovePosition, renameSharedHeading, sendToHomeAssistant, sendToSharedChecklist, sharedStoreItems, titleKey, undoWindow } from './home-assistant.mjs';
import { archiveStore, bindingFor, connectSharedChecklist, deletingStore, initializeShoppingState, moveItemInList, queueMissingHeadings, replaceSnapshot, sharedSync, snapshotsFor, visibleItems } from './server/shopping-state.mjs';
import { createStore, migrateSecrets, writeSecret } from './server/storage.mjs';
import { readJson, readPhoto, respond, statusError } from './server/http.mjs';
import { findStoreLogo, readStoreLogo } from './server/store-logos.mjs';
import { walmartItemId } from './src/walmart.js';
import { createPhotoRecognizer } from './server/photo-recognition.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const publicPath = resolve(root, 'dist');
const { version } = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
const demo = process.argv.includes('--demo');
const dataFile = resolve(process.env.PANTRY_DATA_FILE || resolve(root, 'data', demo ? 'preview.json' : 'household.json'));
const host = process.env.HOST || (demo ? '0.0.0.0' : '127.0.0.1');
const port = Number(process.env.PORT || 3000);
const ingressOnly = process.env.PANTRY_HA_INGRESS === '1';
const accessKey = ingressOnly ? '' : process.env.PANTRY_ACCESS_KEY || '';
const webSetupAllowed = Boolean(demo || accessKey || ingressOnly);
const haAddress = process.env.PANTRY_HA_URL || '';
const suggestedHaEntity = process.env.PANTRY_HA_ENTITY || '';
const environmentHaToken = process.env.PANTRY_HA_TOKEN || '';
const keepSyncMinutes = Number(process.env.PANTRY_KEEP_SYNC_MINUTES ?? 1);
if (!Number.isInteger(keepSyncMinutes) || keepSyncMinutes < 0 || keepSyncMinutes > 60) {
  throw new Error('The Keep sync interval must be a whole number from 0 to 60 minutes.');
}
const secretsFile = process.env.PANTRY_SECRETS_FILE || dataFile;
const haFile = `${secretsFile}.home-assistant`;
const geminiFile = `${secretsFile}.gemini`;

await migrateSecrets(dataFile, secretsFile);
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
const frameOrigins = (process.env.PANTRY_FRAME_ORIGINS || '').split(',').map(value => {
  const url = URL.parse(value.trim());
  return url?.protocol === 'https:' && !url.username && !url.password ? url.origin : '';
}).filter(Boolean);
let websiteGeminiKey = environmentGeminiKey ? '' : await readFile(geminiFile, 'utf8').catch(error => {
  if (error.code !== 'ENOENT') throw error;
  return '';
});
const savedState = await readFile(dataFile, 'utf8').then(JSON.parse).catch(error => {
  if (error.code !== 'ENOENT') throw error;
});
const store = createStore(dataFile, initializeShoppingState(savedState, demo));
const { mutate } = store;
const preferencesFile = `${secretsFile}.preferences`;
const preferences = createStore(preferencesFile, await readFile(preferencesFile, 'utf8').then(JSON.parse).catch(error => {
  if (error.code !== 'ENOENT') throw error;
  return { revision: 0, values: {} };
}));
const booleanPreferences = new Set(['ding', 'speak', 'voice', 'awake', 'flashlight', 'autoCamera', 'barcodeOnly']);

const validCode = /^\d{8,14}$/;
const validSources = new Set(['barcode', 'label', 'photo', 'voice', 'manual']);
if (accessKey && Buffer.byteLength(accessKey) < 16) throw new Error('PANTRY_ACCESS_KEY needs at least 16 bytes.');

const sessionToken = accessKey ? createHmac('sha256', accessKey).update('pantry-drop household session v1').digest('hex') : '';
const matches = (first, second) => timingSafeEqual(
  createHash('sha256').update(first).digest(),
  createHash('sha256').update(second).digest(),
);
const cleanName = (value, limit) => typeof value === 'string' ? value.trim().replace(/\s+/gu, ' ').slice(0, limit) : '';
const itemDisplayName = (name, detail) => detail ? `${name.slice(0, 119 - detail.length).trimEnd()} ${detail}` : name;
const isWalmartStore = list => ['walmart', 'walmart supercenter'].includes(titleKey(list?.name));
const walmartMatchKey = item => item.code ? `barcode:${item.code}`
  : JSON.stringify([item.listId, titleKey(item.name)]);

const publicState = () => ({
  revision: store.state.revision, lists: store.state.lists.map(({ id, name, keepHeading, logo, logoFile }) => ({
    id, name, logo,
    ...(isWalmartStore({ name }) ? { walmart: true } : {}),
    logoFile: logoFile?.name === name ? logoFile.file : undefined,
    ...(store.state.sharedEntity && keepHeading?.entity === store.state.sharedEntity ? { canDeleteFromKeep: true } : {}),
    ...(deletingStore(store.state, id) ? { deleting: true } : {}),
  })),
  items: visibleItems(store.state).map(item => {
    const match = store.state.walmartMatches?.[walmartMatchKey(item)];
    const brand = item.brand || store.state.catalog[item.code]?.brand;
    return { ...item, ...(match ? { walmartItemId: match } : {}), ...(brand ? { brand } : {}) };
  }), demo,
  preferences: preferences.state,
  gemini: environmentGeminiKey ? 'managed' : websiteGeminiKey ? 'connected' : 'off',
  webSetup: webSetupAllowed,
  homeAssistant: {
    available: Boolean(haAddress),
    suggestedEntity: isTodoEntity(suggestedHaEntity) ? suggestedHaEntity : '',
    configured: Boolean(homeAssistant),
    managed: Boolean(environmentHaToken),
    entity: store.state.haBindings.groceries || '',
    sharedEntity: store.state.sharedEntity || '',
    bindings: store.state.haBindings,
    pending: store.state.haQueue.length,
    error: store.state.haQueue.find(job => job.error)?.error || store.state.haErrors.groceries || '',
    errors: Object.fromEntries(store.state.lists.map(({ id }) =>
      [id, store.state.haQueue.find(job => job.listId === id && job.error)?.error
        || store.state.haErrors[store.state.sharedEntity ? sharedSync : id] || ''])),
  },
});
const productCache = new Map();
async function lookup(code) {
  const saved = store.state.catalog[code];
  if (typeof saved === 'string') return { name: saved };
  if (saved?.name) return { name: saved.name, ...(saved.brand ? { brand: saved.brand } : {}) };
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

const activity = [];
const activityRoutes = new Map([
  ['/api/recognize', 'Photo recognition'],
  ['/api/lists/refresh', 'List refresh'],
  ['/api/home-assistant', 'Home Assistant setup'],
  ['/api/gemini', 'Gemini setup'],
]);
function recordActivity(message, { category = 'App', level = 'info', durationMs, status } = {}) {
  activity.push({ at: new Date().toISOString(), category, level, message, durationMs, status });
  if (activity.length > 200) activity.shift();
}
recordActivity('The Last Pickle started.');

function diagnostics() {
  const { lists, catalog, walmartMatches, haQueue, haErrors, sharedEntity, haBindings } = store.state;
  return {
    version,
    uptime: Math.floor(process.uptime()),
    homeAssistant: !homeAssistant ? 'Unavailable' : sharedEntity ? 'Shared checklist'
      : Object.keys(haBindings).length ? 'Separate lists' : 'No lists connected',
    gemini: environmentGeminiKey || websiteGeminiKey ? 'Connected' : 'Off',
    stores: lists.length,
    items: visibleItems(store.state).length,
    barcodes: Object.keys(catalog).length,
    walmartMatches: Object.keys(walmartMatches || {}).length,
    pending: haQueue.length,
    syncFailures: haQueue.filter(job => job.error).length + Object.keys(haErrors).length,
    queue: haQueue.slice(0, 50).map(({ type, attempts, readyAt, error }) => ({
      type, attempts: attempts || 0, readyAt, failed: Boolean(error),
    })),
    activity: [...activity].reverse(),
  };
}

async function clearDeveloperData(request, response) {
  const { target, confirmation } = await readJson(request);
  if (!['barcodes', 'walmart', 'activity'].includes(target) || confirmation !== 'CLEAR') {
    throw statusError(400, 'Choose what to clear and type CLEAR to confirm.');
  }
  if (target === 'activity') {
    activity.length = 0;
  } else {
    await mutate(next => {
      if (target === 'barcodes') next.catalog = {};
      else next.walmartMatches = {};
      return {};
    });
    if (target === 'barcodes') productCache.clear();
    recordActivity(target === 'barcodes' ? 'Saved barcode catalog cleared.' : 'Saved Walmart links cleared.');
  }
  respond(response, 200, { diagnostics: diagnostics(), state: publicState() });
}

const developerCatalogPageSize = 20;
function developerCatalog(search, requestedPage) {
  const query = titleKey(search).slice(0, 120);
  const matches = Object.entries(store.state.catalog).filter(([code, saved]) => {
    const name = typeof saved === 'string' ? saved : saved?.name;
    return titleKey([code, name, saved?.brand].filter(Boolean).join(' ')).includes(query);
  }).sort(([left], [right]) => left.localeCompare(right));
  const pages = Math.max(1, Math.ceil(matches.length / developerCatalogPageSize));
  const page = Math.min(pages, Math.max(1, Math.trunc(Number(requestedPage)) || 1));
  const start = (page - 1) * developerCatalogPageSize;
  const entries = matches.slice(start, start + developerCatalogPageSize).map(([code, saved]) => ({
    code, name: typeof saved === 'string' ? saved : saved?.name || '', brand: saved?.brand || '',
    walmartItemId: store.state.walmartMatches?.[`barcode:${code}`] || '',
  }));
  return { entries, total: matches.length, page, pages };
}

async function updateDeveloperBarcode(request, response, code) {
  const body = await readJson(request);
  if (['name', 'brand', 'walmartUrl'].some(key => typeof body[key] !== 'string')) {
    throw statusError(400, 'Enter product name, brand, and Walmart link as text.');
  }
  const walmartId = body.walmartUrl.trim() ? walmartItemId(body.walmartUrl) : '';
  if (walmartId === undefined) throw statusError(400, 'Use a Walmart.com product link.');
  await mutate(next => {
    if (!Object.hasOwn(next.catalog, code)) throw statusError(404, 'This barcode is no longer saved.');
    const name = cleanName(body.name, 120);
    const brand = cleanName(body.brand, 60);
    next.catalog[code] = { code, ...(name ? { name } : {}), ...(brand ? { brand } : {}) };
    next.walmartMatches ??= {};
    const key = `barcode:${code}`;
    if (walmartId) next.walmartMatches[key] = walmartId;
    else delete next.walmartMatches[key];
    return {};
  });
  productCache.delete(code);
  recordActivity('Saved barcode updated.', { category: 'Catalog' });
  respond(response, 200, { state: publicState() });
}

async function removeDeveloperBarcodes(request, response) {
  const { codes, confirmation } = await readJson(request, 1024 * 1024);
  if (confirmation !== 'CLEAR' || !Array.isArray(codes) || !codes.length
    || codes.some(code => typeof code !== 'string' || !validCode.test(code))) {
    throw statusError(400, 'Select barcodes and type CLEAR to confirm.');
  }
  const unique = new Set(codes);
  const { removed } = await mutate(next => {
    let removed = 0;
    for (const code of unique) {
      if (!Object.hasOwn(next.catalog, code)) continue;
      delete next.catalog[code];
      removed++;
    }
    return { removed, changed: removed > 0 };
  });
  for (const code of unique) productCache.delete(code);
  if (removed) recordActivity(`Removed ${removed} saved barcodes.`, { category: 'Catalog' });
  respond(response, 200, { removed, state: publicState() });
}

const syncingLists = new Map();
const nextPoll = new Map();
const refreshAfterChange = new Set();
const pollInterval = 6_000;
let updatingHomeAssistant = false;
let nextSharedDetection = 0;
let nextKeepRefresh = 0;
let manualListRefresh;
let lastInitialRefresh = 0;

function syncTargets() {
  return store.state.sharedEntity ? [[sharedSync, store.state.sharedEntity]]
    : Object.entries(store.state.haBindings).filter(([id]) => store.state.lists.some(list => list.id === id));
}

function startListSync(listId, entity, job, forceRefresh = false) {
  if (forceRefresh) refreshAfterChange.delete(listId);
  const task = syncHomeAssistantList(homeAssistant, listId, entity, job, forceRefresh)
    .catch(() => {
      const message = 'Could not save Home Assistant sync state.';
      console.error(message);
      return message;
    })
    .finally(() => {
      nextPoll.set(listId, Date.now() + pollInterval);
      syncingLists.delete(listId);
    });
  syncingLists.set(listId, task);
  return task;
}

function nextSyncJob(listId, manualJobs) {
  const earlierNames = new Set();
  const earlierItems = new Set();
  const earlierMoves = new Set();
  return store.state.haQueue.find(entry => {
    if (listId !== sharedSync && entry.listId !== listId) return false;
    const ready = manualJobs ? manualJobs.has(entry.id) : entry.readyAt <= Date.now();
    if (entry.type === 'move') {
      const blocked = earlierMoves.has(entry.listId) || earlierItems.has(entry.itemId) || earlierItems.has(entry.afterId);
      earlierMoves.add(entry.listId);
      return !blocked && ready;
    }
    const key = JSON.stringify([entry.listId, cleanName(entry.name, 120).toLowerCase()]);
    const itemId = entry.itemId || entry.id;
    const blocked = earlierNames.has(key) || earlierItems.has(itemId);
    earlierNames.add(key);
    earlierItems.add(itemId);
    return !blocked && ready;
  });
}

function syncHomeAssistant() {
  if (!homeAssistant || updatingHomeAssistant || manualListRefresh) return;
  for (const [listId, entity] of syncTargets()) {
    if (syncingLists.has(listId)) continue;
    const job = nextSyncJob(listId);
    const forceRefresh = !job && refreshAfterChange.has(listId);
    if (!job && !forceRefresh && (nextPoll.get(listId) || 0) > Date.now()) continue;
    void startListSync(listId, entity, job, forceRefresh);
  }
}

async function refreshLists(request, response) {
  const { initial } = await readJson(request);
  if (initial === true && !manualListRefresh && Date.now() - lastInitialRefresh < pollInterval) {
    return respond(response, 200, publicState());
  }
  if (!manualListRefresh) {
    manualListRefresh = (async () => {
      const started = Date.now();
      const eligible = new Set(store.state.haQueue.filter(job => job.readyAt <= started || job.error).map(job => job.id));
      await Promise.all(syncingLists.values());
      if (updatingHomeAssistant) throw statusError(409, 'The Home Assistant connection is being updated. Try again shortly.');
      if (!homeAssistant) return;
      if (initial === true) nextSharedDetection = 0;
      const results = await Promise.all(syncTargets().map(([id, entity]) => startListSync(id, entity, undefined, true)));
      if (!results.some(Boolean)) lastInitialRefresh = Date.now();
      const writes = await Promise.all(syncTargets().map(async ([id, entity]) => {
        let error;
        for (let job = nextSyncJob(id, eligible); job && Date.now() - started < 28_000; job = nextSyncJob(id, eligible)) {
          if (updatingHomeAssistant) break;
          eligible.delete(job.id);
          const jobError = await startListSync(id, entity, job);
          error ||= jobError;
        }
        return error;
      }));
      return writes.find(Boolean) || results.find(Boolean);
    })().finally(() => { manualListRefresh = undefined; });
  }
  const refreshError = await manualListRefresh;
  respond(response, 200, { ...publicState(), ...(refreshError ? { refreshError } : {}) });
}

async function syncHomeAssistantList(client, listId, entity, job, forceRefresh) {
  const shared = listId === sharedSync;
  const readSnapshot = () => shared ? client.sharedItems(entity) : client.items(entity);
  let refreshError;
  try {
    if (forceRefresh || (shared && !job && keepSyncMinutes && Date.now() >= nextKeepRefresh)) {
      if (shared) nextKeepRefresh = Date.now() + keepSyncMinutes * 60_000;
      try {
        await client.refresh(entity);
      } catch (error) {
        refreshError = error.message;
      }
    }
    if (!shared && !store.state.haLayout && Object.keys(store.state.haBindings).length === 1 && Date.now() >= nextSharedDetection) {
      nextSharedDetection = Date.now() + 60_000;
      const checklist = await client.sharedItems(entity).catch(() => null);
      if (checklist?.canIndent && Object.keys(checklist.children).length) {
        await mutate(next => {
          connectSharedChecklist(next, entity, checklist);
          delete next.haErrors[listId];
          return {};
        });
        return refreshError;
      }
    }
    let snapshot;
    let addedUid;
    if (job?.type === 'delete-store') {
      snapshot = await deleteSharedHeading(client, entity, job.heading);
    } else if (job?.type === 'rename-store') {
      snapshot = await renameSharedHeading(client, entity, job.heading, job.name);
    } else if (job?.type === 'move') {
      const saved = snapshotsFor(store.state)[job.listId] || [];
      const uid = saved.find(item => item.id === job.itemId)?.uid;
      const after = job.afterId === null ? null : saved.find(item => item.id === job.afterId)?.uid;
      let checklist = await client.sharedItems(entity);
      const placement = current => {
        const items = shared ? sharedStoreItems(current, store.state.lists)[job.listId] || [] : current.items;
        if (after === undefined || !items.some(item => item.uid === uid && (item.status === 'completed') === job.checked)
          || (after && !items.some(item => item.uid === after))) return 'stale';
        return keepMovePosition(current, uid, after);
      };
      const position = placement(checklist);
      if (position === 'move') {
        if (!checklist.canIndent) throw new Error('Turn off Auto Sort in Google Keep Sync to rearrange items.');
        await client.moveKeepItem(entity, uid, after);
        checklist = await client.sharedItems(entity);
        if (placement(checklist) !== 'placed') throw new Error('Google Keep has not confirmed the new order yet.');
      } else if (position === 'stale') {
        refreshError = 'The Keep list changed or the items are under different headings. The latest order was restored.';
      }
      snapshot = shared ? checklist : checklist.items;
    } else if (job?.type === 'add' || job?.type === 'create-store') {
      const recordBaseline = baseline => mutate(next => {
        const pending = next.haQueue.find(entry => entry.id === job.id);
        if (!pending) return { changed: false };
        pending.baseline = baseline;
        return {};
      }).then(result => result.changed !== false);
      const stillQueued = () => store.state.haQueue.some(entry => entry.id === job.id);
      const destination = shared && store.state.lists.find(list => list.id === job.listId);
      if (shared && !destination) return;
      const sent = destination
        ? await sendToSharedChecklist(job, client, destination.name, recordBaseline, stillQueued,
          destination.keepHeading?.entity === entity ? destination.keepHeading.uid : undefined)
        : await sendToHomeAssistant(job, client, recordBaseline, stillQueued);
      if (!sent) return;
      ({ snapshot, uid: addedUid } = sent);
    } else {
      snapshot = await readSnapshot();
      if (job) {
        const uid = job.uid || snapshotsFor(store.state)[job.listId]?.find(item => item.id === job.itemId)?.uid;
        const actionable = shared ? Object.values(sharedStoreItems(snapshot, store.state.lists)).flat() : snapshot;
        const current = uid && actionable.find(item => item.uid === uid);
        const needsChange = item => job.type === 'remove' || (job.type === 'rename'
          ? item.summary !== job.edits.name : (item.status === 'completed') !== job.checked);
        if (current && needsChange(current)) {
          if (job.type === 'remove') await client.remove(entity, uid);
          else if (job.type === 'rename') await client.rename(entity, uid, job.edits.name);
          else await client.check(entity, uid, job.checked);
          snapshot = await readSnapshot();
          const updated = (shared ? snapshot.items : snapshot).find(item => item.uid === uid);
          if (updated && needsChange(updated)) {
            throw new Error('Home Assistant has not confirmed the change yet.');
          }
        }
      }
    }
    await mutate(next => {
      if (job?.type === 'delete-store') {
        archiveStore(next, next.lists.find(list => list.id === job.listId));
      }
      if (job?.type === 'rename-store' && snapshot.items.some(item => item.uid === job.heading)) {
        const list = next.lists.find(list => list.id === job.listId);
        if (list?.keepHeading?.uid === job.heading) list.name = job.name;
      }
      const changed = replaceSnapshot(next, listId, snapshot, addedUid, job?.item);
      if (job?.type === 'rename') {
        const item = Object.values(snapshotsFor(next)).flat().find(item => item.id === job.itemId);
        if (item?.name === job.edits.name) Object.assign(item, job.edits);
      }
      const errorChanged = next.haErrors[listId] !== refreshError;
      if (refreshError) next.haErrors[listId] = refreshError;
      else delete next.haErrors[listId];
      if (job) next.haQueue = next.haQueue.filter(entry => entry.id !== job.id);
      const queuedHeadings = shared && snapshot.canIndent && queueMissingHeadings(next);
      if (addedUid) {
        for (const pending of next.haQueue) if (pending.itemId === job.id) pending.uid = addedUid;
      }
      return { changed: changed || errorChanged || Boolean(job) || queuedHeadings };
    });
    if (job) {
      refreshAfterChange.add(listId);
      recordActivity('Home Assistant write confirmed.', { category: 'Sync' });
    }
    if (refreshError) recordActivity('Home Assistant refresh failed.', { category: 'Sync', level: 'error' });
    return refreshError;
  } catch (error) {
    await mutate(next => {
      if (!job) {
        const changed = next.haErrors[listId] !== error.message;
        next.haErrors[listId] = error.message;
        if (changed) recordActivity('Home Assistant list sync failed.', { category: 'Sync', level: 'error' });
        return { changed };
      }
      const pending = next.haQueue.find(entry => entry.id === job.id);
      if (!pending) return { changed: false };
      recordActivity('Home Assistant write failed. A retry was queued.', { category: 'Sync', level: 'error' });
      pending.attempts = (pending.attempts || 0) + 1;
      pending.error = error.message;
      pending.readyAt = Date.now() + Math.min(300_000, 30_000 * pending.attempts);
      return {};
    });
    return error.message;
  }
}

async function writeHomeAssistantToken(token) {
  if (!token) {
    await rm(haFile, { force: true });
    return;
  }
  await writeSecret(haFile, JSON.stringify({ address: haAddress, token }));
}

async function updateHomeAssistant(request, response) {
  if (!haAddress) throw statusError(503, 'Configure the Home Assistant URL on the The Last Pickle server first.');
  if (!webSetupAllowed) throw statusError(403, 'Set a household access key before choosing a Home Assistant list here.');
  if (updatingHomeAssistant) throw statusError(409, 'Another Home Assistant settings change is in progress.');
  updatingHomeAssistant = true;
  try {
    const body = await readJson(request);
    const listId = body.listId ?? 'groceries';
    const shared = body.shared === true;
    if (!shared && !store.state.lists.some(list => list.id === listId)) throw statusError(400, 'Select a store list.');
    if (!shared && store.state.sharedEntity) throw statusError(409, 'Disconnect the shared checklist before editing store connections.');
    const connecting = request.method === 'PUT';
    const entity = connecting ? body.entity : '';
    const suppliedToken = connecting && typeof body.token === 'string' ? body.token.trim() : '';
    const nextToken = environmentHaToken || suppliedToken || storedHaToken;
    const nextClient = createHomeAssistant({ address: haAddress, token: nextToken });
    const previousEntity = (shared ? store.state.sharedEntity : store.state.haBindings[listId]) || '';
    await Promise.all(syncingLists.values());
    const keepsQueuedDestination = shared && connecting && !previousEntity
      && store.state.haQueue.every(job => job.entity === entity);
    if (entity !== previousEntity && !keepsQueuedDestination && store.state.haQueue.some(job => job.type !== 'create-store' && (shared || job.listId === listId))) {
      throw statusError(409, 'Wait for pending shopping changes to sync before changing the connection.');
    }
    let remoteItems;
    if (connecting) {
      if (!isTodoEntity(entity)) throw statusError(400, 'Enter a Home Assistant entity ID such as todo.groceries.');
      if (!shared && Object.entries(store.state.haBindings).some(([id, bound]) => id !== listId && bound === entity)) {
        throw statusError(409, 'That Home Assistant list is already connected to another store.');
      }
      if (!nextClient || (suppliedToken && !/^[a-zA-Z0-9._-]{16,2048}$/.test(suppliedToken))) {
        throw statusError(400, 'Enter a Home Assistant long-lived access token.');
      }
      try {
        remoteItems = await (shared ? nextClient.sharedItems(entity, true) : nextClient.items(entity));
        if (shared && !remoteItems.canIndent) throw new Error('Turn off Auto Sort in Google Keep Sync before connecting a shared checklist.');
      }
      catch (error) { throw statusError(422, error.message); }
    }
    const tokenChanged = !environmentHaToken && nextToken !== storedHaToken;
    if (tokenChanged) await writeHomeAssistantToken(nextToken);
    try {
      await mutate(next => {
        if (shared) {
          delete next.haErrors[sharedSync];
          if (entity !== previousEntity) next.haQueue = next.haQueue.filter(job => job.type !== 'create-store');
          if (connecting) {
            connectSharedChecklist(next, entity, remoteItems);
          } else {
            delete next.sharedEntity;
            next.haLayout = 'separate';
          }
          return {};
        }
        if (entity !== previousEntity) {
          delete next.haSnapshots[listId];
        }
        if (body.shared === false) next.haLayout = 'separate';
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
    nextSharedDetection = 0;
    nextKeepRefresh = 0;
    lastInitialRefresh = 0;
    nextPoll.clear();
    refreshAfterChange.clear();
    return respond(response, 200, publicState());
  } finally {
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
      await writeSecret(geminiFile, key);
      websiteGeminiKey = key;
    }
    return respond(response, 200, publicState());
  } finally {
    googleSetup = false;
  }
}

const recognizePhoto = createPhotoRecognizer();

async function updatePreferences(request, response) {
  const { values, ifMissing } = await readJson(request);
  if (!values || typeof values !== 'object' || Array.isArray(values)) {
    throw statusError(400, 'Send scanner settings as an object.');
  }
  const entries = Object.entries(values);
  for (const [key, value] of entries) {
    const valid = booleanPreferences.has(key) ? typeof value === 'boolean'
      : key === 'theme' ? ['system', 'light', 'dark'].includes(value)
      : key === 'autoAddSeconds' && Number.isFinite(value) && value >= 0;
    if (!valid) throw statusError(400, 'Invalid scanner setting.');
  }
  await preferences.mutate(next => {
    let changed = false;
    for (const [key, value] of entries) {
      if ((ifMissing === true && Object.hasOwn(next.values, key)) || next.values[key] === value) continue;
      next.values[key] = value;
      changed = true;
    }
    return { changed };
  });
  respond(response, 200, preferences.state);
}

const dataWrite = async (request, response, path) => {
  const storeWrite = path === '/api/lists' && ['POST', 'PATCH'].includes(request.method);
  const body = await readJson(request, storeWrite ? 56_000 : undefined);
  const logo = storeWrite ? await readStoreLogo(body.logo) : undefined;
  const result = await mutate(next => {
    if (updatingHomeAssistant) throw statusError(409, 'The Home Assistant connection is being updated. Try again shortly.');

    if (path === '/api/lists' && ['POST', 'PATCH'].includes(request.method)) {
      const name = cleanName(body.name, 50);
      if (!name) throw statusError(400, 'Enter a store name.');
      const editing = request.method === 'PATCH';
      const existing = editing ? next.lists.find(list => list.id === body.listId) : undefined;
      if (editing && !existing) throw statusError(404, 'This store is no longer in the app.');
      if (existing && deletingStore(next, existing.id)) throw statusError(409, 'This store is being deleted.');
      if (existing && logo !== undefined) {
        if (logo === 'auto') delete existing.logo;
        else existing.logo = logo;
      }
      if (existing?.name === name) return { list: { id: existing.id, name }, changed: logo !== undefined };
      const renames = next.haQueue.filter(job => job.type === 'rename-store');
      if (existing && renames.some(job => job.listId === existing.id)) {
        throw statusError(409, 'Wait for this store’s name to sync before changing it again.');
      }
      const duplicate = next.lists.some(list => list !== existing && titleKey(list.name) === titleKey(name))
        || renames.some(job => titleKey(job.name) === titleKey(name));
      if (duplicate) throw statusError(409, 'A store with that name already exists.');
      if (existing) {
        if (next.sharedEntity && existing.keepHeading?.entity === next.sharedEntity) {
          next.haQueue.push({
            id: randomUUID(), type: 'rename-store', listId: existing.id, entity: next.sharedEntity,
            heading: existing.keepHeading.uid, name, readyAt: Date.now(),
          });
          return { queued: true, list: { id: existing.id, name } };
        }
        if (next.sharedEntity && next.haQueue.some(job => ['add', 'create-store'].includes(job.type) && job.listId === existing.id)) {
          throw statusError(409, 'Wait for this store to sync before renaming it.');
        }
        existing.name = name;
        return { list: { id: existing.id, name } };
      }

      const archived = next.archivedLists.find(list => titleKey(list.name) === titleKey(name));
      const list = { ...archived, id: archived?.id || randomUUID(), name };
      if (logo === 'auto') delete list.logo;
      else if (logo !== undefined) list.logo = logo;
      delete list.hiddenKeepHeading;
      if (archived) {
        delete list.keepHeading;
        delete next.sharedSnapshots[list.id];
      }
      next.archivedLists = next.archivedLists.filter(entry => entry.id !== list.id);
      next.lists.push(list);
      queueMissingHeadings(next);
      return { list: { id: list.id, name }, restored: Boolean(archived) };
    }

    if (path === '/api/lists' && request.method === 'DELETE') {
      const list = next.lists.find(entry => entry.id === body.listId);
      if (!list) throw statusError(404, 'This store is no longer in the app.');
      if (next.haQueue.some(job => job.listId === list.id)) {
        throw statusError(409, 'Wait for this store’s pending changes to sync before removing it.');
      }
      if (next.lists.filter(entry => !deletingStore(next, entry.id)).length === 1) {
        throw statusError(409, 'Keep at least one store in the app.');
      }
      const hasKeepHeading = next.sharedEntity && list.keepHeading?.entity === next.sharedEntity;
      if (hasKeepHeading) {
        if (body.deleteFromKeep !== true) throw statusError(409, 'This store is synced with Google Keep. Choose Delete from Keep to remove its section.');
        next.haQueue.push({
          id: randomUUID(), type: 'delete-store', listId: list.id, entity: next.sharedEntity,
          heading: list.keepHeading.uid, name: list.name, readyAt: Date.now(),
        });
        return { queued: true };
      }
      if (body.deleteFromKeep === true) throw statusError(409, 'This store has no heading in the shared Keep checklist.');
      archiveStore(next, list);
      return {};
    }

    if (path === '/api/walmart/match' && request.method === 'PUT') {
      const item = visibleItems(next).find(entry => entry.id === body.itemId && !entry.checked);
      const list = item && next.lists.find(entry => entry.id === item.listId);
      if (!isWalmartStore(list) || deletingStore(next, list.id)) {
        throw statusError(404, 'This item is no longer on the Walmart shopping list.');
      }
      if (typeof body.url !== 'string') throw statusError(400, 'Enter a Walmart product link.');
      const id = body.url.trim() ? walmartItemId(body.url) : null;
      if (id === undefined) throw statusError(400, 'Use a Walmart.com product link.');
      const key = walmartMatchKey(item);
      next.walmartMatches ??= {};
      if (id) next.walmartMatches[key] = id;
      else delete next.walmartMatches[key];
      return {};
    }

    if (path === '/api/items' && request.method === 'POST') {
      const detail = cleanName(body.detail, 40);
      const baseName = cleanName(body.name, 120);
      const name = baseName && itemDisplayName(baseName, detail);
      const list = next.lists.find(entry => entry.id === body.listId);
      if (!name || !list) throw statusError(400, 'Enter an item and select a shopping list.');
      if (deletingStore(next, list.id)) throw statusError(409, 'This store is being deleted.');
      const code = typeof body.code === 'string' && validCode.test(body.code) ? body.code : null;
      const duplicate = visibleItems(next).find(item => item.listId === list.id && !item.checked
        && (item.name.toLowerCase() === name.toLowerCase() || (code && !detail && !item.detail && item.code === code)));
      if (duplicate) return { item: duplicate, duplicate: true, changed: false };
      const brand = cleanName(body.brand, 60) || (code ? next.catalog[code]?.brand : '');
      const item = {
        id: randomUUID(), listId: list.id, name, checked: false,
        source: validSources.has(body.source) ? body.source : 'manual',
        ...(code ? { code } : {}),
        ...(brand ? { brand } : {}),
        ...(detail ? { baseName, detail } : {}),
      };
      const entity = bindingFor(next, list.id);
      if (entity) next.haQueue.push({ id: item.id, type: 'add', listId: list.id, entity, name, item, readyAt: Date.now() + undoWindow });
      else next.items.unshift(item);
      if (code) next.catalog[code] = { code, name: baseName, ...(brand ? { brand } : {}) };
      return { item, duplicate: false };
    }

    const match = /^\/api\/items\/([a-z0-9-]+)$/.exec(path);
    if (match && (request.method === 'PATCH' || request.method === 'DELETE')) {
      const items = visibleItems(next);
      const item = items.find(entry => entry.id === match[1]);
      if (!item) throw statusError(404, 'This item is no longer on the list.');
      if (deletingStore(next, item.listId)) throw statusError(409, 'This store is being deleted.');
      if (request.method === 'PATCH' && Object.hasOwn(body, 'afterId')) {
        const { afterId } = body;
        const after = items.find(entry => entry.id === afterId);
        if (afterId !== null && (!after || after.id === item.id || after.listId !== item.listId || after.checked !== item.checked)) {
          throw statusError(409, 'Choose a different item in the same section.');
        }
        if (!moveItemInList(items, item.id, afterId)) return { changed: false };
        const local = next.items.some(entry => entry.id === item.id);
        if (after && local !== next.items.some(entry => entry.id === after.id)) {
          throw statusError(409, 'Local items and Google Keep items have separate order.');
        }
        if (local) return { changed: moveItemInList(next.items, item.id, afterId) };
        next.haQueue.push({
          id: randomUUID(), type: 'move', itemId: item.id, afterId, listId: item.listId,
          entity: bindingFor(next, item.listId), checked: item.checked, readyAt: Date.now(),
        });
        return { queued: true };
      }
      if (request.method === 'PATCH' && Object.hasOwn(body, 'name')) {
        const baseName = cleanName(body.name, 120);
        if (!baseName) throw statusError(400, 'Enter an item name.');
        const detail = cleanName(body.detail, 40);
        const name = itemDisplayName(baseName, detail);
        const edits = { name, baseName, detail };
        const local = next.items.find(entry => entry.id === item.id);
        if (local) Object.assign(local, edits);
        else {
          const uid = snapshotsFor(next)[item.listId]?.find(entry => entry.id === item.id)?.uid;
          next.haQueue.push({ id: randomUUID(), type: 'rename', itemId: item.id, listId: item.listId,
            entity: bindingFor(next, item.listId), uid, name: item.name, edits, readyAt: Date.now() });
        }
        return { item: { ...item, ...edits } };
      }
      if (request.method === 'PATCH' && typeof body.checked !== 'boolean') {
        throw statusError(400, 'Provide the purchased status.');
      }
      const local = next.items.some(entry => entry.id === item.id);
      const entity = local ? '' : bindingFor(next, item.listId);
      if (entity) {
        const removing = request.method === 'DELETE';
        const pendingAdd = next.haQueue.find(job => job.type === 'add' && job.id === item.id);
        if (removing && pendingAdd && !pendingAdd.baseline) {
          next.haQueue = next.haQueue.filter(job => job.id !== item.id && job.itemId !== item.id);
        } else {
          const uid = snapshotsFor(next)[item.listId]?.find(entry => entry.id === item.id)?.uid;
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
          || (item.code && !item.detail && !other.detail && other.code === item.code)))) {
        throw statusError(409, 'This item is already on the list.');
      }
      item.checked = body.checked;
      return { item };
    }

    throw statusError(404, 'This endpoint was not found.');
  });
  if (path === '/api/lists') {
    for (const [id] of syncTargets()) refreshAfterChange.add(id);
  }
  respond(response, 200, { ...result, state: publicState() });
  const list = result.list && store.state.lists.find(entry => entry.id === result.list.id);
  if (storeWrite && list && list.logo === undefined
    && (logo === 'auto' || list.logoFile?.name !== result.list.name)) {
    void updateStoreLogo(list.id, result.list.name);
  }
};

const logoLookups = new Set();
async function updateStoreLogo(id, name) {
  const key = JSON.stringify([id, name]);
  if (logoLookups.has(key)) return;
  logoLookups.add(key);
  try {
    const file = await findStoreLogo(name);
    if (!file) return;
    await mutate(next => {
      const list = next.lists.find(entry => entry.id === id);
      const rename = next.haQueue.find(job => job.listId === id && job.type === 'rename-store');
      if (!list || (rename?.name ?? list.name) !== name || list.logo !== undefined || list.logoFile?.file === file
        && list.logoFile.name === name) return { changed: false };
      list.logoFile = { name, file };
      return {};
    });
  } catch {
    // Offline lookup leaves the built-in or default icon available.
  } finally {
    logoLookups.delete(key);
  }
}

const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.webp': 'image/webp',
  '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.webmanifest': 'application/manifest+json', '.wasm': 'application/wasm',
  '.gz': 'application/gzip',
};

function isIngressAdmin(request) {
  const groups = request.headers['x-remote-user-groups'];
  return typeof groups === 'string' && groups.split(',').some(group => group.trim() === 'system-admin');
}

function regularUserCanCall(path, method) {
  return path === '/api/state' && method === 'GET'
    || path === '/api/preferences' && method === 'PATCH'
    || ['/api/lists/refresh', '/api/recognize', '/api/lists', '/api/items'].includes(path) && method === 'POST'
    || path === '/api/walmart/match' && method === 'PUT'
    || /^\/api\/products\/\d{8,14}$/.test(path) && ['GET', 'POST'].includes(method)
    || /^\/api\/items\/[a-z0-9-]+$/.test(path) && ['PATCH', 'DELETE'].includes(method);
}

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
    // Supervisor strips and supplies the identity headers. Trust them only after the peer check above.
    const regularUser = ingressOnly && !isIngressAdmin(request);
    if (path.startsWith('/api/')) {
      if (regularUser && !regularUserCanCall(path, request.method)) {
        throw statusError(403, 'A Home Assistant administrator is required for this setting.');
      }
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
      if (accessKey && (!token || !matches(token, sessionToken))) {
        return respond(response, 401, { error: 'Enter your household access key.', code: 'household_key_required' });
      }
      const activityRoute = activityRoutes.get(path)
        || (/^\/api\/products\/\d{8,14}$/.test(path) ? 'Barcode lookup' : '');
      if (activityRoute) {
        const started = performance.now();
        response.once('finish', () => {
          const status = response.statusCode;
          recordActivity(`${activityRoute} · HTTP ${status}`, {
            category: activityRoute, level: status >= 400 ? 'error' : 'info',
            durationMs: Math.round(performance.now() - started), status,
          });
        });
      }
      if (path === '/api/developer' && request.method === 'GET') return respond(response, 200, diagnostics());
      if (path === '/api/developer/barcodes' && request.method === 'GET') {
        return respond(response, 200, developerCatalog(url.searchParams.get('q'), url.searchParams.get('page')));
      }
      if (path === '/api/developer/barcodes' && request.method === 'DELETE') {
        if (!webSetupAllowed) throw statusError(403, 'Enable household access protection to edit saved data.');
        return await removeDeveloperBarcodes(request, response);
      }
      const developerCode = /^\/api\/developer\/barcodes\/(\d{8,14})$/.exec(path)?.[1];
      if (developerCode && request.method === 'PUT') {
        if (!webSetupAllowed) throw statusError(403, 'Enable household access protection to edit saved data.');
        return await updateDeveloperBarcode(request, response, developerCode);
      }
      if (path === '/api/developer/clear' && request.method === 'POST') {
        if (!webSetupAllowed) throw statusError(403, 'Enable household access protection to clear saved data from Settings.');
        return await clearDeveloperData(request, response);
      }
      if (path === '/api/state' && request.method === 'GET') return respond(response, 200, publicState());
      if (path === '/api/preferences' && request.method === 'PATCH') return await updatePreferences(request, response);
      if (path === '/api/lists/refresh' && request.method === 'POST') return await refreshLists(request, response);
      if (path === '/api/gemini' && ['PUT', 'DELETE'].includes(request.method)) return await updateGemini(request, response);
      if (path === '/api/home-assistant' && ['PUT', 'DELETE'].includes(request.method)) return await updateHomeAssistant(request, response);
      if (path === '/api/recognize' && request.method === 'POST') {
        const key = url.searchParams.get('gemini') === '1' ? environmentGeminiKey || websiteGeminiKey : '';
        return respond(response, 200, await recognizePhoto(await readPhoto(request), key));
      }
      const barcode = /^\/api\/products\/(\d{8,14})$/.exec(path)?.[1];
      if (barcode && ['GET', 'POST'].includes(request.method)) {
        if (request.method === 'POST' && !store.state.catalog[barcode]) {
          await mutate(next => {
            if (next.catalog[barcode]) return { changed: false };
            next.catalog[barcode] = { code: barcode };
            return {};
          });
        }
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
      const html = (await readFile(file, 'utf8')).replace('<head>', () => `<head>\n  <base href="${base}">`);
      const page = regularUser ? html.replace('<body ', '<body data-regular-user="true" ') : html;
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
