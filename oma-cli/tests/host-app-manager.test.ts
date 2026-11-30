import { expect, test } from 'bun:test';
import { serveHostAppManager, type AppManagerBackend } from '../src/host-app-manager';

const operator = 'a'.repeat(64), reader = 'b'.repeat(64);
const uninitialized = { instance_id: null, initialized: false, apps: [] };
const init = { action: 'init' };
const backend = (patch: Partial<AppManagerBackend> = {}): AppManagerBackend => ({
  inventory: async () => uninitialized,
  preview: async () => ({ steps: ['Initialize'], revision: 'baseline' }),
  execute: async () => {}, ...patch,
});
async function withBridge(use: (request: (path: string, key?: string, body?: unknown) => Promise<Response>) => Promise<void>, adapter = backend(), now?: () => number) {
  const server = serveHostAppManager({ port: 0, operatorKey: operator, inventoryKey: reader, adapter, now });
  try {
    expect(server.hostname).toBe('127.0.0.1');
    await use((path, key, body) => fetch(`http://127.0.0.1:${server.port}${path}`, {
      headers: { ...(key ? { Authorization: 'Bearer ' + key } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      ...(body !== undefined ? { method: 'POST', body: JSON.stringify(body) } : {}),
    }));
  } finally { await server.close(); }
}

test('auth takes precedence and the inventory key can only read inventory', async () => {
  let reads = 0;
  await withBridge(async request => {
    expect((await request('/apps')).status).toBe(401);
    expect((await request('/apps', 'wrong')).status).toBe(401);
    expect((await request('/apps/plan', undefined, {})).status).toBe(401);
    expect((await request('/apps/plan', reader, init)).status).toBe(403);
    expect((await request('/apps/operations', reader, { plan_id: 'a'.repeat(32) })).status).toBe(403);
    expect((await request('/apps/operations/' + 'a'.repeat(32), reader)).status).toBe(403);
    expect(reads).toBe(0);
    expect(await (await request('/apps', reader)).json()).toEqual(uninitialized);
    expect(await (await request('/apps', operator)).json()).toEqual(uninitialized);
  }, backend({ inventory: async () => { reads++; return uninitialized; } }));
});

test('bounded typed plan inputs do not reach the adapter and unavailable inventory is distinct', async () => {
  let plans = 0;
  await withBridge(async request => {
    for (const input of [{ ...init, home: '/other' }, { action: 'remove', app_id: 'app', deployment_id: 'opaque', force: true },
      { action: 'install', app_id: '../../other' }, { action: 'start', app_id: 'wordpress' },
      { action: 'rename', app_id: 'wordpress', deployment_id: 'opaque', deployment_name: '\n' }]) {
      expect((await request('/apps/plan', operator, input)).status).toBe(400);
    }
    expect((await request('/apps/plan', operator, { payload: 'a'.repeat(20_000) })).status).toBe(413);
    const unavailable = await request('/apps', reader);
    expect(unavailable.status).toBe(503);
    expect(await unavailable.text()).not.toContain('bootstrap-secret');
    expect(plans).toBe(0);
  }, backend({ inventory: async () => { throw new Error('bootstrap-secret'); }, preview: async () => { plans++; throw new Error(); } }));
});

async function until(check: () => Promise<any>, state: string) {
  for (let i = 0; i < 150; i++) {
    const result = await check();
    if (result.status === state) return result;
    await Bun.sleep(5);
  }
  throw new Error(`Operation did not reach ${state}`);
}

test('confirmation is idempotent with observable queued, running and terminal states', async () => {
  const hold = Promise.withResolvers<void>();
  let runs = 0;
  try {
    await withBridge(async request => {
      const { plan_id, steps } = await (await request('/apps/plan', operator, init)).json();
      expect(steps).toEqual(['Initialize']);
      const confirm = () => request('/apps/operations', operator, { plan_id });
      const accepted = await confirm();
      expect(accepted.status).toBe(202);
      const queued = await accepted.json();
      expect(queued.status).toBe('queued');
      const poll = async () => (await request(`/apps/operations/${queued.operation_id}`, operator)).json();
      await until(poll, 'running');
      expect((await (await confirm()).json()).operation_id).toBe(queued.operation_id);
      hold.resolve();
      expect(await until(poll, 'succeeded')).toEqual({ operation_id: queued.operation_id, status: 'succeeded' });
      expect((await (await confirm()).json()).operation_id).toBe(queued.operation_id);
      expect(runs).toBe(1);
    }, backend({ execute: async () => { runs++; await hold.promise; } }));
  } finally { hold.resolve(); }
});

test('expired and foreign plans are refused; changed revisions and mutation errors stay private', async () => {
  let now = 0, rev = 'old', runs = 0;
  await withBridge(async request => {
    const plan = async () => (await (await request('/apps/plan', operator, init)).json()).plan_id;
    const confirm = (plan_id: string) => request('/apps/operations', operator, { plan_id });
    expect((await confirm('a'.repeat(32))).status).toBe(404);
    const expired = await plan();
    now += 300_001;
    expect((await confirm(expired)).status).toBe(404);
    const stale = await plan();
    rev = 'new';
    const failure = async (id: string) => {
      const { operation_id } = await (await confirm(id)).json();
      return until(async () => (await request(`/apps/operations/${operation_id}`, operator)).json(), 'failed');
    };
    expect((await failure(stale)).error).toMatch(/stale/i);
    expect(runs).toBe(0);
    expect((await failure(await plan())).error).not.toContain('private-message');
    expect(runs).toBe(1);
  }, backend({ preview: async () => ({ steps: ['Initialize'], revision: rev }),
    execute: async () => { runs++; throw new Error('private-message'); } }), () => now);
});
