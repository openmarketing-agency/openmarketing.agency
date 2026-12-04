import { afterEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { parse } from 'yaml';
import { Context } from '../src/app-manager/core/context';
import { readEnv, writeJson } from '../src/app-manager/core/fs';
import { Operation, planFor } from '../src/app-manager/core/operation';
import { Manifest, type InstalledApp } from '../src/app-manager/schemas';
import { serveHostAppManager } from '../src/host-app-manager';
import { createNativeAppBackend } from '../src/native-app-manager';
import { domain, installOne } from '../src/app-manager/apps';
import { publicAppAccessTargets, refreshDomainPublicUrl } from '../src/app-manager/apps/domains';
import { renderRoutes } from '../src/app-manager/routing';
import { verifyPublicTargets } from '../src/public-access-check';
import { runApps } from '../src/app-manager/cli';

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

const publicRoute = { name: 'web', host: '{appId}.{base_domain}', port: 8080 };
async function installFixture(ctx: Context, id: string, routes: Array<typeof publicRoute & { private?: boolean }> = [publicRoute], domains: InstalledApp['domains'] = {}) {
  const hook = { service: id, script: 'hooks/verify.sh' };
  await ctx.saveApp({
    id, deployment_id: randomUUID(), version: '1', catalog: 'fixture', fingerprint: 'fixture',
    manifest: Manifest.parse({ id, name: id, version: '1', description: '', main_service: id,
      resources: { memory_mb: 0, disk_mb: 0 }, routes: routes.map(route => ({ service: id, ...route })),
      hooks: { setup: hook, verify: hook } }),
    desired_state: 'running', state: 'running', links: {}, domains, outputs: [], installed_at: '', updated_at: '',
    last_verify: null, last_backup: null,
  });
}

async function fixture(installed = false) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'oma-domains-')));
  dirs.push(root);
  const home = installed ? join(root, '.oma', 'catalog-apps') : root;
  await mkdir(home, { recursive: true });
  const dockerBinary = join(home, 'docker-fixture');
  await writeFile(dockerBinary, '#!/bin/sh\ncase "$1" in run) /bin/cat >/dev/null;; esac\n', { mode: 0o700 });
  const ctx = new Context({ home, dockerBinary, quiet: true });
  await ctx.saveConfig({
    instance_id: 'inst_domains', base_domain: 'example.test',
    ingress: { http_port: 18080, https_port: 18443, private_port: 18090, tls: 'off', acme_email: null },
    channel: 'pinned', release_url: 'https://example.test', updates: 'off',
    backup: { repository: null, policy: 'self-managed', nightly_window: '01:00-05:00' }, heartbeat: { url: null },
  });
  await installFixture(ctx, 'testapp', [publicRoute, { ...publicRoute, name: 'docs', host: 'docs.example.test' }],
    { web: ['saved.example.test'] });
  return ctx;
}

const operatorKey = 'a'.repeat(64), inventoryKey = 'b'.repeat(64), provisionKey = 'c'.repeat(64);
function bridge(ctx: Context) {
  const server = serveHostAppManager({ port: 0, operatorKey, inventoryKey, provisionKey,
    adapter: createNativeAppBackend(ctx.home, async () => { throw new Error('Unexpected Workspace lookup'); }, ctx.opts) });
  return { close: server.close, call: (id: string, key?: string, data?: unknown) => fetch(
    `http://127.0.0.1:${server.port}/apps/${id}/domains`, {
      method: data === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json',
        ...(key ? { authorization: `Bearer ${key}` } : {}) },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    }) };
}

test('the operator can read public route names, generated hosts and saved aliases by inventory ID', async () => {
  const server = bridge(await fixture());
  try {
    const result = await server.call('testapp', operatorKey);
    expect(result.status).toBe(200);
    expect(result.headers.get('Cache-Control')).toBe('no-store');
    expect(await result.json()).toEqual({ routes: [
      { name: 'web', host: 'testapp.example.test', domains: ['saved.example.test'] },
      { name: 'docs', host: 'docs.example.test', domains: [] },
    ] });
  } finally { await server.close(); }
});

