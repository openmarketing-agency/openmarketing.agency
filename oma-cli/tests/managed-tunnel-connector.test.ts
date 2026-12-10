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
import { readManagedConnectorState, readManagedTunnelPeer } from '../src/managed-tunnel-peer';
import { planOwnTunnel, stageOwnTunnel } from '../src/hosting-own-tunnel';
import { createHostingSettingsControl } from '../src/hosting-settings';
import { queueHostingApply, runQueuedHostingApply, verifyHostingConnector } from '../src/hosting-settings-apply';
import { serveHostAppManager } from '../src/host-app-manager';
import { nativeDeploymentSettings, planConsoleIngress, resolveNativeSettings } from '../src/native-compose';
import { serializeOperatorConfig } from '../src/operator-config';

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

test('Hosting connects to the edge before publishing an origin or changing private settings', () => fixture(async f => {
  const { oma, docker, calls, networks } = f;
  const edge = await enrolledFixture(f);
  const dir = dirname(oma), config = join(oma, 'config.yaml');
  const original = '# private\n{}\n';
  await writeFile(config, original, { mode: 0o600 });
  const control = () => createHostingSettingsControl(dir, { running: nativeDeploymentSettings(dir), docker, hasOwner: () => true });
  const request = { mode: 'tunnel', action: 'connect', connectorToken: fixtureToken };
  edge.readyAfter(1);
  const result = await control().change(request);
  const privateConnected = { mode: 'local', applied: true, connectorState: 'connected', consoleUrl: 'http://localhost:3000' };
  expect(result).toMatchObject(privateConnected);
  expect(await control().status()).toMatchObject(privateConnected);
  expect(await readFile(config, 'utf8')).toBe(original);
  expect(existsSync(join(oma, 'hosting-apply.json'))).toBe(false);
  expect(existsSync(edge.routeFile)).toBe(false);
  expect([...networks.values()].map(net => net.Internal)).toEqual([false]);
  expect(calls.some(args => args[0] === 'ps' || args.slice(0, 2).join(' ') === 'network connect')).toBe(false);
  const firewall = calls.findIndex(args => args.includes('NET_ADMIN'));
  const workload = calls.findIndex(args => args.includes('--token-file'));
  const health = calls.findIndex(args => args.at(-1) === 'http://127.0.0.1:49312/ready');
  expect(firewall).toBeGreaterThanOrEqual(0);
  expect(calls[firewall].at(-1)).toBe('oma-connector-firewall');
  expect(workload).toBeGreaterThan(firewall);
  expect(health).toBeGreaterThan(workload);
  expect(calls[health]).toContain('65534:65534');
  expect(calls.filter(args => args.at(-1) === 'http://127.0.0.1:49312/ready')).toHaveLength(3);
  expect(JSON.stringify({ result, calls })).not.toContain(fixtureToken);
  expect(await control().change(request)).toMatchObject(privateConnected);
  expect(calls.filter(args => args.includes('--token-file'))).toHaveLength(1);
  edge.readyAfter(2);
  expect(await control().status()).toMatchObject({ mode: 'local', applied: true, connectorState: 'starting' });
  expect(await control().status()).toMatchObject({ mode: 'local', applied: true, connectorState: 'starting' });
  expect(await control().status()).toMatchObject(privateConnected);
}));

test('a tunnel connects beside applied Direct HTTPS without changing it, then plans the switch directly', () => fixture(async f => {
  const { oma, docker } = f;
  const edge = await enrolledFixture(f);
  const dir = dirname(oma), config = join(oma, 'config.yaml');
  const original = serializeOperatorConfig({ console: { url: 'https://direct.example.test' },
    ingress: { mode: 'direct', acmeEmail: 'ops@example.test' } });
  await writeFile(config, original, { mode: 0o600 });
  const control = () => createHostingSettingsControl(dir, { running: nativeDeploymentSettings(dir), docker, hasOwner: () => true });
  edge.readyAfter(1);
  const connected = { mode: 'direct', applied: true, connectorState: 'connected', consoleUrl: 'https://direct.example.test' };
  expect(await control().change({ mode: 'tunnel', action: 'connect', connectorToken: fixtureToken })).toMatchObject(connected);
  expect(await control().status()).toMatchObject(connected);
  expect(await readFile(config, 'utf8')).toBe(original);
  expect(existsSync(edge.routeFile)).toBe(false);
  // The connect-first edge survives a stack restart while Direct HTTPS stays applied.
  await startManagedConnector(oma, docker, nativeDeploymentSettings(dir));
  expect(readManagedConnectorState(oma)).toMatchObject({ mode: 'own', activation: 'connected', connectFirst: true });
  await expect(control().change({ mode: 'tunnel', action: 'plan', consoleUrl: 'https://console.example.test' }))
    .resolves.toMatchObject({ mode: 'tunnel', applied: false, origin: 'http://oma-tunnel-origin:8093' });
  expect(await readFile(config, 'utf8')).toBe(original);
}));

