import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { incidentJournal } from '../src/incidents';
import { incidentMonitor } from '../src/incident-monitor';
import { readCatalogHealth, recoverCatalogContainers, type RecoveryAuthorization } from '../src/catalog-health';
import { catalogFixture, containerId } from './fixtures/catalog-runtime';

const app = { appId: 'wordpress', deploymentId: 'cdc5d2c4-8261-4614-9d1e-cb0375dc0a03', services: [] };
const healthyCore = { gateway: true, kanban: true, workspace: true };
const authorize: RecoveryAuthorization = async (_incident, dispatch) => dispatch();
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

test('native API incidents are debounced per service, handed to Maintenance, and recovered only after two healthy probes', () => fixture(async journal => {
  const monitor = incidentMonitor(journal);
  const kanbanDown = { ...healthyCore, kanban: false };
  monitor.observeCore({ ...healthyCore, gateway: false }, 1);
  monitor.observeCore(kanbanDown, 30_000);
  expect(journal.list().incidents).toEqual([]);
  monitor.observeCore(kanbanDown, 60_000);
  const [opened] = journal.list().incidents;
  expect(opened).toMatchObject({ source: 'core', target: 'kanban', state: 'open', delivery: 'pending', evidence: { reason: 'unhealthy' } });
  await monitor.deliver(async incident => {
    expect(incident.id).toBe(opened.id);
    return 't_maintenance';
  }, 60_000);
  monitor.observeCore(kanbanDown, 90_000);
  expect(journal.list().incidents.map(({ id, task_id }) => ({ id, task_id }))).toEqual([{ id: opened.id, task_id: 't_maintenance' }]);
  expect(journal.summary().pending).toBe(0);
  monitor.observeCore(healthyCore, 120_000);
  monitor.observeCore(null, 150_000);
  monitor.observeCore(healthyCore, 180_000);
  expect(journal.get(opened.id)?.state).toBe('open');
  monitor.observeCore(healthyCore, 210_000);
  expect(journal.get(opened.id)?.state).toBe('recovered');
  expect(journal.due(210_000)?.incident).toMatchObject({ id: opened.id, state: 'recovered', task_id: 't_maintenance' });
}));

test('with Maintenance disabled the scan still records incidents but delivers nothing until it is enabled', () => fixture(async journal => {
  const monitor = incidentMonitor(journal);
  const gatewayDown = { ...healthyCore, gateway: false };
  monitor.observeCore(gatewayDown, 1);
  let published = 0;
  const scan = (delivering: boolean, signal: AbortSignal) => monitor.run({ signal, blocked: () => false, delivering: () => delivering,
    async probe() { return null; },
    async probeCore() { return gatewayDown; },
    async publish() { published++; return 't_gateway'; },
  });
  const quiet = new AbortController();
  setTimeout(() => quiet.abort(), 200);
  await scan(false, quiet.signal);
  expect(published).toBe(0);
  expect(journal.list().incidents).toEqual([expect.objectContaining({ target: 'gateway', state: 'open', delivery: 'pending', task_id: null })]);
  const enabled = new AbortController();
  setTimeout(() => enabled.abort(), 200);
  await scan(true, enabled.signal);
  expect(published).toBe(1);
  expect(journal.list().incidents).toEqual([expect.objectContaining({ target: 'gateway', task_id: 't_gateway' })]);
}));

test('the scheduled scan can record and deliver a native API outage even when the catalog probe fails', () => fixture(async journal => {
  const monitor = incidentMonitor(journal);
  const gatewayDown = { ...healthyCore, gateway: false };
  monitor.observeCore(gatewayDown, 1);
  const stop = new AbortController();
  const calls: string[] = [];
  await monitor.run({ signal: AbortSignal.any([stop.signal, AbortSignal.timeout(1_000)]), blocked: () => false,
    async probe() { calls.push('catalog'); throw new Error('Docker unreachable'); },
    async probeCore() { calls.push('core'); return gatewayDown; },
    async publish() { stop.abort(); return 't_gateway'; },
  });
  expect(calls.sort()).toEqual(['catalog', 'core']);
  expect(journal.list().incidents).toEqual([expect.objectContaining({ target: 'gateway', state: 'open', task_id: 't_gateway' })]);
}));

