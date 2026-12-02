import { afterEach, expect, spyOn, test } from 'bun:test';
import { parse } from 'yaml';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Context } from '../../src/app-manager/core/context';
import { readEnv, writeJson } from '../../src/app-manager/core/fs';
import { loadManifest } from '../../src/app-manager/catalog';
import { renderApp } from '../../src/app-manager/apps/render';
import { checkPlatforms, domain, dockerPlatform } from '../../src/app-manager/apps/index';
import { tunnel } from '../../src/app-manager/tunnel';
import { inventory } from '../../src/app-manager/workspace-apps';
import { privateRouteUrl } from '../../src/app-manager/routing';
import { Manifest } from '../../src/app-manager/schemas';

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
  delete process.env.OMA_APPS_ALLOW_EMULATION;
});

async function manager() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'private-routes-'));
  dirs.push(dir);
  const ctx = new Context({ home: dir });
  await fs.cp('catalog', ctx.p('catalog'), { recursive: true });
  await fs.cp('tests/fixtures/catalog/apps', ctx.p('catalog', 'apps'), { recursive: true });
  await ctx.saveConfig({
    instance_id: 'inst_test', base_domain: 'example.test',
    ingress: { http_port: 18080, https_port: 18443, private_port: 18090, tls: 'acme', acme_email: 'ops@example.test' },
    channel: 'pinned', release_url: 'https://example.test', updates: 'off',
    backup: { repository: null, policy: 'self-managed', nightly_window: '01:00-05:00' },
    heartbeat: { url: null },
  });
  await writeJson(ctx.p('state', 'catalog.lock.json'), { version: '1.0', channel: 'pinned', sha256: '', signature: false });
  return ctx;
}

// Docker is never reached: every docker call succeeds with no output.
async function quietDocker() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'private-docker-'));
  dirs.push(dir);
  await fs.writeFile(path.join(dir, 'docker'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  const spawn = Bun.spawn.bind(Bun);
  return spyOn(Bun, 'spawn').mockImplementation(((argv: string[], options: any) => {
    if (Array.isArray(argv) && argv[0] === 'docker') argv = [path.join(dir, 'docker'), ...argv.slice(1)];
    return spawn(argv, options);
  }) as typeof Bun.spawn);
}

test('a private route is served on the loopback entrypoint by path, even with public TLS ingress', async () => {
  const ctx = await manager();
  const mock = await quietDocker();
  try {
    await renderApp(ctx, await loadManifest(ctx.p('catalog'), 'traefik'));
    const traefik = parse(await fs.readFile(ctx.p('apps', 'traefik', 'compose.generated.yml'), 'utf8')).services.traefik;
    expect(traefik.ports).toContain('127.0.0.1:18090:8090');
    expect(traefik.ports.filter((p: string) => p.endsWith(':8090'))).toEqual(['127.0.0.1:18090:8090']);
    const staticConfig = parse(await fs.readFile(ctx.p('system', 'traefik', 'traefik.yml'), 'utf8'));
    expect(staticConfig.entryPoints.private).toEqual({ address: ':8090' });

    await renderApp(ctx, await loadManifest(ctx.p('catalog'), 'testprivate'));
    const routes = parse(await fs.readFile(ctx.p('system', 'traefik', 'dynamic', 'testprivate.yml'), 'utf8')).http;
    const router = routes.routers['testprivate-api'];
    expect(router.entryPoints).toEqual(['private']);
    expect(router.rule).toBe('PathPrefix(`/testprivate/`) || Path(`/testprivate`)');
    expect(router.tls).toBeUndefined();
    expect(router.middlewares).toContain('testprivate-private-strip');
    expect(routes.middlewares['testprivate-private-strip']).toEqual({ stripPrefix: { prefixes: ['/testprivate'] } });
    expect(routes.services['testprivate-api'].loadBalancer.servers).toEqual([{ url: 'http://testprivate:8931' }]);
    // No public host rule anywhere for this app.
    expect(JSON.stringify(routes.routers)).not.toContain('Host(');
  } finally { mock.mockRestore(); }
});

test('a single-arch app pins its platform and inventory reports its private loopback URL', async () => {
  const ctx = await manager();
  const mock = await quietDocker();
  try {
    await renderApp(ctx, await loadManifest(ctx.p('catalog'), 'testprivate'));
    const services = parse(await fs.readFile(ctx.p('apps', 'testprivate', 'compose.generated.yml'), 'utf8')).services;
    expect(services.testprivate.platform).toBe('linux/amd64');
    const result = await inventory(ctx, async () => []);
    const row = result.apps.find((app) => app.app_id === 'testprivate');
    expect(row?.deployment?.url).toBe('http://127.0.0.1:18090/testprivate');
    expect(privateRouteUrl(await ctx.config(), 'testprivate')).toBe('http://127.0.0.1:18090/testprivate');
  } finally { mock.mockRestore(); }
});

test('multi-arch apps keep both platforms and no platform pin', async () => {
  const ctx = await manager();
  const mock = await quietDocker();
  try {
    const testclient = await loadManifest(ctx.p('catalog'), 'testclient');
    expect(testclient.platforms).toEqual(['linux/amd64', 'linux/arm64']);
    await renderApp(ctx, await loadManifest(ctx.p('catalog'), 'testapp'));
    const services = parse(await fs.readFile(ctx.p('apps', 'testapp', 'compose.generated.yml'), 'utf8')).services;
    for (const service of Object.values<any>(services)) expect(service.platform).toBeUndefined();
  } finally { mock.mockRestore(); }
});

test('private routes refuse public domains and tunnels', async () => {
  const ctx = await manager();
  const mock = await quietDocker();
  try {
    await renderApp(ctx, await loadManifest(ctx.p('catalog'), 'testprivate'));
    await expect(domain(ctx, 'add', 'testprivate', 'video.example.test')).rejects.toMatchObject({ code: 'PRIVATE_ROUTE' });
    await expect(tunnel(ctx, 'testprivate')).rejects.toMatchObject({ code: 'PRIVATE_ROUTE' });
  } finally { mock.mockRestore(); }
});

test('install refuses a single-arch app on another Docker architecture unless emulation is allowed', async () => {
  const ctx = await manager();
  const app = await loadManifest(ctx.p('catalog'), 'testprivate');
  expect(dockerPlatform('x86_64')).toBe('linux/amd64');
  expect(dockerPlatform('aarch64')).toBe('linux/arm64');
  expect(dockerPlatform('riscv64')).toBeNull();
  expect(() => checkPlatforms(ctx, [app], 'linux/amd64')).not.toThrow();
  expect(() => checkPlatforms(ctx, [app], null)).not.toThrow();
  expect(() => checkPlatforms(ctx, [app], 'linux/arm64')).toThrow(expect.objectContaining({
    code: 'UNSUPPORTED_PLATFORM', message: 'Test Private runs on linux/amd64 only; this Docker host is linux/arm64',
  }));
  process.env.OMA_APPS_ALLOW_EMULATION = '1';
  expect(() => checkPlatforms(ctx, [app], 'linux/arm64')).not.toThrow();
});

test('manifests reject mixed private and public routes and duplicate platforms', async () => {
  const base = parse(await fs.readFile('tests/fixtures/catalog/apps/testprivate/manifest.yml', 'utf8'));
  expect(Manifest.safeParse(base).success).toBe(true);
  const mixed = { ...base, routes: [...base.routes, { name: 'web', service: 'testprivate', port: 80, host: '{appId}.{base_domain}' }] };
  expect(Manifest.safeParse(mixed).success).toBe(false);
  expect(Manifest.safeParse({ ...base, platforms: ['linux/amd64', 'linux/amd64'] }).success).toBe(false);
  expect(Manifest.safeParse({ ...base, platforms: [] }).success).toBe(false);
  expect(Manifest.safeParse({ ...base, platforms: ['linux/riscv64'] }).success).toBe(false);
});

// Docker that reports one OpenScreen container in the given state.
async function openScreenDocker(state: string, health: string) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'openscreen-docker-'));
  dirs.push(dir);
  const row = JSON.stringify({ Service: 'openscreen', State: state, Health: health, Labels: '' });
  await fs.writeFile(path.join(dir, 'docker'), `#!/bin/sh\ncase " $* " in *' ps --all --format json '*) printf '%s\\n' '${row}' ;; esac\nexit 0\n`, { mode: 0o700 });
  const spawn = Bun.spawn.bind(Bun);
  return spyOn(Bun, 'spawn').mockImplementation(((argv: string[], options: any) => {
    if (Array.isArray(argv) && argv[0] === 'docker') argv = [path.join(dir, 'docker'), ...argv.slice(1)];
    return spawn(argv, options);
  }) as typeof Bun.spawn);
}