test('Public HTTP records an operator-confirmed exact alias without changing the route or running Docker', async () => {
  const ctx = await fixture(true);
  const config = await ctx.config();
  await ctx.saveConfig({ ...config, ingress: { ...config.ingress, bind_address: '127.0.0.1', public_console_port: 18081 } });
  await writeJson(ctx.p('system', 'traefik', 'console-host.json'), { host: '192.0.2.42', app_alias_entrypoint: 'public-console' });
  const app = await ctx.app('testapp');
  app.domains = { web: ['Saved.Example.Test.', 'other.example.test', 'local.localhost'], docs: ['media.example.test'] };
  await ctx.saveApp(app);
  await renderRoutes(ctx, app);
  const route = Bun.file(ctx.p('system', 'traefik', 'dynamic', 'testapp.yml'));
  const originalRoute = await route.text();
  await writeFile(ctx.opts.dockerBinary!, '#!/bin/sh\nprintf called > "${0%/*}/docker-called"\nexit 1\n');
  const server = bridge(ctx);
  try {
    const { routes } = await (await server.call('testapp', operatorKey)).json();
    expect(routes[0].domains).toEqual(['saved.example.test', 'other.example.test', 'local.localhost']);
    expect(routes[0].public_access).toEqual([
      { host: 'saved.example.test', url: 'http://saved.example.test:18081', revision: expect.any(String) },
      { host: 'other.example.test', url: 'http://other.example.test:18081', revision: expect.any(String) },
    ]);
    const request = { action: 'confirm-public-access', host: 'saved.example.test', route: 'web', revision: routes[0].public_access[0].revision };
    expect((await server.call('testapp', undefined, request)).status).toBe(401);
    expect((await server.call('testapp', provisionKey, request)).status).toBe(403);
    expect((await server.call('testapp', operatorKey, { ...request, route: 'docs' })).status).toBe(409);
    expect((await server.call('testapp', operatorKey, { ...request, host: 'other.example.test' })).status).toBe(409);
    const result = await server.call('testapp', operatorKey, request);
    expect(result.status).toBe(200);
    const { routes: confirmed } = await result.json();
    expect(confirmed[0].public_access).toEqual([
      { ...routes[0].public_access[0], confirmed_at: expect.any(String) }, routes[0].public_access[1],
    ]);
    expect(confirmed[1]).toEqual(routes[1]);
    expect(await route.text()).toBe(originalRoute);
    expect(await Bun.file(ctx.p('docker-called')).exists()).toBe(false);
  } finally { await server.close(); }
  const reopened = bridge(ctx);
  try {
    const { routes } = await (await reopened.call('testapp', operatorKey)).json();
    expect(routes[0].public_access[0]).toHaveProperty('confirmed_at');
  } finally { await reopened.close(); }
});

test('removing and re-adding an alias invalidates both its receipt and the old confirmation request', async () => {
  const ctx = await fixture(true);
  const config = await ctx.config();
  await ctx.saveConfig({ ...config, ingress: { ...config.ingress, bind_address: '127.0.0.1', public_console_port: 18081 } });
  await writeJson(ctx.p('system', 'traefik', 'console-host.json'), { host: '192.0.2.42', app_alias_entrypoint: 'public-console' });
  await writeFile(ctx.opts.dockerBinary!, `#!/bin/sh
case "$1 $2" in
  'volume inspect') printf '[{"Options":{"device":"%s/volumes/traefik_dynamic","type":"none","o":"bind"}}]\n' "\${0%/*}";;
  'run --rm') /bin/cat > /dev/null;;
esac
`);
  const server = bridge(ctx);
  const app = 'testapp', host = 'saved.example.test', route = 'web';
  try {
    const access = async () => (await (await server.call(app, operatorKey)).json()).routes[0].public_access?.[0];
    const before = await access();
    const confirm = { action: 'confirm-public-access', host, route, revision: before.revision };
    expect((await server.call(app, operatorKey, confirm)).status).toBe(200);
    await domain(ctx, 'remove', app, host);
    expect(await access()).toBeUndefined();
    await domain(ctx, 'add', app, host);
    expect(await access()).not.toHaveProperty('confirmed_at');
    expect((await access()).revision).not.toBe(before.revision);
    expect((await server.call(app, operatorKey, confirm)).status).toBe(409);
  } finally { await server.close(); }
});

