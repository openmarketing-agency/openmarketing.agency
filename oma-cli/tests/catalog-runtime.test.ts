import { expect, spyOn, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, rmdir, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { CatalogDockerUnavailable, probeConsoleIngress, stageCatalogUrlMigration, syncCatalogRuntime, validateCatalogIngress } from '../src/catalog-runtime';
import { loadManifest } from '../src/app-manager/catalog';
import { Context } from '../src/app-manager/core/context';
import { confirmDomainAccess, listDomains } from '../src/app-manager/apps/domains';
import { applyLifecycle } from '../src/app-manager/apps';
import { parseEnv, readEnv, write, writeJson } from '../src/app-manager/core/fs';
import { Operation, planFor } from '../src/app-manager/core/operation';
import { consoleNetwork, consoleRouteFile, consoleRoutes, renderRoutes, templateContext } from '../src/app-manager/routing';
import { resolveNativeSettings, planConsoleIngress } from '../src/native-compose';
import { queueHostingApply, runQueuedHostingApply } from '../src/hosting-settings-apply';
import { randomUUID } from 'node:crypto';
import { managedConnectorStatePath } from '../src/managed-tunnel-peer';
import * as connector from '../src/managed-tunnel-connector';
import { catalogFixture } from './fixtures/catalog-runtime';

const tunnelId = 'a'.repeat(64);

async function fixture(run: (ctx: Context, oma: string, calls: string[], fail: Set<string>) => Promise<void>) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'oma-catalog-runtime-')));
  const oma = join(root, '.oma');
  const ctx = new Context({ home: join(oma, 'catalog-apps') });
  const calls: string[] = [], fail = new Set<string>();
  const spawn = Bun.spawn.bind(Bun);
  const mock = spyOn(Bun, 'spawn').mockImplementation(((argv: string[], options: Parameters<typeof spawn>[1]) => {
    if (argv[0] !== 'docker') return spawn(argv, options);
    if (argv[1] === 'compose' && argv.includes('wpcli')) {
      const state = ctx.p('apps', 'wordpress', 'fixture-url');
      const read = argv.includes('--no-deps');
      calls.push(`${read ? 'read' : 'write'}-url wordpress`);
      const url = read ? readFileSync(state, 'utf8') : parseEnv(readFileSync(ctx.p('apps', 'wordpress', '.env'), 'utf8')).PUBLIC_URL;
      if (!read) writeFileSync(state, url);
      return spawn(['/bin/sh', '-c', 'printf "%s\\n%s\\n" "$1" "$1"', 'fake-wp', url], options);
    }
    const id = argv.at(-1)!;
    const action = argv[1] === 'compose' ? ['up', 'config', 'ps', 'stop'].find(verb => argv.includes(verb)) : argv[1];
    const project = argv[argv.indexOf('-p') + 1];
    const call = `${action} ${argv[1] === 'compose' ? project : id}`;
    calls.push(call);
    const reply = argv[1] === 'version' ? '29.0.0' : argv[1] === 'network' ? JSON.stringify([{
      Name: consoleNetwork(ctx), Driver: 'bridge', Internal: true, Labels: { 'oma.core.console': ctx.namespace },
    }]) : argv[1] === 'volume' && argv[2] === 'inspect' ? JSON.stringify([{
      Options: { device: ctx.volumeDirectory(argv[3]), type: 'none', o: 'bind' },
    }]) : action === 'inspect' ? JSON.stringify([{ Id: tunnelId, Config: { Labels: {
      'oma.instance': 'inst_fixture', 'oma.tunnel.app': 'wordpress',
    } }, State: { Running: !calls.includes(`stop ${tunnelId}`) } }]) : '';
    // Route-volume uploads pipe their payload to Docker; the fixture must read it before exiting.
    const pipedInput = options?.stdin === 'pipe';
    return spawn(['/bin/sh', '-c', 'if [ "$3" = yes ]; then cat >/dev/null; fi; printf "%s" "$1"; exit "$2"',
      'fake-docker', reply, fail.has(call) ? '1' : '0', pipedInput ? 'yes' : 'no'], options);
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

test('generated WordPress stays on the private Console port across an external hosting round trip', () => fixture(async (ctx, oma, calls) => {
  await installFixture(ctx);
  const app = { ...await ctx.app('wordpress'), tunnel: undefined };
  await ctx.saveApp(app);
  const settings = resolveNativeSettings({});
  const stableUrl = 'http://wordpress.localhost:3000';
  const localAppUrl = async () => (await templateContext(ctx, app.manifest)).routes!.web.url;
  const appRouter = async () => parse(await readFile(ctx.p('system', 'traefik', 'dynamic', 'wordpress.yml'), 'utf8')).http.routers['wordpress-web'];
  await renderRoutes(ctx, app);
  await syncCatalogRuntime(oma, 'start', undefined, undefined, settings);
  expect(await localAppUrl()).toBe(stableUrl);
  expect(await appRouter()).toMatchObject({ rule: 'Host(`wordpress.localhost`)', entryPoints: ['web'] });
  await write(ctx.p('apps', app.id, '.env'), `PUBLIC_URL=${stableUrl}\n`);
  calls.length = 0;

  await syncCatalogRuntime(oma, 'start', undefined, undefined, resolveNativeSettings({
    console: { url: 'https://console.example.test' }, ingress: { mode: 'external', bindAddress: '0.0.0.0', httpPort: 8080, trustedProxyIps: ['192.0.2.1'] },
  }));
  expect(await localAppUrl()).toBe(stableUrl);
  expect(await appRouter()).toMatchObject({ rule: 'Host(`wordpress.localhost`)', entryPoints: ['recovery'] });
  expect(parse(await readFile(ctx.p('apps', 'traefik', 'compose.generated.yml'), 'utf8')).services.traefik.ports)
    .toContain('127.0.0.1:3000:8091');
  expect(await readFile(ctx.p('apps', app.id, '.env'), 'utf8')).toBe(`PUBLIC_URL=${stableUrl}\n`);
  expect(calls.every(call => !call.includes('wpcli'))).toBe(true);

  await syncCatalogRuntime(oma, 'start', undefined, undefined, settings);
  expect(await localAppUrl()).toBe(stableUrl);
  expect(await appRouter()).toMatchObject({ rule: 'Host(`wordpress.localhost`)', entryPoints: ['web'] });
}));

async function installUrlMigrationFixture(ctx: Context) {
  await installFixture(ctx);
  const app = { ...await ctx.app('wordpress'), tunnel: undefined };
  await ctx.saveApp(app);
  const previous = await ctx.config();
  await ctx.saveConfig({ ...previous, ingress: { ...previous.ingress, console_port: 3000 } });
  const file = ctx.p('apps', app.id, '.env');
  const state = ctx.p('apps', app.id, 'fixture-url');
  const old = 'http://wordpress.localhost:18080';
  await write(file, `PUBLIC_URL=${old}\nOTHER_VALUE=keep\n`);
  await write(ctx.p('apps', app.id, 'compose.yml'), 'services: { wpcli: { profiles: [tools] } }\n');
  await write(ctx.p('apps', app.id, 'hooks', 'public-url.sh'), 'fixture hook\n');
  await write(state, old);
  await write(ctx.p('apps', 'ghost', '.env'), 'PUBLIC_URL=http://ghost.localhost:18080\n');
  return { file, state, old };
}

test('reconfigure stages legacy generated URLs without Docker and only starts apps that were enabled', () => fixture(async (ctx, oma, calls) => {
  const { file, state, old } = await installUrlMigrationFixture(ctx);
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: req => new Response(null, {
    headers: { 'X-OMA-App': req.headers.get('host')?.startsWith('ghost.') ? 'ghost' : 'wordpress' },
  }) });
  try {
    const next = `http://wordpress.localhost:${server.port}`;
    const settings = resolveNativeSettings({ ports: { console: server.port } });
    await expect(syncCatalogRuntime(oma, 'start', undefined, undefined, settings)).rejects.toThrow(/oma reconfigure/);
    expect((await readEnv(file)).PUBLIC_URL).toBe(old);
    calls.length = 0;
    expect(await stageCatalogUrlMigration(oma, settings)).toEqual(['ghost', 'wordpress']);
    expect(calls).toEqual([]);
    expect((await readEnv(file)).PUBLIC_URL).toBe(old);
    expect(await readFile(state, 'utf8')).toBe(old);

    await syncCatalogRuntime(oma, 'start', undefined, undefined, settings);
    expect(await readEnv(file)).toEqual({ PUBLIC_URL: next, OTHER_VALUE: 'keep' });
    expect(await readFile(state, 'utf8')).toBe(next);
    expect((await readEnv(ctx.p('apps', 'ghost', '.env'))).PUBLIC_URL).toBe('http://ghost.localhost:18080');
    expect(calls).not.toContain(`up ${ctx.appProject('ghost')}`);
    expect(calls.filter(call => call === 'write-url wordpress')).toHaveLength(1);
    await syncCatalogRuntime(oma, 'start', undefined, undefined, settings);
    expect(calls.filter(call => call === 'write-url wordpress')).toHaveLength(1);
    await applyLifecycle(ctx, new Operation(ctx, planFor('start', ['ghost'], []), {}), 'start', 'ghost');
    expect((await readEnv(ctx.p('apps', 'ghost', '.env'))).PUBLIC_URL).toBe(`http://ghost.localhost:${server.port}`);
    expect((await ctx.app('ghost')).desired_state).toBe('running');
    expect(await stageCatalogUrlMigration(oma, settings)).toEqual([]);
  } finally { server.stop(true); }
}));

test('a failed URL migration restores WordPress settings and the old ingress without consuming the plan', () => fixture(async (ctx, oma) => {
  const { file, state, old } = await installUrlMigrationFixture(ctx);
  const prior = (await ctx.config()).ingress;
  await write(ctx.p('system', 'traefik', 'dynamic', 'wordpress.yml'), 'prior route\n');
  let broken = true;
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response(null, {
    status: broken ? 301 : 200, headers: { 'X-OMA-App': 'wordpress', ...(broken ? { Location: old } : {}) },
  }) });
  try {
    const settings = resolveNativeSettings({ ports: { console: server.port } });
    await stageCatalogUrlMigration(oma, settings);
    await expect(syncCatalogRuntime(oma, 'start', undefined, undefined, settings)).rejects.toThrow(/wordpress/);
    expect(await readFile(state, 'utf8')).toBe(old);
    expect(await readFile(file, 'utf8')).toBe(`PUBLIC_URL=${old}\nOTHER_VALUE=keep\n`);
    expect((await ctx.config()).ingress).toEqual(prior);
    expect(await readFile(ctx.p('system', 'traefik', 'dynamic', 'wordpress.yml'), 'utf8')).toBe('prior route\n');
    broken = false;
    await syncCatalogRuntime(oma, 'start', undefined, undefined, settings);
    expect(await readFile(state, 'utf8')).toBe(`http://wordpress.localhost:${server.port}`);
  } finally { server.stop(true); }
}));

