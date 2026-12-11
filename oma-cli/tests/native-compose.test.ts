import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nativeComposeSpec, nativeDeploymentSettings, resolveNativeSettings } from '../src/native-compose';

const consoleImage = 'ghcr.io/openmarketing-agency/oma-console@sha256:' + '1'.repeat(64);
const camofox = 'ghcr.io/jo-inc/camofox-browser@sha256:' + '2'.repeat(64);

function fixture(use: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'oma-native-compose-'));
  try { mkdirSync(join(dir, '.oma')); use(dir); }
  finally { rmSync(dir, { recursive: true, force: true }); }
}

test('OMA defaults avoid standalone Hermes ports and accept explicit YAML ports', () => fixture(dir => {
  expect(nativeDeploymentSettings(dir).ports).toMatchObject({ gateway: 18642, workspace: 18643, dashboard: 19119 });
  writeFileSync(join(dir, '.oma', 'config.yaml'), 'ports: {gateway: 8642, workspace: 8643, dashboard: 9119, console: 3400}\n');
  expect(nativeDeploymentSettings(dir).ports).toMatchObject({ gateway: 8642, workspace: 8643, dashboard: 9119, console: 3400 });
  expect(nativeDeploymentSettings(dir).console.OMA_APP_URL).toBe('http://localhost:3400');
}));

test('bad/non-decimal, colliding or non-loopback listener inputs are refused', () => fixture(dir => {
  const path = join(dir, '.oma', 'config.yaml');
  for (const yaml of ['ports: {console: 0}', 'ports: {console: "03000"}', 'ports: {workspace: 18642}', 'ingress: {bindAddress: 0.0.0.0}',
    'ports: {appManager: 18643}', 'maintenance: {incidentMonitoring: invalid}']) {
    writeFileSync(path, yaml);
    expect(() => nativeDeploymentSettings(dir)).toThrow();
  }
  writeFileSync(path, 'ports: {console: 9377}\n');
  expect(() => nativeDeploymentSettings(dir, true)).toThrow(/distinct/);
}));

test('native Compose configuration is console and optional browser only, with separate read-only key binds', () => fixture(dir => {
  const settings = nativeDeploymentSettings(dir);
  const config = nativeComposeSpec({ consoleImage, camofox, uid: 1000, gid: 1000, settings });
  const { services } = JSON.parse(config);
  expect(Object.keys(services)).toEqual(['console', 'camofox']);
  expect(services.camofox.profiles).toEqual(['browser']);
  expect(services.console).toMatchObject({ network_mode: 'host', user: '1000:1000', environment: {
    HOSTNAME: '127.0.0.1', PORT: '3000', OMA_WORKSPACE_URL: 'http://127.0.0.1:18643',
    OMA_AGENT_API_KEY_FILE: '/run/oma-keys/gateway.key', OMA_WORKSPACE_API_KEY_FILE: '/run/oma-keys/workspace.key',
    OMA_APP_MANAGER_URL: 'http://127.0.0.1:8644', OMA_APP_MANAGER_API_KEY_FILE: '/run/oma-keys/app-manager.key',
    OMA_INCIDENTS_API_KEY_FILE: '/run/oma-keys/incidents.key',
    OMA_EXTERNAL_MCP_ADMIN_KEY_FILE: '/run/oma-keys/external-mcp-admin.key',
  } });
  expect(services.console.ports).toBeUndefined();
  expect(services.console.environment.OMA_WORKSPACE_DOCKER_BRIDGE).toBeUndefined();
  expect(services.console.volumes).toEqual([
    { type: 'bind', source: './.oma/console', target: '/app/data', bind: { create_host_path: false } },
    { type: 'bind', source: './.oma/static', target: '/app/static', read_only: true, bind: { create_host_path: false } },
    { type: 'bind', source: './.oma/keys/gateway.key', target: '/run/oma-keys/gateway.key', read_only: true, bind: { create_host_path: false } },
    { type: 'bind', source: './.oma/keys/workspace.key', target: '/run/oma-keys/workspace.key', read_only: true, bind: { create_host_path: false } },
    { type: 'bind', source: './.oma/keys/app-manager.key', target: '/run/oma-keys/app-manager.key', read_only: true, bind: { create_host_path: false } },
    { type: 'bind', source: './.oma/keys/incidents.key', target: '/run/oma-keys/incidents.key', read_only: true, bind: { create_host_path: false } },
    { type: 'bind', source: './.oma/keys/external-mcp-admin.key', target: '/run/oma-keys/external-mcp-admin.key', read_only: true, bind: { create_host_path: false } },
  ]);
  expect(services.camofox.ports).toEqual(['127.0.0.1:9377:9377']);
  expect(config).not.toContain('console-bridge');
  expect(config).not.toContain('.oma/agent');
  expect(config).not.toContain('inventory.key');
  expect(config).not.toContain('provision.key');
  expect(config).not.toContain('connector-private');
  expect(config).not.toContain('docker.sock');
}));