test('only the checked public app alias is verified and a new alias generation rejects an in-flight result', async () => {
  const ctx = await fixture(true);
  const config = await ctx.config();
  await ctx.saveConfig({ ...config, ingress: { ...config.ingress, public_console_port: 18081 } });
  await writeJson(ctx.p('system', 'traefik', 'console-host.json'), { host: '192.0.2.42', app_alias_entrypoint: 'public-console' });
  const app = await ctx.app('testapp');
  app.domains.web.push('other.example.test', 'local.localhost');
  app.domains.docs = ['media.example.test'];
  await ctx.saveApp(app);
  await renderRoutes(ctx, app);
  const verifier = { origin: 'https://verifier.example.test', token: 'c'.repeat(64) };
  await writeFile(ctx.p('..', 'public-access-verifier.json'), JSON.stringify(verifier), { mode: 0o600 });
  const originalRoutes = await Bun.file(ctx.p('system', 'traefik', 'dynamic', 'testapp.yml')).text();
  const targets = await publicAppAccessTargets(ctx);
  expect(targets.map(target => target.origin).sort()).toEqual([
    'http://media.example.test:18081', 'http://other.example.test:18081', 'http://saved.example.test:18081',
  ]);
  const saved = targets.find(target => target.origin.includes('saved.'))!;
  const other = targets.find(target => target.origin.includes('other.'))!;
  const docs = targets.find(target => target.origin.includes('media.'))!;
  expect(saved.identity).not.toBe(docs.identity);
  expect(originalRoutes).toContain(saved.identity);
  await verifyPublicTargets(verifier, [saved, docs], new AbortController().signal, async (_url, init) =>
    Response.json({ nonce: JSON.parse(String(init.body)).nonce, identity: saved.identity }));
  expect(await Bun.file(ctx.p('system', 'traefik', 'dynamic', 'testapp.yml')).text()).toBe(originalRoutes);
  const changed = await ctx.app('testapp');
  changed.domain_access!.push({ route: 'web', host: 'other.example.test', generation: randomUUID() });
  await ctx.saveApp(changed);
  await expect(other.accept(new AbortController().signal)).rejects.toMatchObject({ code: 'DOMAIN_CONFIRMATION_STALE' });
  const server = bridge(ctx);
  try {
    const { routes } = await (await server.call('testapp', operatorKey)).json();
    expect(routes[0].public_access[0]).toMatchObject({ host: 'saved.example.test', verified_at: expect.any(String) });
    expect(routes[0].public_access[0]).not.toHaveProperty('confirmed_at');
    for (const pending of [routes[0].public_access[1], routes[1].public_access[0]]) {
      expect(pending).toMatchObject({ verification_enabled: true });
      expect(pending).not.toHaveProperty('verified_at');
    }
  } finally { await server.close(); }
});

test('private hosting and app routes refuse confirmation', async () => {
  const ctx = await fixture(true);
  const config = await ctx.config();
  await ctx.saveConfig({ ...config, ingress: { ...config.ingress, bind_address: '127.0.0.1', tls: 'off' } });
  await writeJson(ctx.p('system', 'traefik', 'console-host.json'), { host: 'localhost' });
  await installFixture(ctx, 'privateapp', [{ ...publicRoute, private: true }], { web: ['saved.example.test'] });
  const server = bridge(ctx);
  try {
    const request = { action: 'confirm-public-access', host: 'saved.example.test', route: 'web', revision: 'a'.repeat(64) };
    expect((await server.call('testapp', operatorKey, request)).status).toBe(409);
    expect((await server.call('privateapp', operatorKey, request)).status).toBe(404);
    expect((await (await server.call('testapp', operatorKey)).json()).routes[0]).not.toHaveProperty('public_access');
    expect((await ctx.app('testapp')).domain_access).toBeUndefined();
  } finally { await server.close(); }
});

test('the bridge and CLI see the same aliases and remove them by canonical DNS name', async () => {
  const ctx = await fixture();
  const server = bridge(ctx);
  try {
    const added = await server.call('testapp', operatorKey, { action: 'add', route: 'docs', host: 'New.Example.Test.' });
    expect(added.status).toBe(200);
    expect(await added.json()).toEqual({ routes: [
      { name: 'web', host: 'testapp.example.test', domains: ['saved.example.test'] },
      { name: 'docs', host: 'docs.example.test', domains: ['new.example.test'] },
    ] });
    expect(await domain(ctx, 'list', 'testapp', undefined, 'docs')).toEqual({ app: 'testapp', domains: { docs: ['new.example.test'] } });
    const cli = Bun.spawnSync([process.execPath, join(import.meta.dir, '../src/cli.ts'), 'apps', '--home', ctx.home, '--output', 'json',
      'domain', 'list', 'testapp', '--route', 'docs']);
    expect(cli.exitCode).toBe(0);
    expect(JSON.parse(cli.stdout.toString())).toMatchObject({ ok: true, data: { app: 'testapp', domains: { docs: ['new.example.test'] } } });
    const rendered = Bun.file(ctx.p('system', 'traefik', 'dynamic', 'testapp.yml'));
    expect(await rendered.text()).toContain('Host(`docs.example.test`) || Host(`new.example.test`)');

    const removed = await server.call('testapp', operatorKey, { action: 'remove', route: 'docs', host: 'NEW.EXAMPLE.TEST' });
    expect(removed.status).toBe(200);
    expect(await removed.json()).toMatchObject({ routes: [{ name: 'web' }, { name: 'docs', domains: [] }] });
    expect(await rendered.text()).not.toContain('new.example.test');

    await domain(ctx, 'add', 'testapp', 'cli.example.test');
    expect(await (await server.call('testapp', operatorKey)).json()).toMatchObject({ routes: [
      { name: 'web', domains: ['saved.example.test', 'cli.example.test'] }, { name: 'docs', domains: [] },
    ] });
  } finally { await server.close(); }
});