test('reconfigure finds stale WordPress database options even when PUBLIC_URL was already updated', () => fixture(async (ctx, oma) => {
  const { file, state, old } = await installUrlMigrationFixture(ctx);
  let broken = true;
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response(null, {
    status: broken ? 301 : 200, headers: { 'X-OMA-App': 'wordpress', ...(broken ? { Location: old } : {}) },
  }) });
  try {
    const settings = resolveNativeSettings({ ports: { console: server.port } });
    const next = `http://wordpress.localhost:${server.port}`, environment = `PUBLIC_URL=${next}\nOTHER_VALUE=keep\n`;
    await write(file, environment);
    expect(await stageCatalogUrlMigration(oma, settings)).toContain('wordpress');
    await expect(syncCatalogRuntime(oma, 'start', undefined, undefined, settings)).rejects.toThrow(/wordpress/);
    expect(await readFile(file, 'utf8')).toBe(environment);
    expect(await readFile(state, 'utf8')).toBe(old);
    broken = false;
    await syncCatalogRuntime(oma, 'start', undefined, undefined, settings);
    expect(await readFile(file, 'utf8')).toBe(environment);
    expect(await readFile(state, 'utf8')).toBe(next);
  } finally { server.stop(true); }
}));

test('Public HTTP routes exact app aliases and the Console on one port without promoting local defaults', () => fixture(async (ctx, oma) => {
  await installFixture(ctx);
  const app = (await ctx.apps()).find(row => row.id === 'wordpress')!;
  const route = app.manifest.routes.find(row => !row.private)!;
  await ctx.saveApp({ ...app, domains: { [route.name]: ['saved.example.test'] } });
  await renderRoutes(ctx, await ctx.app(app.id));
  const settings = resolveNativeSettings({ ingress: { mode: 'public-http' },
    console: { url: 'http://203.0.113.10:8080', registrationEnabled: false } });
  await syncCatalogRuntime(oma, 'start', undefined, undefined, settings);
  const compose = () => readFile(ctx.p('apps', 'traefik', 'compose.generated.yml'), 'utf8').then(parse);
  expect((await compose()).services.traefik.ports).toEqual(['127.0.0.1:3000:80', '127.0.0.1:8090:8090', '0.0.0.0:8080:8092']);
  const staticConfig = parse(await readFile(ctx.p('system', 'traefik', 'traefik.yml'), 'utf8'));
  expect(staticConfig.entryPoints['public-console']).toEqual({ address: ':8092' });
  const { http } = parse(await readFile(ctx.p('system', 'traefik', 'dynamic', consoleRouteFile), 'utf8'));
  expect(http.routers['oma-core-console'].entryPoints).toEqual(['public-console']);
  expect(http.routers['oma-core-console-recovery'].entryPoints).toEqual(['web']);
  const appRouters = async () => parse(await readFile(ctx.p('system', 'traefik', 'dynamic', 'wordpress.yml'), 'utf8')).http.routers;
  const publicRouters = Object.values(await appRouters()).filter((router: any) => router.entryPoints.includes('public-console'));
  expect(publicRouters).toEqual([expect.objectContaining({ rule: 'Host(`saved.example.test`)', service: `wordpress-${route.name}` })]);
  await syncCatalogRuntime(oma, 'start', undefined, undefined, resolveNativeSettings({}));
  expect((await compose()).services.traefik.ports).toEqual(['127.0.0.1:3000:80', '127.0.0.1:8090:8090']);
  expect(Object.values(await appRouters()).some((router: any) => router.entryPoints.includes('public-console'))).toBe(false);
}));

