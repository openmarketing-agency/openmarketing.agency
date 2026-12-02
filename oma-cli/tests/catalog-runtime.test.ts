import { expect, spyOn, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { CatalogDockerUnavailable, syncCatalogRuntime, validateCatalogIngress } from '../src/catalog-runtime';
import { loadManifest } from '../src/app-manager/catalog';
import { Context } from '../src/app-manager/core/context';
import { write, writeJson } from '../src/app-manager/core/fs';
import { consoleNetwork, consoleRouteFile, consoleRoutes } from '../src/app-manager/routing';
import { nativeDeploymentSettings, planConsoleIngress } from '../src/native-compose';
import { catalogFixture } from './fixtures/catalog-runtime';

async function fixture(run: (ctx: Context, oma: string, calls: string[], fail: Set<string>) => Promise<void>) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'oma-catalog-runtime-')));
  const oma = join(root, '.oma');
  const ctx = new Context({ home: join(oma, 'catalog-apps') });
  const calls: string[] = [], fail = new Set<string>();
  const spawn = Bun.spawn.bind(Bun);
  const mock = spyOn(Bun, 'spawn').mockImplementation(((argv: string[], options: Parameters<typeof spawn>[1]) => {
    if (argv[0] !== 'docker') return spawn(argv, options);
    const id = argv.at(-1)!;
    const action = argv[1] === 'compose' ? ['up', 'config', 'ps', 'stop'].find(verb => argv.includes(verb)) : argv[1];
    const project = argv[argv.indexOf('-p') + 1];
    const call = `${action} ${argv[1] === 'compose' ? project : id}`;
    calls.push(call);
    const reply = argv[1] === 'version' ? '29.0.0' : argv[1] === 'network' ? JSON.stringify([{
      Name: consoleNetwork(ctx), Driver: 'bridge', Internal: true, Labels: { 'oma.core.console': ctx.namespace },
    }]) : argv[1] === 'volume' && argv[2] === 'inspect' ? JSON.stringify([{
      Options: { device: ctx.volumeDirectory(argv[3]), type: 'none', o: 'bind' },
    }]) : action === 'inspect' ? JSON.stringify([{ Config: { Labels: {
      'oma.instance': 'inst_fixture', 'oma.tunnel.app': 'wordpress',
    } }, State: { Running: !calls.includes(`stop ${id}`) } }]) : '';
    return spawn(['/bin/sh', '-c', 'printf "%s" "$1"; exit "$2"', 'fake-docker', reply, fail.has(call) ? '1' : '0'], options);
  }) as typeof Bun.spawn);
  try { await run(ctx, oma, calls, fail); }
  finally { mock.mockRestore(); await rm(root, { recursive: true, force: true }); }
}

async function installFixture(ctx: Context) {
  await ctx.saveConfig({ instance_id: 'inst_fixture', base_domain: 'localhost',
    ingress: { http_port: 18080, https_port: 18443, private_port: 8090, tls: 'off', acme_email: null }, channel: 'pinned',
    release_url: 'https://example.test', updates: 'off',
    backup: { repository: null, nightly_window: '01:00-05:00', policy: 'self-managed' }, heartbeat: { url: null } });
  for (const id of ['wordpress', 'traefik', 'ghost']) {
    const manifest = await loadManifest('catalog', id);
    const desired = id === 'ghost' ? 'stopped' : 'running';
    await mkdir(ctx.appDir(id), { recursive: true });
    await write(ctx.p('apps', id, '.env'), '');
    await write(ctx.p('apps', id, 'compose.yml'), 'services: {}\n');
    await write(ctx.p('apps', id, 'compose.generated.yml'), id === 'traefik'
      ? stringify({ services: { traefik: { networks: {} } }, networks: {} }) : 'services: {}\n');
    await ctx.saveApp({ id, manifest, version: manifest.version, catalog: 'fixture', fingerprint: '',
      desired_state: desired, state: desired, links: {}, domains: {}, outputs: [], installed_at: 'before',
      updated_at: 'before', last_verify: null, last_backup: null,
      ...(id === 'wordpress' ? { tunnel: { url: 'https://fixture.trycloudflare.com', configured: true } } : {}) });
  }
}