test('adding an alias refuses generated hosts, other aliases, and the reserved Console host', async () => {
  const ctx = await fixture();
  await installFixture(ctx, 'testother', [publicRoute], { web: ['other.example.test'] });
  await installFixture(ctx, 'privateapp', [{ ...publicRoute, private: true }], { web: ['private-only.example.test'] });
  await writeJson(ctx.p('system', 'traefik', 'console-host.json'), { host: 'console.example.test' });
  const server = bridge(ctx);
  try {
    for (const host of ['testapp.example.test', 'TestOther.Example.Test.', 'other.example.test', 'docs.example.test', 'CONSOLE.EXAMPLE.TEST', 'saved.example.test']) {
      const response = await server.call('testapp', operatorKey, { action: 'add', route: 'docs', host });
      expect(response.status).toBe(409);
      expect(await response.json()).toHaveProperty('error');
    }
    expect((await ctx.app('testapp')).domains).toEqual({ web: ['saved.example.test'] });
    expect((await server.call('testapp', operatorKey, { action: 'add', route: 'web', host: 'private-only.example.test' })).status).toBe(200);
  } finally { await server.close(); }
});

test('different app claims are serialized by the manager lock', async () => {
  const ctx = await fixture();
  await installFixture(ctx, 'testother');
  const server = bridge(ctx);
  try {
    const post = { action: 'add', route: 'web', host: 'shared.example.test' };
    const responses = await Promise.all(['testapp', 'testother'].map(id => server.call(id, operatorKey, post)));
    expect(responses.map(response => response.status).sort()).toEqual([200, 409]);
    expect((await ctx.apps()).filter(app => app.domains.web?.includes(post.host))).toHaveLength(1);
  } finally { await server.close(); }
});

test('adding and removing an app hostname updates the shared tunnel listener without restarting ingress', async () => {
  const ctx = await fixture();
  await writeJson(ctx.p('system', 'traefik', 'console-host.json'), {
    host: 'console.example.test', external_https: true, trusted_peers: ['10.11.12.10'], app_alias_entrypoint: 'oma-tunnel',
  });
  const routers = async () => parse(await Bun.file(ctx.p('system', 'traefik', 'dynamic', 'testapp.yml')).text()).http.routers;
  const host = 'new.example.test';
  await domain(ctx, 'add', 'testapp', host);
  expect(Object.values(await routers())).toContainEqual(expect.objectContaining({
    rule: 'Host(`new.example.test`) && (ClientIP(`10.11.12.10`))', entryPoints: ['oma-tunnel'], service: 'testapp-web',
  }));
  await expect(domain(ctx, 'add', 'testapp', 'console.example.test')).rejects.toMatchObject({ code: 'DOMAIN_IN_USE' });
  await domain(ctx, 'remove', 'testapp', host);
  expect(Object.values(await routers()).some((router: any) => router.rule.includes(host))).toBe(false);
});

test('a dedicated recovery listener does not reserve the Console hostname on the public listener', async () => {
  const ctx = await fixture();
  const config = await ctx.config();
  await ctx.saveConfig({ ...config, ingress: { ...config.ingress, bind_address: '0.0.0.0', console_port: 13000 } });
  await writeJson(ctx.p('system', 'traefik', 'console-host.json'), { host: 'localhost' });
  expect(await domain(ctx, 'add', 'testapp', 'localhost')).toMatchObject({ domains: { web: ['saved.example.test', 'localhost'] } });
});

