import { expect, spyOn, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { chmod, link, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { Context } from '../src/app-manager/core/context';
import { CLOUDFLARED_IMAGE } from '../src/app-manager/tunnel';
import { HELPER_IMAGE } from '../src/app-manager/docker/images';
import { prepareManagedConnector, managedConnectorStatus, disableManagedConnector, connectorPeerMatches, startEnrolledConnector, startManagedConnector, stopManagedConnector } from '../src/managed-tunnel-connector';
import { readManagedTunnelPeer } from '../src/managed-tunnel-peer';
import { nativeDeploymentSettings, planConsoleIngress, resolveNativeSettings } from '../src/native-compose';

const fixtureToken = 'fake-connector-token';
const flag = (args: string[], name: string) => args[args.indexOf(name) + 1];
type ConnectorFixture = { oma: string; docker: { dockerBinary: string }; calls: string[][]; networks: Map<string, any>; respond: (fn: (args: string[]) => Reply | undefined) => void };
async function fixture(run: (f: ConnectorFixture) => Promise<void>) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'oma-managed-connector-')));
  const oma = join(root, '.oma');
  await mkdir(oma, { mode: 0o700 });
  const docker = { dockerBinary: 'managed-connector-test-docker' };
  const calls: string[][] = [], networks = new Map<string, any>();
  let overrides: (args: string[]) => Reply | undefined = () => undefined;
  const spawn = Bun.spawn.bind(Bun);
  const mock = spyOn(Bun, 'spawn').mockImplementation(((argv: string[], options: Parameters<typeof spawn>[1]) => {
    if (argv[0] !== docker.dockerBinary) return spawn(argv, options);
    const args = argv.slice(1);
    calls.push(args);
    let reply = overrides(args);
    if (!reply) {
      const [command, verb, name] = args;
      if (command === 'network' && verb === 'create') {
        const resource = args.at(-1)!;
        const labels = Object.fromEntries(args.flatMap((arg, i) => arg === '--label' ? [args[i + 1].split('=')] : []));
        networks.set(resource, { Id: (args.includes('--internal') ? 'a' : 'e').repeat(64), Name: resource, Driver: 'bridge', Internal: args.includes('--internal'), Labels: labels,
          IPAM: { Driver: 'default', Config: [{ Subnet: flag(args, '--subnet'), IPRange: flag(args, '--ip-range') }] }, Containers: {} });
        reply = { stdout: 'a'.repeat(64) };
      } else if (command === 'network' && verb === 'inspect') {
        const found = networks.get(name) ?? [...networks.values()].find(n => n.Id === name);
        reply = found ? { stdout: JSON.stringify([found]) } : { stderr: 'Error: No such network', code: 1 };
      } else if (command === 'image' && verb === 'inspect') reply = { stdout: '[]' };
      else if (command === 'inspect' || (command === 'container' && verb === 'inspect')) reply = { stderr: 'Error: No such container', code: 1 };
      else reply = { stderr: `unexpected test docker operation: ${args.slice(0, 2)}`, code: 1 };
    }
    return spawn(['/bin/sh', '-c', 'printf "%s" "$1"; printf "%s" "$2" >&2; exit "$3"', 'test-docker',
      reply.stdout ?? '', reply.stderr ?? '', String(reply.code ?? 0)], options);
  }) as typeof Bun.spawn);
  try { await run({ oma, docker, calls, networks, respond: fn => { overrides = fn; } }); }
  finally { mock.mockRestore(); await rm(root, { recursive: true, force: true }); }
}
type Reply = { stdout?: string; stderr?: string; code?: number };

test('prepare reserves a stable peer outside Docker dynamic IPAM and writes only a private token file, without Traefik', () => fixture(async ({ oma, docker, calls, networks }) => {
  expect(await managedConnectorStatus(oma, docker)).toEqual({ state: 'missing' });
  const first = await prepareManagedConnector(oma, docker, fixtureToken);
  expect(first.origin).toBe('http://oma-tunnel-origin:80');
  const [network] = [...networks.values()];
  expect(network).toMatchObject({ Driver: 'bridge', Internal: true });
  const { Subnet, IPRange } = network.IPAM.Config[0];
  const prefix = first.peer.split('.').slice(0, 3).join('.');
  expect(Subnet).toBe(`${prefix}.0/28`);
  expect(IPRange).toBe(`${prefix}.0/29`);
  expect(first.peer).toBe(`${prefix}.10`);
  const token = join(oma, 'managed-tunnel', 'connector-token');
  expect((await stat(token)).mode & 0o777).toBe(0o600);
  expect(await readFile(token, 'utf8')).toBe(fixtureToken);
  expect(calls.some(a => a.includes(fixtureToken))).toBe(false);
  expect(calls.some(a => a.includes(CLOUDFLARED_IMAGE))).toBe(true);
  expect(calls.some(a => a.includes(HELPER_IMAGE))).toBe(true);
  expect(calls.some(a => ['run', 'create', 'ps'].includes(a[0]))).toBe(false);
  expect(await prepareManagedConnector(oma, docker, fixtureToken)).toEqual(first);
  expect(networks.size).toBe(1);
}));