test('reapplying an unchanged public target preserves a receipt, but switching away and back invalidates it', () => fixture(async (ctx, oma) => {
  await installFixture(ctx);
  const app = await ctx.app('wordpress');
  const route = app.manifest.routes[0].name, host = 'saved.example.test';
  await ctx.saveApp({ ...app, domains: { [route]: [host] } });
  const settings = resolveNativeSettings({ ingress: { mode: 'public-http' },
    console: { url: 'http://203.0.113.10:8080', registrationEnabled: false } });
  const apply = () => syncCatalogRuntime(oma, 'start', undefined, undefined, settings);
  const access = async () => (await listDomains(ctx, app.id)).routes[0].public_access?.[0];
  await apply();
  const target = (await access())!;
  const confirmation = { action: 'confirm-public-access', host, route, revision: target.revision } as const;
  await confirmDomainAccess(ctx, app.id, confirmation);
  await apply();
  expect(await access()).toMatchObject({ revision: target.revision, confirmed_at: expect.any(String) });
  await syncCatalogRuntime(oma, 'start', undefined, undefined, resolveNativeSettings({}));
  expect(await access()).toBeUndefined();
  await apply();
  expect((await access())?.revision).not.toBe(target.revision);
  expect(await access()).not.toHaveProperty('confirmed_at');
  await expect(confirmDomainAccess(ctx, app.id, confirmation)).rejects.toMatchObject({ code: 'DOMAIN_CONFIRMATION_STALE' });
}));

