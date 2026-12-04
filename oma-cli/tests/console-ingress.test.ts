import { expect, test } from 'bun:test';
import { lstatSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, relative } from 'node:path';
import { resolveNativeSettings, nativeComposeSpec, planConsoleIngress } from '../src/native-compose';
import { parseOperatorConfig } from '../src/operator-config';
import { consoleRoutes } from '../src/app-manager/routing';
import { prepareRelayDirectory, startConsoleRelay } from '../src/console-relay';

const settings = (yaml = '') => resolveNativeSettings(parseOperatorConfig(yaml));

const legacy = { http_port: 80, https_port: 443, private_port: 8094, tls: 'off' as const, acme_email: null };

test('the fresh web entrypoint preserves localhost:3000 on loopback', () => {
  const plan = planConsoleIngress(settings());
  expect(plan.config).toMatchObject({ http_port: 3000, bind_address: '127.0.0.1', console_port: 3000 });
  expect(plan.entrypoint).toBe('web');
});

test('explicit public listeners move localhost to a private recovery entrypoint', () => {
  const plan = planConsoleIngress(settings('ingress: {mode: external, bindAddress: 0.0.0.0, httpPort: 80, privatePort: 8094}'));
  expect(plan.config).toMatchObject({ ...legacy, bind_address: '0.0.0.0', console_port: 3000 });
  expect(plan.entrypoint).toBe('recovery');
});

test('external HTTPS is an explicit peer-restricted mode, independent of ACME', () => {
  expect(() => planConsoleIngress(settings('console: {url: https://oma.example.test}'))).toThrow(/trustedProxyIps/);
  const plan = planConsoleIngress(settings('console: {url: https://oma.example.test}\ningress: {mode: external, trustedProxyIps: [127.0.0.1/32]}'));
  expect(plan).toMatchObject({ entrypoint: 'web', trustedPeers: ['127.0.0.1/32'], config: { tls: 'off', http_port: 8080, console_port: 3000 } });
  expect(() => planConsoleIngress(settings('console: {url: https://oma.example.test}\ningress: {mode: external, httpPort: 3000, trustedProxyIps: [127.0.0.1/32]}')))
    .toThrow(/private Console and app port/);
  expect(() => settings('ingress: {mode: external, trustedProxyIps: [0.0.0.0/0]}')).toThrow(/trustedProxyIps/);
});

test('clearing YAML ingress resets stale catalog listeners, and direct ACME needs a public HTTP challenge', () => {
  const ingress = { ...legacy, tls: 'acme' as const, acme_email: 'ops@example.test' };
  const original = { base_domain: 'example.test', ingress };
  expect(planConsoleIngress(settings(), original).config).toMatchObject({ tls: 'off', bind_address: '127.0.0.1', http_port: 3000 });
  const direct = 'console: {url: https://oma.example.test}\ningress: {mode: direct, acmeEmail: ops@example.test';
  expect(planConsoleIngress(settings(`${direct}}`), original).entrypoint).toBe('websecure');
  expect(() => planConsoleIngress(settings(`${direct}, bindAddress: 127.0.0.1}`))).toThrow(/bind address/i);
});

test('listener conflicts are rejected before changing runtime', () => {
  expect(() => planConsoleIngress(settings('ports: {gateway: 8094}\ningress: {privatePort: 8094}'))).toThrow(/distinct/);
  expect(() => planConsoleIngress(settings('ingress: {mode: external, bindAddress: 0.0.0.0, httpPort: 3000}'))).toThrow(/distinct/);
});

test('Linux Next stays on host loopback and only an internal network connects the relay to Traefik', () => {
  const { services } = JSON.parse(nativeComposeSpec({ consoleImage: 'console:test', uid: 501, gid: 20,
    settings: settings(), ingressBackend: { network: 'oma_fixture_console' }, devSource: '/checkout/oma-console' }));
  expect(services.console).toMatchObject({ network_mode: 'host', environment: { HOSTNAME: '127.0.0.1', PORT: '13000', OMA_AGENT_URL: 'http://127.0.0.1:18642' } });
  expect(services.console.ports).toBeUndefined();
  expect(services.console.command.at(-1)).toBe('127.0.0.1');
  expect(services.console.healthcheck.test.at(-1)).toContain('127.0.0.1');
  expect(services['console-relay']).toMatchObject({ image: 'console:test', user: '501:20', networks: { oma_console: { aliases: ['oma-console-backend'] } },
    volumes: [{ type: 'bind', source: './.oma/console-relay', target: '/run/oma-console-relay', read_only: true, bind: { create_host_path: false } }] });
  expect(services['console-relay'].ports).toBeUndefined();
  expect(services['console-relay'].network_mode).toBeUndefined();
});

test('macOS Next is not published directly and is reached by Traefik on a dedicated network', () => {
  const { services, networks } = JSON.parse(nativeComposeSpec({ consoleImage: 'console:test', uid: 501, gid: 20,
    settings: settings(), ingressBackend: { network: 'oma_fixture_console' }, bridgeDev: true }));
  expect(services.console).toMatchObject({ networks: { default: {}, oma_console: { aliases: ['oma-console-backend'] } },
    environment: { OMA_AGENT_URL: 'http://host.docker.internal:18642' } });
  expect(services.console.ports).toBeUndefined();
  expect(networks.oma_console).toEqual({ external: true, name: 'oma_fixture_console' });
});

test('file provider route requires the canonical Host and authenticates external HTTPS by the socket peer', () => {
  const plan = planConsoleIngress(settings('console: {url: "https://oma.example.test:444"}\ningress: {mode: external, bindAddress: 0.0.0.0, trustedProxyIps: [192.0.2.1/32]}'));
  const { http } = consoleRoutes(plan, 'http://oma-console-backend:13000');
  expect(http.routers['oma-core-console']).toMatchObject({ rule: 'Host(`oma.example.test`)', entryPoints: ['web'],
    middlewares: ['oma-core-console-peer', 'oma-core-console-origin', 'oma-core-console-identity'] });
  expect(http.routers['oma-core-console-recovery']).toMatchObject({ rule: 'Host(`localhost`)', entryPoints: ['recovery'] });
  expect(http.middlewares['oma-core-console-peer']).toEqual({ ipAllowList: { sourceRange: ['192.0.2.1/32'] } });
  expect(http.middlewares['oma-core-console-origin']).toEqual({ headers: { customRequestHeaders: { Forwarded: '',
    'X-Forwarded-Proto': 'https', 'X-Forwarded-Port': '444', 'X-Forwarded-Host': 'oma.example.test:444' } } });
});

test('the Unix relay reaches only the local Console and removes its private socket on shutdown', async () => {
  const root = mkdtempSync(join(import.meta.dir, '.oma-relay-'));
  const oma = join(root, '.oma');
  mkdirSync(oma, { mode: 0o700 });
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: req => new Response(new URL(req.url).pathname) });
  const uid = process.geteuid!(), gid = process.getegid!();
  try {
    prepareRelayDirectory(oma, gid);
    const stop = await startConsoleRelay(oma, server.port!, uid, gid);
    const socket = join(oma, 'console-relay', 'backend.sock');
    try {
      expect(lstatSync(socket).mode & 0o777).toBe(0o600);
      const response = await fetch('http://localhost/through-relay', { unix: relative(process.cwd(), socket) });
      expect(await response.text()).toBe('/through-relay');
    } finally { await stop(); }
    expect(() => lstatSync(socket)).toThrow(/ENOENT/);
  } finally { server.stop(true); rmSync(root, { recursive: true, force: true }); }
});
