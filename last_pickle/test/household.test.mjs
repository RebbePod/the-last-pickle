import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

const accessKey = 'test-household-access-key';

async function startHousehold(file, { demo = false } = {}) {
  const processEnv = {
    ...process.env, HOST: '127.0.0.1', PORT: '0', PANTRY_DATA_FILE: file, PANTRY_ACCESS_KEY: accessKey,
  };
  const server = spawn(process.execPath, ['server.mjs', ...(demo ? ['--demo'] : [])], { env: processEnv });
  let base;
  try {
    const line = await Promise.race([
      once(server.stdout, 'data').then(([data]) => String(data)),
      once(server, 'exit').then(([code]) => { throw new Error(`Test server exited with code ${code}`); }),
    ]);
    base = `http://${line.trim().split(' ').at(-1)}`;
  } catch (error) {
    server.kill();
    throw error;
  }

  async function signIn() {
    const response = await fetch(`${base}/api/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: accessKey }),
    });
    assert.equal(response.status, 200);
    const cookie = response.headers.get('set-cookie').split(';')[0];
    return (path, { method = 'GET', body } = {}) => fetch(`${base}${path}`, {
      method,
      headers: { Cookie: cookie, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  async function stop() {
    const stopped = once(server, 'exit');
    server.kill();
    await stopped;
  }

  return { base, signIn, stop };
}

test('shared lists deduplicate simultaneous scans and remember barcode names after restart', { timeout: 12000 }, async () => {
  await mkdir('data', { recursive: true });
  const directory = await mkdtemp(join('data', 'test-'));
  const file = join(directory, 'household.json');
  let household;
  try {
    household = await startHousehold(file);
    const locked = await fetch(`${household.base}/api/state`);
    assert.equal(locked.status, 401);
    assert.equal((await locked.json()).code, 'household_key_required');
    const pantryPhone = await household.signIn();
    const shoppingPhone = await household.signIn();
    const updatePreferences = body => pantryPhone('/api/preferences', { method: 'PATCH', body });
    assert.equal((await updatePreferences({ values: { voice: 'yes' } })).status, 400);
    const seed = await updatePreferences({ values: { autoAddSeconds: 2.5, voice: true }, ifMissing: true });
    assert.equal(seed.status, 200);
    assert.equal((await updatePreferences({ values: { voice: false, awake: false }, ifMissing: true })).status, 200);
    const secondDevice = await (await shoppingPhone('/api/state')).json();
    assert.deepEqual(secondDevice.preferences.values, { autoAddSeconds: 2.5, voice: true, awake: false });
    assert.equal((await updatePreferences({ values: { autoAddSeconds: 0 } })).status, 200);
    const body = { name: 'Oat milk', brand: 'Oatly', source: 'barcode', listId: 'groceries', code: '012345678905' };
    const additions = await Promise.all([pantryPhone, shoppingPhone].map(async device => {
      const response = await device('/api/items', { method: 'POST', body });
      assert.equal(response.status, 200);
      return response.json();
    }));
    assert.equal(additions.filter(addition => addition.duplicate).length, 1);
    assert.equal(additions[0].item.id, additions[1].item.id);
    const item = additions[0].item;
    const separateList = await shoppingPhone('/api/items', { method: 'POST', body: { ...body, listId: 'costco' } });
    assert.equal((await separateList.json()).duplicate, false);
    const pickedUp = await shoppingPhone(`/api/items/${item.id}`, { method: 'PATCH', body: { checked: true } });
    assert.equal(pickedUp.status, 200);
    assert.equal((await pickedUp.json()).item.checked, true);
    const shared = await (await pantryPhone('/api/state')).json();
    assert.equal(shared.items.find(entry => entry.id === item.id).checked, true);
    const renameStore = name => pantryPhone('/api/lists', { method: 'PATCH', body: { listId: 'groceries', name } });
    assert.equal((await renameStore('COSTCO')).status, 409);
    const renamedStore = await (await renameStore('  Weekly   groceries  ')).json();
    assert.deepEqual(renamedStore.list, { id: 'groceries', name: 'Weekly groceries' });
    await household.stop();
    household = undefined;

    household = await startHousehold(file);
    const afterRestart = await household.signIn();
    const persisted = await (await afterRestart('/api/state')).json();
    assert.deepEqual(persisted.preferences.values, { autoAddSeconds: 0, voice: true, awake: false });
    assert.equal(persisted.items.length, 2);
    assert.equal(persisted.lists.find(list => list.id === item.listId).name, 'Weekly groceries');
    assert.equal(persisted.items.find(entry => entry.id === item.id).checked, true);
    assert.equal(persisted.items.find(entry => entry.id === item.id).brand, 'Oatly');
    const remembered = await (await afterRestart(`/api/products/${body.code}`)).json();
    assert.deepEqual(remembered, { name: 'Oat milk', brand: 'Oatly' });

    const detailed = await (await afterRestart('/api/items', { method: 'POST', body: { ...body, listId: 'costco', detail: '  ×2  ' } })).json();
    assert.equal(detailed.item.name, 'Oat milk ×2');
    assert.equal(detailed.duplicate, false);
    const again = await (await afterRestart('/api/items', { method: 'POST', body: { ...body, listId: 'costco', detail: '×2' } })).json();
    assert.equal(again.duplicate, true);
    const lookup = await (await afterRestart(`/api/products/${body.code}`)).json();
    assert.deepEqual(lookup, { name: 'Oat milk', brand: 'Oatly' });
    const edited = await (await afterRestart(`/api/items/${item.id}`, {
      method: 'PATCH', body: { name: 'Soy milk', detail: '500 ml' },
    })).json();
    assert.equal(edited.item.name, 'Soy milk 500 ml');
    assert.equal(edited.item.checked, true);
  } finally {
    await household?.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test('a barcode scan saves the raw code even when no item is added', async () => {
  await mkdir('data', { recursive: true });
  const directory = await mkdtemp(join('data', 'test-barcode-'));
  const file = join(directory, 'household.json');
  const code = '012345678905';
  const url = `/api/products/${code}`;
  let household;
  try {
    household = await startHousehold(file, { demo: true });
    assert.equal((await fetch(household.base + url, { method: 'POST' })).status, 401);
    let phone = await household.signIn();
    const scans = await Promise.all([phone(url, { method: 'POST' }), phone(url, { method: 'POST' })]);
    for (const response of scans) {
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { lookupInBrowser: true });
    }
    await household.stop();
    household = undefined;
    const saved = JSON.parse(await readFile(file, 'utf8'));
    assert.deepEqual(saved.catalog, { [code]: { code } });
    assert.ok(saved.items.every(item => item.code !== code));

    household = await startHousehold(file, { demo: true });
    phone = await household.signIn();
    const response = await phone('/api/items', { method: 'POST', body: {
      code, name: 'Unsweetened oat milk', listId: 'groceries', source: 'barcode',
    } });
    assert.equal((await response.json()).item.code, code);
    assert.deepEqual(await (await phone(url)).json(), { name: 'Unsweetened oat milk' });
  } finally {
    await household?.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test('developer diagnostics omit private values and clearing saved data preserves shopping items', async () => {
  await mkdir('data', { recursive: true });
  const directory = await mkdtemp(join('data', 'test-developer-'));
  let household;
  try {
    household = await startHousehold(join(directory, 'household.json'), { demo: true });
    assert.equal((await fetch(household.base + '/api/developer')).status, 401);
    const phone = await household.signIn();
    const call = async (path, method, body) => {
      const response = await phone(path, { method, body });
      assert.equal(response.status, 200);
      return response.json();
    };
    const { list } = await call('/api/lists', 'POST', { name: 'Walmart', logo: null });
    const code = '012345678905';
    const name = 'Private test item';
    await call(`/api/products/${code}`, 'POST');
    const { item } = await call('/api/items', 'POST', { name, code, listId: list.id });
    await call('/api/walmart/match', 'PUT', { itemId: item.id, url: 'https://www.walmart.com/ip/98765' });
    const diagnostics = await call('/api/developer');
    assert.equal(diagnostics.barcodes, 1);
    assert.equal(diagnostics.walmartMatches, 1);
    assert.ok(diagnostics.activity.some(event => event.message === 'Barcode lookup · HTTP 200'));
    for (const value of [name, code, item.id, '98765', accessKey]) {
      assert.ok(!JSON.stringify(diagnostics).includes(value));
    }
    assert.equal((await call('/api/developer/barcodes?q=private')).entries[0].code, code);
    await call(`/api/developer/barcodes/${code}`, 'PUT', {
      name: 'Catalog name', brand: 'Catalog brand', walmartUrl: 'https://www.walmart.com/ip/76543',
    });
    const updated = (await call('/api/developer/barcodes?q=catalog+brand')).entries[0];
    assert.deepEqual(updated, { code, name: 'Catalog name', brand: 'Catalog brand', walmartItemId: '76543' });
    assert.deepEqual(await call(`/api/products/${code}`), { name: 'Catalog name', brand: 'Catalog brand' });

    const removalCodes = ['098765432109', '000000123456'];
    for (const scanned of removalCodes) await call(`/api/products/${scanned}`, 'POST');
    const deleted = await call('/api/developer/barcodes', 'DELETE', {
      codes: [...removalCodes, removalCodes[0]], confirmation: 'CLEAR',
    });
    assert.equal(deleted.removed, 2);
    assert.equal((await call('/api/developer/barcodes')).total, 1);
    const clear = body => phone('/api/developer/clear', { method: 'POST', body });
    assert.equal((await clear({ target: 'barcodes' })).status, 400);
    const { diagnostics: after, state } = await call('/api/developer/clear', 'POST', { target: 'barcodes', confirmation: 'CLEAR' });
    assert.equal(after.barcodes, 0);
    assert.equal(after.walmartMatches, 1);
    assert.equal(state.items.find(entry => entry.id === item.id).code, code);
    const cleared = await call('/api/developer/clear', 'POST', { target: 'walmart', confirmation: 'CLEAR' });
    assert.equal(cleared.diagnostics.walmartMatches, 0);
    assert.equal(cleared.state.items.find(entry => entry.id === item.id).name, name);
    assert.deepEqual((await call('/api/developer/clear', 'POST', { target: 'activity', confirmation: 'CLEAR' })).diagnostics.activity, []);
  } finally {
    await household?.stop();
    await rm(directory, { recursive: true, force: true });
  }
});