test('stack shutdown stops its catalog projects and live tunnel without changing which apps come back', async () => fixture(async (ctx, oma, calls) => {
  await installFixture(ctx);
  const locks = await Promise.all((await ctx.apps()).map(app => readFile(ctx.p('apps', app.id, 'app.lock.json'), 'utf8')));
  const tunnel = `${ctx.appProject('wordpress')}-tunnel`;
  await syncCatalogRuntime(oma, 'stop');
  expect(calls).toContain(`stop ${tunnel}`);
  expect(calls).toContain(`stop ${ctx.appProject('wordpress')}`);
  expect(calls).toContain(`stop ${ctx.appProject('ghost')}`);
  expect(calls.at(-1)).toBe(`stop ${ctx.appProject('traefik')}`);
  calls.length = 0;
  await syncCatalogRuntime(oma, 'start');
  expect(calls).toEqual([`up ${ctx.appProject('traefik')}`, `up ${ctx.appProject('wordpress')}`]);
  expect(await Promise.all((await ctx.apps()).map(app => readFile(ctx.p('apps', app.id, 'app.lock.json'), 'utf8')))).toEqual(locks);
}));

test('a failed project stop still stops the others and reports the failure', async () => fixture(async (ctx, oma, calls, fail) => {
  await installFixture(ctx);
  fail.add(`stop ${ctx.appProject('wordpress')}`);
  await expect(syncCatalogRuntime(oma, 'stop')).rejects.toThrow(/wordpress/);
  expect(calls).toContain(`stop ${ctx.appProject('ghost')}`);
  expect(calls.at(-1)).toBe(`stop ${ctx.appProject('traefik')}`);
}));

test('an uninitialized catalog does not contact Docker', async () => fixture(async (_ctx, oma, calls) => {
  await syncCatalogRuntime(oma, 'stop');
  await syncCatalogRuntime(oma, 'start');
  expect(calls).toEqual([]);
}));

test('the Console reserves hostnames only on the entrypoint where they route', async () => fixture(async (ctx, oma, calls) => {
  await installFixture(ctx);
  const app = await ctx.app('wordpress');
  app.domains.web = ['localhost'];
  await ctx.saveApp(app);
  const root = join(oma, '..');
  const separate = nativeDeploymentSettings(root, {});
  expect((await validateCatalogIngress(oma, separate)).entrypoint).toBe('recovery');
  const shared = nativeDeploymentSettings(root, { OMA_CONSOLE_PORT: '18080' });
  await expect(validateCatalogIngress(oma, shared)).rejects.toThrow(/already used by catalog app/);
  const failures: unknown[] = [];
  await expect(syncCatalogRuntime(oma, 'start', undefined, undefined, shared, failure => failures.push(failure)))
    .rejects.toThrow(/already used by catalog app/);
  expect(calls).toEqual([]);
  expect(failures).toEqual([]);
}));

test('an unchanged route refreshes stale Console reservation metadata without restarting Traefik', async () => fixture(async (ctx, oma, calls) => {
  await installFixture(ctx);
  const settings = nativeDeploymentSettings(oma, { OMA_APP_URL: 'https://console.example.test', OMA_INGRESS_TRUSTED_PROXY_IPS: '192.0.2.1' });
  const previous = await ctx.config();
  const plan = planConsoleIngress(settings, previous);
  await ctx.saveConfig({ ...previous, ingress: plan.config });
  await write(ctx.p('system', 'traefik', 'dynamic', consoleRouteFile), stringify(consoleRoutes(plan, 'http://oma-console-backend:13000')));
  const reservation = ctx.p('system', 'traefik', 'console-host.json');
  await writeJson(reservation, { host: 'stale.example.test' });
  await syncCatalogRuntime(oma, 'start', undefined, undefined, settings);
  expect(JSON.parse(await readFile(reservation, 'utf8'))).toEqual({
    host: 'console.example.test', external_https: true, trusted_peers: ['192.0.2.1'],
  });
  expect(calls.filter(call => call.endsWith(ctx.appProject('traefik')))).toEqual([`up ${ctx.appProject('traefik')}`]);
}));

