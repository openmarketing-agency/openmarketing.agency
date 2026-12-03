import { expect, test } from 'bun:test';
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startNativeAppManager } from '../src/native-app-manager';
import { createConsoleDomainControl, saveConsoleOrigin } from '../src/console-domain';
import { nativeDeploymentSettings } from '../src/native-compose';
import { acquireLock } from '../src/app-manager/core/lock';
import { Context } from '../src/app-manager/core/context';
import { loadManifest } from '../src/app-manager/catalog';

const credentials = { operatorKey: 'a'.repeat(64), inventoryKey: 'b'.repeat(64),
  provisionKey: 'c'.repeat(64), workspaceKey: 'd'.repeat(64), incidentKey: 'e'.repeat(64) };
const runningUrl = 'http://localhost:3000';
const newUrl = 'http://console.example.test:3000';
const original = '# operator settings\nconsole:\n  registrationEnabled: false\n';

type Options = Partial<Parameters<typeof createConsoleDomainControl>[1]>;
type BridgeRequest = (data?: unknown, key?: string, path?: '/console/domain' | '/incidents') => Promise<Response>;
async function fixture(run: (fixture: { dir: string; oma: string; file: string; request: BridgeRequest }) => Promise<void>,
  options: Options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'oma-console-domain-bridge-'));
  const oma = join(dir, '.oma'), file = join(oma, 'config.yaml');
  try {
    await mkdir(oma, { mode: 0o700 });
    await writeFile(file, original, { mode: 0o600 });
    const exercise = async (control: (options: Parameters<typeof createConsoleDomainControl>[1]) => ReturnType<typeof createConsoleDomainControl>) => {
      const consoleDomain = control({ running: nativeDeploymentSettings(dir), ...options });
      const bridge = startNativeAppManager({ oma, ports: { appManager: 0, workspace: 18643 }, credentials, consoleDomain,
        incidents: { list: () => ({ incidents: [], next_cursor: null }), get: () => null } });
      try {
        expect(bridge.hostname).toBe('127.0.0.1');
        const request: BridgeRequest = async (data, key = credentials.operatorKey, path = '/console/domain') => {
          // Bun can retain the proxy from the native-agent readiness test even after it restores process.env.
          const proc = Bun.spawn(['curl', '--disable', '--noproxy', '*', '--silent', '--show-error', '--max-time', '3',
            '--include', '--header', 'Content-Type: application/json',
            ...(key ? ['--header', `Authorization: Bearer ${key}`] : []),
            ...(data === undefined ? [] : ['--data', JSON.stringify(data)]),
            `http://127.0.0.1:${bridge.port}${path}`], { stderr: 'inherit' });
          const reply = await new Response(proc.stdout).text();
          expect(await proc.exited).toBe(0);
          const split = reply.indexOf('\r\n\r\n');
          const [statusLine, ...headerLines] = reply.slice(0, split).split('\r\n');
          const headers = new Headers();
          for (const line of headerLines) {
            const colon = line.indexOf(':');
            headers.append(line.slice(0, colon), line.slice(colon + 1).trim());
          }
          return new Response(reply.slice(split + 4), { status: Number(statusLine.split(' ')[1]), headers });
        };
        await run({ dir, oma, file, request });
      } finally { await bridge.close(); }
    };
    await exercise(options => createConsoleDomainControl(dir, options));
  } finally { await rm(dir, { recursive: true, force: true }); }
}

test('only the operator can read or stage the Console domain through the private listener', async () => fixture(async ({ oma, file, request }) => {
  for (const [key, status] of [['', 401], [credentials.inventoryKey, 403], [credentials.provisionKey, 403], [credentials.incidentKey, 403]] as const) {
    expect((await request(undefined, key)).status).toBe(status);
    expect((await request({ url: newUrl }, key)).status).toBe(status);
  }
  expect(await readFile(file, 'utf8')).toBe(original);
  const active = await request();
  expect(active.status).toBe(200);
  expect(active.headers.get('cache-control')).toBe('no-store');
  expect(await active.json()).toEqual({ url: runningUrl, applied: true });
  const saved = await request({ url: 'HTTP://Console.Example.Test:3000/' });
  expect(saved.status).toBe(200);
  expect(await saved.json()).toEqual({ url: newUrl, applied: false });
  expect(await (await request()).json()).toEqual({ url: newUrl, applied: false });
  expect(Bun.YAML.parse(await readFile(file, 'utf8'))).toEqual({ console: { registrationEnabled: false, url: newUrl } });
  expect((await lstat(file)).mode & 0o777).toBe(0o600);
  expect(await (await request({ url: runningUrl })).json()).toEqual({ url: runningUrl, applied: true });
  expect(await lstat(join(oma, 'compose.native.yaml')).catch(error => error.code)).toBe('ENOENT');
}));

test('the Console domain and maintenance incident routes have separate audiences on the same native listener', async () => fixture(async ({ request }) => {
  expect((await request(undefined, credentials.operatorKey, '/incidents')).status).toBe(403);
  const incidents = await request(undefined, credentials.incidentKey, '/incidents');
  expect(incidents.status).toBe(200);
  expect(await incidents.json()).toEqual({ incidents: [], next_cursor: null });
}));

