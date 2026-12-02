import { expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { acquireLock } from '../src/app-manager/core/lock';
import { readCatalogHealth } from '../src/catalog-health';
import { catalogFixture, containerId } from './fixtures/catalog-runtime';

test('probes only pinned catalog long-lived services and returns allowlisted crash evidence', () => catalogFixture(async ({ oma, ctx, docker, configure, install, setScenario, calls }) => {
  await configure();
  const deploymentId = await install('wordpress');
  const stoppedId = await install('ghost', { desired_state: 'stopped' });
  const project = ctx.appProject('wordpress');
  const wordpress = { app: 'wordpress', project, service: 'wordpress', container_id: containerId(1), state: 'running', health: 'healthy' };
  await writeFile(ctx.p('apps', 'wordpress', 'compose.override.yml'), 'services: {}\n');
  await setScenario({ services: { [project]: ['wordpress', 'db'] }, containers: [
    wordpress,
    { ...wordpress, service: 'db', container_id: containerId(2), state: 'exited', health: undefined, exit_code: 137, oom_killed: true, restarts: 4 },
    { ...wordpress, container_id: containerId(3), oneOff: true, state: 'exited' },
    { ...wordpress, service: 'wpcli', container_id: containerId(4), state: 'exited' },
    { ...wordpress, project: 'oma-unrelated-wordpress', container_id: containerId(5) },
    { ...wordpress, managed: false, container_id: containerId(6) },
    { ...wordpress, app: 'ghost', container_id: containerId(7) },
  ] });
  const sample = await readCatalogHealth(oma, docker);
  expect(sample?.instanceId).toBe('inst_fixture');
  expect(sample?.observations).toContainEqual({ appId: 'ghost', deploymentId: stoppedId, state: 'inactive', reason: 'inactive', services: [] });
  const app = sample?.observations.find(row => row.appId === 'wordpress');
  expect(app).toEqual({ appId: 'wordpress', deploymentId, state: 'bad', reason: 'exited', services: expect.arrayContaining([
    { service: 'wordpress', state: 'running', health: 'healthy', container_id: containerId(1), exit_code: 0, oom_killed: false, restarts: 0 },
    { service: 'db', state: 'exited', container_id: containerId(2), exit_code: 137, oom_killed: true, restarts: 4 },
  ]) });
  expect(app?.services).toHaveLength(2);
  const recorded = await calls();
  const config = recorded.find(call => call.args.includes('config'));
  expect(config).toEqual({ cwd: ctx.appDir('wordpress'), args: ['compose', '-p', project, '--env-file', '.env', '-f', 'compose.yml', '-f', 'compose.generated.yml', '-f', 'compose.override.yml', 'config', '--services'] });
  expect(recorded.flatMap(call => call.args)).not.toContain(ctx.appProject('ghost'));
  const inspect = recorded.find(call => call.args[0] === 'inspect')?.args;
  expect(inspect?.slice(-2).sort()).toEqual([containerId(1), containerId(2)]);
  const format = inspect?.[inspect.indexOf('--format') + 1];
  expect(format).toMatch(/\.State.*Health.*\.Status/);
  expect(format).toContain('.RestartCount');
  expect(format).not.toContain('{{json .}}');
}));

test('only known failed providers suppress dependent observations, regardless of slot order', () => catalogFixture(async ({ oma, ctx, docker, configure, install, setScenario }) => {
  await configure();
  await install('wordpress');
  await install('ghost', { links: { 'test.provider': 'wordpress' } });
  await install('openscreen', { links: { 'test.provider': 'ghost' } });
  await install('umami');
  const apps = ['wordpress', 'ghost', 'openscreen', 'umami'];
  const services = Object.fromEntries(apps.map(id => [ctx.appProject(id), [id]]));
  const containers = apps.map((id, i) => ({ app: id, project: ctx.appProject(id), service: id, container_id: containerId(i + 1), state: 'running', health: 'unhealthy' }));
  await setScenario({ services, containers });
  const sample = await readCatalogHealth(oma, docker);
  expect(Object.fromEntries(sample!.observations.map(({ appId, state, reason }) => [appId, [state, reason]]))).toEqual({
    wordpress: ['bad', 'unhealthy'], ghost: ['unknown', 'dependency'], openscreen: ['unknown', 'dependency'], umami: ['bad', 'unhealthy'],
  });
  containers[0].health = 'starting';
  await setScenario({ services, containers });
  const duringStart = await readCatalogHealth(oma, docker);
  expect(duringStart!.observations.find(row => row.appId === 'wordpress')).toMatchObject({ state: 'unknown', reason: 'starting' });
  expect(duringStart!.observations.find(row => row.appId === 'ghost')).toMatchObject({ state: 'bad', reason: 'unhealthy' });
}));

test('returns null without Docker while catalog mutation holds the manager lock', () => catalogFixture(async ({ oma, ctx, docker, configure, install, calls }) => {
  expect(await readCatalogHealth(oma, docker)).toBeNull();
  await configure();
  await install('wordpress');
  const release = await acquireLock(ctx.home, { pid: process.pid, opId: 'fixture', command: 'backup', started_at: new Date().toISOString() }, 0);
  try { expect(await readCatalogHealth(oma, docker)).toBeNull(); }
  finally { await release(); }
  expect(await calls()).toEqual([]);
}));

test('an unavailable Docker backend rejects the entire health sample without exposing diagnostics', () => catalogFixture(async ({ oma, ctx, docker, configure, install, setScenario }) => {
  await configure();
  await install('wordpress');
  await setScenario({ services: { [ctx.appProject('wordpress')]: ['wordpress', 'db'] }, unavailable: true });
  await expect(readCatalogHealth(oma, docker)).rejects.toThrow(/^Could not probe catalog Docker health\.$/);
}));

test('cancelling an in-flight health sample drains the Docker probe and releases the lock', () => catalogFixture(async ({ oma, ctx, docker, configure, install, setScenario, calls }) => {
  await configure();
  await install('wordpress');
  await setScenario({ services: { [ctx.appProject('wordpress')]: ['wordpress', 'db'] }, pluginHang: 'config' });
  const abort = new AbortController();
  const result = readCatalogHealth(oma, docker, abort.signal).catch(error => error);
  const until = Date.now() + 3_000;
  while (Date.now() < until && !(await calls()).some(({ args }) => args.includes('config'))) await Bun.sleep(10);
  const stopped = new Error('test scan cancelled');
  abort.abort(stopped);
  const drained = await Promise.race([result, Bun.sleep(2_000).then(() => 'still draining')]);
  expect(drained).toBe(stopped);
  expect((await calls()).some(({ args }) => args.includes('config'))).toBe(true);
  const release = await acquireLock(ctx.home, { pid: process.pid, opId: 'fixture', command: 'backup', started_at: new Date().toISOString() }, 0);
  await release();
}), 10_000);