test('prepare refuses to reuse an origin network without the durable owner label', () => fixture(async ({ oma, docker, networks }) => {
  await prepareManagedConnector(oma, docker, fixtureToken);
  const [network] = [...networks.values()];
  network.Labels = {};
  await expect(prepareManagedConnector(oma, docker, 'replacement-token')).rejects.toThrow(/ownership|owned/);
  expect(await readFile(join(oma, 'managed-tunnel', 'connector-token'), 'utf8')).toBe(fixtureToken);
}));

test('prepare rejects a symlinked connector state directory without contacting Docker', () => fixture(async ({ oma, docker, calls }) => {
  await symlink(oma, join(oma, 'managed-tunnel'));
  await expect(prepareManagedConnector(oma, docker, fixtureToken)).rejects.toThrow(/Unsafe/);
  expect(calls).toEqual([]);
}));

test('disabling an unconfigured installation is a no-op', () => fixture(async ({ oma, docker, calls }) => {
  await disableManagedConnector(oma, docker);
  expect(calls).toEqual([]);
}));

test('the persisted connector peer is available before Traefik starts and after disable without using Docker', () => fixture(async ({ oma, docker, calls }) => {
  expect(readManagedTunnelPeer(oma)).toBeUndefined();
  const { peer } = await prepareManagedConnector(oma, docker, fixtureToken);
  const before = calls.length;
  expect(readManagedTunnelPeer(oma)).toBe(peer);
  expect(calls).toHaveLength(before);
  await disableManagedConnector(oma, docker);
  expect(readManagedTunnelPeer(oma)).toBe(peer);
  expect(await managedConnectorStatus(oma, docker)).toMatchObject({ state: 'disabled', peer });
  await writeFile(join(oma, 'config.yaml'), 'console: {url: https://console.example.test, registrationEnabled: false}\ningress: {mode: tunnel}\n', { mode: 0o600 });
  expect(planConsoleIngress(nativeDeploymentSettings(dirname(oma))).trustedPeers).toEqual([peer]);
}));

test('the peer reader refuses unsafe file access and validates the exact reservation', () => fixture(async ({ oma, docker }) => {
  await prepareManagedConnector(oma, docker, fixtureToken);
  const file = join(oma, 'managed-tunnel', 'connector.json');
  const other = `${file}.bak`;
  await chmod(file, 0o640);
  expect(() => readManagedTunnelPeer(oma)).toThrow('Unsafe managed connector state');
  await chmod(file, 0o600);
  await link(file, other);
  expect(() => readManagedTunnelPeer(oma)).toThrow('Unsafe managed connector state');
  await rm(other);
  await rename(file, other);
  await symlink(other, file);
  expect(() => readManagedTunnelPeer(oma)).toThrow('Unsafe managed connector state');
  await rm(file);
  const state = JSON.parse(await readFile(other, 'utf8'));
  await writeFile(file, JSON.stringify({ ...state, peer: `${state.peer}/28` }), { mode: 0o600 });
  expect(() => readManagedTunnelPeer(oma)).toThrow('Invalid managed connector state');
}));

test('the peer reader refuses a symlinked connector directory', () => fixture(async ({ oma }) => {
  await symlink(oma, join(oma, 'managed-tunnel'));
  expect(() => readManagedTunnelPeer(oma)).toThrow('Unsafe managed connector state');
}));

test('peer proof requires one correlated Traefik socket address, not a forwarded header or another request', () => {
  const path = '/.well-known/oma-tunnel-peer-fixture';
  const match = { RequestPath: path, RequestHost: 'oma-tunnel-origin', ClientHost: '10.4.5.10' };
  const line = (value: object) => JSON.stringify(value);
  expect(connectorPeerMatches(`not an access line\n${line(match)}`, path, '10.4.5.10')).toBe(true);
  expect(connectorPeerMatches(line({ ...match, ClientHost: '10.4.5.1', 'request_X-Forwarded-For': '10.4.5.10' }), path, '10.4.5.10')).toBe(false);
  expect(connectorPeerMatches(line({ ...match, RequestPath: '/unrelated' }), path, '10.4.5.10')).toBe(false);
  expect(connectorPeerMatches(`${line(match)}\n${line(match)}`, path, '10.4.5.10')).toBe(false);
});

