import { expect, spyOn, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { CloudflareTunnel } from '../src/managed-tunnel-cloudflare';
import { parseTunnelCommand } from '../src/managed-tunnel-command';
import * as connector from '../src/managed-tunnel-connector';
import { runManagedTunnel } from '../src/managed-tunnel';
import * as native from '../src/native-stack';
import { nativeDeploymentSettings } from '../src/native-compose';
import { hostNativePlatform, nativeAgentAsset, type NativeManifest } from '../src/release';
import * as stack from '../src/stack';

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
  const lifecycle = spyOn(stack, 'lifecycle').mockImplementation(async action => {
    records.push(action);
    if (action !== 'setup') return;
    snapshots.push(source());
    if (snapshots.length === 1) {
      expect(statSync(yaml).mode & 0o777).toBe(0o600);
      expect(nativeDeploymentSettings(root)).toMatchObject({ console: { OMA_APP_URL: consoleUrl, OMA_REGISTRATION_ENABLED: 'false',
        OMA_COOKIE_SECURE: 'true' }, ingress: { trustedPeers: [peer] } });
      throw new Error('synthetic local setup failure');
    }
  });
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