test('a staged own tunnel stops quietly when a rollback restores Direct HTTPS', () => fixture(async f => {
  const { oma, docker } = f;
  await enrolledFixture(f);
  await stageOwnTunnel(dirname(oma), { consoleUrl: 'https://console.example.test', connectorToken: fixtureToken }, { docker });
  await startManagedConnector(oma, docker, resolveNativeSettings({ console: { url: 'https://direct.example.test' },
    ingress: { mode: 'direct', acmeEmail: 'ops@example.test' } }));
  expect(readManagedConnectorState(oma)).toMatchObject({ mode: 'own', enabled: false });
}));

test('a lost connect response is recoverable on the real private bridge without creating a public route', () => fixture(async f => {
  const { oma, docker } = f;
  const edge = await enrolledFixture(f);
  const dir = dirname(oma), running = nativeDeploymentSettings(dir), operatorKey = 'a'.repeat(64);
  const bridge = () => serveHostAppManager({ port: 0, operatorKey, inventoryKey: 'b'.repeat(64),
    adapter: { inventory: async () => ({ instance_id: null, initialized: false, apps: [] }),
      preview: async () => ({ steps: [], revision: 'fixture' }), execute: async () => {} },
    hosting: createHostingSettingsControl(dir, { running, docker, hasOwner: () => true }) });
  const url = (port: number) => `http://127.0.0.1:${port}/console/hosting`;
  const headers = { Authorization: `Bearer ${operatorKey}`, 'Content-Type': 'application/json' };
  const first = bridge();
  const client = new AbortController();
  edge.onReadiness(() => client.abort());
  try {
    await expect(fetch(url(first.port), { method: 'POST', headers, signal: client.signal,
      body: JSON.stringify({ mode: 'tunnel', action: 'connect', connectorToken: fixtureToken }) })).rejects.toThrow(/abort/i);
  } finally { await first.close(); }
  const second = bridge();
  try {
    const response = await fetch(url(second.port), { headers });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ mode: 'local', applied: true, connectorState: 'connected' });
    expect(existsSync(edge.routeFile)).toBe(false);
  } finally { await second.close(); }
}));

test('failed firewall never exposes a token or origin and a fresh control can retry the edge connection', () => fixture(async f => {
  const { oma, docker, calls } = f;
  const edge = await enrolledFixture(f);
  const dir = dirname(oma), running = nativeDeploymentSettings(dir);
  const control = () => createHostingSettingsControl(dir, { running, docker, hasOwner: () => true });
  const request = { mode: 'tunnel', action: 'connect', connectorToken: fixtureToken };
  edge.denyFirewall();
  await expect(control().change(request)).rejects.toThrow(/Could not verify the Cloudflare edge connection/);
  expect(await control().status()).toMatchObject({ mode: 'local', applied: true, connectorState: 'degraded' });
  expect(edge.namespaceRunning()).toBe(false);
  expect(calls.some(args => args.includes('--token-file'))).toBe(false);
  expect(existsSync(edge.routeFile)).toBe(false);
  expect(existsSync(join(oma, '.operation'))).toBe(false);
  edge.allowFirewall();
  expect(await control().change({ ...request, connectorToken: 'synthetic-retry-token' })).toMatchObject({ connectorState: 'connected' });
  expect(await readFile(join(oma, 'managed-tunnel', 'connector-token'), 'utf8')).toBe('synthetic-retry-token');
}));

