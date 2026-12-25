import { createHash, randomUUID } from 'node:crypto';
import { isTodoEntity, sharedStoreItems, titleKey } from '../home-assistant.mjs';

export function initializeShoppingState(saved, demo) {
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
  const state = saved ?? initialState;
  state.catalog ??= {};
  state.haBindings ??= {};
  state.haSnapshots ??= {};
  state.haErrors ??= {};
  state.haQueue ??= [];
  state.archivedLists ??= [];
  state.sharedSnapshots ??= {};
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
  return state;
}

export const bindingFor = (data, id) => data.sharedEntity || data.haBindings[id];
export const snapshotsFor = data => data.sharedEntity ? data.sharedSnapshots : data.haSnapshots;
export const sharedSync = 'shared-checklist';
export const deletingStore = (data, id) => data.haQueue.some(job => job.listId === id && job.type === 'delete-store');

export function archiveStore(data, list) {
  data.lists = data.lists.filter(entry => entry.id !== list.id);
  data.archivedLists.push(list);
}

export function moveItemInList(items, itemId, afterId) {
  const index = items.findIndex(item => item.id === itemId);
  if (index < 0 || afterId === itemId) return false;
  const current = items[index];
  const sameSection = item => item.listId === current.listId && item.checked === current.checked;
  const siblings = items.filter(sameSection);
  const previous = siblings[siblings.indexOf(current) - 1];
  if ((previous?.id ?? null) === afterId) return false;
  const target = afterId === null ? items.findIndex(sameSection)
    : items.findIndex(item => sameSection(item) && item.id === afterId);
  if (target < 0) return false;
  const destination = target + Number(afterId !== null);
  items.splice(index, 1);
  items.splice(destination - Number(index < destination), 0, current);
  return true;
}

export function visibleItems(data) {
  const active = new Set(data.lists.map(list => list.id));
  const items = new Map(data.items.filter(item => item.localOnly || (data.sharedEntity
    ? !data.haBindings[item.listId] : !bindingFor(data, item.listId))).map(item => [item.id, item]));
  for (const [listId, snapshot] of Object.entries(snapshotsFor(data))) {
    if (!active.has(listId)) continue;
    for (const { uid, ...item } of snapshot) items.set(item.id, item);
  }
  for (const job of data.haQueue) {
    if (job.type === 'add') items.set(job.item.id, job.item);
    else if (job.type === 'remove') items.delete(job.itemId);
    else if (job.type === 'rename' && items.has(job.itemId)) items.set(job.itemId, { ...items.get(job.itemId), ...job.edits });
    else if (job.type === 'check' && items.has(job.itemId)) {
      items.set(job.itemId, { ...items.get(job.itemId), checked: job.checked });
    }
  }
  const visible = [...items.values()].filter(item => active.has(item.listId));
  for (const job of data.haQueue) {
    if (job.type === 'move') moveItemInList(visible, job.itemId, job.afterId);
  }
  return visible;
}

function formatSnapshot(remoteItems, previous, listId, identity, addedUid, addedItem) {
  return remoteItems.filter(item => typeof item?.uid === 'string' && item.uid && typeof item.summary === 'string').map(remote => {
    const existing = remote.uid === addedUid ? addedItem : previous.get(remote.uid);
    return {
      id: existing?.id || createHash('sha256').update(JSON.stringify([...identity, remote.uid])).digest('hex'),
      listId, uid: remote.uid, name: remote.summary, checked: remote.status === 'completed',
      source: existing?.source || 'home-assistant', ...(existing?.code ? { code: existing.code } : {}),
      ...(existing?.brand ? { brand: existing.brand } : {}),
      ...(existing?.detail && existing.name === remote.summary ? { baseName: existing.baseName, detail: existing.detail } : {}),
    };
  });
}

