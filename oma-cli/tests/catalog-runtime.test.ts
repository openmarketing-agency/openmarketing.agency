import { expect, spyOn, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { syncCatalogRuntime } from '../src/catalog-runtime';
import { loadManifest } from '../src/app-manager/catalog';
import { Context } from '../src/app-manager/core/context';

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