test('a stale legacy origin owner is a typed conflict without adoption, deletion, or credential storage', () => fixture(async f => {
  const { oma, docker, calls, networks } = f;
  const dir = dirname(oma), consoleUrl = 'https://console.example.test';
  await stageOwnTunnel(dir, { consoleUrl, connectorToken: fixtureToken }, { docker });
  const file = join(oma, 'managed-tunnel', 'connector.json');
  const state = readManagedConnectorState(oma)!;
  const stale = JSON.stringify({ ...state, activation: 'preparing', peer: undefined });
  await writeFile(file, stale, { mode: 0o600 });
  const credential = join(oma, 'managed-tunnel', 'connector-token');
  await rm(credential);
  const network = [...networks.values()][0];
  network.Labels['oma.managed-tunnel.owner'] = 'legacy-foreign-owner';
  calls.length = 0;
  const control = createHostingSettingsControl(dir, { running: nativeDeploymentSettings(dir), docker, hasOwner: () => true });
  const error = await control.change({ mode: 'tunnel', action: 'connect', connectorToken: fixtureToken }).catch(error => error);
  expect(error.kind).toBe('consoleDomainOverride');
  expect(String(error)).toContain('private host recovery');
  expect(String(error)).not.toContain('legacy-foreign-owner');
  expect(await readFile(file, 'utf8')).toBe(stale);
  expect(existsSync(credential)).toBe(false);
  expect(calls.map(args => args.slice(0, 2))).toEqual([['network', 'inspect']]);
}));

test('a reloaded Hosting control applies without the token and restores edge-only mode on rollback', () => fixture(async f => {
  const { oma, docker, calls } = f;
  const edge = await enrolledFixture(f);
  const dir = dirname(oma), config = join(oma, 'config.yaml');
  const original = '# private recovery settings\n{}\n';
  await writeFile(config, original, { mode: 0o600 });
  const activate = (transition: Parameters<typeof queueHostingApply>[1]) => queueHostingApply(dir, transition, { launch: async () => {} });
  const control = () => createHostingSettingsControl(dir, { running: nativeDeploymentSettings(dir), docker, hasOwner: () => true, activate });
  const consoleUrl = 'https://console.example.test';
  const apply = { mode: 'tunnel', action: 'apply', consoleUrl };
  await expect(control().change(apply)).rejects.toThrow(/connect.*first/i);
  await control().change({ mode: 'tunnel', action: 'connect', connectorToken: fixtureToken });
  expect(await control().change({ ...apply, action: 'plan' })).toMatchObject({ consoleUrl, origin: 'http://oma-tunnel-origin:8093', applied: false });
  expect(await readFile(config, 'utf8')).toBe(original);
  expect(await control().change(apply)).toMatchObject({ consoleUrl, mode: 'tunnel', applied: false, transition: { state: 'applying' } });
  expect(await control().status()).toMatchObject({ mode: 'tunnel', applied: false, connectorState: 'starting', transition: { state: 'applying' } });
  expect(existsSync(edge.routeFile)).toBe(false);
  expect(calls.filter(args => args.includes('--token-file'))).toHaveLength(1);
  const runWorker = (fail: boolean) => runQueuedHostingApply(dir, { responseGraceMs: 0, lifecycle: async verb => {
    if (verb === 'stop') await stopManagedConnector(oma, docker);
    if (verb === 'start') {
      const settings = nativeDeploymentSettings(dir);
      if (settings.ingress?.tunnel) await edge.reserve('console.example.test', readManagedTunnelPeer(oma)!);
      await startManagedConnector(oma, docker, settings);
    }
  }, verify: async mode => {
    if (fail) throw new Error('synthetic activation verification failure');
    await verifyHostingConnector(oma, docker, mode);
  } });
  await runWorker(true);
  expect(await readFile(config, 'utf8')).toBe(original);
  expect(await control().status()).toMatchObject({ mode: 'local', applied: true, connectorState: 'connected', transition: { state: 'failed' } });
  expect(existsSync(edge.routeFile)).toBe(false);
  expect(await control().change(apply)).toMatchObject({ transition: { state: 'applying' } });
  await runWorker(false);
  expect(await control().status()).toMatchObject({ mode: 'tunnel', applied: true, connectorState: 'ready', transition: { state: 'pending' }, publicAccess: 'unconfirmed' });
  const confirm = { mode: 'tunnel', action: 'confirm-public-access', consoleUrl };
  expect(await control().change(confirm)).toMatchObject({ publicAccess: 'confirmed' });
  expect(await control().status()).toMatchObject({ publicAccess: 'confirmed' });
  expect(edge.probedHosts).toEqual(['oma-tunnel-origin', 'localhost', '127.0.0.1', 'console.example.test',
    'oma-tunnel-origin', 'localhost', '127.0.0.1', 'console.example.test']);
}));