test('the dev bridge and standalone CLI share the short operation lock, not the dev session lock', async () => fixture(async ({ dir, oma, file, request }) => {
  const lock = join(oma, '.operation');
  const session = join(oma, '.dev-session');
  await mkdir(session, { mode: 0o700 });
  await mkdir(lock, { mode: 0o700 });
  const before = await lstat(session);
  const cli = new URL('./project-cli-fixture.ts', import.meta.url).pathname;
  const set = Bun.spawnSync([process.execPath, cli, 'console', 'domain', 'set', newUrl], { cwd: dir, env: { PATH: dir } });
  expect(set.exitCode).toBe(1);
  expect(set.stderr.toString()).toContain('retry');
  expect(await readFile(file, 'utf8')).toBe(original);
  expect((await request({ url: newUrl })).status).toBe(409);
  await rm(lock, { recursive: true });
  expect(await (await request({ url: newUrl })).json()).toEqual({ url: newUrl, applied: false });
  expect((await lstat(session)).ino).toBe(before.ino);
  expect(await lstat(lock).catch(error => error.code)).toBe('ENOENT');
}));

test('a tunnel-owned Console URL is reported as staged and cannot be changed via the bridge', async () => fixture(async ({ file, request }) => {
  const tunnelUrl = 'https://tunnel.example.test';
  const staged = `${original}  url: ${tunnelUrl}\ningress: {mode: tunnel}\n`;
  await writeFile(file, staged);
  expect(await (await request()).json()).toEqual({ url: tunnelUrl, applied: false });
  const refusal = await request({ url: newUrl });
  expect(refusal.status).toBe(409);
  expect((await refusal.json()).error).toContain('managed tunnel');
  expect(await readFile(file, 'utf8')).toBe(staged);
}));

test('a provisioned Console URL is locked at the host bridge even while not applied', async () => fixture(async ({ file, request }) => {
  const url = 'https://managed-console.example.test';
  const staged = `${original}  url: ${url}\n  platformManaged: true\ningress: {mode: tunnel}\n`;
  await writeFile(file, staged);
  expect(await (await request()).json()).toEqual({ url, applied: false, managed: true });
  for (const proposed of [url, newUrl]) {
    const response = await request({ url: proposed });
    expect(response.status).toBe(403);
    expect((await response.json()).error).toContain('managed by the hosting provider');
  }
  expect(await readFile(file, 'utf8')).toBe(staged);
}));

test('enrollment locks the old Console domain editor and CLI before the assigned URL exists', async () => fixture(async ({ dir, oma, file, request }) => {
  const cloud = join(oma, 'cloud');
  await mkdir(cloud, { mode: 0o700 });
  await writeFile(join(cloud, 'enrollment.json'), JSON.stringify({ installationId: 'fixture', provisioningUrl: 'https://control.example.test' }), { mode: 0o600 });
  const before = await readFile(file, 'utf8');
  expect(await (await request()).json()).toMatchObject({ managed: true });
  expect((await request({ url: newUrl })).status).toBe(403);
  await expect(saveConsoleOrigin(dir, newUrl)).rejects.toThrow(/managed by the hosting provider/);
  expect(await readFile(file, 'utf8')).toBe(before);
}));

test('staging refuses invalid settings, unsafe storage and installed stack operations', async () => fixture(async ({ dir, oma, file, request }) => {
  expect((await request({ url: 'https://example.test/path' })).status).toBe(422);
  expect((await request({ url: 'https://example.test' })).status).toBe(422); // No ACME or trusted HTTPS proxy.
  expect((await request({ url: newUrl, apply: true })).status).toBe(422);
  expect(await readFile(file, 'utf8')).toBe(original);

  const lock = join(oma, '.operation');
  await mkdir(lock, { mode: 0o700 });
  expect((await request({ url: newUrl })).status).toBe(409);
  await rm(lock, { recursive: true });

  const outside = join(dir, 'private');
  await writeFile(outside, 'keep private\n', { mode: 0o600 });
  await rm(file);
  await symlink(outside, file);
  for (const data of [undefined, { url: newUrl }]) {
    const failure = await request(data);
    expect(failure.status).toBe(503);
    expect(await failure.json()).toEqual({ error: 'App manager is unavailable.' });
  }
  expect(await readFile(outside, 'utf8')).toBe('keep private\n');
}));

test('staging honors the catalog lock and checks fresh claims without changing ingress', async () => fixture(async ({ oma, file, request }) => {
  const home = join(oma, 'catalog-apps');
  const ctx = new Context({ home });
  await ctx.saveConfig({ instance_id: 'inst_fixture', base_domain: 'localhost',
    ingress: { http_port: 3000, https_port: 443, private_port: 8090, tls: 'off', acme_email: null }, channel: 'pinned',
    release_url: 'https://example.test', updates: 'off',
    backup: { repository: null, nightly_window: '01:00-05:00', policy: 'self-managed' }, heartbeat: { url: null } });
  const initial = await readFile(ctx.p('omactl.yml'), 'utf8');
  const release = await acquireLock(home, { pid: process.pid, opId: 'test', command: 'test', started_at: 'now' }, 0);
  try {
    expect((await request({ url: newUrl })).status).toBe(409);
    const manifest = await loadManifest('catalog', 'wordpress');
    await ctx.saveApp({ id: manifest.id, manifest, version: manifest.version, catalog: 'test', fingerprint: '',
      desired_state: 'stopped', state: 'stopped', links: {}, domains: { web: ['console.example.test'] }, outputs: [],
      installed_at: 'before', updated_at: 'before', last_verify: null, last_backup: null });
  } finally { await release(); }
  const conflict = await request({ url: newUrl });
  expect(conflict.status).toBe(422);
  expect((await conflict.json()).error).not.toContain('wordpress');
  expect(await readFile(file, 'utf8')).toBe(original);
  expect((await request({ url: 'http://another.example.test:3000' })).status).toBe(200);
  expect(await readFile(ctx.p('omactl.yml'), 'utf8')).toBe(initial);
  expect(await lstat(ctx.p('system')).catch(error => error.code)).toBe('ENOENT');
}));
