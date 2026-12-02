import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { incidentJournal } from '../src/incidents';
import { incidentMonitor } from '../src/incident-monitor';

const app = { appId: 'wordpress', deploymentId: 'cdc5d2c4-8261-4614-9d1e-cb0375dc0a03', services: [] };
async function fixture(use: (journal: ReturnType<typeof incidentJournal>) => void | Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'oma-monitor-'));
  const journal = incidentJournal(dir);
  try { await use(journal); } finally { journal.close(); rmSync(dir, { recursive: true, force: true }); }
}

test('checks debounce a single crash, avoid false recovery on missing observations, and open a new episode after repair', () => fixture(journal => {
  const monitor = incidentMonitor(journal);
  const sample = (state: 'bad' | 'healthy' | 'inactive', at: number) => monitor.observe({ instanceId: 'install', observations: [
    { ...app, state, reason: state === 'bad' ? 'exited' : state },
  ] }, at);
  sample('healthy', 1);
  sample('bad', 30_000);
  sample('healthy', 60_000);
  expect(journal.summary().open).toBe(0);
  sample('bad', 90_000);
  sample('bad', 120_000);
  const first = journal.list().incidents[0]?.id;
  expect(first).toBeDefined();
  sample('healthy', 150_000);
  monitor.observe(null, 180_000);
  sample('healthy', 210_000);
  expect(journal.summary().open).toBe(1);
  sample('healthy', 240_000);
  expect(journal.get(first!)?.state).toBe('recovered');
  sample('inactive', 270_000);
  expect(journal.summary().open).toBe(0);
  sample('bad', 300_000);
  sample('bad', 330_000);
  expect(journal.list().incidents[0]?.id).not.toBe(first);
}));

test('restart deltas identify crash loops even between healthy samples and reset for a replacement container', () => fixture(journal => {
  const monitor = incidentMonitor(journal);
  const sample = (container_id: string, restarts: number, at: number) => monitor.observe({ instanceId: 'install', observations: [
    { ...app, state: 'healthy', reason: 'healthy', services: [{ service: 'main', state: 'running', restarts, container_id }] },
  ] }, at);
  sample('old', 8, 1);
  sample('new', 12, 30_000);
  expect(journal.summary().open).toBe(0);
  sample('new', 13, 60_000);
  sample('new', 15, 90_000);
  const incident = journal.list().incidents[0];
  expect(incident?.evidence.reason).toBe('restart_loop');
  expect(incident?.evidence.services?.[0]).not.toHaveProperty('container_id');
}));

test('delivery failures retain the row and back off rather than losing work', () => fixture(async journal => {
  const monitor = incidentMonitor(journal);
  const input = { ...app, state: 'bad', reason: 'exited' } as const;
  monitor.observe({ instanceId: 'install', observations: [input] }, 1);
  monitor.observe({ instanceId: 'install', observations: [input] }, 30_000);
  let attempted = 0;
  const publish = async () => { if (++attempted === 1) throw new Error('private failure'); return 't_card'; };
  await monitor.deliver(publish, 30_000);
  expect(journal.summary().pending).toBe(1);
  await monitor.deliver(publish, 30_001);
  expect(attempted).toBe(1);
  await monitor.deliver(publish, 100_000);
  expect(journal.list().incidents[0]?.task_id).toBe('t_card');
}));