test('own-tunnel preview requires no credential and stages an inert, retryable connector without publishing', () => fixture(async ({ oma, docker, calls, networks }) => {
  expect(planOwnTunnel('https://console.example.test/')).toEqual({ consoleUrl: 'https://console.example.test', origin: 'http://oma-tunnel-origin:8093' });
  expect(existsSync(join(oma, 'managed-tunnel'))).toBe(false);
  expect(calls).toEqual([]);
  const input = { consoleUrl: 'https://console.example.test', connectorToken: fixtureToken };
  const staged = await stageOwnTunnel(dirname(oma), input, { docker });
  expect(staged).toEqual({ ...planOwnTunnel(input.consoleUrl), peer: readManagedTunnelPeer(oma)! });
  expect(readManagedConnectorState(oma)).toMatchObject({ mode: 'own', enabled: false, activation: 'staged' });
  expect(staged.peer).toMatch(/^10\.\d+\.\d+\.10$/);
  const token = join(oma, 'managed-tunnel', 'connector-token');
  expect((await stat(token)).mode & 0o777).toBe(0o600);
  expect(await readFile(token, 'utf8')).toBe(fixtureToken);
  expect(await readFile(join(oma, 'managed-tunnel', 'connector.json'), 'utf8')).not.toContain(fixtureToken);
  expect(calls.flat().join(' ')).not.toContain(fixtureToken);
  expect(calls.some(call => ['run', 'create', 'ps'].includes(call[0]))).toBe(false);
  expect(calls.some(call => ['pull', 'image'].includes(call[0]))).toBe(false);
  expect(await stageOwnTunnel(dirname(oma), input, { docker })).toEqual(staged);
  expect(networks.size).toBe(1);
}));

test('a direct switch keeps the owned connector until readiness and restores it on failed activation', () => fixture(async f => {
  const { oma, docker } = f;
  const edge = await enrolledFixture(f);
  const dir = dirname(oma), config = join(oma, 'config.yaml');
  const consoleUrl = 'https://console.example.test';
  const { peer } = await stageOwnTunnel(dir, { consoleUrl, connectorToken: fixtureToken }, { docker });
  const original = `console: {url: ${consoleUrl}, registrationEnabled: false}\ningress: {mode: tunnel, httpPort: 18080}\n`;
  await writeFile(config, original, { mode: 0o600 });
  await edge.reserve('console.example.test', peer);
  await startManagedConnector(oma, docker, nativeDeploymentSettings(dir));
  const activate = (transition: Parameters<typeof queueHostingApply>[1]) => queueHostingApply(dir, transition, { launch: async () => {} });
  const control = () => createHostingSettingsControl(dir, { running: nativeDeploymentSettings(dir), docker, hasOwner: () => true, activate });
  const apply = { action: 'apply', mode: 'local' };
  expect(await control().status()).toMatchObject({ mode: 'tunnel', connectorState: 'ready', canSwitchFromTunnel: true });
  for (const target of [{ mode: 'local' }, { mode: 'direct', consoleUrl, acmeEmail: 'ops@example.test' },
    { mode: 'external', consoleUrl, trustedProxyIps: ['127.0.0.1'] }]) {
    expect(await control().change({ ...target, action: 'plan' })).toMatchObject({ mode: target.mode, stopsOwnConnector: true });
  }
  expect(await readFile(config, 'utf8')).toBe(original);
  expect(edge.running()).toBe(true);

  const run = (fail: boolean) => runQueuedHostingApply(dir, { responseGraceMs: 0, docker: () => docker,
    async lifecycle(verb) {
      const settings = nativeDeploymentSettings(dir);
      if (!settings.ingress?.tunnel) {
        expect(edge.running()).toBe(true);
        expect(readManagedConnectorState(oma)).toMatchObject({ activation: 'active' });
        return;
      }
      if (verb === 'start') await startManagedConnector(oma, docker, settings);
    }, async verify(mode) {
      expect(edge.running()).toBe(true);
      if (fail && mode === 'local') throw new Error('replacement failed readiness');
      await verifyHostingConnector(oma, docker, mode);
    },
  });
  expect(await control().change(apply)).toMatchObject({ stopsOwnConnector: true, transition: { state: 'applying' } });
  await run(true);
  expect(await readFile(config, 'utf8')).toBe(original);
  expect(await control().status()).toMatchObject({ mode: 'tunnel', applied: true, connectorState: 'ready', transition: { state: 'failed' } });

  await control().change(apply);
  await run(false);
  expect(await control().status()).toMatchObject({ mode: 'local', applied: true, transition: { state: 'live' } });
  expect(readManagedConnectorState(oma)).toMatchObject({ activation: 'disabled', enabled: false });
  expect(edge.running()).toBe(false);
  expect(edge.namespaceRunning()).toBe(false);
  expect(await readFile(join(oma, 'managed-tunnel', 'connector-token'), 'utf8')).toBe(fixtureToken);
}));

