import { expect, test } from 'bun:test';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '../src/app-manager/core/context';
import { init } from '../src/app-manager/core/init';
import { install } from '../src/app-manager/apps';
import { compose, docker } from '../src/app-manager/docker';
import { consoleNetwork } from '../src/app-manager/routing';
import { resolveNativeSettings } from '../src/native-compose';
import { stageCatalogUrlMigration, syncCatalogRuntime } from '../src/catalog-runtime';

// Do not use any existing installation, host port, volumes, or credentials.
test.skipIf(process.env.OMA_TEST_DOCKER !== '1')('reconfigure moves a real WordPress site from its legacy port into the private listener', async () => {
  const listeners = Array.from({ length: 3 }, () => Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() }));
  const [oldPort, nextPort, privatePort] = listeners.map(server => server.port!);
  for (const server of listeners) server.stop(true);
  const root = await realpath(await mkdtemp(join(tmpdir(), 'oma-wordpress-migration-')));
  const oma = join(root, '.oma');
  const ctx = new Context({ home: join(oma, 'catalog-apps'), quiet: true, timeout: '90' });
  const origin = (port: number) => `http://wordpress.localhost:${port}`;
  const get = (port: number, path = '/') => fetch(`http://127.0.0.1:${port}${path}`, {
    headers: { Host: `wordpress.localhost:${port}` }, redirect: 'manual', signal: AbortSignal.timeout(5000),
  });
  const assertWordPress = async (port: number) => {
    const response = await get(port, '/?rest_route=/');
    expect(response.status).toBe(200);
    expect(response.headers.get('X-OMA-App')).toBe('wordpress');
    expect(await response.json()).toMatchObject({ home: origin(port), url: origin(port) });
  };
  try {
    await init(ctx, { httpPort: oldPort, privatePort });
    await install(ctx, ['wordpress'], {});
    await assertWordPress(oldPort);
    await syncCatalogRuntime(oma, 'stop');
    const settings = resolveNativeSettings({ ports: { console: nextPort }, ingress: { privatePort } });
    await expect(syncCatalogRuntime(oma, 'start', undefined, undefined, settings)).rejects.toThrow(/oma reconfigure/);
    expect(await stageCatalogUrlMigration(oma, settings)).toEqual(['wordpress']);
    await syncCatalogRuntime(oma, 'start', undefined, undefined, settings);
    await assertWordPress(nextPort);
    expect((await get(nextPort)).status).toBe(200);
    await expect(get(oldPort)).rejects.toThrow();
    expect(await stageCatalogUrlMigration(oma, settings)).toEqual([]);
  } finally {
    for (const app of ['wordpress', 'traefik']) {
      const installed = await ctx.appOrNull(app);
      if (installed) await compose(ctx, app, ['down', '--remove-orphans'], { allowFailure: true });
      for (const volume of installed?.manifest.volumes ?? []) await docker(ctx, ['volume', 'rm', ctx.volume(app, volume.key)], { allowFailure: true });
    }
    for (const network of [ctx.edgeNetwork, consoleNetwork(ctx)]) await docker(ctx, ['network', 'rm', network], { allowFailure: true });
    await rm(root, { recursive: true, force: true });
  }
}, 180_000);