test('direct and external HTTPS provide a confirmation target matching the applied alias origin', () => fixture(async (ctx, oma) => {
  await installFixture(ctx);
  const app = await ctx.app('wordpress');
  const route = app.manifest.routes[0].name, host = 'saved.example.test';
  await ctx.saveApp({ ...app, domains: { [route]: [host] } });
  for (const [settings, expected] of [
    [resolveNativeSettings({ console: { url: 'https://console.example.test:18443' }, ingress: {
      mode: 'direct', httpsPort: 18443, acmeEmail: 'operator@example.test',
    } }), `https://${host}:18443`],
    [resolveNativeSettings({ console: { url: 'https://console.example.test' }, ingress: {
      mode: 'external', httpPort: 18080, trustedProxyIps: ['192.0.2.1'],
    } }), `https://${host}`],
  ] as const) {
    await syncCatalogRuntime(oma, 'start', undefined, undefined, settings);
    const pending = (await listDomains(ctx, app.id)).routes[0].public_access?.[0];
    expect(pending).toMatchObject({ host, url: expected });
    expect(pending?.revision).toMatch(/^[a-f0-9]{64}$/);
    expect(pending).not.toHaveProperty('confirmed_at');
    await confirmDomainAccess(ctx, app.id, { action: 'confirm-public-access', host, route, revision: pending!.revision });
    expect((await listDomains(ctx, app.id)).routes[0].public_access?.[0]).toHaveProperty('confirmed_at');
  }
}));