test('own tunnel needs the exact applied HTTPS origin and installs a firewall before starting cloudflared', () => fixture(async f => {
  const { oma, docker, calls } = f;
  const edge = await enrolledFixture(f);
  const consoleUrl = 'https://console.example.test';
  const input = { consoleUrl, connectorToken: fixtureToken };
  const { peer } = await stageOwnTunnel(dirname(oma), input, { docker });
  const local = resolveNativeSettings({});
  const start = (url: string, port: number) => startManagedConnector(oma, docker, resolveNativeSettings({
    console: { url, registrationEnabled: false }, ingress: { mode: 'tunnel', httpPort: port },
  }, false, peer));
  await startManagedConnector(oma, docker, local);
  expect(edge.running()).toBe(false);
  await expect(start(consoleUrl, 3000)).rejects.toThrow(/settings changed/);
  await expect(start('https://different.example.test', 18080)).rejects.toThrow(/settings changed/);
  await edge.reserve('console.example.test', peer);
  await expect(startManagedConnector(oma, docker, resolveNativeSettings({ console: { url: consoleUrl, registrationEnabled: false },
    ingress: { mode: 'external', httpPort: 18080, trustedProxyIps: [peer] } }))).rejects.toThrow(/settings changed/);
  await start(consoleUrl, 18080);
  expect(readManagedConnectorState(oma)).toMatchObject({ mode: 'own', enabled: true, activation: 'active' });
  expect(await managedConnectorStatus(oma, docker)).toEqual({ state: 'ready', origin: 'http://oma-tunnel-origin:8093', peer });
  const firewall = calls.findIndex(call => call.includes('NET_ADMIN'));
  const workload = calls.findIndex(call => call[0] === 'run' && call.includes('--token-file'));
  expect(firewall).toBeGreaterThan(-1);
  expect(workload).toBeGreaterThan(firewall);
  const routeProof = calls.findIndex(call => call[0] === 'logs');
  expect(routeProof).toBeGreaterThan(firewall);
  expect(routeProof).toBeLessThan(workload);
  expect(calls[workload]).toContain(`container:${'d'.repeat(64)}`);
  expect(calls[workload]).not.toContain('NET_ADMIN');
  expect(calls[workload]).not.toContain('--env');
  expect(calls[workload]).toContain(`type=bind,source=${join(oma, 'managed-tunnel', 'connector-token')},target=/run/oma-cloudflared-token,readonly`);
  expect(calls.flat().join(' ')).not.toContain(fixtureToken);
  expect(edge.probedHosts).toEqual(['oma-tunnel-origin', 'localhost', '127.0.0.1', 'console.example.test']);
  await startManagedConnector(oma, docker, local);
  expect(edge.running()).toBe(false);
  expect(edge.namespaceRunning()).toBe(false);
  expect(readManagedTunnelPeer(oma)).toBe(peer);
  await disableManagedConnector(oma, docker);
  await start(consoleUrl, 18080);
  expect(edge.running()).toBe(false);
  expect(readManagedConnectorState(oma)).toMatchObject({ mode: 'own', enabled: false, activation: 'disabled' });
}));