test('the enrolled bootstrap socket proof rejects a matched route, even if that backend returned 404', () => {
  const path = '/.well-known/oma-tunnel-peer-fixture';
  const proof = { host: 'localhost', routed: false };
  const log = { RequestPath: path, RequestHost: proof.host, ClientHost: '10.4.5.10', entryPointName: 'oma-tunnel', DownstreamStatus: 404 };
  expect(connectorPeerMatches(JSON.stringify(log), path, '10.4.5.10', proof)).toBe(true);
  expect(connectorPeerMatches(JSON.stringify({ ...log, RouterName: 'oma-core-console-recovery@file' }), path, '10.4.5.10', proof)).toBe(false);
  expect(connectorPeerMatches(JSON.stringify({ ...log, entryPointName: 'web' }), path, '10.4.5.10', proof)).toBe(false);
});

test('enrollment enables an isolated connector before public Console provisioning, and only explicit intent restarts it', () => fixture(async f => {
  const { oma, docker, calls } = f;
  const initial = resolveNativeSettings({});
  const edge = await enrolledFixture(f);
  await expect(startEnrolledConnector(oma, docker, initial)).rejects.toThrow(/enroll/i);
  expect(calls).toEqual([]);
  const enrollment = await edge.enroll();
  try {
    await startManagedConnector(oma, docker, initial);
    expect(calls).toEqual([]);
    await startEnrolledConnector(oma, docker, initial);
    expect(await managedConnectorStatus(oma, docker)).toMatchObject({ state: 'ready', origin: 'http://oma-tunnel-origin:8093' });
    expect(edge.running()).toBe(true);
    expect(calls.some(call => call.includes(fixtureToken))).toBe(false);
    const config = parse(await readFile(edge.staticFile, 'utf8'));
    expect(config.entryPoints['oma-tunnel']).toEqual({ address: ':8093' });
    expect(config.entryPoints.web).toEqual({ address: ':80', asDefault: true });
    expect(edge.probedHosts).toContain('oma-tunnel-origin');
    expect(edge.probedHosts).toContain('localhost');
    expect(edge.probedHosts).toContain('127.0.0.1');
    await stopManagedConnector(oma, docker);
    expect(edge.running()).toBe(false);
    await startManagedConnector(oma, docker, initial);
    expect(edge.running()).toBe(true);
    await disableManagedConnector(oma, docker);
    await startManagedConnector(oma, docker, initial);
    expect(edge.running()).toBe(false);
  } finally { enrollment(); }
}));

test('only matching applied platform-locked HTTPS can publish on the enrolled listener', () => fixture(async f => {
  const { oma, docker } = f;
  const initial = resolveNativeSettings({});
  const edge = await enrolledFixture(f);
  const enrollment = await edge.enroll();
  try {
    await startEnrolledConnector(oma, docker, initial);
    const peer = readManagedTunnelPeer(oma)!;
    const candidate = resolveNativeSettings({ console: { platformManaged: true, url: 'https://console.example.test', registrationEnabled: false },
      ingress: { mode: 'tunnel', httpPort: 18080 } }, false, peer);
    await edge.reserve('other.example.test', peer);
    await expect(startManagedConnector(oma, docker, candidate)).rejects.toThrow(/applied Console ingress/);
    expect(edge.running()).toBe(false);
    await startManagedConnector(oma, docker, initial);
    expect(edge.running()).toBe(true);
    await edge.reserve('console.example.test', peer);
    await startManagedConnector(oma, docker, candidate);
    expect(edge.running()).toBe(true);
    expect(await managedConnectorStatus(oma, docker)).toMatchObject({ state: 'ready', peer });
    expect(parse(await readFile(edge.routeFile, 'utf8')).http.routers['oma-enrolled-console']).toMatchObject({
      rule: `Host(\`console.example.test\`) && ClientIP(\`${peer}\`)`, entryPoints: ['oma-tunnel'], service: 'oma-core-console',
    });
    for (const changed of [{ ...candidate, platformManaged: undefined },
      { ...candidate, console: { ...candidate.console, OMA_REGISTRATION_ENABLED: 'true' } },
      { ...candidate, ingress: { ...candidate.ingress!, trustedPeers: [peer, '192.0.2.1'] } },
      { ...candidate, console: { ...candidate.console, OMA_APP_URL: 'https://other.example.test' } }]) {
      await expect(startManagedConnector(oma, docker, changed)).rejects.toThrow(/settings changed/);
      expect(edge.running()).toBe(false);
      await startManagedConnector(oma, docker, candidate);
      expect(edge.running()).toBe(true);
    }
    edge.probedHosts.length = 0;
    await startManagedConnector(oma, docker, initial);
    expect(await managedConnectorStatus(oma, docker)).toMatchObject({ state: 'ready', peer });
    expect(existsSync(edge.routeFile)).toBe(false);
    expect(edge.probedHosts).toContain('console.example.test');
    await expect(startManagedConnector(oma, docker, {
      ...candidate, console: { ...candidate.console, OMA_APP_URL: 'https://other.example.test' },
    })).rejects.toThrow(/settings changed/);
    await startManagedConnector(oma, docker, candidate);
    expect(edge.running()).toBe(true);
  } finally { enrollment(); }
}));

