const entityPattern = /^todo\.[a-z0-9_]{1,150}$/;
export const isTodoEntity = value => typeof value === 'string' && entityPattern.test(value);
export const undoWindow = 15_000;
const moveTodoItemFeature = 8;

export const titleKey = value => typeof value === 'string' ? value.trim().replace(/\s+/gu, ' ').toLowerCase() : '';
const sharedMemberships = children => new Map(Object.entries(children).flatMap(([parent, uids]) =>
  uids.map(uid => [uid, parent])));

export function createHomeAssistant({ address, token, send = fetch }) {
  if (!address || !token) return null;
  const base = new URL(address);
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
    throw new Error('PANTRY_HA_URL must be a Home Assistant base URL.');
  }
  base.pathname = base.pathname.replace(/\/*$/, '/');

  async function request(path, data) {
    const url = new URL(path, base);
    let response;
    try {
      response = await send(url, {
        method: data ? 'POST' : 'GET', redirect: 'manual',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: data ? JSON.stringify(data) : undefined,
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      throw new Error('Could not reach Home Assistant.');
    }
    if (response.status >= 300 && response.status < 400) {
      throw new Error('The Home Assistant address redirected the API request. Use an address that serves the Home Assistant API directly.');
    }
    if (response.status === 401) throw new Error('Home Assistant rejected the access token (HTTP 401).');
    if (response.status === 403) {
      const responseType = response.headers.get('content-type') || '';
      if (responseType.startsWith('text/plain') && (await response.text().catch(() => '')).trim() === 'Your request was blocked.') {
        throw new Error('A proxy blocked the request to Home Assistant (HTTP 403). The token could not be verified.');
      }
      throw new Error('Access to the Home Assistant API was denied (HTTP 403). Check the access token and its permissions.');
    }
    if (!response.ok) throw new Error(`Home Assistant could not access this to-do list (HTTP ${response.status}).`);
    return response;
  }

  function action(name, entity, data, returnsData = false) {
    return request(`api/services/todo/${name}${returnsData ? '?return_response' : ''}`, { entity_id: entity, ...data });
  }

  return {
    async items(entity) {
      const response = await action('get_items', entity, { status: ['needs_action', 'completed'] }, true);
      const body = await response.json().catch(() => null);
      const items = body?.service_response?.[entity]?.items;
      if (!Array.isArray(items)) throw new Error('Home Assistant did not return the selected to-do list.');
      return items;
    },
    async append(entity, name) {
      await action('add_item', entity, { item: name });
    },
    async check(entity, uid, checked) {
      await action('update_item', entity, { item: uid, status: checked ? 'completed' : 'needs_action' });
    },
    async rename(entity, uid, name) {
      await action('update_item', entity, { item: uid, rename: name });
    },
    async remove(entity, uid) {
      await action('remove_item', entity, { item: uid });
    },
    async sharedItems(entity, verify = false) {
      if (verify) {
        const services = await (await request('api/services')).json();
        if (!services.some(domain => domain.domain === 'google_keep_sync' && domain.services?.indent_item)) {
          throw new Error('Shared checklists need Google Keep Sync 1.3.0 or later.');
        }
      }
      const items = await this.items(entity);
      const { attributes, state } = await (await request(`api/states/${entity}`)).json();
      if (state === 'unavailable' || state === 'unknown') {
        throw new Error('The shared Google Keep checklist is unavailable in Home Assistant.');
      }
      const children = attributes?.item_children;
      if (!children || typeof children !== 'object' || Array.isArray(children)) {
        throw new Error('Choose a checklist synced by Google Keep Sync 1.3.0 or later.');
      }
      return { items, children, canIndent: Boolean(attributes.supported_features & moveTodoItemFeature) };
    },
    async indent(entity, uid, parent) {
      await request('api/services/google_keep_sync/indent_item', { entity_id: entity, item: uid, under: parent });
    },
    async moveKeepItem(entity, uid, after) {
      await request('api/services/google_keep_sync/move_item', { entity_id: entity, item: uid, ...(after ? { after } : {}) });
    },
    async refresh(entity) {
      await request('api/services/homeassistant/update_entity', { entity_id: entity });
    },
  };
}

function sameTitle(items, name) {
  return items.filter(item => titleKey(item.summary) === titleKey(name));
}

export async function sendToHomeAssistant(job, client, recordBaseline, stillQueued) {
  const findAdded = items => items.find(item => item.uid && job.baseline && !job.baseline.includes(item.uid))
    || items.find(item => item.uid && item.status === 'needs_action');
  let snapshot = await client.items(job.entity);
  const items = sameTitle(snapshot, job.name);
  const existing = findAdded(items);
  if (existing) return { snapshot, uid: existing.uid };

  const baseline = job.baseline || items.map(item => item.uid).filter(Boolean);
  if (!job.baseline && !(await recordBaseline(baseline))) return;
  if (!stillQueued()) return;
  await client.append(job.entity, job.name);
  snapshot = await client.items(job.entity);
  const added = sameTitle(snapshot, job.name).find(item => item.uid && !baseline.includes(item.uid));
  if (added) return { snapshot, uid: added.uid };
  throw new Error('Home Assistant has not confirmed the item yet.');
}

export function sharedStoreItems({ items, children }, lists) {
  const stores = new Map(lists.map(list => [titleKey(list.name), list.id]));
  const parents = new Map(items.map(item => [item.uid, titleKey(item.summary)]));
  const memberships = sharedMemberships(children);
  const fallback = lists.find(list => list.id === 'groceries')?.id || lists[0].id;
  const byStore = Object.fromEntries(lists.map(list => [list.id, []]));
  for (const item of items) {
    const parent = memberships.get(item.uid);
    const name = titleKey(item.summary);
    if (!parent && (Object.hasOwn(children, item.uid) || stores.has(name))) continue;
    const store = parents.get(parent);
    byStore[stores.get(store) || fallback].push(item);
  }
  return byStore;
}

export function keepMovePosition({ items, children }, uid, after) {
  const current = items.find(item => item.uid === uid);
  if (!current) return 'stale';
  const parents = sharedMemberships(children);
  const siblings = items.filter(item => item.status === current.status && parents.get(item.uid) === parents.get(uid));
  if (after && !siblings.some(item => item.uid === after)) return 'stale';
  const previous = siblings[siblings.findIndex(item => item.uid === uid) - 1];
  return (previous?.uid ?? null) === after ? 'placed' : 'move';
}

export async function sendToSharedChecklist(job, client, storeName, recordBaseline, stillQueued, knownHeading) {
  const { entity, name } = job;
  let snapshot = await client.sharedItems(entity);
  if (!snapshot.canIndent) throw new Error('Turn off Auto Sort in Google Keep Sync to add items under store headings.');
  function heading() {
    const nested = new Set(Object.values(snapshot.children).flat());
    if (knownHeading && !nested.has(knownHeading) && snapshot.items.some(item => item.uid === knownHeading)) return knownHeading;
    const matches = sameTitle(snapshot.items, storeName).filter(item => !nested.has(item.uid)
      && (!job.baseline || titleKey(name) !== titleKey(storeName) || job.baseline.includes(item.uid)));
    if (matches.length > 1) throw new Error('The Keep checklist has duplicate store headings. Give each heading a unique name.');
    return matches[0]?.uid;
  }
  let parent = heading();
  if (!parent) {
    if (knownHeading) return { snapshot };
    if (!stillQueued()) return;
    await client.append(entity, storeName);
    snapshot = await client.sharedItems(entity);
    parent = heading();
    if (!parent) throw new Error('Home Assistant has not confirmed the store heading yet.');
  }
  if (job.type === 'create-store') return { snapshot };
  const matches = () => sameTitle(snapshot.items, name);
  const children = () => snapshot.children[parent] || [];
  const existing = matches().find(item => children().includes(item.uid)
    && (item.status === 'needs_action' || (job.baseline && !job.baseline.includes(item.uid))));
  if (existing) return { snapshot, uid: existing.uid };
  const baseline = job.baseline || matches().map(item => item.uid);
  if (!job.baseline && !(await recordBaseline(baseline))) return;
  if (!stillQueued()) return;
  const findAdded = () => {
    const nested = new Set(Object.values(snapshot.children).flat());
    return matches().find(item => item.uid && item.uid !== parent && !baseline.includes(item.uid)
      && !nested.has(item.uid) && !Object.hasOwn(snapshot.children, item.uid));
  };
  let added = findAdded();
  if (!added) {
    await client.append(entity, name);
    snapshot = await client.sharedItems(entity);
    added = findAdded();
  }
  if (!added) throw new Error('Home Assistant has not confirmed the item yet.');
  await client.indent(entity, added.uid, parent);
  snapshot = await client.sharedItems(entity);
  if (!children().includes(added.uid)) throw new Error('Home Assistant has not confirmed the item’s store yet. Check that Auto Sort is off.');
  return { snapshot, uid: added.uid };
}

export async function renameSharedHeading(client, entity, heading, name) {
  let snapshot = await client.sharedItems(entity);
  const current = snapshot.items.find(item => item.uid === heading);
  if (!current) return snapshot;
  const nested = new Set(Object.values(snapshot.children).flat());
  if (nested.has(heading)) throw new Error('The Keep heading was moved under a different section.');
  if (snapshot.items.some(item => item.uid !== heading && !nested.has(item.uid) && titleKey(item.summary) === titleKey(name))) {
    throw new Error('That name is already in the shared Keep checklist.');
  }
  if (current.summary === name) return snapshot;
  await client.rename(entity, heading, name);
  snapshot = await client.sharedItems(entity);
  if (!snapshot.items.some(item => item.uid === heading && item.summary === name)) {
    throw new Error('Home Assistant has not confirmed the store name yet.');
  }
  return snapshot;
}

export async function deleteSharedHeading(client, entity, heading) {
  await client.refresh(entity);
  let snapshot = await client.sharedItems(entity);
  if (!snapshot.items.some(item => item.uid === heading)) return snapshot;
  const isNested = () => Object.values(snapshot.children).some(uids => uids.includes(heading));
  if (isNested()) throw new Error('The Keep heading was moved under a different section.');
  const children = snapshot.children[heading] || [];
  for (const uid of children) {
    if ((snapshot.children[heading] || []).includes(uid)) {
      await client.remove(entity, uid);
      snapshot = await client.sharedItems(entity);
    }
  }
  if (isNested()) throw new Error('The Keep heading was moved under a different section.');
  if (snapshot.children[heading]?.length) {
    throw new Error('Home Assistant has not confirmed removal of the store items yet.');
  }
  if (snapshot.items.some(item => item.uid === heading)) {
    await client.remove(entity, heading);
    snapshot = await client.sharedItems(entity);
  }
  if (snapshot.items.some(item => item.uid === heading)) {
    throw new Error('Home Assistant has not confirmed removal of the store heading yet.');
  }
  return snapshot;
}
