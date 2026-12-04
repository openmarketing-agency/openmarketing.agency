import { expect, spyOn, test } from 'bun:test';
import { Resolver } from 'node:dns/promises';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { Context } from '../src/app-manager/core/context';
import { main } from '../src/cli';

import { CloudflareTunnel } from '../src/managed-tunnel-cloudflare';
import { parseTunnelCommand } from '../src/managed-tunnel-command';
import * as connector from '../src/managed-tunnel-connector';
import { readManagedConnectorState } from '../src/managed-tunnel-peer';
import { runManagedTunnel } from '../src/managed-tunnel';
import * as native from '../src/native-stack';
import { nativeDeploymentSettings } from '../src/native-compose';
import { hostNativePlatform, nativeAgentAsset, type NativeManifest } from '../src/release';
import * as stack from '../src/stack';
import * as nativeDocker from '../src/native-docker';
import { withStackOperation } from '../src/stack-operation';

const accountId = 'a'.repeat(32), zoneId = 'b'.repeat(32);
const owner = '26fe06fb-4532-42b1-b20e-b346722574b4';
const consoleUrl = 'https://console.example.test';
const peer = '10.4.5.10';
const earlier = '# Keep my original comments and line endings\r\nconsole:\r\n  registrationEnabled: true\r\n  docsEnabled: false\r\ningress:\r\n  mode: local\r\n  privatePort: 8181\r\n';

function setup(...args: string[]) {
  const command = parseTunnelCommand(['setup', '--account-id', accountId, '--zone-id', zoneId, '--console', consoleUrl, ...args]);
  if (command.action !== 'setup') throw new Error('Bad test arguments');
  return command;
}

async function fixture(testRun: (paths: { root: string; oma: string; yaml: string; dotenv: string }) => Promise<void>) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'oma-tunnel-config-')));
  const cwd = process.cwd(), oma = join(root, '.oma');
  mkdirSync(oma, { mode: 0o700 });
  const platform = hostNativePlatform(), version = '1.2.3', sha256 = 'a'.repeat(64);
  const manifest: NativeManifest = { schema: 2, version, platform,
    images: { console: { ref: `ghcr.io/openmarketing-agency/oma-console:v${version}`, id: `sha256:${sha256}` },
      camofox: `ghcr.io/jo-inc/camofox-browser@sha256:${sha256}` },
    agent: { [platform]: { asset: nativeAgentAsset(version, platform), sha256 } },
  };
  writeFileSync(join(oma, 'oma-native-stack.json'), JSON.stringify(manifest), { mode: 0o600 });
  const install = spyOn(native, 'installedCatalogDocker').mockReturnValue({ dockerBinary: '/nonexistent/fixture',
    dockerEnv: { DOCKER_HOST: 'unix:///unused', PATH: '/usr/bin:/bin', HOME: root, LC_ALL: 'C' } });
  try {
    process.chdir(root);
    writeFileSync(join(oma, 'managed-tunnel.json'), JSON.stringify({ version: 1, phase: 'pending', consoleUrl, apps: {},
      remote: { accountId, zoneId, zoneName: 'example.test', name: `oma-${owner}`, owner, dns: {} } }), { mode: 0o600 });
    await testRun({ root, oma, yaml: join(oma, 'config.yaml'), dotenv: join(oma, '.env') });
  } finally {
    install.mockRestore();
    process.chdir(cwd);
    rmSync(root, { recursive: true, force: true });
  }
}