async function enrolledFixture({ oma, respond, networks }: ConnectorFixture) {
  const ctx = new Context({ home: join(oma, 'catalog-apps') });
  const staticFile = ctx.p('system', 'traefik', 'traefik.yml');
  const routeFile = ctx.p('system', 'traefik', 'dynamic', '_oma-enrolled-tunnel.yml');
  await mkdir(dirname(routeFile), { recursive: true });
  await writeFile(ctx.p('omactl.yml'), '{}\n');
  await writeFile(staticFile, 'entryPoints: {web: {address: ":80"}}\n');
  const attachments: Record<string, unknown> = {};
  const start = '2026-01-02T00:00:00.000000000Z';
  const traefik = { Id: 'b'.repeat(64), State: { Running: true, StartedAt: start },
    Config: { Labels: { 'com.docker.compose.project': ctx.appProject('traefik'), 'com.docker.compose.service': 'traefik' } },
    NetworkSettings: { Networks: attachments } };
  let connector: { Id: string; Name: string } | undefined, peer: string;
  const logs: string[] = [], probedHosts: string[] = [];
  respond(args => {
    const [command, verb, name] = args;
    if (command === 'ps') return { stdout: traefik.Id };
    if (command === 'container' && verb === 'inspect') {
      if (name === traefik.Id) return { stdout: JSON.stringify([traefik]) };
      if (name === connector?.Name.slice(1)) return { stdout: JSON.stringify([connector]) };
    }
    if (command === 'container' && verb === 'restart') return {};
    if (command === 'volume') return verb === 'inspect' ? { stdout: JSON.stringify([{
      Options: { device: ctx.volumeDirectory(name), type: 'none', o: 'bind' } }]) } : {};
    if (command === 'network' && verb === 'connect') {
      const net = [...networks.values()].find(item => item.Id === args.at(-2));
      attachments[net.Name] = { NetworkID: net.Id, Aliases: [flag(args, '--alias')] };
      net.Containers[traefik.Id] = {};
      return {};
    }
    if (command === 'run' && args.includes('--name')) {
      const net = [...networks.values()].find(item => item.Internal);
      peer = /,ip=(.+)$/.exec(args.find(arg => arg.includes(',ip='))!)![1];
      connector = { Id: 'c'.repeat(64), Name: `/${flag(args, '--name')}`, ...{
        State: { Running: true, StartedAt: start }, Config: { Labels: net.Labels },
        NetworkSettings: { Networks: { [net.Name]: { NetworkID: net.Id, IPAddress: peer } } },
      } };
      net.Containers[connector.Id] = {};
      logs.length = 0;
      return {};
    }
    if (command === 'run' && args.includes('wget')) {
      const url = new URL(args.at(-1)!);
      if (url.pathname === '/ready') return {};
      const host = args.find(arg => arg.startsWith('--header=Host: '))?.slice('--header=Host: '.length) ?? url.hostname;
      probedHosts.push(host);
      const spec = existsSync(routeFile) ? readFileSync(routeFile, 'utf8') : undefined;
      const routed = spec && parse(spec).http.routers['oma-enrolled-console'].rule === `Host(\`${host}\`) && ClientIP(\`${peer}\`)`;
      logs.push(JSON.stringify({ RequestPath: url.pathname, RequestHost: host, ClientHost: peer,
        entryPointName: url.port === '8093' ? 'oma-tunnel' : 'web', DownstreamStatus: 404,
        ...(routed ? { RouterName: 'oma-enrolled-console@file' } : {}) }));
      return { code: 1 };
    }
    if (command === 'run' && (args.includes('tar') || args.includes('sh'))) return {};
    if (command === 'logs') return { stdout: logs.join('\n') };
    if (command === 'rm' && connector?.Id === name) {
      for (const net of networks.values()) delete net.Containers[name];
      connector = undefined;
      return {};
    }
    return undefined;
  });
  const reserve = (host: string, peer: string) => writeFile(ctx.p('system', 'traefik', 'console-host.json'), JSON.stringify({
    host, external_https: true, trusted_peers: [peer],
  }));
  return { staticFile, routeFile, reserve, probedHosts, running: () => !!connector, async enroll() {
    const module = await import('../src/hosting-enrollment');
    const read = spyOn(module, 'readHostingEnrollment').mockReturnValue({ installationId: 'fixture-installation', provisioningUrl: 'https://hosting.example.test' });
    const token = spyOn(module, 'readHostingConnectorToken').mockReturnValue(fixtureToken);
    return () => { token.mockRestore(); read.mockRestore(); };
  } };
}