test('a shared HTTP listener reserves the Console recovery hostname as well', async () => {
  const ctx = await fixture();
  const config = await ctx.config();
  await ctx.saveConfig({ ...config, ingress: { ...config.ingress, bind_address: '127.0.0.1', console_port: config.ingress.http_port } });
  await writeJson(ctx.p('system', 'traefik', 'console-host.json'), { host: '127.0.0.1', recovery_host: 'localhost' });
  await expect(domain(ctx, 'add', 'testapp', 'localhost')).rejects.toMatchObject({ code: 'DOMAIN_IN_USE' });
});

test('install rejects generated hosts and explicit aliases that would shadow a saved alias', async () => {
  const ctx = await fixture();
  const source = (await ctx.app('testapp')).manifest;
  const id = 'newapp';
  const manifest = Manifest.parse({ ...source, id, main_service: id, routes: [{ ...publicRoute, service: id }] });
  await mkdir(ctx.p('catalog', 'apps', id), { recursive: true });
  await writeFile(ctx.p('catalog', 'apps', id, 'manifest.yml'), 'fixture');
  const op = new Operation(ctx, planFor('install', [id], []), {});
  const conflicting = { ...manifest, routes: [{ ...manifest.routes[0], host: 'saved.example.test' }] };
  await expect(installOne(ctx, conflicting, op)).rejects.toMatchObject({ code: 'DOMAIN_IN_USE' });
  await expect(installOne(ctx, manifest, op, { domains: ['saved.example.test'] })).rejects.toMatchObject({ code: 'DOMAIN_IN_USE' });
  await expect(installOne(ctx, { ...manifest, routes: [{ ...manifest.routes[0], private: true }] }, op,
    { domains: ['private.example.test'] })).rejects.toMatchObject({ code: 'PRIVATE_ROUTE' });
  expect(await ctx.appOrNull(id)).toBeNull();
});

test('the bridge refuses non-operator keys, non-public apps, and host rule expressions', async () => {
  const ctx = await fixture();
  await installFixture(ctx, 'privateapp', [{ ...publicRoute, private: true }]);
  await installFixture(ctx, 'traefik');
  const server = bridge(ctx);
  try {
    const post = { action: 'add', route: 'web', host: 'allowed.example.test' };
    for (const data of [undefined, post]) {
      expect((await server.call('testapp', undefined, data)).status).toBe(401);
      expect((await server.call('testapp', inventoryKey, data)).status).toBe(403);
      expect((await server.call('testapp', provisionKey, data)).status).toBe(403);
      for (const id of ['privateapp', 'uninstalled', 'traefik', '..%2ftestapp']) {
        expect((await server.call(id, operatorKey, data)).status).toBe(404);
      }
    }
    for (const data of [
      { ...post, host: 'https://allowed.example.test' }, { ...post, host: '*.example.test' },
      { ...post, host: 'allowed.example.test:443' }, { ...post, host: 'untrusted.example.test\n' },
      { ...post, route: 'Host(any)' }, { ...post, private: false },
    ]) expect((await server.call('testapp', operatorKey, data)).status).toBe(400);
    expect((await server.call('testapp', operatorKey, { ...post, route: 'no-such-route' })).status).toBe(404);
    expect((await ctx.app('testapp')).domains).toEqual({ web: ['saved.example.test'] });
  } finally { await server.close(); }
});

test('a failed edge sync restores the previous route without persisting the alias', async () => {
  const ctx = await fixture();
  await renderRoutes(ctx, await ctx.app('testapp'));
  const route = Bun.file(ctx.p('system', 'traefik', 'dynamic', 'testapp.yml'));
  const lock = Bun.file(ctx.p('apps', 'testapp', 'app.lock.json'));
  const [oldRoute, oldLock] = await Promise.all([route.text(), lock.text()]);
  await mkdir(ctx.p('fake-edge'));
  await writeFile(ctx.opts.dockerBinary!, `#!/bin/sh
if [ "$1" = run ]; then
  root=$(/usr/bin/dirname "$0")
  /usr/bin/tar -xf - -C "$root/fake-edge" || exit 1
  if [ ! -f "$root/failed-once" ]; then /usr/bin/touch "$root/failed-once"; exit 1; fi
fi
`);
  const server = bridge(ctx);
  try {
    const result = await server.call('testapp', operatorKey, { action: 'add', route: 'web', host: 'rollback.example.test' });
    expect(result.status).toBe(500);
    expect(await route.text()).toBe(oldRoute);
    expect(await lock.text()).toBe(oldLock);
    expect(await Bun.file(ctx.p('fake-edge', 'testapp.yml')).text()).toBe(oldRoute);
    expect(await Bun.file(ctx.p('state', 'lock', 'owner.json')).exists()).toBe(false);
  } finally { await server.close(); }
});