test('monitored startup restores core ingress with zero enabled catalog apps', () => fixture(async (ctx, oma, calls) => {
  await installFixture(ctx);
  for (const app of await ctx.apps()) await ctx.saveApp({ ...app, desired_state: 'stopped' });
  const settings = nativeDeploymentSettings(oma, {});
  const plan = planConsoleIngress(settings, await ctx.config());
  const failures: unknown[] = [];
  await syncCatalogRuntime(oma, 'start', undefined, undefined, settings, failure => failures.push(failure));
  expect(calls.filter(call => call.startsWith('up '))).toEqual([`up ${ctx.appProject('traefik')}`]);
  expect(await readFile(ctx.p('system', 'traefik', 'dynamic', consoleRouteFile), 'utf8'))
    .toBe(stringify(consoleRoutes(plan, 'http://oma-console-backend:13000')));
  expect((await ctx.app('traefik')).desired_state).toBe('stopped');
  expect(failures).toEqual([]);
}));

test('monitored startup installs Console routes and reports independent app failures', () => fixture(async (ctx, oma, calls, fail) => {
  await installFixture(ctx);
  const settings = nativeDeploymentSettings(oma, {});
  fail.add(`up ${ctx.appProject('wordpress')}`);
  const failures: unknown[] = [];
  await syncCatalogRuntime(oma, 'start', undefined, undefined, settings, failure => failures.push(failure));
  expect(calls.filter(call => call.startsWith('up '))).toEqual([`up ${ctx.appProject('traefik')}`, `up ${ctx.appProject('wordpress')}`]);
  expect(failures).toEqual([{ instanceId: 'inst_fixture', appId: 'wordpress', deploymentId: (await ctx.app('wordpress')).deployment_id }]);
  expect(await readFile(ctx.p('system', 'traefik', 'dynamic', consoleRouteFile), 'utf8')).toContain('oma-console-backend');
}));

test('core ingress failure aborts monitored startup and rolls back the Console route', () => fixture(async (ctx, oma, calls, fail) => {
  await installFixture(ctx);
  const previous = await ctx.config();
  const settings = nativeDeploymentSettings(oma, {});
  fail.add(`up ${ctx.appProject('traefik')}`);
  const failures: unknown[] = [];
  await expect(syncCatalogRuntime(oma, 'start', undefined, undefined, settings, failure => failures.push(failure)))
    .rejects.toThrow(/Could not start catalog app traefik/);
  expect(calls.filter(call => call.startsWith('up '))).toEqual([`up ${ctx.appProject('traefik')}`]);
  expect(failures).toEqual([]);
  expect((await ctx.config()).ingress).toEqual(previous.ingress);
}));

