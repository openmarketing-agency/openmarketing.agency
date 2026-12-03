import { expect, test } from 'bun:test';
import { lstat, mkdir, mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '../src/app-manager/core/context';
import { Manifest } from '../src/app-manager/schemas';
import { provisionHostedConsole, type HostedConsoleDependencies } from '../src/hosting-console';
import { enrollHosting, hostingRequest, readHostingEnrollment } from '../src/hosting-enrollment';
import { enrolledTunnelPort } from '../src/managed-tunnel-peer';
import { resolveNativeSettings } from '../src/native-compose';
import { readOperatorConfig } from '../src/operator-config';

const consoleUrl = 'https://c-42.console.example.test';
const origin = `http://oma-tunnel-origin:${enrolledTunnelPort}`;
const peer = '10.66.77.10';
const privateConfig = 'console: {docsEnabled: false}\nports: {console: 3400}\n';

async function fixture(testCase: (fixture: { oma: string; file: string; events: string[]; deps: HostedConsoleDependencies }) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'oma-hosting-console-'));
  const oma = join(root, '.oma'), file = join(oma, 'config.yaml');
  const events: string[] = [];
  await mkdir(oma, { mode: 0o700 });
  await writeFile(file, privateConfig, { mode: 0o600 });
  let applied = resolveNativeSettings(readOperatorConfig(oma));
  const deps: HostedConsoleDependencies = {
    async hasOwner() { events.push('owner'); return true; },
    async request(action, body) {
      events.push(action);
      if (action === 'prepare-console') return { consoleUrl };
      expect(body).toEqual({ consoleUrl, origin });
      return { consoleUrl, status: 'live' };
    },
    async connector() { return { state: 'ready', origin, peer }; },
    applied: () => applied,
    async validate(_settings, persist) { events.push('validate'); await persist(); },
    async stop() { events.push('stop'); },
    async setup() { events.push('setup'); applied = resolveNativeSettings(readOperatorConfig(oma), false, peer); },
    async start() { events.push('start'); },
  };
  try { await testCase({ oma, file, events, deps }); }
  finally { await rm(root, { recursive: true, force: true }); }
}

test('publishes only after applying the locked origin with the verified connector and closed registration', () => fixture(async ({ oma, deps, events }) => {
  expect(await provisionHostedConsole(oma, deps)).toEqual({ consoleUrl, status: 'live' });
  expect(events).toEqual(['owner', 'prepare-console', 'validate', 'stop', 'setup', 'start', 'activate-console']);
  expect(readOperatorConfig(oma)).toMatchObject({ console: { url: consoleUrl, platformManaged: true, registrationEnabled: false, docsEnabled: false },
    ingress: { mode: 'tunnel', bindAddress: '127.0.0.1' }, ports: { console: 3400 } });
  expect(readOperatorConfig(oma).ingress?.httpPort).not.toBe(3400);
  events.splice(0);
  await provisionHostedConsole(oma, deps);
  expect(events).toEqual(['owner', 'prepare-console', 'activate-console']);
}));

test('no owner or connector means no provider action or staged configuration', () => fixture(async ({ oma, file, deps, events }) => {
  const owner = deps.hasOwner;
  deps.hasOwner = async () => false;
  await expect(provisionHostedConsole(oma, deps)).rejects.toThrow(/owner/i);
  expect(events).toEqual([]);
  deps.hasOwner = owner;
  deps.connector = async () => ({ state: 'degraded' });
  await expect(provisionHostedConsole(oma, deps)).rejects.toThrow(/oma tunnel start/);
  expect(events).toEqual(['owner']);
  expect(await readFile(file, 'utf8')).toBe(privateConfig);
}));

test('refuses a changed controller reservation and never publishes after origin drift', () => fixture(async ({ oma, deps, events }) => {
  await provisionHostedConsole(oma, deps);
  const call = deps.request;
  deps.request = async () => ({ consoleUrl: 'https://different.console.example.test' });
  events.splice(0);
  await expect(provisionHostedConsole(oma, deps)).rejects.toThrow(/different/);
  expect(events).toEqual(['owner']);
  deps.request = call;
  let calls = 0;
  deps.connector = async () => ({ state: 'ready', origin, peer: ++calls === 1 ? peer : '10.66.78.10' });
  await expect(provisionHostedConsole(oma, deps)).rejects.toThrow(/changed|verify/);
  expect(events).not.toContain('activate-console');
}));

test('rolls back to private config if local setup fails before activation', () => fixture(async ({ oma, file, deps, events }) => {
  const setup = deps.setup;
  let failOnce = true;
  deps.setup = async () => { if (failOnce) { failOnce = false; throw new Error('fixture setup failed'); } return setup(); };
  await expect(provisionHostedConsole(oma, deps)).rejects.toThrow(/fixture setup failed/);
  expect(await readFile(file, 'utf8')).toBe(privateConfig);
  expect(events).not.toContain('activate-console');
  expect(events.slice(-3)).toEqual(['stop', 'setup', 'start']);
}));