test('own and enrolled tunnel aliases use the restricted connector entrypoint, not the local app listener', () => fixture(async (ctx, oma) => {
  await installFixture(ctx);
  const app = (await ctx.apps()).find(row => row.id === 'wordpress')!;
  const route = app.manifest.routes.find(row => !row.private)!;
  await ctx.saveApp({ ...app, domains: { [route.name]: ['saved.example.test'] } });
  const peer = '10.11.12.10', consoleUrl = 'https://console.example.test';
  const mock = spyOn(connector, 'startManagedConnector').mockResolvedValue(undefined);
  try {
    for (const mode of ['own', 'cloud'] as const) {
      await writeJson(managedConnectorStatePath(oma), { version: 1, owner: randomUUID(), mode, consoleUrl, peer, enabled: true,
        ...(mode === 'own' ? { activation: 'active' } : { installationId: 'fixture', provisioningUrl: 'https://control.example.test' }) }, 0o600);
      const settings = resolveNativeSettings({ ingress: { mode: 'tunnel', httpPort: 18080 },
        console: { url: consoleUrl, registrationEnabled: false, ...(mode === 'cloud' ? { platformManaged: true } : {}) } }, false, peer);
      await syncCatalogRuntime(oma, 'start', undefined, undefined, settings);
      const pending = (await listDomains(ctx, app.id)).routes[0].public_access?.[0];
      expect(pending).toMatchObject({ host: 'saved.example.test', url: 'https://saved.example.test' });
      expect(pending?.revision).toMatch(/^[a-f0-9]{64}$/);
      expect(pending).not.toHaveProperty('confirmed_at');
      await confirmDomainAccess(ctx, app.id, { action: 'confirm-public-access', host: pending!.host, route: route.name, revision: pending!.revision });
      expect((await listDomains(ctx, app.id)).routes[0].public_access?.[0]).toHaveProperty('confirmed_at');
      const { routers } = parse(await readFile(ctx.p('system', 'traefik', 'dynamic', 'wordpress.yml'), 'utf8')).http;
      const aliases = Object.values(routers).filter((router: any) => router.rule.includes('saved.example.test'));
      expect(aliases).toEqual([expect.objectContaining({ rule: 'Host(`saved.example.test`) && (ClientIP(`10.11.12.10`))', entryPoints: ['oma-tunnel'], service: `wordpress-${route.name}` })]);
      expect(Object.values(routers).filter((router: any) => router.entryPoints.includes('oma-tunnel'))).toEqual(aliases);
      const staticConfig = parse(await readFile(ctx.p('system', 'traefik', 'traefik.yml'), 'utf8'));
      expect(staticConfig.entryPoints['oma-tunnel']).toEqual({ address: ':8093' });
    }
  } finally { mock.mockRestore(); }
}));