test('isolates a startup failure to its deployment and transitive dependents', () => catalogFixture(async ({ oma, ctx, docker, configure, install, calls, setScenario }) => {
  await configure();
  await install('traefik');
  const wordpress = await install('wordpress');
  const ghost = await install('ghost', { links: { 'test.provider': 'wordpress' } });
  const openscreen = await install('openscreen', { links: { 'test.provider': 'ghost' } });
  await install('umami');
  await setScenario({ startupErrors: { [ctx.appProject('wordpress')]: 'container is unhealthy' } });
  const failures: unknown[] = [];
  await syncCatalogRuntime(oma, 'start', docker, undefined, undefined, failure => failures.push(failure));
  expect(failures).toEqual([
    { instanceId: 'inst_fixture', appId: 'wordpress', deploymentId: wordpress },
    { instanceId: 'inst_fixture', appId: 'ghost', deploymentId: ghost, blockedBy: 'wordpress' },
    { instanceId: 'inst_fixture', appId: 'openscreen', deploymentId: openscreen, blockedBy: 'ghost' },
  ]);
  const [ingress, ...apps] = (await calls()).filter(({ args }) => args.includes('up')).map(({ args }) => args[args.indexOf('-p') + 1]);
  expect(ingress).toBe(ctx.appProject('traefik'));
  // The independent projects can run in either directory order.
  expect(apps.sort()).toEqual([ctx.appProject('umami'), ctx.appProject('wordpress')].sort());
  const failure = await syncCatalogRuntime(oma, 'start', docker).catch(error => error);
  expect(failure.message).toBe('Could not start catalog app wordpress.');
  expect(failure.cause).toBeUndefined();
}));

test('a Docker outage propagates as one infrastructure error, not app failures', () => catalogFixture(async ({ oma, ctx, docker, configure, install, setScenario, calls }) => {
  await configure();
  await install('ghost');
  await install('wordpress');
  await setScenario({ unavailable: true });
  const failures: unknown[] = [];
  const failure = await syncCatalogRuntime(oma, 'start', docker, undefined, undefined, value => failures.push(value)).catch(error => error);
  expect(failure).toBeInstanceOf(CatalogDockerUnavailable);
  expect(failure.message).toBe('Catalog Docker backend is unavailable.');
  expect(failures).toEqual([]);
  expect((await calls()).filter(({ args }) => args.includes('up'))).toHaveLength(1);
}));

test('Docker permission failures abort startup without being classified as a backend outage', () => catalogFixture(async ({ oma, docker, configure, install, setScenario }) => {
  await configure();
  await install('wordpress');
  await setScenario({ unavailable: true, versionError: 'Cannot connect to the Docker daemon: permission denied at /private/socket' });
  const failures: unknown[] = [];
  const failure = await syncCatalogRuntime(oma, 'start', docker, undefined, undefined, value => failures.push(value)).catch(error => error);
  expect(failure).not.toBeInstanceOf(CatalogDockerUnavailable);
  expect(failure.message).toBe('Could not verify the catalog Docker backend.');
  expect(failures).toEqual([]);
}));

test('unsafe manager state is not downgraded to an app-local failure', () => catalogFixture(async ({ oma, ctx, docker, configure, install, calls }) => {
  await configure();
  await install('wordpress');
  const composeFile = join(ctx.appDir('wordpress'), 'compose.yml');
  await rename(composeFile, `${composeFile}.saved`);
  await symlink(`${composeFile}.saved`, composeFile);
  const failures: unknown[] = [];
  await expect(syncCatalogRuntime(oma, 'start', docker, undefined, undefined, failure => failures.push(failure))).rejects.toThrow(/Unsafe/);
  expect(failures).toEqual([]);
  expect(await calls()).toEqual([]);
}));

test('cancelling catalog startup does not record an app failure or proceed to another deployment', () => catalogFixture(async ({ oma, docker, configure, install, calls, setScenario }) => {
  await configure();
  await install('wordpress');
  await install('ghost');
  await setScenario({ hang: 'up' });
  const abort = new AbortController();
  const failures: unknown[] = [];
  const result = syncCatalogRuntime(oma, 'start', docker, abort.signal, undefined, failure => failures.push(failure)).catch(error => error);
  const until = Date.now() + 3_000;
  while (Date.now() < until && !(await calls()).some(({ args }) => args.includes('up'))) await Bun.sleep(10);
  const stopped = new Error('test startup cancelled');
  abort.abort(stopped);
  expect(await result).toBe(stopped);
  expect((await calls()).filter(({ args }) => args.includes('up'))).toHaveLength(1);
  expect(failures).toEqual([]);
}), 10_000);
