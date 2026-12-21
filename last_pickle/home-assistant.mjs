const entityPattern = /^todo\.[a-z0-9_]{1,150}$/;
export const isTodoEntity = value => typeof value === 'string' && entityPattern.test(value);
export const undoWindow = 15_000;

const titleKey = value => typeof value === 'string' ? value.trim().replace(/\s+/gu, ' ').toLowerCase() : '';

export function createHomeAssistant({ address, token, send = fetch }) {
  if (!address || !token) return null;
  const base = new URL(address);
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
    throw new Error('PANTRY_HA_URL must be a Home Assistant base URL.');
  }
  base.pathname = base.pathname.replace(/\/*$/, '/');

  async function action(name, entity, data = {}, returnsData = false) {
    const url = new URL(`api/services/todo/${name}${returnsData ? '?return_response' : ''}`, base);
    let response;
    try {
      response = await send(url, {
        method: 'POST', redirect: 'manual',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ entity_id: entity, ...data }),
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

  return {
    async items(entity) {
      const response = await action('get_items', entity, {}, true);
      const body = await response.json().catch(() => null);
      const items = body?.service_response?.[entity]?.items;
      if (!Array.isArray(items)) throw new Error('Home Assistant did not return the selected to-do list.');
      return items;
    },
    async append(entity, name) {
      await action('add_item', entity, { item: name });
    },
  };
}

function sameTitle(items, name) {
  return items.filter(item => titleKey(item.summary) === titleKey(name));
}

export async function sendToHomeAssistant(job, client, recordBaseline, stillQueued) {
  let items = sameTitle(await client.items(job.entity), job.name);
  if (items.some(item => item.status === 'needs_action')) return;
  if (job.baseline && items.some(item => item.uid && !job.baseline.includes(item.uid))) return;

  const baseline = job.baseline || items.map(item => item.uid).filter(Boolean);
  if (!job.baseline && !(await recordBaseline(baseline))) return;
  if (!stillQueued()) return;
  await client.append(job.entity, job.name);
  items = sameTitle(await client.items(job.entity), job.name);
  if (items.some(item => item.status === 'needs_action' || (item.uid && !baseline.includes(item.uid)))) return;
  throw new Error('Home Assistant has not confirmed the item yet.');
}
