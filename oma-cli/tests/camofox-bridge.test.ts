import { expect, test } from 'bun:test';
import { serveHostAppManager, type CamofoxControl } from '../src/host-app-manager';

const operator = 'a'.repeat(64), inventory = 'b'.repeat(64), provisioner = 'c'.repeat(64);
const unwanted = async () => { throw new Error('Camofox does not require an initialized app catalog'); };

async function fixture(camofox: CamofoxControl | undefined, check: (request: (path: string, key?: string, body?: object) => Promise<Response>) => Promise<void>) {
  const bridge = serveHostAppManager({ port: 0, operatorKey: operator, inventoryKey: inventory, provisionKey: provisioner,
    adapter: { inventory: unwanted, preview: unwanted, execute: unwanted }, camofox });
  try {
    await check((path, key, body) => fetch(`http://127.0.0.1:${bridge.port}/apps${path}`, {
      headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body && { method: 'POST', body: JSON.stringify(body) }),
    }));
  } finally { await bridge.close(); }
}

async function until<T>(check: () => Promise<T>, ready: (state: T) => boolean) {
  const deadline = performance.now() + 3000;
  do {
    const state = await check();
    if (ready(state)) return state;
    await Bun.sleep(10);
  } while (performance.now() < deadline);
  throw new Error('Timed out waiting for the Camofox operation');
}

test('operator can enable and disable Camofox with observable progress and idempotent confirmation', async () => {
  let enabled = false;
  const syncing = Promise.withResolvers<void>();
  const changes: boolean[] = [];
  await fixture({
    async status() { return { enabled, running: enabled, healthy: enabled, ignored: 'private value' }; },
    async set(next, expected, report) {
      expect(expected).toBe(enabled);
      changes.push(next);
      report({ stage: 'syncing_agent_profiles', status: 'running' });
      if (next) await syncing.promise;
      enabled = next;
      report({ stage: 'syncing_agent_profiles', status: 'succeeded' });
    },
  }, async request => {
    const status = async () => (await request('/camofox', operator)).json();
    async function plan(next: boolean) {
      const response = await request('/plan', operator, { action: 'camofox', enabled: next });
      expect(response.status).toBe(200);
      return (await response.json()).plan_id;
    }
    async function confirm(plan_id: string) {
      const response = await request('/operations', operator, { plan_id });
      expect(response.status).toBe(202);
      return (await response.json()).operation_id;
    }
    const receipt = async (id: string) => (await request(`/operations/${id}`, operator)).json();
    expect((await request('/camofox')).status).toBe(401);
    for (const key of [inventory, provisioner]) {
      expect((await request('/camofox', key)).status).toBe(403);
      expect((await request('/plan', key, { action: 'camofox', enabled: true })).status).toBe(403);
    }
    expect((await request('/plan', operator, { action: 'camofox', enabled: 'true' })).status).toBe(400);
    expect(await status()).toEqual({ enabled: false, running: false, healthy: false });
    const first = await plan(true);
    const stale = await plan(true);
    const id = await confirm(first);
    try {
      expect(await confirm(first)).toBe(id);
      const pending = await until(() => receipt(id), (state) => state.progress?.length > 0);
      expect(pending.status).toBe('running');
      expect(pending.progress).toEqual([{ stage: 'syncing_agent_profiles', status: 'running' }]);
      expect((await status()).enabled).toBe(false);
    } finally { syncing.resolve(); }
    await until(() => receipt(id), (state) => state.status === 'succeeded');
    expect(await status()).toEqual({ enabled: true, running: true, healthy: true });
    const staleId = await confirm(stale);
    const refused = await until(() => receipt(staleId), state => state.status === 'failed');
    expect(refused.error).toContain('stale');
    const disableId = await confirm(await plan(false));
    await until(() => receipt(disableId), state => state.status === 'succeeded');
    expect((await status()).enabled).toBe(false);
    expect(changes).toEqual([true, false]);
  });
});

test('older or unsupported hosts do not report Camofox as disabled', async () => {
  await fixture(undefined, async request => {
    expect((await request('/camofox', operator)).status).toBe(404);
    expect((await request('/plan', operator, { action: 'camofox', enabled: true })).status).toBe(404);
  });
});