test('OpenScreen provisioning hands Workspace only the exact, healthy deployment its private endpoint and key', async () => {
  const { provisionOpenScreen } = await import('../../src/app-manager/openscreen-provision');
  const ctx = await manager();
  let mock = await quietDocker();
  let app;
  try { app = await renderApp(ctx, await loadManifest(ctx.p('catalog'), 'openscreen')); } finally { mock.mockRestore(); }
  const target = { instance_id: 'inst_test', app_id: 'openscreen' as const, deployment_id: app.deployment_id! };
  const key = (await readEnv(ctx.p('apps', 'openscreen', '.env'))).OPENSCREEN_API_KEY;
  expect(key).toMatch(/^[A-Za-z0-9_-]{64}$/);

  mock = await openScreenDocker('running', 'healthy');
  try {
    expect(await provisionOpenScreen(ctx, target)).toEqual({
      url: 'http://127.0.0.1:18090/openscreen/mcp', authorization: `Bearer ${key}`,
    });
    await expect(provisionOpenScreen(ctx, { ...target, deployment_id: '70ac0e92-590e-49a9-a815-d24a52a7b1fc' }))
      .rejects.toMatchObject({ code: 'OPENSCREEN_TARGET_CHANGED' });
    await expect(provisionOpenScreen(ctx, { ...target, instance_id: 'inst_other' }))
      .rejects.toMatchObject({ code: 'OPENSCREEN_TARGET_CHANGED' });
  } finally { mock.mockRestore(); }

  mock = await openScreenDocker('running', 'starting');
  try {
    await expect(provisionOpenScreen(ctx, target)).rejects.toMatchObject({ code: 'OPENSCREEN_PROVISION_UNAVAILABLE' });
  } finally { mock.mockRestore(); }
});

test('the OpenScreen catalog app is amd64-only, private and keeps its media out of backups', async () => {
  const ctx = await manager();
  const app = await loadManifest(ctx.p('catalog'), 'openscreen');
  expect(app.platforms).toEqual(['linux/amd64']);
  expect(app.routes).toEqual([expect.objectContaining({ name: 'api', port: 8931, private: true })]);
  expect(app.volumes).toEqual([{ key: 'media', backup: 'skip' }]);
  expect(app.env).toEqual([expect.objectContaining({ name: 'OPENSCREEN_API_KEY', generate: 'token:64', secret: true })]);
});