test('dev Compose watches only console source and retains the same private connections', () => fixture(() => {
  const settings = resolveNativeSettings({ ports: { console: 13000 } });
  const { services } = JSON.parse(nativeComposeSpec({ consoleImage: 'oma-console:dev', camofox, uid: 1000, gid: 1000, settings, devSource: '/checkout/oma-console' }));
  // Next's default Turbopack build compiles the console's Tailwind utilities.
  expect(services.console.command).toEqual([
    'node', '--require', './scripts/compose-startup.cjs', 'node_modules/next/dist/bin/next', 'dev', '--hostname', '127.0.0.1',
  ]);
  expect(services.console.environment).toMatchObject({ OMA_ENVIRONMENT: 'production', PORT: '13000', OMA_AGENT_URL: 'http://127.0.0.1:18642' });
  const sourcePaths = ['app', 'components', 'lib', 'public', 'scripts', 'next.config.ts', 'proxy.ts', 'tsconfig.json'];
  expect(services.console.develop.watch).toEqual(sourcePaths.map(path => ({
    action: 'sync', path: `/checkout/oma-console/${path}`, target: `/app/${path}`,
  })));
  const standalone = Bun.YAML.parse(readFileSync(new URL('../../oma-console/compose.dev.yaml', import.meta.url), 'utf8')) as {
    services: { console: { develop: { watch: { action: string; path: string; target?: string }[] } } };
  };
  expect(standalone.services.console.develop.watch.filter(rule => rule.action === 'sync')).toEqual(sourcePaths.map(path => ({
    action: 'sync', path: `./oma-console/${path}`, target: `/app/${path}`,
  })));
}));

test('Mac development publishes only the console on loopback and mounts the External MCP admin key read-only', () => fixture(() => {
  const settings = resolveNativeSettings({ ports: { console: 13000 } });
  const { services } = JSON.parse(nativeComposeSpec({ consoleImage, uid: 501, gid: 20, settings,
    devSource: '/checkout/oma-console', bridgeDev: true }));
  expect(Object.keys(services)).toEqual(['console']);
  expect(services.console.network_mode).toBeUndefined();
  expect(services.console.ports).toEqual(['127.0.0.1:13000:13000']);
  expect(services.console.environment).toMatchObject({ OMA_AGENT_URL: 'http://host.docker.internal:18642',
    OMA_WORKSPACE_URL: 'http://host.docker.internal:18643', OMA_APP_MANAGER_URL: 'http://host.docker.internal:8644',
    OMA_WORKSPACE_DOCKER_BRIDGE: '1', OMA_EXTERNAL_MCP_ADMIN_KEY_FILE: '/run/oma-keys/external-mcp-admin.key' });
  expect(services.console.volumes.map((volume: { target: string; read_only?: boolean }) => [volume.target, volume.read_only])).toEqual([
    ['/app/data', undefined], ['/app/static', true], ['/run/oma-keys/gateway.key', true], ['/run/oma-keys/workspace.key', true], ['/run/oma-keys/app-manager.key', true], ['/run/oma-keys/incidents.key', true],
    ['/run/oma-keys/external-mcp-admin.key', true],
  ]);
}));

test('both native runtimes keep the opt-in browser loopback-published and isolated from Console', () => fixture(() => {
  const settings = resolveNativeSettings({ ports: { camofox: 19377 } });
  for (const [bridgeDev, devSource] of [[false, undefined], [false, '/checkout/oma-console'], [true, undefined], [true, '/checkout/oma-console']] as const) {
    const { services, networks } = JSON.parse(nativeComposeSpec({ consoleImage, camofox, uid: 1000, gid: 1000, settings,
      devSource, bridgeDev }));
    expect(services.camofox).toMatchObject({ image: camofox, profiles: ['browser'], restart: 'unless-stopped',
      ports: ['127.0.0.1:19377:9377'], networks: ['browser'],
      environment: { CAMOFOX_API_KEY: '${OMA_CAMOFOX_API_KEY:-}', CAMOFOX_ACCESS_KEY: '${OMA_CAMOFOX_API_KEY:-}',
        TAB_INACTIVITY_MS: '1800000', SESSION_TIMEOUT_MS: '3600000', BROWSER_RSS_RESTART_THRESHOLD_MB: '3072' } });
    expect(networks).toEqual({ browser: {} });
    expect(services.console.networks).toBeUndefined();
    expect(services.console.depends_on).toBeUndefined();
    expect(JSON.stringify(services.console)).not.toContain('CAMOFOX');
    expect(services.console.environment.OMA_EXTERNAL_MCP_ADMIN_KEY_FILE).toBe('/run/oma-keys/external-mcp-admin.key');
    expect(services.console.volumes).toContainEqual({ type: 'bind', source: './.oma/keys/external-mcp-admin.key',
      target: '/run/oma-keys/external-mcp-admin.key', read_only: true, bind: { create_host_path: false } });
    expect(JSON.stringify(services.console)).not.toMatch(/provision\.key|inventory\.key|connector-private/);
    expect(JSON.stringify(services.camofox)).not.toContain('external-mcp-admin');
  }
}));

test('installed macOS Compose keeps production mode and publishes only the Console port on loopback', () => fixture(() => {
  const settings = resolveNativeSettings({ ports: { console: 13000 } });
  const { services } = JSON.parse(nativeComposeSpec({ consoleImage, camofox, uid: 1000, gid: 1000, settings, bridgeDev: true }));
  expect(services.console).toMatchObject({ ports: ['127.0.0.1:13000:13000'], environment: {
    OMA_ENVIRONMENT: 'production', OMA_AGENT_URL: 'http://host.docker.internal:18642',
    OMA_WORKSPACE_URL: 'http://host.docker.internal:18643',
    OMA_WORKSPACE_DOCKER_BRIDGE: '1', OMA_EXTERNAL_MCP_ADMIN_KEY_FILE: '/run/oma-keys/external-mcp-admin.key',
  } });
  expect(services.console.command).toBeUndefined();
  expect(services.console.develop).toBeUndefined();
  expect(services.camofox.restart).toBe('unless-stopped');
  expect(JSON.stringify(services.console)).not.toMatch(/provision\.key|connector-private|docker\.sock/);
}));
