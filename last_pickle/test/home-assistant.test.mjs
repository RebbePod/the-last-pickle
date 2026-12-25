import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { createHomeAssistant, sendToHomeAssistant, sendToSharedChecklist } from '../home-assistant.mjs';

const entity = 'todo.shared_groceries';
const warehouse = 'todo.shared_warehouse';
const token = 'unit-test-only-token-for-home-assistant';

test('Home Assistant writes are verified and an existing open item is not overwritten', async () => {
  let writes = 0;
  const items = [{ uid: 'existing', summary: 'Milk', status: 'needs_action' }];
  const client = createHomeAssistant({
    address: 'https://home.example/app', token,
    send: async (url, options) => {
      assert.equal(options.headers.Authorization, `Bearer ${token}`);
      assert.equal(options.redirect, 'manual');
      assert.equal(JSON.parse(options.body).entity_id, entity);
      assert.ok(url.pathname.startsWith('/app/api/services/todo/'));
      if (url.pathname.endsWith('get_items')) {
        assert.deepEqual(JSON.parse(options.body).status, ['needs_action', 'completed']);
        return Response.json({ service_response: { [entity]: { items } } });
      }
      writes++;
      items.push({ uid: 'added', summary: JSON.parse(options.body).item, status: 'needs_action' });
      return Response.json([]);
    },
  });
  await sendToHomeAssistant({ entity, name: 'milk' }, client, () => assert.fail('Already exists'), () => true);
  await sendToHomeAssistant({ entity, name: 'Eggs' }, client, baseline => {
    assert.deepEqual(baseline, []);
    return true;
  }, () => true);
  await sendToHomeAssistant({ entity, name: 'Eggs', baseline: [] }, client, () => assert.fail('Already delivered'), () => true);
  assert.equal(writes, 1);
});

test('a blocked Home Assistant address differs from an invalid token', async () => {
  const client = (body, status) => createHomeAssistant({
    address: 'https://home.example', token,
    send: async () => new Response(body, { status, headers: { 'Content-Type': 'text/plain' } }),
  });
  await assert.rejects(client('Your request was blocked.', 403).items(entity), /proxy blocked.*403/);
  await assert.rejects(client('Unauthorized', 401).items(entity), /rejected the access token.*401/);
  await assert.rejects(client('Redirecting', 302).items(entity), /redirected the API request/);
});

test('the first scan for a store creates its Keep heading and nests the scan', async () => {
  const items = [];
  const children = {};
  const client = {
    async sharedItems() { return { items, children, canIndent: true }; },
    async append(_entity, name) { items.push({ uid: String(items.length), summary: name, status: 'needs_action' }); },
    async indent(_entity, uid, parent) { children[parent] = [uid]; },
  };
  const job = { entity, name: 'Oranges' };
  const first = await sendToSharedChecklist(job, client, 'Walmart', baseline => {
    assert.deepEqual(baseline, []);
    return true;
  }, () => true);
  const retry = await sendToSharedChecklist({ ...job, baseline: [] }, client, 'Walmart', () => assert.fail(), () => true);
  assert.equal(first.uid, retry.uid);
  assert.deepEqual(items.map(item => item.summary), ['Walmart', 'Oranges']);
  assert.deepEqual(children, { 0: [first.uid] });
});

async function startApp(file, address, secretsFile = '') {
  const app = spawn(process.execPath, ['server.mjs', '--demo'], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: '0', PANTRY_DATA_FILE: file, PANTRY_HA_URL: address, PANTRY_HA_TOKEN: '',
      PANTRY_SECRETS_FILE: secretsFile, PANTRY_GEMINI_KEY: '' },
  });
  const line = await Promise.race([
    once(app.stdout, 'data').then(([data]) => String(data)),
    once(app, 'exit').then(([code]) => { throw new Error(`Pantry Drop exited with code ${code}.`); }),
  ]);
  return {
    base: 'http://' + line.trim().split(' ').at(-1),
    async stop() {
      const exit = once(app, 'exit');
      app.kill();
      await exit;
    },
  };
}