const localPublicUrl = 'http://testapp.example.test:18080';
async function publicUrlFixture(id = 'testapp') {
  const ctx = await fixture();
  if (id !== 'testapp') await installFixture(ctx, id);
  const app = await ctx.app(id);
  app.domains = {};
  app.manifest.env = [{ name: 'PUBLIC_URL', value: '{url:web}', secret: false }];
  app.manifest.hooks.on_public_url = { ...app.manifest.hooks.setup, one_off: true };
  await ctx.saveApp(app);
  await mkdir(ctx.p('apps', app.id, 'hooks'));
  await writeFile(ctx.p('apps', app.id, 'hooks', 'verify.sh'), 'update public URL');
  await writeFile(ctx.p('apps', app.id, 'compose.yml'), `services: { ${id}: {} }`);
  await writeFile(ctx.p('apps', app.id, '.env'), `PUBLIC_URL=${localPublicUrl}\nOTHER_VALUE=keep\n`);
  await writeFile(ctx.opts.dockerBinary!, `#!/bin/sh
case "$1" in run) /bin/cat > /dev/null;; esac
if [ "$1" = compose ]; then
  case " $* " in
    *' run --rm -T '*) /bin/cat >> hook.log; printf '\\n' >> hook.log; /bin/cat .env >> hook.log;;
  esac
fi
`);
  return ctx;
}

test('domain refresh repairs an old generated URL without publishing an alias', async () => {
  const ctx = await publicUrlFixture();
  const old = await ctx.config();
  await ctx.saveConfig({ ...old, ingress: { ...old.ingress, console_port: 3000 } });
  const env = () => readEnv(ctx.p('apps', 'testapp', '.env'));
  const hook = ctx.p('apps', 'testapp', 'hook.log');
  const run = async (...flags: string[]) => {
    const previous = process.exitCode;
    try {
      process.exitCode = 0;
      await runApps(['domain', 'refresh', 'testapp', '--quiet', ...flags], ctx.home, () => ctx.opts);
      return process.exitCode;
    } finally { process.exitCode = previous; }
  };
  expect(await run('--plan')).toBe(0);
  expect((await env()).PUBLIC_URL).toBe(localPublicUrl);
  expect(await Bun.file(hook).exists()).toBe(false);
  expect(await run()).toBe(0);
  expect(await env()).toEqual({ PUBLIC_URL: 'http://testapp.example.test:3000', OTHER_VALUE: 'keep' });
  expect(await readFile(hook, 'utf8')).toContain("export OMA_BASE_URL='http://testapp.example.test:3000'");
  expect((await ctx.app('testapp')).domains).toEqual({});
  await rm(hook);
  expect(await run()).toBe(0);
  expect(await Bun.file(hook).exists()).toBe(false);
});

test('managed domains make the first alias canonical and removing it selects the next alias or generated URL', async () => {
  const ctx = await publicUrlFixture();
  const env = () => readEnv(ctx.p('apps', 'testapp', '.env'));
  await domain(ctx, 'add', 'testapp', 'first.example.test');
  expect(await env()).toEqual({ PUBLIC_URL: 'http://first.example.test:18080', OTHER_VALUE: 'keep' });
  const hook = Bun.file(ctx.p('apps', 'testapp', 'hook.log'));
  const first = await hook.text();
  expect(first).toContain("export OMA_BASE_URL='http://first.example.test:18080'");
  expect(first).toContain('PUBLIC_URL="http://first.example.test:18080"');
  await domain(ctx, 'add', 'testapp', 'second.example.test');
  expect(await hook.text()).toBe(first);
  expect(parse(await Bun.file(ctx.p('system', 'traefik', 'dynamic', 'testapp.yml')).text()).http.routers['testapp-web'].rule)
    .toBe('Host(`testapp.example.test`) || Host(`first.example.test`) || Host(`second.example.test`)');
  await domain(ctx, 'remove', 'testapp', 'first.example.test');
  expect((await env()).PUBLIC_URL).toBe('http://second.example.test:18080');
  expect(await hook.text()).toContain('PUBLIC_URL="http://second.example.test:18080"');
  await domain(ctx, 'remove', 'testapp', 'second.example.test');
  expect((await env()).PUBLIC_URL).toBe(localPublicUrl);
  expect(await hook.text()).toContain(`PUBLIC_URL="${localPublicUrl}"`);
});

