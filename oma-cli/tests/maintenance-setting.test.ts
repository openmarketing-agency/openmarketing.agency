import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serveHostAppManager, type AppManagerBackend } from '../src/host-app-manager';
import { maintenanceEnabled, readMaintenanceSetting, setMaintenanceEnabled } from '../src/maintenance-setting';

const operator = 'a'.repeat(64), reader = 'b'.repeat(64);
const backend: AppManagerBackend = {
  inventory: async () => ({ instance_id: null, initialized: false, apps: [] }),
  preview: async () => ({ steps: [], revision: 'baseline' }), execute: async () => {},
};
async function withOma(use: (oma: string) => Promise<void>) {
  const oma = await mkdtemp(join(tmpdir(), 'oma-maintenance-'));
  try { await use(oma); } finally { await rm(oma, { recursive: true, force: true }); }
}

test('Maintenance is disabled by default and persists a private operator choice', () => withOma(async oma => {
  expect(readMaintenanceSetting(oma)).toEqual({ enabled: false });
  expect(await setMaintenanceEnabled(oma, true)).toEqual({ enabled: true });
  expect(readMaintenanceSetting(oma)).toEqual({ enabled: true });
  expect((await stat(join(oma, 'maintenance.json'))).mode & 0o777).toBe(0o600);
  await setMaintenanceEnabled(oma, false);
  expect(JSON.parse(await readFile(join(oma, 'maintenance.json'), 'utf8'))).toEqual({ enabled: false });
}));

test('an unsafe or invalid Maintenance setting is refused, and the supervisor treats it as disabled', () => withOma(async oma => {
  const file = join(oma, 'maintenance.json');
  await writeFile(file, '{"enabled": true}', { mode: 0o644 });
  expect(() => readMaintenanceSetting(oma)).toThrow('Unsafe Maintenance setting.');
  expect(maintenanceEnabled(oma)).toBe(false);
  await rm(file);
  await writeFile(file, '{"enabled": "yes"}', { mode: 0o600 });
  expect(() => readMaintenanceSetting(oma)).toThrow('Invalid Maintenance setting.');
  expect(maintenanceEnabled(oma)).toBe(false);
}));

test('the host bridge reads and switches Maintenance only with the operator credential', () => withOma(async oma => {
  const server = serveHostAppManager({ port: 0, operatorKey: operator, inventoryKey: reader, adapter: backend,
    maintenance: { status: async () => readMaintenanceSetting(oma), set: enabled => setMaintenanceEnabled(oma, enabled) } });
  const request = (body?: unknown, key = operator) => fetch(`http://127.0.0.1:${server.port}/maintenance`, {
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    ...(body !== undefined ? { method: 'POST', body: JSON.stringify(body) } : {}),
  });
  try {
    expect((await request(undefined, reader)).status).toBe(403);
    expect(await (await request()).json()).toEqual({ enabled: false });
    expect((await request({ enabled: 'true' })).status).toBe(400);
    expect((await request({ enabled: true, extra: 1 })).status).toBe(400);
    expect((await request({ enabled: true }, reader)).status).toBe(403);
    expect(await (await request({ enabled: true })).json()).toEqual({ enabled: true });
    expect(readMaintenanceSetting(oma)).toEqual({ enabled: true });
  } finally { await server.close(); }
}));
