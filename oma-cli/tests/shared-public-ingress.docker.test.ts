import { expect, test } from 'bun:test';
import { randomInt, randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { Context } from '../src/app-manager/core/context';
import { write, writeJson } from '../src/app-manager/core/fs';
import { HELPER_IMAGE, TRAEFIK_IMAGE } from '../src/app-manager/docker/images';
import { appPublicIdentity, configureTraefik, consoleRouteFile, consoleRoutes, renderRoutes, syncRoutes } from '../src/app-manager/routing';
import { Manifest, type InstalledApp } from '../src/app-manager/schemas';
import { configureEnrolledTunnelOrigin } from '../src/catalog-runtime';
import { enrolledTunnelEntry, isolatedTunnelOrigin } from '../src/managed-tunnel-peer';
import { planConsoleIngress, resolveNativeSettings } from '../src/native-compose';
import { publicIdentityHeader } from '../src/public-access-check';

const docker = (args: string[], required = true) => {
  const reply = Bun.spawnSync(['docker', ...args], { timeout: 10_000 });
  if (required && reply.exitCode !== 0) throw new Error(`Docker fixture ${args[0]} failed: ${reply.stderr.toString()}`);
  return reply;
};

// This uses only an internal Docker network and the generated configuration.
for (const mode of ['tunnel', 'public-http'] as const) {
  test.skipIf(process.env.OMA_TEST_DOCKER !== '1')(`${mode} sends exact Console and app hosts to different backends on one Traefik listener`, async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'oma-shared-ingress-')));
    const oma = join(root, '.oma');
    const ctx = new Context({ home: join(oma, 'catalog-apps'), quiet: true });
    const prefix = `oma-ingress-test-${randomUUID()}`;
    const network = `${prefix}-net`, edge = `${prefix}-edge`, consoleBackend = `${prefix}-console`, appBackend = `${prefix}-app`;
    const subnet = `10.243.${randomInt(256)}`, peer = `${subnet}.10`;
    const id = 'fixtureapp', privateId = 'privateapp', alias = 'blog.example.test';
    const consoleIdentity = 'a'.repeat(64);
    const tunnel = mode === 'tunnel';
    const plan = planConsoleIngress(resolveNativeSettings(tunnel ? {
      console: { url: 'https://console.example.test', registrationEnabled: false }, ingress: { mode, httpPort: 18080 },
    } : { console: { url: 'http://203.0.113.10:18081', registrationEnabled: false }, ingress: { mode } }, false, tunnel ? peer : undefined));
    const hook = { service: id, script: 'hooks/verify.sh' };
    const manifest = Manifest.parse({ id, name: id, version: '1', description: '', main_service: id,
      resources: { memory_mb: 0, disk_mb: 0 }, hooks: { setup: hook, verify: hook },
      routes: [{ name: 'web', host: '{appId}.{base_domain}', port: 8080, service: id }] });
    const app: InstalledApp = { id, manifest, version: '1', catalog: 'fixture', fingerprint: '',
      desired_state: 'running', state: 'running', links: {}, domains: { web: [alias] },
      outputs: [], installed_at: '', updated_at: '', last_verify: null, last_backup: null };
    const privateHook = { ...hook, service: privateId };
    const privateApp: InstalledApp = { ...app, id: privateId, domains: {}, manifest: Manifest.parse({ ...manifest, id: privateId,
      main_service: privateId, hooks: { setup: privateHook, verify: privateHook },
      routes: [{ name: 'private', host: 'private.example.test', port: 8080, service: privateId, private: true }] }) };
    const backend = (name: string, addresses: string[], body: string) => docker(['run', '-d', '--pull', 'never', '--name', name,
      '--network', network, ...addresses.flatMap(address => ['--network-alias', address]), HELPER_IMAGE,
      'sh', '-ec', 'mkdir /www; printf "%s" "$1" >/www/index.html; exec httpd -f -p 8080 -h /www', 'fixture', body]);
    const request = (host: string, path = '/', trusted = true, origin = tunnel ? isolatedTunnelOrigin : 'http://oma-tunnel-origin:8092') => {
      const reply = docker(['run', '--rm', '--pull', 'never', '--network', network, ...(trusted && tunnel ? ['--ip', peer] : []),
        HELPER_IMAGE, 'wget', '-S', '-T', '2', '-O', '-', `--header=Host: ${host}`, `${origin}${path}`], false);
      return { headers: reply.stderr.toString(), body: reply.stdout.toString() };
    };
    const waitFor = async (host: string, code: number, body?: string) => {
      const deadline = Date.now() + 7_000;
      do {
        const result = request(host);
        if (result.headers.includes(`HTTP/1.1 ${code}`) && (body === undefined || result.body === body)) return;
        await Bun.sleep(50);
      } while (Date.now() < deadline);
      throw new Error(`Traefik did not serve ${host} with HTTP ${code}: ${JSON.stringify(request(host))}`);
    };
    try {
      await ctx.saveConfig({ instance_id: 'inst_ingress_test', base_domain: 'example.test', ingress: plan.config,
        channel: 'pinned', release_url: 'https://example.test', updates: 'off', heartbeat: { url: null },
        backup: { repository: null, nightly_window: '01:00-05:00', policy: 'self-managed' } });
      await writeJson(ctx.p('system', 'traefik', 'console-host.json'), { host: plan.origin.hostname, external_https: tunnel, public_identity: consoleIdentity,
        ...(tunnel ? { trusted_peers: [peer], app_alias_entrypoint: enrolledTunnelEntry } : {}) });
      await write(ctx.p('system', 'traefik', 'dynamic', consoleRouteFile), stringify(consoleRoutes(plan, 'http://fixture-console:8080', consoleIdentity)));
      await renderRoutes(ctx, app);
      await renderRoutes(ctx, privateApp);
      await configureTraefik(ctx, false);
      if (tunnel) await configureEnrolledTunnelOrigin(oma, undefined, peer, plan.origin, async () => {}, async () => {});
      docker(['network', 'create', '--internal', '--subnet', `${subnet}.0/28`, '--ip-range', `${subnet}.0/29`, network]);
      backend(consoleBackend, ['fixture-console'], 'console-backend');
      backend(appBackend, [id, privateId], 'app-backend');
      docker(['run', '-d', '--pull', 'never', '--name', edge, '--network', network, '--network-alias', 'oma-tunnel-origin',
        '-v', `${ctx.volume('traefik', 'config')}:/etc/traefik:ro`, '-v', `${ctx.volume('traefik', 'dynamic')}:/etc/traefik/dynamic:ro`,
        TRAEFIK_IMAGE, '--configFile=/etc/traefik/traefik.yml']);
      await waitFor(plan.origin.hostname, 200, 'console-backend');
      await waitFor(alias, 200, 'app-backend');
      const header = publicIdentityHeader.toLowerCase();
      expect(request(plan.origin.hostname).headers.toLowerCase()).toContain(`${header}: ${consoleIdentity}`);
      expect(request(alias).headers.toLowerCase()).toContain(`${header}: ${appPublicIdentity('inst_ingress_test', app, manifest.routes[0])}`);
      for (const host of ['unknown.example.test', 'localhost', '127.0.0.1', `${id}.example.test`, 'private.example.test']) {
        expect(request(host).headers).toContain('HTTP/1.1 404');
      }
      expect(request(plan.origin.hostname, `/${privateId}/`).body).not.toBe('app-backend');
      if (tunnel) expect(request(alias, '/', false).headers).toContain('HTTP/1.1 404');
      const local = tunnel ? 'http://oma-tunnel-origin:8091' : 'http://oma-tunnel-origin:80';
      expect(request('localhost', '/', false, local).body).toBe('console-backend');
      expect(request('localhost', '/', false, local).headers.toLowerCase()).not.toContain(header);
      expect(request(`${id}.example.test`, '/', false, local).body).toBe('app-backend');
      expect(request(`${id}.example.test`, '/', false, local).headers.toLowerCase()).not.toContain(header);
      if (tunnel) expect(request(`${id}.example.test`, '/', false, 'http://oma-tunnel-origin:80').headers).toContain('HTTP/1.1 404');
      expect(request('localhost', `/${privateId}/`, false, 'http://oma-tunnel-origin:8090').body).toBe('app-backend');
      expect(request('localhost', `/${privateId}/`, false, 'http://oma-tunnel-origin:8090').headers.toLowerCase()).not.toContain(header);
      await renderRoutes(ctx, { ...app, domains: {} });
      await syncRoutes(ctx, false);
      await waitFor(alias, 404);
      await waitFor(plan.origin.hostname, 200, 'console-backend');
    } finally {
      for (const name of [edge, appBackend, consoleBackend]) docker(['rm', '-f', name], false);
      docker(['network', 'rm', network], false);
      for (const volume of ['config', 'dynamic']) docker(['volume', 'rm', ctx.volume('traefik', volume)], false);
      await rm(root, { recursive: true, force: true });
    }
  }, 40_000);
}