async function devFixture(testRun: (paths: { root: string; oma: string; trace: string; endpoint: string; events: string[]; pinHosting: () => void }) => Promise<void>) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'omt-'))), oma = join(root, '.oma');
  const socket = join(root, 'docker.sock'), endpoint = `unix://${socket}`, server = createServer();
  const docker = join(root, 'docker'), trace = join(root, 'docker.log'), events: string[] = [];
  try {
    for (const dir of ['.oma/agent-runtime/releases/dev', '.oma/agent', '.oma/console', 'oma-agent/scripts/bundles', 'oma', 'oma-console/scripts']) {
      mkdirSync(join(root, dir), { mode: 0o700, recursive: true });
    }
    for (const file of ['oma-agent/scripts/bundles/native.py', 'oma/pyproject.toml', 'oma-console/scripts/compose-startup.cjs',
      '.oma/agent-runtime/releases/dev/manifest.json']) writeFileSync(join(root, file), '{}', { mode: 0o600 });
    writeFileSync(join(oma, 'local-dev'), '1\n', { mode: 0o600 });
    writeFileSync(join(oma, 'checkout-runtime.json'), JSON.stringify({ generation: owner, camofox: `ghcr.io/jo-inc/camofox-browser@sha256:${'a'.repeat(64)}` }), { mode: 0o600 });
    writeFileSync(docker, `#!/bin/sh
printf '%s %s\n' "$DOCKER_HOST" "$*" >> "\${0%/*}/docker.log"
[ "$1 $2" = 'container inspect' ] || exit 99
printf 'No such container\n' >&2
exit 1
`, { mode: 0o700 });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(socket, resolve);
    });
    const account = { uid: process.geteuid!(), gid: process.getegid!() };
    const pin = { schema: 1, agentUser: String(account.uid), identity: account, consoleIdentity: account,
      docker: { binary: docker, host: endpoint }, settings: nativeDeploymentSettings(root) };
    const savePin = () => writeFileSync(join(oma, 'native-install.json'), JSON.stringify(pin), { mode: 0o600 });
    savePin();
    events.push(`start ${pin.settings.console.OMA_APP_URL}`);
    const backend = process.platform === 'darwin' ? undefined : spyOn(nativeDocker, 'installedDocker').mockReturnValue({
      binary: docker, pin: pin.docker, env: { ...nativeDocker.installedBaseEnv, DOCKER_HOST: endpoint }, verify() {}, command() { return ''; },
    });
    const ready = spyOn(stack, 'stackStatus').mockResolvedValue({ version: 'dev', ready: true, services: [] });
    const restart = spyOn(stack, 'withHostingLifecycle').mockImplementation((_dir, work) => withStackOperation(oma, () => work(async verb => {
      expect(existsSync(join(oma, '.operation'))).toBe(true);
      if (verb === 'setup') { pin.settings = nativeDeploymentSettings(root); savePin(); }
      events.push(verb === 'start' ? `start ${pin.settings.console.OMA_APP_URL}` : verb);
    })));
    const pinHosting = () => { pin.settings = nativeDeploymentSettings(root); savePin(); };
    try { await testRun({ root, oma, trace, endpoint, events, pinHosting }); }
    finally { restart.mockRestore(); ready.mockRestore(); backend?.mockRestore(); }
  } finally {
    if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    rmSync(root, { recursive: true, force: true });
  }
}

test.skipIf(process.getuid?.() === 0)('tunnel status reads connector state in prepared dev without a native installation', () => devFixture(async ({ root, oma }) => {
  saveConnectorPeer(oma);
  const output = spyOn(console, 'log').mockImplementation(() => {});
  try {
    await runManagedTunnel({ action: 'status', json: true }, root);
    expect(JSON.parse(output.mock.calls[0][0])).toEqual({ state: 'not configured', connector: { state: 'degraded', peer, origin: 'http://oma-tunnel-origin:80' }, hosts: [] });
  } finally { output.mockRestore(); }
}));

test.skipIf(process.getuid?.() === 0)('dev BYO tunnel disable previews without changes and disables only the local connector on apply', () => devFixture(async ({ root, oma, trace, endpoint, events }) => {
  const directory = join(oma, 'managed-tunnel');
  mkdirSync(directory, { mode: 0o700 });
  const state = { version: 1, owner, mode: 'own', enabled: true, peer, consoleUrl, activation: 'active' } as const;
  writeFileSync(join(directory, 'connector.json'), JSON.stringify(state), { mode: 0o600 });
  const output = spyOn(console, 'log').mockImplementation(() => {});
  try {
    await runManagedTunnel({ action: 'disable', apply: false, json: true }, root);
    expect(JSON.parse(output.mock.calls[0][0])).toEqual({ apply: false, stopConnector: true, keepCloudflare: true });
    expect(readManagedConnectorState(oma)).toEqual(state);
    expect(existsSync(trace)).toBe(false);
    await runManagedTunnel({ action: 'disable', apply: true, json: true }, root);
    expect(readManagedConnectorState(oma)).toEqual({ ...state, enabled: false, activation: 'disabled' });
    expect(JSON.parse(output.mock.calls[1][0])).toMatchObject({ connector: { state: 'disabled', peer } });
    const commands = readFileSync(trace, 'utf8').trim().split('\n');
    expect(commands).toHaveLength(2);
    const [workload, namespace] = commands;
    expect(workload.replace(endpoint, 'pinned')).toMatch(/^pinned container inspect oma-[a-f0-9]{16}-cloudflared$/);
    expect(namespace).toBe(`${workload}-net`);
    expect(existsSync(join(oma, 'managed-tunnel.json'))).toBe(false);
    expect(events).toEqual(['start http://localhost:3000']);
  } finally { output.mockRestore(); }
}));

