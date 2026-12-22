import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { isTodoEntity } from '../home-assistant.mjs';

const options = JSON.parse(await readFile('/data/options.json', 'utf8'));
const entity = options.todo_entity || '';
if (entity && !isTodoEntity(entity)) throw new Error('The app configuration needs a Home Assistant to-do entity ID.');
if (!process.env.SUPERVISOR_TOKEN) throw new Error('The Home Assistant Supervisor did not supply its API token.');

Object.assign(process.env, {
  HOST: '0.0.0.0',
  PORT: '8099',
  PANTRY_DATA_FILE: '/data/last-pickle.json',
  PANTRY_SECRETS_FILE: '/config/.last-pickle',
  PANTRY_VISION_MODEL_DIR: '/data/models/clip',
  PANTRY_DISABLE_LOCAL_VISION: options.local_photo_recognition === false ? '1' : '0',
  PANTRY_HA_INGRESS: '1',
  PANTRY_HA_URL: 'http://supervisor/core/',
  PANTRY_HA_TOKEN: process.env.SUPERVISOR_TOKEN,
  PANTRY_HA_ENTITY: entity,
  PANTRY_KEEP_SYNC_MINUTES: String(options.keep_sync_interval_minutes ?? 1),
});

await import('../server.mjs');

if (options.local_photo_recognition !== false) {
  const script = fileURLToPath(new URL('../scripts/download-vision.mjs', import.meta.url));
  const modelSetup = spawn(process.execPath, ['--use-env-proxy', '--use-system-ca', script], { stdio: 'inherit' });
  modelSetup.once('error', () => console.error('Could not start local photo model setup. Barcode and label scanning remain available.'));
  modelSetup.once('exit', code => {
    if (code) console.error('Local photo model setup failed. Barcode and label scanning remain available.');
  });
}