test('own tunnel never starts a credential-bearing workload if its firewall fails', () => fixture(async f => {
  const edge = await enrolledFixture(f);
  const input = { consoleUrl: 'https://console.example.test', connectorToken: fixtureToken };
  const { peer } = await stageOwnTunnel(dirname(f.oma), input, { docker: f.docker });
  await edge.reserve('console.example.test', peer);
  edge.denyFirewall();
  const settings = resolveNativeSettings({ console: { url: input.consoleUrl, registrationEnabled: false },
    ingress: { mode: 'tunnel', httpPort: 18080 } }, false, peer);
  await expect(startManagedConnector(f.oma, f.docker, settings)).rejects.toThrow(/Could not restrict the connector/);
  expect(edge.running()).toBe(false);
  expect(edge.namespaceRunning()).toBe(false);
  expect(f.calls.some(call => call.includes('--token-file'))).toBe(false);
}));

test('own tunnel rejects whitespace credentials without creating connector state', () => fixture(async ({ oma, docker, calls }) => {
  const input = { consoleUrl: 'https://console.example.test', connectorToken: `${fixtureToken}\n` };
  await expect(stageOwnTunnel(dirname(oma), input, { docker })).rejects.toThrow('valid Cloudflare tunnel connector token');
  expect(existsSync(join(oma, 'managed-tunnel'))).toBe(false);
  expect(calls).toEqual([]);
}));

test('own tunnel refuses legacy and pending enrollment ownership without contacting Docker', () => fixture(async ({ oma, docker, calls }) => {
  const input = { consoleUrl: 'https://console.example.test', connectorToken: fixtureToken };
  await mkdir(join(oma, 'cloud'), { mode: 0o700 });
  await expect(stageOwnTunnel(dirname(oma), input, { docker })).rejects.toThrow(/enrollment/);
  expect(calls).toEqual([]);
  await rm(join(oma, 'cloud'), { recursive: true });
  await prepareManagedConnector(oma, docker, fixtureToken);
  const length = calls.length;
  await expect(stageOwnTunnel(dirname(oma), { ...input, connectorToken: 'replacement-token' }, { docker })).rejects.toThrow(/existing connector/);
  expect(calls).toHaveLength(length);
  expect(await readFile(join(oma, 'managed-tunnel', 'connector-token'), 'utf8')).toBe(fixtureToken);
}));

test('only a private rollback can replace an inactive own-tunnel credential and Console origin', () => fixture(async f => {
  const { oma, docker } = f;
  const edge = await enrolledFixture(f);
  const config = join(oma, 'config.yaml'), input = { consoleUrl: 'https://console.example.test', connectorToken: fixtureToken };
  const { peer } = await stageOwnTunnel(dirname(oma), input, { docker });
  const revised = { consoleUrl: 'https://other.example.test', connectorToken: 'synthetic-corrected-token' };
  await writeFile(config, `ingress: {mode: tunnel, httpPort: 18080}\nconsole: {url: ${input.consoleUrl}}\n`, { mode: 0o600 });
  await expect(stageOwnTunnel(dirname(oma), revised, { docker })).rejects.toThrow(/ownership|private/);
  await edge.reserve('console.example.test', peer);
  await startManagedConnector(oma, docker, resolveNativeSettings({ console: { url: input.consoleUrl, registrationEnabled: false },
    ingress: { mode: 'tunnel', httpPort: 18080 } }, false, peer));
  await writeFile(config, 'ingress: {mode: local}\n');
  await expect(stageOwnTunnel(dirname(oma), revised, { docker })).rejects.toThrow(/ownership|private/);
  await startManagedConnector(oma, docker, resolveNativeSettings({}));
  expect(edge.running()).toBe(false);
  expect(edge.namespaceRunning()).toBe(false);
  expect(await stageOwnTunnel(dirname(oma), revised, { docker })).toEqual({ ...planOwnTunnel(revised.consoleUrl), peer });
  expect(await readFile(join(oma, 'managed-tunnel', 'connector-token'), 'utf8')).toBe(revised.connectorToken);
  expect(readManagedConnectorState(oma)).toMatchObject({ mode: 'own', enabled: false, activation: 'staged', consoleUrl: revised.consoleUrl });
}));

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