test.skipIf(process.getuid?.() === 0)('hosting setup previews a direct switch from a connected own tunnel without touching Docker', () => devFixture(async ({ root, oma, trace, pinHosting }) => {
  const dir = join(oma, 'managed-tunnel'), config = join(oma, 'config.yaml');
  const state = { version: 1, owner, mode: 'own', enabled: true, peer, consoleUrl, activation: 'active' } as const;
  const original = `console: {url: ${consoleUrl}, registrationEnabled: false}\ningress: {mode: tunnel, httpPort: 18080}\n`;
  mkdirSync(dir, { mode: 0o700 });
  writeFileSync(join(dir, 'connector.json'), JSON.stringify(state), { mode: 0o600 });
  writeFileSync(config, original, { mode: 0o600 });
  pinHosting();
  const output = spyOn(console, 'log').mockImplementation(() => {});
  try {
    const run = (...flags: string[]) => main(['hosting', 'setup', ...flags], { projectDirectory: () => root });
    await run('--mode', 'local', '--plan');
    expect(output.mock.calls[0][0]).toContain('OMA will stop its Cloudflare connector after the replacement is locally ready.');
    await run('--mode', 'public-http', '--console', 'http://192.0.2.42:8080', '--plan', '--output', 'json');
    expect(JSON.parse(output.mock.calls[1][0])).toMatchObject({ mode: 'public-http', stopsOwnConnector: true });
    expect(readFileSync(config, 'utf8')).toBe(original);
    expect(readManagedConnectorState(oma)).toEqual(state);
    expect(existsSync(join(oma, 'hosting-apply.json'))).toBe(false);
    expect(existsSync(trace)).toBe(false);
  } finally { output.mockRestore(); }
}));