test('a newly managed HTTPS edge refreshes the existing canonical app URL without removing its aliases', async () => {
  const ctx = await publicUrlFixture();
  await domain(ctx, 'add', 'testapp', 'first.example.test');
  await domain(ctx, 'add', 'testapp', 'second.example.test');
  await writeJson(ctx.p('system', 'traefik', 'console-host.json'), {
    host: 'console.example.test', external_https: true, trusted_peers: ['192.0.2.8'],
  });
  await refreshDomainPublicUrl(ctx, 'testapp', 'first.example.test', 'web');
  expect((await ctx.app('testapp')).domains.web).toEqual(['first.example.test', 'second.example.test']);
  expect(await readEnv(ctx.p('apps', 'testapp', '.env'))).toEqual({ PUBLIC_URL: 'https://first.example.test', OTHER_VALUE: 'keep' });
  const hook = Bun.file(ctx.p('apps', 'testapp', 'hook.log'));
  const applied = await hook.text();
  expect(applied).toContain('PUBLIC_URL="https://first.example.test"');
  await refreshDomainPublicUrl(ctx, 'testapp', 'first.example.test', 'web');
  expect(await hook.text()).toBe(applied);
});

test('managed DNS reservations prevent another deployment from claiming a formerly published hostname', async () => {
  const ctx = await fixture(true);
  const installed = await ctx.app('testapp');
  await writeJson(ctx.p('..', 'managed-tunnel.json'), { version: 1, consoleUrl: 'https://hosted-console.example.test',
    apps: { 'published.example.test': `testapp/web#${installed.deployment_id}` } }, 0o600);
  await installFixture(ctx, 'other');
  await expect(domain(ctx, 'add', 'other', 'published.example.test')).rejects.toMatchObject({ code: 'DOMAIN_IN_USE' });
  await expect(domain(ctx, 'add', 'other', 'hosted-console.example.test')).rejects.toMatchObject({ code: 'DOMAIN_IN_USE' });
});

test('a failed canonical URL hook restores the previous route, private env, lock and app URL', async () => {
  const ctx = await publicUrlFixture();
  const id = 'testapp';
  await renderRoutes(ctx, await ctx.app(id));
  const files = [ctx.p('system', 'traefik', 'dynamic', `${id}.yml`), ctx.p('apps', id, '.env'), ctx.p('apps', id, 'app.lock.json')];
  const old = await Promise.all(files.map(file => Bun.file(file).text()));
  await writeFile(ctx.opts.dockerBinary!, `#!/bin/sh
case "$1" in run) /bin/cat > /dev/null;; esac
if [ "$1" = compose ]; then
  case " $* " in
    *' up -d '*) /bin/cat .env >> ups.log;;
    *' run --rm -T '*)
      /bin/cat > last-hook.log
      /bin/cat .env > url.applied
      if /usr/bin/grep -q broken.example.test .env; then
        printf 'fixture hook failed after writing\\n' >&2; exit 1
      fi;;
  esac
fi
`);
  await expect(domain(ctx, 'add', id, 'broken.example.test')).rejects.toMatchObject({ code: 'DOMAIN_APPLY_FAILED' });
  expect(await Promise.all(files.map(file => Bun.file(file).text()))).toEqual(old);
  expect((await stat(files[1])).mode & 0o777).toBe(0o600);
  expect(await Bun.file(ctx.p('apps', id, 'url.applied')).text()).toBe(old[1]);
  expect(await Bun.file(ctx.p('apps', id, 'last-hook.log')).text()).toContain(`OMA_BASE_URL='${localPublicUrl}'`);
  expect(await Bun.file(ctx.p('apps', id, 'ups.log')).text()).toContain(`broken.example.test:18080"\nOTHER_VALUE="keep"\n${old[1]}`);
});

test('a stopped app requiring URL configuration refuses the change without starting dependencies or running hooks', async () => {
  const ctx = await publicUrlFixture();
  const id = 'testapp';
  const app = await ctx.app(id);
  app.state = app.desired_state = 'stopped';
  await ctx.saveApp(app);
  await writeFile(ctx.opts.dockerBinary!, '#!/bin/sh\nprintf called > "${0%/*}/docker-called"\nexit 1\n');
  await expect(domain(ctx, 'add', id, 'start-first.example.test')).rejects.toMatchObject({ code: 'APP_NOT_RUNNING' });
  expect(await ctx.app(id)).toEqual(app);
  expect((await readEnv(ctx.p('apps', id, '.env'))).PUBLIC_URL).toBe(localPublicUrl);
  expect(await Bun.file(ctx.p('docker-called')).exists()).toBe(false);
});