test('store lists mirror Home Assistant and restore unsent changes from a prior version', { timeout: 30000 }, async () => {
  await mkdir('data', { recursive: true });
  const directory = await mkdtemp(join('data', 'ha-test-'));
  const file = join(directory, 'pantry.json');
  const todoItems = [{ uid: 'milk', summary: 'Milk', status: 'needs_action' }];
  const warehouseItems = [
    { uid: 'water', summary: 'Water', status: 'completed' },
    { uid: 'rice-1', summary: 'Rice', status: 'needs_action' },
    { uid: 'rice-2', summary: 'Rice', status: 'needs_action' },
  ];
  let nextUid = 1;
  const mock = createServer(async (request, response) => {
    if (request.headers.authorization !== `Bearer ${token}`) {
      response.writeHead(401);
      return response.end('Unauthorized');
    }
    if (request.method === 'GET') {
      response.setHeader('Content-Type', 'application/json');
      return response.end(JSON.stringify({ attributes: { supported_features: 7 } }));
    }
    const chunks = [];
    for await (const part of request) chunks.push(part);
    const body = JSON.parse(Buffer.concat(chunks));
    const items = { [entity]: todoItems, [warehouse]: warehouseItems }[body.entity_id];
    assert.ok(items, 'Only linked lists are sent to Home Assistant');
    response.setHeader('Content-Type', 'application/json');
    if (request.url.startsWith('/api/services/todo/add_item')) {
      items.push({ summary: body.item, status: 'needs_action', uid: String(nextUid++) });
      return response.end('[]');
    }
    if (request.url.startsWith('/api/services/todo/update_item')) {
      items.find(item => item.uid === body.item).status = body.status;
      return response.end('[]');
    }
    if (request.url.startsWith('/api/services/todo/remove_item')) {
      const index = items.findIndex(item => item.uid === body.item);
      assert.notEqual(index, -1);
      items.splice(index, 1);
      return response.end('[]');
    }
    return response.end(JSON.stringify({ service_response: { [body.entity_id]: { items } } }));
  });
  mock.listen(0, '127.0.0.1');
  await once(mock, 'listening');
  const address = `http://127.0.0.1:${mock.address().port}`;
  let app;
  try {
    app = await startApp(file, address);
    const rejected = await fetch(app.base + '/api/home-assistant', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entity, token: 'an-invalid-test-token' }),
    });
    assert.equal(rejected.status, 422);
    assert.match((await rejected.json()).error, /Home Assistant rejected the access token/);
    async function api(url, method = 'GET', body) {
      const response = await fetch(app.base + url, {
        method, ...(body ? { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {}),
      });
      assert.equal(response.status, 200);
      const content = await response.text();
      assert.ok(!content.includes(token));
      return JSON.parse(content);
    }
    async function untilState(condition) {
      for (let attempt = 0; attempt < 45; attempt++) {
        const state = await api('/api/state');
        if (condition(state)) return state;
        await sleep(200);
      }
      assert.fail('List did not reconcile with Home Assistant');
    }
    const linked = await api('/api/home-assistant', 'PUT', { entity, token });
    assert.equal(linked.homeAssistant.entity, entity);
    assert.deepEqual(linked.items.map(item => item.name), ['Milk']);
    const foreground = { listId: 'groceries', source: 'manual' };
    const swapped = await api('/api/items', 'POST', { ...foreground, name: 'Undo me' });
    await api(`/api/items/${swapped.item.id}`, 'DELETE', {});
    const added = await api('/api/items', 'POST', { ...foreground, name: 'Test eggs' });
    assert.equal(added.state.homeAssistant.pending, 1);
    assert.deepEqual(todoItems.map(item => item.summary), ['Milk']);
    await app.stop();
    app = undefined;
    const saved = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(saved.haQueue.length, 1);
    const { id, name, item } = saved.haQueue[0];
    saved.haEntity = entity;
    saved.haQueue = [{ id, name, entity, readyAt: 0 }];
    saved.items.push(item, { id: 'stale-local-item', listId: 'groceries', name: 'Local only', checked: false, source: 'manual' });
    delete saved.haBindings;
    delete saved.haSnapshots;
    await writeFile(file, JSON.stringify(saved));

    app = await startApp(file, address);
    const migrated = await untilState(state => state.homeAssistant.pending === 0);
    assert.deepEqual(migrated.items.map(item => item.name), ['Milk', 'Test eggs']);
    assert.equal(migrated.items[1].id, id);
    assert.deepEqual(todoItems.map(item => item.summary), ['Milk', 'Test eggs']);

    const both = await api('/api/home-assistant', 'PUT', { listId: 'costco', entity: warehouse });
    assert.deepEqual(both.homeAssistant.bindings, { groceries: entity, costco: warehouse });
    const items = both.items.filter(item => item.listId === 'costco');
    assert.deepEqual(items.map(item => [item.name, item.checked]), [['Water', true], ['Rice', false], ['Rice', false]]);
    await api('/api/items/' + items[1].id, 'DELETE', {});
    await api('/api/items/' + items[0].id, 'PATCH', { checked: false });
    const after = await untilState(state => state.homeAssistant.pending === 0);
    assert.deepEqual(after.items.filter(item => item.listId === 'costco').map(item => [item.name, item.checked]), [['Water', false], ['Rice', false]]);
    assert.deepEqual(warehouseItems.map(item => [item.uid, item.status]), [['water', 'needs_action'], ['rice-2', 'needs_action']]);
    assert.deepEqual(todoItems.map(item => item.summary), ['Milk', 'Test eggs']);

    todoItems.splice(0, 2, { uid: 'bread', summary: 'Bread', status: 'completed' });
    warehouseItems.find(item => item.uid === 'rice-2').summary = 'Brown Rice';
    const pulled = await untilState(state => state.items.some(item => item.name === 'Bread') && state.items.some(item => item.name === 'Brown Rice'));
    assert.deepEqual(pulled.items.filter(item => item.listId === 'groceries').map(item => [item.name, item.checked]), [['Bread', true]]);
    assert.equal(pulled.items.find(item => item.name === 'Brown Rice').id, items[2].id);

    const addedToWarehouse = await api('/api/items', 'POST', { listId: 'costco', name: 'Pasta' });
    assert.equal(addedToWarehouse.state.homeAssistant.pending, 1);
    await app.stop();
    app = undefined;
    const pending = JSON.parse(await readFile(file, 'utf8'));
    pending.haQueue[0].readyAt = 0;
    await writeFile(file, JSON.stringify(pending));
    app = await startApp(file, address);
    await untilState(state => state.homeAssistant.pending === 0);
    assert.ok(warehouseItems.some(item => item.summary === 'Pasta'));
    assert.ok(!todoItems.some(item => item.summary === 'Pasta'));
    await api('/api/items/' + addedToWarehouse.item.id, 'DELETE', {});
    await untilState(state => state.homeAssistant.pending === 0);
    assert.ok(!warehouseItems.some(item => item.summary === 'Pasta'));
    const unlinked = await api('/api/home-assistant', 'DELETE', { listId: 'costco' });
    assert.deepEqual(unlinked.homeAssistant.bindings, { groceries: entity });
    assert.deepEqual(warehouseItems.map(item => item.summary), ['Water', 'Brown Rice']);
  } finally {
    await app?.stop();
    await new Promise(resolve => mock.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});