test('checkout provisioning holds one operation lock across staging and rollback', () => fixture(async ({ oma, file, deps, events }) => {
  const lock = join(oma, '.operation');
  deps.withOperation = async work => {
    await mkdir(lock, { mode: 0o700 });
    try { return await work(); } finally { await rmdir(lock); }
  };
  const firstStart = deps.start;
  let failOnce = true;
  deps.start = async () => {
    expect((await lstat(lock)).isDirectory()).toBe(true);
    if (failOnce) { failOnce = false; throw new Error('fixture dev start failed'); }
    await firstStart();
  };
  await expect(provisionHostedConsole(oma, deps)).rejects.toThrow('fixture dev start failed');
  expect(await readFile(file, 'utf8')).toBe(privateConfig);
  expect(events.slice(-3)).toEqual(['stop', 'setup', 'start']);
  expect(events).not.toContain('activate-console');
  await expect(lstat(lock)).rejects.toMatchObject({ code: 'ENOENT' });
}));

test('invalid controller echoes and activation failures do not invent published status or undo local intent', () => fixture(async ({ oma, deps }) => {
  const original = deps.request;
  deps.request = async (action, body) => action === 'activate-console' ? { consoleUrl: 'https://different.example.test', status: 'live' } : original(action, body);
  await expect(provisionHostedConsole(oma, deps)).rejects.toThrow(/confirmation/);
  expect(readOperatorConfig(oma).console?.platformManaged).toBe(true);
}));

test('enrollment, reservation and activation exchange distinct credentials against one pinned controller', () => fixture(async ({ oma, deps }) => {
  const controller = 'https://hosting.example.test';
  const steps: string[] = [];
  const transport = (async (input: string | Request | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const auth = new Headers(init?.headers).get('authorization');
    expect(url.origin).toBe(controller);
    expect(init?.method).toBe('POST');
    steps.push(url.pathname);
    if (url.pathname.endsWith('/enroll')) {
      expect(auth).toBe('Bearer fixture-bootstrap');
      return Response.json({ installationId: 'inst_test', installationToken: 'fixture-installation', connectorToken: 'Zml4dHVyZQ==' });
    }
    expect(auth).toBe('Bearer fixture-installation');
    if (url.pathname.endsWith('/prepare')) return Response.json({ consoleUrl });
    expect(JSON.parse(String(init?.body))).toEqual({ consoleUrl, origin });
    expect(deps.applied().platformManaged).toBe(true);
    return Response.json({ consoleUrl, status: 'pending' });
  }) as typeof fetch;
  await enrollHosting(oma, controller, 'inst_test', 'fixture-bootstrap', transport);
  expect(readHostingEnrollment(oma)).toEqual({ installationId: 'inst_test', provisioningUrl: controller });
  expect(steps).toEqual(['/v1/installations/inst_test/enroll']);
  deps.request = (action, body) => hostingRequest(oma, action, body, transport);
  expect(await provisionHostedConsole(oma, deps)).toEqual({ consoleUrl, status: 'pending' });
  expect(steps).toEqual(['/v1/installations/inst_test/enroll', '/v1/installations/inst_test/console/prepare', '/v1/installations/inst_test/console/activate']);
}));

test('managed provisioning sends configured app hostnames to the same origin after Console activation', () => fixture(async ({ oma, deps }) => {
  const ctx = new Context({ home: join(oma, 'catalog-apps') });
  for (const [id, enabled] of [['blog', true], ['disabled', false], ['privateapp', true]] as const) {
    const hook = { service: id, script: 'hooks/check.sh' };
    const manifest = Manifest.parse({ id, name: id, version: '1', description: '', main_service: id,
      resources: { memory_mb: 0, disk_mb: 0 }, hooks: { setup: hook, verify: hook },
      routes: [{ name: 'web', service: id, host: '{appId}.{base_domain}', port: 8080, private: id === 'privateapp' }] });
    const state = enabled ? 'running' : 'stopped';
    await ctx.saveApp({ id, manifest, version: '1', catalog: 'fixture', fingerprint: '', desired_state: state, state,
      links: {}, domains: { web: [`${id}.example.test`, `${id}.localhost`] }, outputs: [], installed_at: '', updated_at: '',
      last_verify: null, last_backup: null });
  }
  const controller = 'https://hosting.example.test', calls: string[] = [];
  const transport = (async (input: string | Request | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    expect(url.origin).toBe(controller);
    calls.push(url.pathname);
    if (url.pathname.endsWith('/enroll')) return Response.json({ installationId: 'inst_test', installationToken: 'fixture-installation', connectorToken: 'Zml4dHVyZQ==' });
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer fixture-installation');
    if (url.pathname.endsWith('/prepare')) return Response.json({ consoleUrl });
    expect(deps.applied().platformManaged).toBe(true);
    if (url.pathname.endsWith('/console/activate')) return Response.json({ consoleUrl, status: 'live' });
    expect(url.pathname).toBe('/v1/installations/inst_test/apps/activate');
    expect(JSON.parse(String(init?.body))).toEqual({ consoleUrl, origin, hostnames: ['blog.example.test'] });
    return Response.json({ hostnames: ['blog.example.test'], status: 'pending' });
  }) as typeof fetch;
  await enrollHosting(oma, controller, 'inst_test', 'fixture-bootstrap', transport);
  deps.request = (action, body) => hostingRequest(oma, action, body, transport);
  expect(await provisionHostedConsole(oma, deps)).toEqual({ consoleUrl, status: 'live',
    appPublication: { hostnames: ['blog.example.test'], status: 'pending' } });
  expect(calls.slice(-3)).toEqual(['/v1/installations/inst_test/console/prepare', '/v1/installations/inst_test/console/activate', '/v1/installations/inst_test/apps/activate']);
}));