test('catalog replaces tunnel routes without stopping the old connector before the hosting readiness gate', () => fixture(async (ctx, oma) => {
  await installFixture(ctx);
  const dir = join(oma, '..'), lock = join(oma, '.operation');
  const owner = randomUUID(), peer = '10.11.12.10', consoleUrl = 'https://console.example.test';
  const previous = `ingress: {mode: tunnel, httpPort: 18080}\nconsole: {url: ${consoleUrl}, registrationEnabled: false}\n`;
  const next = 'ingress: {mode: local}\nconsole: {url: http://localhost:3000, registrationEnabled: false}\n';
  await writeJson(managedConnectorStatePath(oma), { version: 1, owner, mode: 'own', consoleUrl, peer, enabled: true, activation: 'active' }, 0o600);
  const calls: string[] = [];
  const start = spyOn(connector, 'startManagedConnector').mockImplementation(async () => { calls.push('start connector'); });
  const stop = spyOn(connector, 'stopManagedConnector').mockImplementation(async () => { calls.push('stop connector'); });
  const disable = spyOn(connector, 'disableManagedConnector').mockImplementation(async (_oma, _docker, ownOwner) => {
    expect(ownOwner).toBe(owner);
    calls.push('disable connector');
  });
  try {
    const prior = resolveNativeSettings({ ingress: { mode: 'tunnel', httpPort: 18080 }, console: { url: consoleUrl, registrationEnabled: false } }, false, peer);
    const staticConfig = async () => parse(await readFile(ctx.p('system', 'traefik', 'traefik.yml'), 'utf8'));
    await syncCatalogRuntime(oma, 'start', undefined, undefined, prior);
    expect((await staticConfig()).entryPoints['oma-tunnel']).toEqual({ address: ':8093' });
    calls.length = 0;
    await write(join(oma, 'config.yaml'), next, 0o600);
    await mkdir(lock, { mode: 0o700 });
    try {
      await queueHostingApply(dir, { previous, next, mode: 'local', consoleUrl: 'http://localhost:3000', ownConnectorToDisable: owner }, { launch: async () => {} });
    } finally { await rmdir(lock); }
    const replacement = resolveNativeSettings({ console: { registrationEnabled: false } });
    await runQueuedHostingApply(dir, { responseGraceMs: 0, docker: () => ({}), async lifecycle(verb) {
      if (verb === 'stop') await syncCatalogRuntime(oma, 'stop');
      if (verb === 'start') await syncCatalogRuntime(oma, 'start', undefined, undefined, replacement);
    }, async verify() {
      expect((await staticConfig()).entryPoints['oma-tunnel']).toBeUndefined();
      expect(calls).toEqual([]);
      calls.push('ready');
    } });
    expect(calls).toEqual(['ready', 'disable connector']);
  } finally { start.mockRestore(); stop.mockRestore(); disable.mockRestore(); }
}));

test('public HTTP readiness verifies both recovery and the exact public host locally', () => catalogFixture(async ({ ctx, oma, configure }) => {
  const ready = () => new Response('OK', { headers: { 'X-OMA-Core': 'console' } });
  const recovery = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: ready });
  let publicReady = false;
  const hosts: string[] = [];
  const publicEdge = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(request) {
    hosts.push(request.headers.get('host') ?? '');
    return publicReady ? ready() : new Response('Missing', { status: 404 });
  } });
  try {
    await configure();
    const config = await ctx.config();
    await ctx.saveConfig({ ...config, ingress: { ...config.ingress, console_port: recovery.port, public_console_port: publicEdge.port } });
    await writeJson(ctx.p('system', 'traefik', 'console-host.json'), { host: '203.0.113.10' });
    await expect(probeConsoleIngress(oma, undefined, 120)).rejects.toThrow(/203\.0\.113\.10/);
    publicReady = true;
    await probeConsoleIngress(oma, undefined, 500);
    expect(hosts).not.toHaveLength(0);
    expect(new Set(hosts)).toEqual(new Set([`203.0.113.10:${publicEdge.port}`]));
  } finally { await Promise.all([recovery.stop(true), publicEdge.stop(true)]); }
}));