test('shared checklist restores discovered stores, syncs both ways, and retains credentials', { timeout: 30000 }, async () => {
  await mkdir('data', { recursive: true });
  const directory = await mkdtemp(join('data', 'ha-shared-test-'));
  const file = join(directory, 'pantry.json');
  const secrets = join(directory, 'config', '.last-pickle');
  const open = 'needs_action';
  const items = [
    { uid: 'heading', summary: 'Costco', status: open },
    { uid: 'costco-milk', summary: 'Milk', status: 'completed' },
    { uid: 'loose-milk', summary: 'Milk', status: open },
    { uid: 'loose-eggs', summary: 'Eggs', status: open },
  ];
  const children = { heading: ['costco-milk'] };
  let nextUid = 1;
  let rejectIndent = true;
  let rejectRefresh = false;
  let refreshes = 0;
  let keepEdit;
  const mock = createServer(async (request, response) => {
    assert.equal(request.headers.authorization, `Bearer ${token}`);
    response.setHeader('Content-Type', 'application/json');
    if (request.url === '/api/services') {
      return response.end(JSON.stringify([{ domain: 'google_keep_sync', services: { indent_item: {} } }]));
    }
    if (request.url === '/api/states/' + entity) {
      return response.end(JSON.stringify({ attributes: { item_children: children, supported_features: 15 } }));
    }
    const chunks = [];
    for await (const part of request) chunks.push(part);
    const body = JSON.parse(Buffer.concat(chunks));
    assert.equal(body.entity_id, entity);
    if (request.url.endsWith('/update_entity')) {
      refreshes++;
      if (rejectRefresh) {
        rejectRefresh = false;
        response.statusCode = 500;
        return response.end('{}');
      }
      keepEdit?.();
      keepEdit = undefined;
      return response.end('[]');
    }
    if (request.url.startsWith('/api/services/todo/get_items')) {
      return response.end(JSON.stringify({ service_response: { [entity]: { items } } }));
    }
    if (request.url.endsWith('/add_item')) {
      items.push({ uid: `new-${nextUid++}`, summary: body.item, status: open });
    } else if (request.url.endsWith('/indent_item')) {
      assert.ok(items.some(item => item.uid === body.item));
      assert.equal(body.under, 'heading');
      if (rejectIndent) {
        rejectIndent = false;
        response.statusCode = 500;
        return response.end('{}');
      }
      children[body.under].push(body.item);
    } else if (request.url.endsWith('/move_item')) {
      const siblings = children.heading;
      assert.ok(siblings.includes(body.item));
      if (body.after) assert.ok(siblings.includes(body.after));
      siblings.splice(siblings.indexOf(body.item), 1);
      siblings.splice(body.after ? siblings.indexOf(body.after) + 1 : 0, 0, body.item);
      const [moved] = items.splice(items.findIndex(item => item.uid === body.item), 1);
      items.splice(items.findIndex(item => item.uid === (body.after || 'heading')) + 1, 0, moved);
    } else if (request.url.endsWith('/update_item')) {
      const item = items.find(item => item.uid === body.item);
      if (body.status) item.status = body.status;
      if (body.rename) item.summary = body.rename;
    } else if (request.url.endsWith('/remove_item')) {
      items.splice(items.findIndex(item => item.uid === body.item), 1);
      for (const [uid, entries] of Object.entries(children)) children[uid] = entries.filter(item => item !== body.item);
    } else {
      assert.fail(`Unexpected mock request ${request.url}`);
    }
    response.end('[]');
  });
  mock.listen(0, '127.0.0.1');
  await once(mock, 'listening');
  const address = `http://127.0.0.1:${mock.address().port}`;
  let app;
  async function api(path, method = 'GET', body) {
    const response = await fetch(app.base + path, {
      method, ...(body ? { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {}),
    });
    const content = await response.text();
    assert.equal(response.status, 200, content);
    assert.ok(!content.includes(token) && !content.includes('private-test-gemini-key'));
    return JSON.parse(content);
  }
  async function until(condition) {
    for (let attempt = 0; attempt < 45; attempt++) {
      const state = await api('/api/state');
      if (condition(state)) return state;
      await sleep(200);
    }
    assert.fail('Shared checklist did not reconcile');
  }
  async function retryImmediately() {
    await app.stop();
    app = undefined;
    const saved = JSON.parse(await readFile(file, 'utf8'));
    saved.haQueue[0].readyAt = 0;
    await writeFile(file, JSON.stringify(saved));
    app = await startApp(file, address, secrets);
  }
  try {
    await writeFile(file + '.gemini', 'private-test-gemini-key');
    await writeFile(file + '.home-assistant', JSON.stringify({ address, token }));
    await writeFile(file, JSON.stringify({
      revision: 0, items: [], catalog: {},
      lists: [{ id: 'groceries', name: 'Groceries' }],
      archivedLists: [{ id: 'costco', name: 'Costco', keepHeading: { entity, uid: 'heading' }, hiddenKeepHeading: true }],
      haBindings: { groceries: entity },
    }));
    app = await startApp(file, address, secrets);
    const connected = await until(state => state.homeAssistant.sharedEntity === entity);
    const costco = connected.lists.find(list => list.name === 'Costco').id;
    assert.equal(costco, 'costco');
    assert.equal(connected.gemini, 'connected');
    assert.deepEqual(connected.items.map(item => [item.listId, item.name, item.checked]), [
      ['groceries', 'Milk', false], ['groceries', 'Eggs', false], [costco, 'Milk', true],
    ]);
    await until(state => !state.homeAssistant.pending && state.lists.find(list => list.id === 'groceries').canDeleteFromKeep);
    const groceriesHeading = items.find(item => item.summary === 'Groceries').uid;
    keepEdit = () => {
      items.push({ uid: 'pantry-heading', summary: 'Pantry', status: open }, { uid: 'pantry-rice', summary: 'Rice', status: open });
      children['pantry-heading'] = ['pantry-rice'];
    };
    const opened = await api('/api/lists/refresh', 'POST', { initial: true });
    const pantry = opened.lists.find(list => list.name === 'Pantry');
    const rice = opened.items.find(item => item.listId === pantry.id && item.name === 'Rice');
    assert.ok(rice);
    const refreshesAfterOpen = refreshes;
    await api('/api/lists/refresh', 'POST', { initial: true });
    assert.equal(refreshes, refreshesAfterOpen);
    const renameStore = await api('/api/lists', 'PATCH', { listId: pantry.id, name: 'Pantry staples' });
    assert.equal(renameStore.queued, true);
    const withRenamedStore = await until(state => !state.homeAssistant.pending && state.lists.some(list => list.name === 'Pantry staples'));
    assert.equal(withRenamedStore.lists.find(list => list.name === 'Pantry staples').id, pantry.id);
    assert.equal(withRenamedStore.items.find(item => item.id === rice.id).listId, pantry.id);
    assert.equal(items.find(item => item.uid === 'pantry-heading').summary, 'Pantry staples');
    assert.deepEqual(children['pantry-heading'], ['pantry-rice']);
    const added = await api('/api/items', 'POST', { listId: costco, name: 'Eggs' });
    keepEdit = () => { items.find(item => item.uid === 'loose-milk').status = 'completed'; };
    const manual = await api('/api/lists/refresh', 'POST', {});
    assert.equal(manual.items.find(item => item.listId === 'groceries' && item.name === 'Milk').checked, true);
    assert.equal(manual.homeAssistant.pending, 1);
    assert.equal(items.filter(item => item.summary === 'Eggs').length, 1);
    await retryImmediately();
    await until(state => state.homeAssistant.errors[costco]);
    assert.equal(items.filter(item => item.summary === 'Eggs').length, 2);
    rejectRefresh = true;
    const synced = await api('/api/lists/refresh', 'POST', {});
    assert.match(synced.refreshError, /HTTP 500/);
    assert.equal(synced.homeAssistant.pending, 0);
    assert.equal(synced.items.find(item => item.id === added.item.id).listId, costco);
    const eggsUid = children.heading.find(uid => uid !== 'costco-milk');
    assert.ok(eggsUid);
    assert.deepEqual(children.heading, ['costco-milk', eggsUid]);
    assert.equal(items.filter(item => item.summary === 'Eggs').length, 2);

    keepEdit = () => { items.find(item => item.uid === eggsUid).summary = 'Brown eggs'; };
    const refreshesBefore = refreshes;
    await app.stop();
    app = undefined;
    app = await startApp(file, address, secrets);
    await until(state => state.items.some(item => item.id === added.item.id && item.name === 'Brown eggs'));
    assert.ok(refreshes > refreshesBefore);
    const beforeCheckOff = refreshes;
    await api('/api/items/' + added.item.id, 'PATCH', { checked: true });
    await until(state => state.homeAssistant.pending === 0 && refreshes > beforeCheckOff);
    assert.equal(items.find(item => item.uid === eggsUid).status, 'completed');
    assert.equal(items.find(item => item.uid === 'loose-eggs').status, open);
    await api('/api/items/' + added.item.id, 'PATCH', { name: 'Fresh eggs', detail: '×2' });
    const renamed = await until(state => state.homeAssistant.pending === 0);
    assert.equal(items.find(item => item.uid === eggsUid).summary, 'Fresh eggs ×2');
    assert.equal(items.find(item => item.uid === eggsUid).status, 'completed');
    assert.equal(renamed.items.find(item => item.id === added.item.id).detail, '×2');

    const costcoOrder = state => state.items.filter(item => item.listId === costco).map(item => item.name);
    const moved = await api('/api/items/' + added.item.id, 'PATCH', { afterId: null });
    assert.deepEqual(costcoOrder(moved.state), ['Fresh eggs ×2', 'Milk']);
    const movedInKeep = await api('/api/lists/refresh', 'POST', {});
    assert.equal(movedInKeep.homeAssistant.pending, 0);
    assert.deepEqual(children.heading, [eggsUid, 'costco-milk']);
    assert.deepEqual(costcoOrder(movedInKeep), ['Fresh eggs ×2', 'Milk']);
    const milk = movedInKeep.items.find(item => item.listId === costco && item.name === 'Milk');
    await api('/api/items/' + added.item.id, 'PATCH', { afterId: milk.id });
    const restoredOrder = await api('/api/lists/refresh', 'POST', {});
    assert.deepEqual(costcoOrder(restoredOrder), ['Milk', 'Fresh eggs ×2']);

    const hiddenRequest = await fetch(app.base + '/api/lists', {
      method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ listId: costco }),
    });
    assert.equal(hiddenRequest.status, 409);
    assert.deepEqual(children.heading, ['costco-milk', eggsUid]);
    const refreshed = await api('/api/lists/refresh', 'POST', {});
    assert.equal(refreshed.lists.some(list => list.id === costco), true);
    await api('/api/items/' + refreshed.items.find(item => item.name === 'Fresh eggs ×2').id, 'DELETE', {});
    await until(state => state.homeAssistant.pending === 0);
    assert.deepEqual(children.heading, ['costco-milk']);
    assert.ok(items.some(item => item.uid === 'loose-eggs'));

    const deletion = await api('/api/lists', 'DELETE', { listId: costco, deleteFromKeep: true });
    assert.equal(deletion.queued, true);
    await until(state => state.homeAssistant.pending === 0 && !state.lists.some(list => list.id === costco));
    assert.deepEqual(items.map(item => item.uid), ['loose-milk', 'loose-eggs', groceriesHeading, 'pantry-heading', 'pantry-rice']);

    const pendingPantry = await api('/api/items', 'POST', { listId: pantry.id, name: 'Unsynced beans' });
    keepEdit = () => {
      items.splice(items.findIndex(item => item.uid === 'pantry-heading'), 2);
      delete children['pantry-heading'];
    };
    const removedInKeep = await api('/api/lists/refresh', 'POST', {});
    assert.equal(removedInKeep.homeAssistant.pending, 0);
    assert.equal(removedInKeep.lists.some(list => list.id === pantry.id), false);
    assert.equal(removedInKeep.items.some(item => item.id === pendingPantry.item.id || item.name === 'Rice'), false);
    assert.deepEqual(items.map(item => item.uid), ['loose-milk', 'loose-eggs', groceriesHeading]);
    const restoredPantry = await api('/api/lists', 'POST', { name: 'Pantry staples' });
    assert.equal(restoredPantry.list.id, pantry.id);
    assert.ok(restoredPantry.state.items.some(item => item.id === pendingPantry.item.id));

    const empty = (await api('/api/lists', 'POST', { name: 'Empty market' })).list;
    const withEmptyStore = await until(state => !state.homeAssistant.pending
      && state.lists.find(list => list.id === empty.id)?.canDeleteFromKeep);
    assert.equal(withEmptyStore.items.some(item => item.listId === empty.id), false);
    assert.equal(items.filter(item => item.summary === 'Empty market').length, 1);
    await api('/api/lists/refresh', 'POST', {});
    assert.equal(items.filter(item => item.summary === 'Empty market').length, 1);

    await api('/api/home-assistant', 'DELETE', { shared: true });
    await app.stop();
    app = undefined;
    app = await startApp(join(directory, 'reinstalled.json'), address, secrets);
    const fresh = await api('/api/state');
    assert.equal(fresh.gemini, 'connected');
    assert.equal(fresh.homeAssistant.configured, true);
    await api('/api/home-assistant', 'PUT', { shared: true, entity });
  } finally {
    await app?.stop();
    await new Promise(resolve => mock.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});