test.skipIf(process.getuid?.() === 0)('tunnel commands refuse a checkout that is neither prepared nor installed', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'omt-')));
  try {
    await expect(runManagedTunnel({ action: 'status', json: true }, root)).rejects.toThrow(/install/i);
    await expect(runManagedTunnel({ action: 'disable', apply: true, json: true }, root)).rejects.toThrow(/install/i);
    expect(existsSync(join(root, '.oma'))).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test.skipIf(process.getuid?.() === 0)('Cloudflare API setup restarts the dev target and sync uses its applied ingress', () => devFixture(async ({ root, oma, events }) => {
  const tokenFile = join(root, 'management-token'), yaml = join(oma, 'config.yaml');
  writeFileSync(tokenFile, 'fake-management-token-for-unit-test', { mode: 0o600 });
  writeFileSync(yaml, earlier, { mode: 0o600 });
  const ctx = new Context({ home: join(oma, 'catalog-apps') });
  mkdirSync(ctx.home, { mode: 0o700 });
  await ctx.saveConfig({ instance_id: 'dev', base_domain: 'localhost', ingress: { http_port: 80, https_port: 443, private_port: 8090, tls: 'off', acme_email: null },
    channel: 'stable', release_url: 'https://release.example.test', updates: 'off',
    backup: { repository: null, nightly_window: '01:00-05:00', policy: 'self-managed' }, heartbeat: { url: null } });
  const origin = 'http://oma-tunnel-origin:80';
  const preflight = spyOn(CloudflareTunnel.prototype, 'preflight').mockResolvedValue('example.test');
  const ensure = spyOn(CloudflareTunnel.prototype, 'ensure').mockResolvedValue('fixture-connector-token');
  const publish = spyOn(CloudflareTunnel.prototype, 'sync').mockResolvedValue(undefined);
  const prepare = spyOn(connector, 'prepareManagedConnector').mockImplementation(async () => {
    saveConnectorPeer(oma);
    return { peer, origin };
  });
  const disable = spyOn(connector, 'disableManagedConnector').mockResolvedValue(undefined);
  const status = spyOn(connector, 'managedConnectorStatus').mockImplementation(async () => events.includes(`start ${consoleUrl}`)
    ? { state: 'ready', peer, origin } : { state: 'missing' });
  const dns4 = spyOn(Resolver.prototype, 'resolve4').mockResolvedValue([]);
  const dns6 = spyOn(Resolver.prototype, 'resolve6').mockResolvedValue([]);
  const output = spyOn(console, 'log').mockImplementation(() => {});
  try {
    await runManagedTunnel(setup('--apply', '--close-registration', '--api-token-file', tokenFile, '--output', 'json'), root);
    expect(JSON.parse(output.mock.calls[0][0])).toMatchObject({ state: 'configured', connector: { state: 'ready', peer } });
    expect(events).toEqual(['start http://localhost:3000', 'stop', 'setup', `start ${consoleUrl}`]);
    expect(parse(readFileSync(yaml, 'utf8'))).toMatchObject({ console: { url: consoleUrl, registrationEnabled: false }, ingress: { mode: 'tunnel' } });
    expect(publish).toHaveBeenCalledTimes(1);

    await runManagedTunnel({ action: 'sync', apply: true, json: true, publish: [], unpublish: [], tokenStdin: false, tokenFile }, root);
    expect(JSON.parse(output.mock.calls[1][0])).toMatchObject({ state: 'configured', connector: { state: 'ready', peer } });
    expect(events).toEqual(['start http://localhost:3000', 'stop', 'setup', `start ${consoleUrl}`]);
    expect(ensure).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledTimes(2);
  } finally { for (const mock of [preflight, ensure, publish, prepare, disable, status, dns4, dns6, output]) mock.mockRestore(); }
}));

test('tunnel setup can preview open registration but apply ignores legacy dotenv and requires explicit closure', () => fixture(async ({ dotenv, yaml }) => {
  writeFileSync(dotenv, 'OMA_REGISTRATION_ENABLED=false\n', { mode: 0o600 });
  const output = spyOn(console, 'log').mockImplementation(() => {});
  try {
    await runManagedTunnel(setup('--output', 'json'));
    expect(JSON.parse(output.mock.calls[0][0])).toMatchObject({ apply: false, closeRegistration: false, registrationMustClose: true });
    expect(existsSync(yaml)).toBe(false);
    await expect(runManagedTunnel(setup('--apply'))).rejects.toThrow(/console\.registrationEnabled.*config\.yaml/);
  } finally { output.mockRestore(); }
}));

test('setup plan discloses the requested registration closure without persisting it', () => fixture(async ({ yaml }) => {
  writeFileSync(yaml, earlier, { mode: 0o600 });
  const output = spyOn(console, 'log').mockImplementation(() => {});
  try {
    await runManagedTunnel(setup('--close-registration', '--output', 'json'));
    expect(JSON.parse(output.mock.calls[0][0])).toMatchObject({ apply: false, closeRegistration: true });
    expect(readFileSync(yaml, 'utf8')).toBe(earlier);
  } finally { output.mockRestore(); }
}));

test('sync requires actually closed YAML and will not close registration for an operator', () => fixture(async ({ yaml }) => {
  writeFileSync(yaml, `console:\n  url: ${consoleUrl}\n  registrationEnabled: true\ningress:\n  mode: tunnel\n`, { mode: 0o600 });
  await expect(runManagedTunnel({ action: 'sync', apply: false, json: false, publish: [], unpublish: [], tokenStdin: false }))
    .rejects.toThrow(/console\.registrationEnabled/);
}));

test('sync does not publish when registration is closed in YAML but open in the applied Console settings', () => fixture(async ({ root, oma, yaml }) => {
  writeFileSync(yaml, `console:\n  url: ${consoleUrl}\n  registrationEnabled: false\ningress:\n  mode: tunnel\n`, { mode: 0o600 });
  const tokenFile = join(root, 'management-token');
  writeFileSync(tokenFile, 'fake-management-token-for-unit-test', { mode: 0o600 });
  saveConnectorPeer(oma);
  const settings = nativeDeploymentSettings(root);
  const applied = spyOn(native, 'installedTunnelSettings').mockReturnValue({ ...settings,
    console: { ...settings.console, OMA_REGISTRATION_ENABLED: 'true' } });
  const ready = spyOn(connector, 'managedConnectorStatus').mockResolvedValue({ state: 'ready', peer, origin: 'http://oma-tunnel-origin:80' });
  const preflight = spyOn(CloudflareTunnel.prototype, 'preflight').mockResolvedValue('example.test');
  const publish = spyOn(CloudflareTunnel.prototype, 'sync').mockImplementation(async () => { throw new Error('Provider publication must not run'); });
  try {
    await expect(runManagedTunnel({ action: 'sync', apply: true, json: false, publish: [], unpublish: [], tokenStdin: false, tokenFile }))
      .rejects.toThrow('Local managed ingress is not ready');
    expect(publish).not.toHaveBeenCalled();
  } finally { for (const mock of [applied, ready, preflight, publish]) mock.mockRestore(); }
}));

function saveConnectorPeer(oma: string) {
  const directory = join(oma, 'managed-tunnel');
  mkdirSync(directory, { mode: 0o700 });
  writeFileSync(join(directory, 'connector.json'), JSON.stringify({ version: 1, owner, enabled: true, peer }), { mode: 0o600 });
}

test.each([earlier, undefined])('failed local setup restores the prior YAML state (source: %p)', previous => fixture(async ({ root, oma, yaml, dotenv }) => {
  if (previous !== undefined) writeFileSync(yaml, previous, { mode: 0o600 });
  const source = () => existsSync(yaml) ? readFileSync(yaml, 'utf8') : undefined;
  symlinkSync('must-not-be-opened', dotenv);
  const tokenFile = join(root, 'management-token');
  writeFileSync(tokenFile, 'fake-management-token-for-unit-test', { mode: 0o600 });
  const host = 'http://oma-tunnel-origin:80';
  const records: string[] = [];
  const snapshots: (string | undefined)[] = [];
  const preflight = spyOn(CloudflareTunnel.prototype, 'preflight').mockResolvedValue('example.test');
  const ensure = spyOn(CloudflareTunnel.prototype, 'ensure').mockResolvedValue('fixture-connector-token');
  const publish = spyOn(CloudflareTunnel.prototype, 'sync').mockImplementation(async () => { throw new Error('Provider publication must not run'); });
  const status = spyOn(stack, 'stackStatus').mockResolvedValue({ version: 'fixture', ready: true, services: [] });
  const localStatus = spyOn(connector, 'managedConnectorStatus').mockResolvedValue({ state: 'degraded' });
  const prepare = spyOn(connector, 'prepareManagedConnector').mockImplementation(async () => {
    saveConnectorPeer(oma);
    return { peer, origin: host };
  });
  const disable = spyOn(connector, 'disableManagedConnector').mockImplementation(async () => { records.push('disable-connector'); });
  const lifecycle = spyOn(stack, 'withHostingLifecycle').mockImplementation((_dir, work) => withStackOperation(oma, () => work(async action => {
    records.push(action);
    if (action !== 'setup') return;
    snapshots.push(source());
    if (snapshots.length === 1) {
      expect(statSync(yaml).mode & 0o777).toBe(0o600);
      expect(nativeDeploymentSettings(root)).toMatchObject({ console: { OMA_APP_URL: consoleUrl, OMA_REGISTRATION_ENABLED: 'false',
        OMA_COOKIE_SECURE: 'true' }, ingress: { trustedPeers: [peer] } });
      throw new Error('synthetic local setup failure');
    }
  })));
  const ambient = process.env.OMA_REGISTRATION_ENABLED;
  process.env.OMA_REGISTRATION_ENABLED = 'true';
  try {
    await expect(runManagedTunnel(setup('--apply', '--close-registration', '--api-token-file', tokenFile))).rejects.toThrow('synthetic local setup failure');
    expect(records).toEqual(['stop', 'setup', 'disable-connector', 'stop', 'setup', 'start']);
    expect(parse(snapshots[0]!)).toEqual(previous ? { console: { url: consoleUrl, registrationEnabled: false, docsEnabled: false },
      ingress: { mode: 'tunnel', privatePort: 8181 } } : { console: { url: consoleUrl, registrationEnabled: false }, ingress: { mode: 'tunnel' } });
    expect(snapshots[1]).toBe(previous);
    expect(source()).toBe(previous);
    expect(publish).not.toHaveBeenCalled();
  } finally {
    if (ambient === undefined) delete process.env.OMA_REGISTRATION_ENABLED; else process.env.OMA_REGISTRATION_ENABLED = ambient;
    for (const mock of [preflight, ensure, publish, status, localStatus, prepare, disable, lifecycle]) mock.mockRestore();
  }
}));
