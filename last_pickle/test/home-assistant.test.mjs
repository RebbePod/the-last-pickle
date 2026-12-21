import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { createHomeAssistant, sendToHomeAssistant } from '../home-assistant.mjs';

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

async function startApp(file, address) {
  const app = spawn(process.execPath, ['server.mjs', '--demo'], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: '0', PANTRY_DATA_FILE: file, PANTRY_HA_URL: address, PANTRY_HA_TOKEN: '' },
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