for (const exit_code of [0, 137]) {
  test(`restores WordPress after exit ${exit_code} without touching the healthy database or ingress`, () => catalogFixture(async ({ oma, ctx, docker, configure, install, setScenario, calls }) => {
    await configure();
    await install('wordpress');
    await install('traefik');
    const project = ctx.appProject('wordpress'), ingress = ctx.appProject('traefik');
    const wordpress = { app: 'wordpress', project, service: 'wordpress', container_id: containerId(1) };
    await setScenario({ services: { [project]: ['wordpress', 'db'], [ingress]: ['traefik'] }, containers: [
      { ...wordpress, state: 'exited', exit_code },
      { ...wordpress, service: 'db', container_id: containerId(2), state: 'running', health: 'healthy' },
      { app: 'traefik', project: ingress, service: 'traefik', container_id: containerId(3), state: 'running', health: 'healthy' },
      { ...wordpress, container_id: containerId(4), oneOff: true, state: 'exited' },
    ] });
    const journal = incidentJournal(oma);
    try {
      const monitor = incidentMonitor(journal);
      const sample = await readCatalogHealth(oma, docker);
      monitor.observe(sample, 1);
      monitor.observe(sample, 30_000);
      const [incident] = journal.list().incidents;
      expect(incident?.state).toBe('open');
      let runCurrent = true;
      const recover = () => recoverCatalogContainers(oma, incident!.id, journal, { docker,
        authorize: async (_incident, attempt) => runCurrent ? attempt() : 'refused' });
      expect(await recover()).toBe('busy'); // no Maintenance receipt yet
      await monitor.deliver(async received => { expect(received.id).toBe(incident!.id); return 't_maintenance'; }, 30_000);
      runCurrent = false;
      expect(await recover()).toBe('refused');
      expect((await calls()).some(({ args }) => args[0] === 'start')).toBe(false);
      runCurrent = true;
      expect(await recover()).toBe('started');
      expect(await recover()).toBe('healthy');
      expect((await calls()).filter(({ args }) => args[0] === 'start').map(({ args }) => args)).toEqual([['start', containerId(1)]]);
      const healthy = await readCatalogHealth(oma, docker);
      monitor.observe(healthy, 60_000);
      expect(journal.summary().open).toBe(1);
      monitor.observe(healthy, 90_000);
      expect(journal.due(90_000)?.incident).toMatchObject({ target: 'wordpress', state: 'recovered', task_id: 't_maintenance' });
    } finally { journal.close(); }
  }));
}

for (const result of ['failed start', 'operator stop', 'replacement deployment'] as const) {
  test(`automatic recovery respects a ${result}`, () => catalogFixture(async ({ oma, ctx, docker, configure, install, setScenario, calls }) => {
    await configure();
    await install('wordpress');
    await install('traefik');
    const project = ctx.appProject('wordpress'), ingress = ctx.appProject('traefik');
    await setScenario({ startError: true, services: { [project]: ['wordpress'], [ingress]: ['traefik'] }, containers: [
      { app: 'wordpress', project, service: 'wordpress', container_id: containerId(1), state: 'exited' },
      { app: 'traefik', project: ingress, service: 'traefik', container_id: containerId(2), state: 'running', health: 'healthy' },
    ] });
    const down = await readCatalogHealth(oma, docker);
    const firstJournal = incidentJournal(oma);
    let id: string;
    try {
      const monitor = incidentMonitor(firstJournal);
      monitor.observe(down, 1);
      monitor.observe(down, 30_000);
      await monitor.deliver(async () => 't_maintenance', 30_000);
      id = firstJournal.list().incidents[0]!.id;
      if (result === 'operator stop') await ctx.saveApp({ ...await ctx.app('wordpress'), desired_state: 'stopped' });
      if (result === 'replacement deployment') await install('wordpress');
      expect(await recoverCatalogContainers(oma, id, firstJournal, { docker, authorize })).toBe(
        result === 'operator stop' ? 'inactive' : result === 'replacement deployment' ? 'stale' : 'failed');
    } finally { firstJournal.close(); }
    if (result === 'failed start') {
      const reopened = incidentJournal(oma);
      try {
        expect(await recoverCatalogContainers(oma, id!, reopened, { docker, authorize })).toBe('attempted');
        expect(reopened.get(id!)).toMatchObject({ target: 'wordpress', state: 'open', task_id: 't_maintenance' });
      } finally { reopened.close(); }
    }
    expect((await calls()).filter(({ args }) => args[0] === 'start').map(({ args }) => args))
      .toEqual(result === 'failed start' ? [['start', containerId(1)]] : []);
  }));
}