test('a fresh install renders the first --domain before setup runs', async () => {
  const ctx = await publicUrlFixture();
  const id = 'firstinstall';
  const source = (await ctx.app('testapp')).manifest;
  const manifest = Manifest.parse({ ...source, id, main_service: id, routes: [{ ...publicRoute, service: id }],
    hooks: { setup: { ...source.hooks.setup, service: id }, verify: { ...source.hooks.verify, service: id } } });
  await mkdir(ctx.p('catalog', 'apps', id, 'hooks'), { recursive: true });
  await writeFile(ctx.p('catalog', 'apps', id, 'manifest.yml'), 'fixture');
  await writeFile(ctx.p('catalog', 'apps', id, 'compose.yml'), 'services: { firstinstall: { profiles: [tools] } }');
  await writeFile(ctx.p('catalog', 'apps', id, 'hooks', 'verify.sh'), 'fixture hook');
  await writeJson(ctx.p('state', 'catalog.lock.json'), { version: 'fixture' });
  const op = new Operation(ctx, planFor('install', [id], []), {});
  await installOne(ctx, manifest, op, { domains: ['first.example.test', 'second.example.test'] });
  expect((await readEnv(ctx.p('apps', id, '.env'))).PUBLIC_URL).toBe('http://first.example.test:18080');
  expect(await Bun.file(ctx.p('apps', id, 'hook.log')).text()).toContain("export OMA_BASE_URL='http://first.example.test:18080'");
});

test('external HTTPS aliases use a trusted socket-peer rule and fixed forwarded headers; the generated route stays HTTP', async () => {
  const ctx = await publicUrlFixture();
  const app = await ctx.app('testapp');
  // Catalog-defined route names must not collide with generated alias router names.
  app.manifest.routes.push({ ...app.manifest.routes[0], name: 'web-alias-0', host: 'separate.example.test' });
  await ctx.saveApp(app);
  await writeJson(ctx.p('system', 'traefik', 'console-host.json'), {
    host: 'console.example.test', external_https: true, trusted_peers: ['192.0.2.8', '2001:db8::/64'],
  });
  await domain(ctx, 'add', 'testapp', 'secure.example.test');
  await domain(ctx, 'add', 'testapp', 'secondary.example.test');
  expect((await readEnv(ctx.p('apps', 'testapp', '.env'))).PUBLIC_URL).toBe('https://secure.example.test');
  const { routers, middlewares } = parse(await Bun.file(ctx.p('system', 'traefik', 'dynamic', 'testapp.yml')).text()).http;
  expect(routers['testapp-web']).toMatchObject({ rule: 'Host(`testapp.example.test`)', middlewares: ['testapp-identity'] });
  expect(routers['testapp-web-alias-0'].rule).toBe('Host(`separate.example.test`)');
  for (const host of ['secure.example.test', 'secondary.example.test']) {
    const router = Object.values(routers).find((route: any) => route.rule.startsWith(`Host(\`${host}\`) &&`)) as any;
    expect(router).toMatchObject({ rule: `Host(\`${host}\`) && (ClientIP(\`192.0.2.8\`) || ClientIP(\`2001:db8::/64\`))`, entryPoints: ['web'], service: 'testapp-web' });
    expect(middlewares[router.middlewares[1]].headers.customRequestHeaders).toEqual({
      Forwarded: '', 'X-Forwarded-Proto': 'https', 'X-Forwarded-Port': '443', 'X-Forwarded-Host': host,
    });
  }
  await domain(ctx, 'remove', 'testapp', 'secure.example.test');
  expect((await readEnv(ctx.p('apps', 'testapp', '.env'))).PUBLIC_URL).toBe('https://secondary.example.test');
});

test('publishing an existing WordPress removes the local-only security exception without replacing its Compose settings', async () => {
  const ctx = await publicUrlFixture('wordpress');
  const file = ctx.p('apps', 'wordpress', 'compose.generated.yml');
  await writeFile(file, `services:
  wordpress:
    environment:
      OMA_WORDPRESS_LOCAL_ONLY: '1'
      UNRELATED: keep
  wpcli:
    environment:
      OMA_WORDPRESS_LOCAL_ONLY: '1'
`);
  await domain(ctx, 'add', 'wordpress', 'site.example.test');
  const { services } = parse(await Bun.file(file).text());
  expect(services.wordpress.environment).toEqual({ UNRELATED: 'keep' });
  expect(services.wpcli.environment?.OMA_WORDPRESS_LOCAL_ONLY).toBeUndefined();
});