test('an alias saved after worker preflight cannot become public when Traefik routes load', async () => fixture(async (ctx, oma, calls) => {
  await installFixture(ctx);
  const dir = join(oma, '..');
  const previous = 'ingress: {mode: local}\n';
  const next = 'ingress: {mode: direct, acmeEmail: ops@example.test}\nconsole: {url: https://console.example.test, registrationEnabled: false}\n';
  const file = join(oma, 'config.yaml'), lock = join(oma, '.operation');
  await write(file, next, 0o600);
  await mkdir(lock, { mode: 0o700 });
  try { await queueHostingApply(dir, { previous, next, mode: 'direct', consoleUrl: 'https://console.example.test' }, { launch: async () => {} }); }
  finally { await rmdir(lock); }
  const app = (await ctx.apps()).find(app => app.id === 'wordpress')!;
  const route = app.manifest.routes.find(route => !route.private)!;
  let result: unknown;
  await runQueuedHostingApply(dir, { responseGraceMs: 0, async lifecycle(verb) {
    if (verb !== 'start' || await readFile(file, 'utf8') !== next) return;
    await ctx.saveApp({ ...app, domains: { [route.name]: ['saved.example.test'] } });
    const direct = resolveNativeSettings({ ingress: { mode: 'direct', acmeEmail: 'ops@example.test' },
      console: { url: 'https://console.example.test', registrationEnabled: false } });
    try { await syncCatalogRuntime(oma, 'start', undefined, undefined, direct); }
    catch (error) { result = error; throw error; }
  } });
  expect(String(result)).toContain('expose saved app aliases');
  expect(calls.some(call => call.startsWith('up '))).toBe(false);
  expect(await readFile(file, 'utf8')).toBe(previous);
}));

test('a queued own-tunnel socket proof failure rolls back while ordinary boot keeps private recovery', () => fixture(async (ctx, oma) => {
  await installFixture(ctx);
  const dir = join(oma, '..'), lock = join(oma, '.operation'), file = join(oma, 'config.yaml');
  const previous = 'ingress: {mode: local}\n';
  const next = 'ingress: {mode: tunnel, httpPort: 18080}\nconsole: {url: https://console.example.test, registrationEnabled: false}\n';
  const consoleUrl = 'https://console.example.test', peer = '10.11.12.10';
  await writeJson(managedConnectorStatePath(oma), { version: 1, owner: randomUUID(), mode: 'own', consoleUrl,
    peer, enabled: false, activation: 'staged' }, 0o600);
  await write(file, next, 0o600);
  const mock = spyOn(connector, 'startManagedConnector').mockRejectedValue(new Error('synthetic socket proof failure'));
  try {
    const settings = resolveNativeSettings({ console: { url: consoleUrl, registrationEnabled: false }, ingress: { mode: 'tunnel', httpPort: 18080 } }, false, peer);
    await syncCatalogRuntime(oma, 'start', undefined, undefined, settings);
    await mkdir(lock, { mode: 0o700 });
    try { await queueHostingApply(dir, { previous, next, mode: 'tunnel', consoleUrl }, { launch: async () => {} }); }
    finally { await rmdir(lock); }
    await runQueuedHostingApply(dir, { responseGraceMs: 0, async lifecycle(verb) {
      if (verb === 'start' && await readFile(file, 'utf8') === next) await syncCatalogRuntime(oma, 'start', undefined, undefined, settings);
    } });
    expect(await readFile(file, 'utf8')).toBe(previous);
  } finally { mock.mockRestore(); }
}));

test('stack shutdown stops its catalog projects and live tunnel without changing which apps come back', async () => fixture(async (ctx, oma, calls) => {
  await installFixture(ctx);
  const locks = await Promise.all((await ctx.apps()).map(app => readFile(ctx.p('apps', app.id, 'app.lock.json'), 'utf8')));
  await syncCatalogRuntime(oma, 'stop');
  expect(calls).toContain(`stop ${tunnelId}`);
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
  const separate = resolveNativeSettings({ ingress: { httpPort: 18080 } });
  expect((await validateCatalogIngress(oma, separate)).entrypoint).toBe('recovery');
  const shared = resolveNativeSettings({ ports: { console: 18080 } });
  await expect(validateCatalogIngress(oma, shared)).rejects.toThrow(/already used by catalog app/);
  const failures: unknown[] = [];
  await expect(syncCatalogRuntime(oma, 'start', undefined, undefined, shared, failure => failures.push(failure)))
    .rejects.toThrow(/already used by catalog app/);
  expect(calls).toEqual([]);
  expect(failures).toEqual([]);
}));

