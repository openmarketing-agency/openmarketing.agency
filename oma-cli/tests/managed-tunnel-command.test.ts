import { expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { parseTunnelCommand, selectedTunnelRoutes, stageTunnelConfig } from '../src/managed-tunnel-command';
import type { InstalledApp } from '../src/app-manager/schemas';
import type { OperatorConfig } from '../src/operator-config';

const ids = ['--account-id', 'a'.repeat(32), '--zone-id', 'b'.repeat(32)];
const setup = ['setup', ...ids, '--console', 'https://console.example.test'];
const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));

test('built-in tunnel help is available without an installation or Cloudflare token', async () => {
  const child = Bun.spawn([process.execPath, cli, 'tunnel', '--help'], { stdout: 'pipe', stderr: 'pipe' });
  expect(await child.exited).toBe(0);
  expect(await new Response(child.stdout).text()).toContain('oma tunnel setup');
});

test('setup previews by default and does not take API secrets as arguments', () => {
  expect(parseTunnelCommand([...setup, '--publish', 'cms.example.test'])).toMatchObject({
    action: 'setup', apply: false, consoleUrl: 'https://console.example.test', publish: ['cms.example.test'],
  });
  expect(() => parseTunnelCommand([...setup, '--api-token', 'never-on-argv'])).toThrow();
  expect(() => parseTunnelCommand([...setup, '--apply', '--plan'])).toThrow();
  expect(() => parseTunnelCommand([...setup, '--console', 'https://other.example.test'])).toThrow();
  expect(() => parseTunnelCommand(['sync', '--publish', 'cms.example.test', '--unpublish', 'cms.example.test'])).toThrow();
});

test('only setup accepts an explicit registration closure flag', () => {
  expect(parseTunnelCommand([...setup, '--close-registration'])).toMatchObject({ action: 'setup', apply: false, closeRegistration: true });
  expect(() => parseTunnelCommand([...setup, '--close-registration', '--close-registration'])).toThrow();
  for (const action of ['sync', 'status', 'disable']) expect(() => parseTunnelCommand([action, '--close-registration'])).toThrow();
});

test('route selection requires an explicitly assigned, running public app alias', () => {
  const app = {
    id: 'wordpress', desired_state: 'running', domains: { web: ['cms.example.test'], admin: ['private.example.test'] },
    manifest: { routes: [{ name: 'web', private: false }, { name: 'admin', private: true }] },
  } as unknown as InstalledApp;
  expect(selectedTunnelRoutes([app], ['cms.example.test'])).toEqual({ 'cms.example.test': 'wordpress/web' });
  expect(() => selectedTunnelRoutes([app], ['private.example.test'])).toThrow('public');
  expect(() => selectedTunnelRoutes([{ ...app, desired_state: 'stopped' }], ['cms.example.test'])).toThrow('running');
  expect(() => selectedTunnelRoutes([{ ...app, tunnel: {} as InstalledApp['tunnel'] }], ['cms.example.test'])).toThrow('Quick Tunnel');
});

const consoleUrl = 'https://console.example.test';

test('staging stores only tunnel mode and Console URL alongside existing operator choices', () => {
  const input: OperatorConfig = { console: { url: 'http://localhost:3000', registrationEnabled: false,
    docsEnabled: false, corsOrigins: ['https://editor.example.test'] }, ingress: { mode: 'local', httpPort: 8180, privatePort: 8181 } };
  const staged = stageTunnelConfig(input, consoleUrl);
  expect(staged).toEqual({ console: { ...input.console, url: consoleUrl }, ingress: { ...input.ingress, mode: 'tunnel' } });
  expect(input.ingress?.mode).toBe('local');
  expect(stageTunnelConfig(staged, consoleUrl)).toBe(staged);
});

test('staging requires explicitly closed registration in operator config', () => {
  expect(() => stageTunnelConfig({}, consoleUrl)).toThrow(/registrationEnabled.*config\.yaml/);
  expect(() => stageTunnelConfig({ console: { registrationEnabled: true } }, consoleUrl)).toThrow(/registrationEnabled/);
});

test('an equivalent configured HTTPS origin does not require rewriting the YAML for sync', () => {
  const configured: OperatorConfig = { console: { url: 'https://CONSOLE.example.test/', registrationEnabled: false }, ingress: { mode: 'tunnel' } };
  expect(stageTunnelConfig(configured, consoleUrl)).toBe(configured);
});

test('explicit setup consent can stage closure without mutating the operator config', () => {
  const open = { console: { registrationEnabled: true, docsEnabled: false } };
  expect(stageTunnelConfig(open, consoleUrl, true).console).toEqual({ url: consoleUrl, registrationEnabled: false, docsEnabled: false });
  expect(open.console.registrationEnabled).toBe(true);
  expect(stageTunnelConfig({}, consoleUrl, true).console?.registrationEnabled).toBe(false);
});

test('staging rejects choices that cannot be used by the managed tunnel', () => {
  const console = { registrationEnabled: false };
  for (const ingress of [ { mode: 'direct' }, { mode: 'external' }, { bindAddress: '0.0.0.0' },
    { acmeEmail: 'ops@example.test' }, { trustedProxyIps: ['10.2.3.10'] } ] satisfies OperatorConfig['ingress'][]) {
    expect(() => stageTunnelConfig({ console, ingress }, consoleUrl)).toThrow(/ingress/);
  }
  expect(() => stageTunnelConfig({ console: { ...console, cookieSecure: false } }, consoleUrl)).toThrow(/cookieSecure/);
  expect(() => stageTunnelConfig({ console: { ...console, url: 'https://other.example.test' } }, consoleUrl)).toThrow(/console\.url/);
});
