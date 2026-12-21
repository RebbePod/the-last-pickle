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

test('the configured Keep queue survives a restart and Undo cancels an unsent item', { timeout: 12000 }, async () => {
  await mkdir('data', { recursive: true });
  const directory = await mkdtemp(join('data', 'ha-test-'));
  const file = join(directory, 'pantry.json');
  const todoItems = [];
  const mock = createServer(async (request, response) => {
    if (request.headers.authorization !== `Bearer ${token}`) {
      response.writeHead(401);
      return response.end('Unauthorized');
    }
    const chunks = [];
    for await (const part of request) chunks.push(part);
    const body = JSON.parse(Buffer.concat(chunks));
    assert.equal(body.entity_id, entity);
    response.setHeader('Content-Type', 'application/json');
    if (request.url.startsWith('/api/services/todo/add_item')) {
      todoItems.push({ summary: body.item, status: 'needs_action', uid: String(todoItems.length + 1) });
      return response.end('[]');
    }
    return response.end(JSON.stringify({ service_response: { [entity]: { items: todoItems } } }));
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
    const linked = await api('/api/home-assistant', 'PUT', { entity, token });
    assert.equal(linked.homeAssistant.entity, entity);
    const foreground = { listId: 'groceries', source: 'manual' };
    const swapped = await api('/api/items', 'POST', { ...foreground, name: 'Undo me' });
    await api(`/api/items/${swapped.item.id}`, 'DELETE', {});
    const added = await api('/api/items', 'POST', { ...foreground, name: 'Test eggs' });
    assert.equal(added.state.homeAssistant.pending, 1);
    assert.deepEqual(todoItems, []);
    await app.stop();
    app = undefined;
    const saved = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(saved.haQueue.length, 1);
    saved.haQueue[0].readyAt = 0;
    await writeFile(file, JSON.stringify(saved));

    app = await startApp(file, address);
    for (let attempt = 0; attempt < 20; attempt++) {
      if ((await api('/api/state')).homeAssistant.pending === 0) break;
      await sleep(200);
    }
    assert.equal((await api('/api/state')).homeAssistant.pending, 0);
    assert.deepEqual(todoItems.map(item => item.summary), ['Test eggs']);
  } finally {
    await app?.stop();
    await new Promise(resolve => mock.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});