test('an existing public route gains its verification identity without restarting Traefik', async () => fixture(async (ctx, oma, calls) => {
  await installFixture(ctx);
  const settings = resolveNativeSettings({ console: { url: 'https://console.example.test' },
    ingress: { mode: 'external', httpPort: 18080, trustedProxyIps: ['192.0.2.1'] } });
  const previous = await ctx.config();
  const plan = planConsoleIngress(settings, previous);
  await ctx.saveConfig({ ...previous, ingress: plan.config });
  await write(ctx.p('system', 'traefik', 'dynamic', consoleRouteFile), stringify(consoleRoutes(plan, 'http://oma-console-backend:13000')));
  const reservation = ctx.p('system', 'traefik', 'console-host.json');
  await writeJson(reservation, { host: 'stale.example.test' });
  await syncCatalogRuntime(oma, 'start', undefined, undefined, settings);
  const saved = JSON.parse(await readFile(reservation, 'utf8'));
  expect(saved).toMatchObject({
    host: 'console.example.test', external_https: true, trusted_peers: ['192.0.2.1'],
    app_alias_hosting: { mode: 'external', target: expect.stringMatching(/^[a-f0-9]{64}$/), revision: expect.any(String) },
    public_identity_version: 1, public_identity: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  expect(calls.filter(call => call.endsWith(ctx.appProject('traefik')))).toEqual([`up ${ctx.appProject('traefik')}`]);
  expect(await readFile(ctx.p('system', 'traefik', 'dynamic', consoleRouteFile), 'utf8')).toContain('X-OMA-Public-Identity:');
}));

test('monitored startup restores core ingress with zero enabled catalog apps', () => fixture(async (ctx, oma, calls) => {
  await installFixture(ctx);
  for (const app of await ctx.apps()) await ctx.saveApp({ ...app, desired_state: 'stopped' });
  const settings = resolveNativeSettings({});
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
  const settings = resolveNativeSettings({});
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
  const settings = resolveNativeSettings({});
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

test('every non-local ingress mode closes web registration, even when a hand-edited config leaves it open', () => {
  expect(resolveNativeSettings({}).console.OMA_REGISTRATION_ENABLED).toBe('true');
  expect(resolveNativeSettings({ console: { registrationEnabled: false } }).console.OMA_REGISTRATION_ENABLED).toBe('false');
  const https = 'https://console.example.test';
  for (const config of [
    { console: { url: https }, ingress: { mode: 'direct' as const, acmeEmail: 'ops@example.test' } },
    { console: { url: https, registrationEnabled: true }, ingress: { mode: 'external' as const, trustedProxyIps: ['192.0.2.10'] } },
    { console: { url: 'http://console.example.test:8080' }, ingress: { mode: 'external' as const } },
    { console: { url: https }, ingress: { mode: 'tunnel' as const } },
    { console: { url: https, registrationEnabled: true }, ingress: { mode: 'direct' as const, acmeEmail: 'ops@example.test' } },
    { console: { url: 'http://console.example.test:8080', registrationEnabled: true }, ingress: { mode: 'external' as const } },
    { console: { url: https, registrationEnabled: true }, ingress: { mode: 'tunnel' as const } },
    { console: { url: 'http://203.0.113.10:8080', registrationEnabled: true }, ingress: { mode: 'public-http' as const } },
  ]) expect(resolveNativeSettings(config).console.OMA_REGISTRATION_ENABLED).toBe('false');
});

test('API docs default off in public modes but follow an explicit setting', () => {
  const https = 'https://console.example.test';
  const direct = { mode: 'direct' as const, acmeEmail: 'ops@example.test' };
  expect(resolveNativeSettings({}).console.OMA_DOCS_ENABLED).toBe('true');
  expect(resolveNativeSettings({ console: { docsEnabled: false } }).console.OMA_DOCS_ENABLED).toBe('false');
  expect(resolveNativeSettings({ console: { url: https }, ingress: direct }).console.OMA_DOCS_ENABLED).toBe('false');
  expect(resolveNativeSettings({ console: { url: https }, ingress: { mode: 'tunnel' } }).console.OMA_DOCS_ENABLED).toBe('false');
  expect(resolveNativeSettings({ console: { url: https, docsEnabled: true }, ingress: direct }).console.OMA_DOCS_ENABLED).toBe('true');
});
