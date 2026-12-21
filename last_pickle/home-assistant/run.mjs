import { readFile } from 'node:fs/promises';
import { isTodoEntity } from '../home-assistant.mjs';

const options = JSON.parse(await readFile('/data/options.json', 'utf8'));
const entity = options.todo_entity || '';
if (entity && !isTodoEntity(entity)) throw new Error('The app configuration needs a Home Assistant to-do entity ID.');
if (!process.env.SUPERVISOR_TOKEN) throw new Error('The Home Assistant Supervisor did not supply its API token.');

Object.assign(process.env, {
  HOST: '0.0.0.0',
  PORT: '8099',
  PANTRY_DATA_FILE: '/data/last-pickle.json',
  PANTRY_HA_INGRESS: '1',
  PANTRY_HA_URL: 'http://supervisor/core/',
  PANTRY_HA_TOKEN: process.env.SUPERVISOR_TOKEN,
  PANTRY_HA_ENTITY: entity,
});

await import('../server.mjs');
