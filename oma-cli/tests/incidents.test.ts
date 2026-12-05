import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { incidentHistory, incidentJournal, type IncidentInput } from '../src/incidents';
import { serveHostAppManager } from '../src/host-app-manager';

const crash: IncidentInput = { source: 'catalog', target: 'wordpress', app_id: 'wordpress', instance_id: 'instance',
  deployment_id: 'cdc5d2c4-8261-4614-9d1e-cb0375dc0a03', evidence: { reason: 'exited', services: [{ service: 'wordpress', state: 'exited', exit_code: 1 }] } };
const operator = 'a'.repeat(64), inventory = 'b'.repeat(64), incidents = 'c'.repeat(64);
const recoveryKey = 'd'.repeat(64);

async function fixture(use: (path: string) => void | Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'oma-incidents-'));
  try { await use(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('journal preserves one episode across reopen, retry, delivery and recovery', () => fixture(dir => {
  const path = join(dir, 'incidents.sqlite');
  let store = incidentJournal(dir);
  const first = store.record(crash, 100);
  expect(store.record(crash, 200).id).toBe(first.id);
  store.close();
  expect(statSync(path).mode & 0o777).toBe(0o600);
  store = incidentJournal(dir);
  try {
    expect(store.list().incidents).toEqual([expect.objectContaining({ id: first.id, occurrences: 2, delivery: 'pending' })]);
    const pending = store.due(200)!;
    expect(pending.incident.id).toBe(first.id);
    store.retry(pending, 200);
    expect(store.due(201)).toBeNull();
    const attempt = store.due(100_000)!;
    store.delivered(attempt, 't_card', 100_000);
    expect(store.get(first.id)).toMatchObject({ task_id: 't_card', delivery: 'delivered' });
    store.recover(crash, 110_000);
    expect(store.due(110_000)?.incident).toMatchObject({ id: first.id, state: 'recovered', task_id: 't_card' });
    expect(store.record(crash, 120_000).id).not.toBe(first.id);
    const page = store.list({ limit: 1 });
    expect(page.incidents).toHaveLength(1);
    expect(store.list({ cursor: page.next_cursor! }).incidents[0]?.id).toBe(first.id);
    expect(store.list({ state: 'recovered' }).incidents[0]?.id).toBe(first.id);
  } finally { store.close(); }
}));

test('recovery without a delivery attempt does not wake maintenance', () => fixture(dir => {
  const store = incidentJournal(dir);
  try {
    const first = store.record(crash, 100);
    store.recover(crash, 200);
    expect(store.get(first.id)).toMatchObject({ state: 'recovered', delivery: 'skipped' });
    expect(store.due(300)).toBeNull();
  } finally { store.close(); }
}));

test('upgrade refreshes only open delivered projections once, even for identical observations', () => fixture(dir => {
  const old = incidentJournal(dir);
  const closed = old.record({ ...crash, source: 'core' }, 1);
  old.delivered(old.due(1)!, 't_closed', 1);
  old.recover(closed, 2);
  old.delivered(old.due(2)!, 't_closed', 2);
  const active = old.record(crash, 3);
  old.delivered(old.due(3)!, 't_original', 3);
  old.close();
  // The old supervisor used this same journal schema without a projection marker.
  const disk = new Database(join(dir, 'incidents.sqlite'));
  disk.exec('DROP TABLE IF EXISTS incident_projection');
  disk.close();

  const upgraded = incidentJournal(dir);
  try {
    expect(upgraded.record(crash, 3).id).toBe(active.id);
    const refresh = upgraded.due(3);
    expect(refresh?.incident).toMatchObject({ id: active.id, task_id: 't_original', evidence: crash.evidence });
    upgraded.delivered(refresh!, 't_original', 3);
    expect(upgraded.due(100_000)).toBeNull();
  } finally { upgraded.close(); }
  const reopened = incidentJournal(dir);
  try {
    reopened.record(crash, 4);
    expect(reopened.due(100_000)).toBeNull();
    expect(reopened.get(active.id)?.task_id).toBe('t_original');
  } finally { reopened.close(); }
}));

test('offline history reads incident details without creating a journal or contacting the Agent', () => fixture(dir => {
  expect(incidentHistory(dir)).toEqual({ incidents: [], next_cursor: null });
  expect(() => statSync(join(dir, 'incidents.sqlite'))).toThrow();
  const store = incidentJournal(dir);
  const incident = store.record(crash, 100);
  store.close();
  expect(incidentHistory(dir)).toEqual({ incidents: [incident], next_cursor: null });
}));

test('a superseded delivery receipt does not erase the recovery update', () => fixture(dir => {
  const store = incidentJournal(dir);
  try {
    const first = store.record(crash, 100);
    const inFlight = store.due(100)!;
    store.recover(crash, 200);
    store.delivered(inFlight, 't_card', 300);
    expect(store.due(300)?.incident).toMatchObject({ id: first.id, state: 'recovered', task_id: 't_card' });
  } finally { store.close(); }
}));

test('journal refuses symlinks and rejects evidence outside the diagnostic schema', () => fixture(dir => {
  const store = incidentJournal(dir);
  try {
    expect(() => store.record({ ...crash, evidence: { reason: 'bad', env: 'private' } } as unknown as IncidentInput, 100)).toThrow();
    expect(store.list().incidents).toEqual([]);
  } finally { store.close(); }
  symlinkSync(join(dir, 'incidents.sqlite'), join(dir, 'incident-link'));
  const nested = mkdtempSync(join(dir, 'nested-'));
  symlinkSync(join(dir, 'incident-link'), join(nested, 'incidents.sqlite'));
  expect(() => incidentJournal(nested)).toThrow('Unsafe');
}));

test('private incident bridge scopes GETs to its own audience and validates queries', () => fixture(async dir => {
  const store = incidentJournal(dir);
  const first = store.record(crash, 100);
  const server = serveHostAppManager({ port: 0, operatorKey: operator, inventoryKey: inventory,
    incidentReader: { key: incidents, journal: store }, adapter: {
      inventory: async () => ({ instance_id: null, initialized: false, apps: [] }),
      preview: async () => ({ revision: '', steps: [] }), execute: async () => {},
    } });
  const request = (path: string, key: string, method = 'GET') => fetch(`http://127.0.0.1:${server.port}${path}`, {
    method, headers: { authorization: 'Bearer ' + key },
  });
  try {
    expect((await request('/incidents', inventory)).status).toBe(403);
    expect((await request('/incidents', operator)).status).toBe(403);
    expect((await request('/incidents', incidents, 'POST')).status).toBe(403);
    expect((await request('/apps', incidents)).status).toBe(403);
    expect((await request('/incidents?limit=0', incidents)).status).toBe(400);
    expect((await request('/incidents?cursor=bad', incidents)).status).toBe(400);
    expect((await request('/incidents?limit=1&limit=2', incidents)).status).toBe(400);
    expect((await request('/incidents?tls=1', incidents)).status).toBe(400);
    const result = await request('/incidents?limit=1&state=open', incidents);
    expect(result.headers.get('cache-control')).toBe('no-store');
    expect(await result.json()).toEqual({ incidents: [first], next_cursor: null });
    expect(await (await request('/incidents/' + first.id, incidents)).json()).toEqual({ incident: first });
  } finally { await server.close(); store.close(); }
}));

test('only the Maintenance recovery audience can request recovery of an exact incident', () => fixture(async dir => {
  const store = incidentJournal(dir);
  const row = store.record(crash);
  const requests: [string, string][] = [];
  const grant = 'f'.repeat(64);
  const server = serveHostAppManager({ port: 0, operatorKey: operator, inventoryKey: inventory,
    incidentReader: { key: incidents, journal: store },
    incidentRecovery: { key: recoveryKey, recover: async (id, ticket) => { requests.push([id, ticket]); return 'started'; } }, adapter: {
      inventory: async () => ({ instance_id: null, initialized: false, apps: [] }),
      preview: async () => ({ revision: '', steps: [] }), execute: async () => {},
    } });
  const route = `/incidents/${row.id}/recover`;
  const request = (path: string, key: string, method = 'POST', proof?: object) => fetch(`http://127.0.0.1:${server.port}${path}`, {
    method, headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
    body: proof && JSON.stringify(proof),
  });
  try {
    for (const other of [operator, inventory, incidents]) expect((await request(route, other, 'POST', { ticket: grant })).status).toBe(403);
    expect((await request('/apps', recoveryKey, 'GET')).status).toBe(403);
    expect((await request(route, recoveryKey, 'GET')).status).toBe(403);
    expect((await request('/incidents/not-a-uuid/recover', recoveryKey, 'POST', { ticket: grant })).status).toBe(403);
    expect((await request(route, recoveryKey)).status).toBe(403);
    expect((await request(route, recoveryKey, 'POST', { ticket: 'invalid' })).status).toBe(403);
    expect((await request(route, recoveryKey, 'POST', { ticket: grant, task_id: 't_card' })).status).toBe(403);
    expect(requests).toEqual([]);
    expect(await (await request(route, recoveryKey, 'POST', { ticket: grant })).json()).toEqual({ status: 'started' });
    expect(requests).toEqual([[row.id, grant]]);
  } finally { await server.close(); store.close(); }
}));
