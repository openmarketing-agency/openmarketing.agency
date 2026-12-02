import { expect, spyOn, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rename, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CatalogDockerUnavailable, syncCatalogRuntime } from '../src/catalog-runtime';
import { loadManifest } from '../src/app-manager/catalog';
import { Context } from '../src/app-manager/core/context';
import { catalogFixture } from './fixtures/catalog-runtime';

async function fixture(run: (ctx: Context, oma: string, calls: string[], fail: Set<string>) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'oma-catalog-runtime-'));
  const oma = join(root, '.oma');
  const ctx = new Context({ home: join(oma, 'catalog-apps') });
  const calls: string[] = [], fail = new Set<string>();
  const spawn = Bun.spawn.bind(Bun);
  const mock = spyOn(Bun, 'spawn').mockImplementation(((argv: string[], options: Parameters<typeof spawn>[1]) => {
    if (argv[0] !== 'docker') return spawn(argv, options);
    const id = argv.at(-1)!;
    const action = argv.includes('up') ? 'up' : argv.includes('inspect') ? 'inspect' : 'stop';
    const project = argv[argv.indexOf('-p') + 1];
    const call = `${action} ${argv[1] === 'compose' ? project : id}`;
    calls.push(call);
    const reply = action === 'inspect' ? JSON.stringify([{ Config: { Labels: {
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

test('isolates a startup failure to its deployment and transitive dependents', () => catalogFixture(async ({ oma, ctx, docker, configure, install, calls, setScenario }) => {
  await configure();
  await install('traefik');
  const wordpress = await install('wordpress');
  const ghost = await install('ghost', { links: { 'test.provider': 'wordpress' } });
  const openscreen = await install('openscreen', { links: { 'test.provider': 'ghost' } });
  await install('umami');
  await setScenario({ startupErrors: { [ctx.appProject('wordpress')]: 'container is unhealthy' } });
  const failures: unknown[] = [];
  await syncCatalogRuntime(oma, 'start', docker, undefined, failure => failures.push(failure));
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
  const failure = await syncCatalogRuntime(oma, 'start', docker, undefined, value => failures.push(value)).catch(error => error);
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
  const failure = await syncCatalogRuntime(oma, 'start', docker, undefined, value => failures.push(value)).catch(error => error);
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
  await expect(syncCatalogRuntime(oma, 'start', docker, undefined, failure => failures.push(failure))).rejects.toThrow(/Unsafe/);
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
  const result = syncCatalogRuntime(oma, 'start', docker, abort.signal, failure => failures.push(failure)).catch(error => error);
  const until = Date.now() + 3_000;
  while (Date.now() < until && !(await calls()).some(({ args }) => args.includes('up'))) await Bun.sleep(10);
  const stopped = new Error('test startup cancelled');
  abort.abort(stopped);
  expect(await result).toBe(stopped);
  expect((await calls()).filter(({ args }) => args.includes('up'))).toHaveLength(1);
  expect(failures).toEqual([]);
}), 10_000);