test.skipIf(process.geteuid?.() === 0)('the connector runs as root unless the daemon denies root the owner-only token', () => fixture(async f => {
  const { oma, docker, calls } = f;
  const initial = resolveNativeSettings({});
  const edge = await enrolledFixture(f);
  const enrollment = await edge.enroll();
  const connectorUser = () => flag(calls.filter(call => call.includes('--token-file')).at(-1)!, '--user');
  try {
    await startEnrolledConnector(oma, docker, initial);
    expect(connectorUser()).toBe('0:0');
    const probe = calls.find(call => call[0] === 'run' && call.includes('head'))!;
    expect(probe).toEqual(expect.arrayContaining(['--rm', '--network', 'none', '--cap-drop', 'ALL', '--read-only', HELPER_IMAGE]));
    expect(flag(probe, '--user')).toBe('0:0');
    await stopManagedConnector(oma, docker);
    edge.denyRootTokenRead();
    await startManagedConnector(oma, docker, initial);
    expect(edge.running()).toBe(true);
    expect(connectorUser()).toBe(`${process.geteuid!()}:${process.getegid!()}`);
    expect(calls.some(call => call.includes(fixtureToken))).toBe(false);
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
    const consoleUrl = 'https://console.example.test';
    await writeFile(join(oma, 'config.yaml'), serializeOperatorConfig({ console: { platformManaged: true, url: consoleUrl, registrationEnabled: false },
      ingress: { mode: 'tunnel', httpPort: 18080 } }), { mode: 0o600 });
    const control = () => createHostingSettingsControl(dirname(oma), { running: candidate, docker });
    const pending = { mode: 'managed-tunnel', applied: true, connectorState: 'ready', transition: { state: 'pending' }, canResume: true };
    expect(await control().status()).toMatchObject({ ...pending, publicAccess: 'unconfirmed' });
    const confirm = { action: 'confirm-public-access', mode: 'managed-tunnel', consoleUrl };
    expect(await control().change(confirm)).toMatchObject({ ...pending, publicAccess: 'confirmed' });
    expect(await control().status()).toMatchObject({ ...pending, publicAccess: 'confirmed' });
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
  await ctx.saveConfig({ instance_id: 'inst_hosting_fixture', base_domain: 'localhost',
    ingress: { http_port: 3000, https_port: 443, private_port: 8090, tls: 'off', acme_email: null }, channel: 'pinned',
    release_url: 'https://example.test', updates: 'off', backup: { repository: null, nightly_window: '01:00-05:00', policy: 'self-managed' }, heartbeat: { url: null } });
  await writeFile(staticFile, 'entryPoints: {web: {address: ":80"}}\n');
  const attachments: Record<string, unknown> = {};
  const start = '2026-01-02T00:00:00.000000000Z';
  const traefik = { Id: 'b'.repeat(64), State: { Running: true, StartedAt: start },
    Config: { Labels: { 'com.docker.compose.project': ctx.appProject('traefik'), 'com.docker.compose.service': 'traefik' } },
    NetworkSettings: { Networks: attachments } };
  let connector: { Id: string; Name: string; State: { Running: boolean; StartedAt: string } } | undefined;
  let namespace: { Id: string; Name: string } | undefined, peer: string;
  const logs: string[] = [], probedHosts: string[] = [];
  let firewallDenied = false, rootTokenDenied = false, unavailableChecks = 0, onReady: (() => void) | undefined;
  respond(args => {
    const [command, verb, name] = args;
    if (command === 'ps') return { stdout: traefik.Id };
    if (command === 'container' && verb === 'inspect') {
      if (name === traefik.Id) return { stdout: JSON.stringify([traefik]) };
      if (name === connector?.Name.slice(1)) return { stdout: JSON.stringify([connector]) };
      if (name === namespace?.Name.slice(1)) return { stdout: JSON.stringify([namespace]) };
    }
    if (command === 'container' && verb === 'restart') return {};
    if (command === 'volume') return verb === 'inspect' ? { stdout: JSON.stringify([{
      Options: { device: ctx.volumeDirectory(name), type: 'none', o: 'bind' } }]) } : {};
    if (command === 'network' && verb === 'connect') {
      const net = [...networks.values()].find(item => item.Id === args.at(-2));
      attachments[net.Name] = { NetworkID: net.Id, Aliases: [flag(args, '--alias')], IPAddress: net.IPAM.Config[0].Subnet.replace(/\.0\/28$/, '.2') };
      net.Containers[traefik.Id] = {};
      return {};
    }
    if (command === 'run' && args.includes('--name')) {
      const net = [...networks.values()].find(item => item.Internal);
      const egress = [...networks.values()].find(item => !item.Internal);
      const shared = flag(args, '--network').startsWith('container:');
      const originArgument = args.find(arg => arg.includes(',ip='));
      if (originArgument) peer = /,ip=(.+)$/.exec(originArgument)![1];
      if (!args.includes('--token-file')) {
        namespace = { Id: 'd'.repeat(64), Name: `/${flag(args, '--name')}`, ...{
          State: { Running: true, StartedAt: start }, Config: { Labels: egress.Labels },
          NetworkSettings: { Networks: { [egress.Name]: { NetworkID: egress.Id },
            ...(originArgument ? { [net.Name]: { NetworkID: net.Id, IPAddress: peer } } : {}) } },
        } };
        egress.Containers[namespace.Id] = {};
        if (originArgument) net.Containers[namespace.Id] = {};
        logs.length = 0;
        return {};
      }
      connector = { Id: 'c'.repeat(64), Name: `/${flag(args, '--name')}`, ...{
        State: { Running: true, StartedAt: start }, Config: { Labels: egress.Labels },
        HostConfig: { NetworkMode: flag(args, '--network') },
        NetworkSettings: { Networks: shared ? {} : { [net.Name]: { NetworkID: net.Id, IPAddress: peer } } },
      } };
      if (!shared) net.Containers[connector.Id] = {};
      logs.length = 0;
      return {};
    }
    if (command === 'run' && args.includes('wget')) {
      const url = new URL(args.at(-1)!);
      if (url.pathname === '/ready') { onReady?.(); return unavailableChecks-- > 0 ? { code: 1 } : {}; }
      const host = args.find(arg => arg.startsWith('--header=Host: '))?.slice('--header=Host: '.length) ?? url.hostname;
      probedHosts.push(host);
      const spec = existsSync(routeFile) ? readFileSync(routeFile, 'utf8') : undefined;
      const routed = spec && parse(spec).http.routers['oma-enrolled-console'].rule === `Host(\`${host}\`) && ClientIP(\`${peer}\`)`;
      logs.push(JSON.stringify({ RequestPath: url.pathname, RequestHost: host, ClientHost: peer,
        entryPointName: url.port === '8093' ? 'oma-tunnel' : 'web', DownstreamStatus: 404,
        ...(routed ? { RouterName: 'oma-enrolled-console@file' } : {}) }));
      return { code: 1 };
    }
    if (command === 'run' && args.includes('head')) return rootTokenDenied ? { code: 1, stderr: 'head: /run/oma-cloudflared-token: Permission denied' } : {};
    if (command === 'run' && (args.includes('tar') || args.includes('sh'))) return {};
    if (command === 'run' && args.includes('NET_ADMIN')) return firewallDenied ? { code: 1, stderr: 'test firewall denied' } : {};
    if (command === 'logs') return { stdout: logs.join('\n') };
    if (command === 'stop' && connector && args.at(-1) === connector.Id && flag(args, '--time') === '-1') {
      connector.State.Running = false;
      return {};
    }
    if (command === 'rm' && connector && verb === connector.Id) {
      if (connector.State.Running) return { code: 1, stderr: 'container is still running' };
      for (const net of networks.values()) delete net.Containers[verb];
      connector = undefined;
      return {};
    }
    if (command === 'rm' && namespace?.Id === name) {
      for (const net of networks.values()) delete net.Containers[name];
      namespace = undefined;
      return {};
    }
    return undefined;
  });
  const reserve = (host: string, peer: string) => writeFile(ctx.p('system', 'traefik', 'console-host.json'), JSON.stringify({
    host, external_https: true, trusted_peers: [peer],
  }));
  return { staticFile, routeFile, reserve, probedHosts, running: () => !!connector, namespaceRunning: () => !!namespace,
    onReadiness: (callback: () => void) => { onReady = callback; },
    readyAfter: (failedChecks: number) => { unavailableChecks = failedChecks; }, allowFirewall: () => { firewallDenied = false; },
    denyFirewall: () => { firewallDenied = true; }, denyRootTokenRead: () => { rootTokenDenied = true; }, async enroll() {
    const module = await import('../src/hosting-enrollment');
    const read = spyOn(module, 'readHostingEnrollment').mockReturnValue({ installationId: 'fixture-installation', provisioningUrl: 'https://hosting.example.test' });
    const token = spyOn(module, 'readHostingConnectorToken').mockReturnValue(fixtureToken);
    return () => { token.mockRestore(); read.mockRestore(); };
  } };
}
