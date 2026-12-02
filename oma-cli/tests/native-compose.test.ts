import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nativeComposeSpec, nativeDeploymentSettings } from '../src/native-compose';

const consoleImage = 'ghcr.io/openmarketing-agency/oma-console@sha256:' + '1'.repeat(64);
const camofox = 'ghcr.io/jo-inc/camofox-browser@sha256:' + '2'.repeat(64);

function fixture(use: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'oma-native-compose-'));
  try { mkdirSync(join(dir, '.oma')); use(dir); }
  finally { rmSync(dir, { recursive: true, force: true }); }
}

test('only selected operator inputs are resolved, including shell-over-file ports', () => fixture(dir => {
  writeFileSync(join(dir, '.oma', '.env'), 'OMA_GATEWAY_PORT=18000\nOMA_WORKSPACE_PORT=18001\nOMA_COOKIE_SECURE=true\nCOMPOSE_FILE=/tmp/foreign\n');
  expect(nativeDeploymentSettings(dir, { OMA_GATEWAY_PORT: '18002', OMA_WORKSPACE_PORT: '' })).toMatchObject({
    ports: { gateway: 18002, workspace: 18001, dashboard: 19119, console: 3000, camofox: 9377, appManager: 8644 },
    console: { OMA_COOKIE_SECURE: 'true', OMA_APP_URL: 'http://localhost:3000' },
  });
  expect(nativeDeploymentSettings(dir, { OMA_CONSOLE_PORT: '3400' }).console.OMA_APP_URL).toBe('http://localhost:3400');
}));

test('OMA defaults avoid the standalone Hermes ports and still accept explicit legacy ports', () => fixture(dir => {
  expect(nativeDeploymentSettings(dir, {}).ports).toMatchObject({ gateway: 18642, workspace: 18643, dashboard: 19119 });
  writeFileSync(join(dir, '.oma', '.env'), 'OMA_GATEWAY_PORT=8642\nOMA_WORKSPACE_PORT=8643\nOMA_DASHBOARD_PORT=9119\n');
  expect(nativeDeploymentSettings(dir, {}).ports).toMatchObject({ gateway: 8642, workspace: 8643, dashboard: 9119 });
  expect(nativeDeploymentSettings(dir, { OMA_GATEWAY_PORT: '18002', OMA_DASHBOARD_PORT: '18003' }).ports)
    .toMatchObject({ gateway: 18002, dashboard: 18003 });
}));

test('bad/non-decimal, colliding or non-loopback listener inputs are refused', () => fixture(dir => {
  for (const env of [{ OMA_CONSOLE_PORT: '0' }, { OMA_CONSOLE_PORT: '03000' }, { OMA_WORKSPACE_PORT: '18642' }, { OMA_BIND_ADDRESS: '0.0.0.0' }]) {
    expect(() => nativeDeploymentSettings(dir, env)).toThrow();
  }
  expect(() => nativeDeploymentSettings(dir, { OMA_CONSOLE_PORT: '9377' }, true)).toThrow(/distinct/);
  expect(() => nativeDeploymentSettings(dir, { OMA_APP_MANAGER_PORT: '18643' })).toThrow(/distinct/);
  expect(() => nativeDeploymentSettings(dir, { OMA_INCIDENT_MONITORING: 'invalid' })).toThrow(/boolean/);
  expect(nativeDeploymentSettings(dir, { OMA_INCIDENT_MONITORING: 'false' }).incidentMonitoring).toBe(false);
}));

test('native Compose configuration is console and optional browser only, with separate read-only key binds', () => fixture(dir => {
  const settings = nativeDeploymentSettings(dir, {});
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

test('dev Compose watches only console source and retains the same private connections', () => fixture(dir => {
  const settings = nativeDeploymentSettings(dir, { OMA_CONSOLE_PORT: '13000' });
  const { services } = JSON.parse(nativeComposeSpec({ consoleImage: 'oma-console:dev', camofox, uid: 1000, gid: 1000, settings, devSource: '/checkout/oma-console' }));
  // Next's default Turbopack build compiles the console's Tailwind utilities.
  expect(services.console.command).toEqual([
    'node', '--require', './scripts/compose-startup.cjs', 'node_modules/next/dist/bin/next', 'dev', '--hostname', '127.0.0.1',
  ]);
  expect(services.console.environment).toMatchObject({ OMA_ENVIRONMENT: 'development', PORT: '13000', OMA_AGENT_URL: 'http://127.0.0.1:18642' });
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

test('Mac development publishes only the console on loopback and mounts the External MCP admin key read-only', () => fixture(dir => {
  const settings = nativeDeploymentSettings(dir, { OMA_CONSOLE_PORT: '13000' });
  const { services } = JSON.parse(nativeComposeSpec({ consoleImage, uid: 501, gid: 20, settings,
    devSource: '/checkout/oma-console', bridgeDev: true, localDev: true }));
  expect(Object.keys(services)).toEqual(['console']);
  expect(services.console.network_mode).toBeUndefined();
  expect(services.console.ports).toEqual(['127.0.0.1:13000:13000']);
  expect(services.console.environment).toMatchObject({ OMA_AGENT_URL: 'http://host.docker.internal:18642',
    OMA_WORKSPACE_URL: 'http://host.docker.internal:18643', OMA_APP_MANAGER_URL: 'http://host.docker.internal:8644',
    OMA_WORKSPACE_DOCKER_BRIDGE: '1', OMA_EXTERNAL_MCP_ADMIN_KEY_FILE: '/run/oma-keys/external-mcp-admin.key' });
  expect(services.console.volumes.map((volume: { target: string; read_only?: boolean }) => [volume.target, volume.read_only])).toEqual([
    ['/app/data', undefined], ['/run/oma-keys/gateway.key', true], ['/run/oma-keys/workspace.key', true], ['/run/oma-keys/app-manager.key', true], ['/run/oma-keys/incidents.key', true],
    ['/run/oma-keys/external-mcp-admin.key', true],
  ]);
}));

test('local checkout browser is opt-in, loopback-published and isolated from Console', () => fixture(dir => {
  const settings = nativeDeploymentSettings(dir, { OMA_CAMOFOX_PORT: '19377' });
  for (const bridgeDev of [false, true]) {
    const { services, networks } = JSON.parse(nativeComposeSpec({ consoleImage, camofox, uid: 1000, gid: 1000, settings,
      devSource: '/checkout/oma-console', localDev: true, bridgeDev }));
    expect(services.camofox).toMatchObject({ image: camofox, profiles: ['browser'], restart: 'no',
      ports: ['127.0.0.1:19377:9377'], networks: ['browser'],
      environment: { CAMOFOX_API_KEY: '${OMA_CAMOFOX_API_KEY:-}', CAMOFOX_ACCESS_KEY: '${OMA_CAMOFOX_API_KEY:-}' } });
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

test('installed macOS Compose keeps production mode and publishes only the Console port on loopback', () => fixture(dir => {
  const settings = nativeDeploymentSettings(dir, { OMA_CONSOLE_PORT: '13000' });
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