function reconcileSharedStores(data, { items, children }) {
  let changed = false;
  const names = new Set();
  const nested = new Set(Object.values(children).flat());
  for (const { uid, summary } of items) {
    const name = typeof summary === 'string' ? summary.trim().replace(/\s+/gu, ' ') : '';
    const key = titleKey(name);
    const sameHeading = list => list.keepHeading?.entity === data.sharedEntity && list.keepHeading.uid === uid;
    const sameName = list => titleKey(list.name) === key;
    if (!key || names.has(key) || nested.has(uid)) continue;
    const active = data.lists.find(sameName) || data.lists.find(sameHeading);
    const known = active || data.archivedLists.find(sameHeading);
    if (!Object.hasOwn(children, uid) && !known) continue;
    names.add(key);
    if (active) {
      if (sameHeading(active) && sameName(active)) continue;
      active.keepHeading = { entity: data.sharedEntity, uid };
      if (!sameName(active)) active.name = name;
      changed = true;
      continue;
    }
    const archived = data.archivedLists.find(sameName) || data.archivedLists.find(sameHeading);
    const list = { ...archived, id: archived?.id || randomUUID(), name, keepHeading: { entity: data.sharedEntity, uid } };
    delete list.hiddenKeepHeading;
    data.archivedLists = data.archivedLists.filter(entry => entry.id !== list.id);
    data.lists.push(list);
    changed = true;
  }
  const topLevelIds = new Set(items.filter(item => !nested.has(item.uid)).map(item => item.uid));
  for (const list of data.lists) {
    if (list.keepHeading?.entity !== data.sharedEntity || topLevelIds.has(list.keepHeading.uid)) continue;
    const pending = data.haQueue.filter(job => job.listId === list.id);
    for (const job of pending) {
      if (job.type !== 'add' || pending.some(edit => edit.type === 'remove' && edit.itemId === job.id)) continue;
      const check = pending.findLast(edit => edit.type === 'check' && edit.itemId === job.id);
      const rename = pending.findLast(edit => edit.type === 'rename' && edit.itemId === job.id);
      data.items.push({ ...job.item, ...rename?.edits, checked: check?.checked ?? job.item.checked, localOnly: true });
    }
    data.haQueue = data.haQueue.filter(job => job.listId !== list.id);
    archiveStore(data, list);
    changed = true;
  }
  if (!data.lists.length) {
    const defaultStore = data.archivedLists.find(list => list.id === 'groceries');
    const id = defaultStore ? randomUUID() : 'groceries';
    data.lists.push({ id, name: 'Groceries' });
    changed = true;
  }
  return changed;
}

export function queueMissingHeadings(data) {
  if (!data.sharedEntity) return false;
  const pending = new Set(data.haQueue.map(job => job.listId));
  const missing = data.lists.filter(list => list.keepHeading?.entity !== data.sharedEntity && !pending.has(list.id));
  for (const list of missing) {
    data.haQueue.push({
      id: randomUUID(), type: 'create-store', listId: list.id, entity: data.sharedEntity,
      name: list.name, readyAt: Date.now(),
    });
  }
  return missing.length > 0;
}

export function connectSharedChecklist(data, entity, snapshot) {
  if (data.sharedEntity !== entity) {
    data.sharedSnapshots = Object.fromEntries(Object.entries(data.haSnapshots).filter(([id]) => data.haBindings[id] === entity));
  }
  data.sharedEntity = entity;
  data.haLayout = 'shared';
  for (const job of data.haQueue) {
    if (job.entity === entity && job.error) {
      delete job.error;
      delete job.attempts;
      job.readyAt = Date.now();
    }
  }
  replaceSnapshot(data, sharedSync, snapshot);
  queueMissingHeadings(data);
}

export function replaceSnapshot(data, listId, remoteItems, addedUid, addedItem) {
  if (listId === sharedSync) {
    const storesChanged = reconcileSharedStores(data, remoteItems);
    const previous = new Map(Object.values(data.sharedSnapshots).flat().map(item => [item.uid, item]));
    const groups = sharedStoreItems(remoteItems, data.lists);
    const snapshots = Object.fromEntries(Object.entries(groups).map(([id, items]) =>
      [id, formatSnapshot(items, previous, id, [data.sharedEntity], addedUid, addedItem)]));
    for (const { id } of data.archivedLists) {
      if (data.sharedSnapshots[id]) snapshots[id] = data.sharedSnapshots[id];
    }
    if (JSON.stringify(data.sharedSnapshots) === JSON.stringify(snapshots)) return storesChanged;
    data.sharedSnapshots = snapshots;
    return true;
  }
  const previous = new Map((data.haSnapshots[listId] || []).map(item => [item.uid, item]));
  const snapshot = formatSnapshot(remoteItems, previous, listId, [listId, data.haBindings[listId]], addedUid, addedItem);
  if (JSON.stringify(data.haSnapshots[listId]) === JSON.stringify(snapshot)) return false;
  data.haSnapshots[listId] = snapshot;
  return true;
}
