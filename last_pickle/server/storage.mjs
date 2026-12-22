import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export async function writeSecret(file, content) {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.next`;
  try {
    await writeFile(temporary, content, { mode: 0o600, flag: 'wx' });
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function migrateSecrets(dataFile, secretsFile) {
  if (secretsFile === dataFile) return;
  for (const suffix of ['home-assistant', 'gemini']) {
    const legacy = `${dataFile}.${suffix}`;
    const target = `${secretsFile}.${suffix}`;
    const saved = await readFile(legacy).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (!saved) continue;
    try {
      await stat(target);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      await writeSecret(target, saved);
    }
    await rm(legacy);
  }
}

export function createStore(dataFile, initialState) {
  let state = initialState;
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

  return { get state() { return state; }, mutate };
}
