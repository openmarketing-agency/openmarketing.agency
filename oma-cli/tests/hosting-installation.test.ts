import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runManagedSetupWorker } from '../src/hosting-managed-setup';
import { nativeDeploymentSettings } from '../src/native-compose';
import { consoleOwnerBootstrap } from '../src/owner-bootstrap';
import { hostNativePlatform, nativeAgentAsset, type NativeManifest } from '../src/release';

const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const version = '1.2.3';
const digest = 'a'.repeat(64);
const platform = hostNativePlatform();
const manifest: NativeManifest = { schema: 2, version, platform,
  images: { console: { ref: `ghcr.io/openmarketing-agency/oma-console:v${version}`, id: `sha256:${digest}` },
    camofox: `ghcr.io/jo-inc/camofox-browser@sha256:${digest}` },
  agent: { [platform]: { asset: nativeAgentAsset(version, platform), sha256: digest } },
};

async function project(run: (dir: string, oma: string) => Promise<void>) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'oma-hosting-user-')));
  const oma = join(dir, '.oma');
  try {
    mkdirSync(oma, { mode: 0o700 });
    writeFileSync(join(oma, 'oma-native-stack.json'), JSON.stringify(manifest), { mode: 0o600 });
    await run(dir, oma);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

async function invoke(cwd: string, args: string[], input = '') {
  const child = Bun.spawn([process.execPath, cli, ...args], { cwd, stdin: new Blob([input]), stdout: 'pipe', stderr: 'pipe',
    env: { ...process.env, DOCKER_HOST: 'tcp://ambient.invalid:2375', DOCKER_CONTEXT: 'ambient', OMA_DOCKER_BIN: '/missing/ambient/docker' } });
  const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { exit, stdout, stderr };
}

const root = process.geteuid?.() === 0;
test.skipIf(root)('reconfigure --dev refuses a released installation without touching it', () => project(async (dir, oma) => {
  const config = join(oma, 'config.yaml');
  const original = '# keep existing settings\n{}\n';
  writeFileSync(config, original, { mode: 0o600 });
  const result = await invoke(dir, ['reconfigure', '--dev']);
  expect(result.exit).not.toBe(0);
  expect(result.stderr).toContain('released OMA installation state');
  expect(readFileSync(config, 'utf8')).toBe(original);
  expect(existsSync(join(oma, '.operation'))).toBe(false);
}));

test.skipIf(root)('console set persists independent editing permissions without touching ingress', () => project(async (dir, oma) => {
  const config = join(oma, 'config.yaml');
  const before = '# Existing ingress settings\n{}\n';
  writeFileSync(config, before, { mode: 0o600 });
  for (const [key, value] of [['settings.hosting', 'false'], ['apps.domains', 'false'], ['settings.hosting', 'true']]) {
    const reply = await invoke(dir, ['console', 'set', key, value, '--output', 'json']);
    expect(reply).toMatchObject({ exit: 0, stderr: '' });
    expect(JSON.parse(reply.stdout)).toEqual({ key, value: value === 'true' });
  }
  for (const [key, value] of [['settings.hosting', 'False'], ['other', 'true'], ['apps.hosting', 'false']]) {
    expect(await invoke(dir, ['console', 'set', key, value])).toMatchObject({ exit: 1 });
  }
  expect(JSON.parse(readFileSync(join(oma, 'console-edit-policy.json'), 'utf8'))).toEqual({ 'settings.hosting': true, 'apps.domains': false });
  expect(readFileSync(config, 'utf8')).toBe(before);
  expect(existsSync(join(oma, 'hosting-apply.json'))).toBe(false);
}));

function prepareDevFixture(dir: string, oma: string) {
  rmSync(join(oma, 'oma-native-stack.json'));
  writeFileSync(join(oma, 'local-dev'), '1\n', { mode: 0o600 });
  writeFileSync(join(oma, 'checkout-runtime.json'), JSON.stringify({ generation: '12345678-1234-4123-8123-123456789abc', camofox: manifest.images.camofox }), { mode: 0o600 });
  for (const subdirectory of ['agent', 'console', 'agent-runtime/releases/dev']) {
    mkdirSync(join(oma, subdirectory), { mode: 0o700, recursive: true });
  }
  for (const file of ['oma-agent/scripts/bundles/native.py', 'oma/pyproject.toml', 'oma-console/scripts/compose-startup.cjs',
    '.oma/agent-runtime/releases/dev/manifest.json']) {
    mkdirSync(join(dir, file, '..'), { mode: 0o700, recursive: true });
    writeFileSync(join(dir, file), '', { mode: 0o600 });
  }
}

test.skipIf(root)('a prepared checkout can preview every Hosting mode without applying settings', () => project(async (dir, oma) => {
  prepareDevFixture(dir, oma);
  const plans = {
    local: [],
    tunnel: ['--console', 'https://console.example.test'],
    'public-http': ['--console', 'http://192.0.2.20:8080'],
    direct: ['--console', 'https://console.example.test', '--acme-email', 'owner@example.test'],
    external: ['--console', 'https://console.example.test', '--trusted-proxy', '192.0.2.10/32', '--bind-address', '127.0.0.1', '--http-port', '18080'],
    'managed-tunnel': ['--provisioning-url', 'https://hosting.example.test', '--installation-id', 'fixture'],
  };
  for (const [mode, flags] of Object.entries(plans)) {
    const response = await invoke(dir, ['hosting', 'setup', '--mode', mode, ...flags, '--plan', '--output', 'json']);
    expect(response).toMatchObject({ exit: 0, stderr: '' });
    expect(JSON.parse(response.stdout)).toMatchObject({ mode, applied: false });
  }
  expect(existsSync(join(oma, 'config.yaml'))).toBe(false);
  expect(existsSync(join(oma, 'hosting-apply.json'))).toBe(false);
}));

test.skipIf(root)('the managed worker admits a private dev checkout but refuses an unsafe dev marker', () => project(async (dir, oma) => {
  prepareDevFixture(dir, oma);
  const marker = join(oma, 'local-dev');
  expect(await invoke(dir, ['_hosting-managed-apply'])).toEqual({ exit: 0, stdout: '', stderr: '' });
  chmodSync(marker, 0o644);
  expect(await invoke(dir, ['_hosting-managed-apply'])).toMatchObject({ exit: 1, stderr: expect.stringMatching(/unsafe.*dev/i) });
}));

test('checkout owner bootstrap selects only its own dev Console', () => project(async (dir, oma) => {
  const docker = join(oma, 'docker');
  const trace = join(oma, 'trace.json');
  writeFileSync(docker, `#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === 'ps') {
  await Bun.write(${JSON.stringify(trace)}, JSON.stringify(args));
  console.log('${digest}');
} else if (args[0] === 'exec') console.log('oma-owner-bootstrap-v1:ready');
else process.exit(1);
`, { mode: 0o700 });
  const owner = consoleOwnerBootstrap(dir, { binary: docker, env: {} }, 'dev');
  await expect(owner.hasInstallationOwner()).resolves.toBe(true);
  const projectId = createHash('sha256').update(dir).digest('hex').slice(0, 16);
  expect(JSON.parse(readFileSync(trace, 'utf8'))).toContain(`label=com.docker.compose.project=oma-dev-${projectId}`);
  expect(JSON.parse(readFileSync(trace, 'utf8'))).toContain(`label=com.docker.compose.project.config_files=${join(oma, 'compose.local-dev.yaml')}`);
}));

test.skipIf(root)('the managed worker admits a private caller-owned installation from its own cwd', () => project(async dir => {
  expect(await invoke(dir, ['_hosting-managed-apply'])).toEqual({ exit: 0, stdout: '', stderr: '' });
}));

test('the managed worker cannot select an installation other than its own cwd', () => project(async dir => {
  await expect(runManagedSetupWorker(dir)).rejects.toThrow('from its own OMA installation');
}));

test.skipIf(root)('the managed worker refuses an open or symlinked caller installation before reading enrollment', () => project(async (dir, oma) => {
  mkdirSync(join(oma, 'cloud'), { mode: 0o700 });
  writeFileSync(join(oma, 'cloud', 'enrollment.json'), 'must not be read', { mode: 0o600 });
  const worker = ['_hosting-managed-apply'];
  chmodSync(oma, 0o755);
  expect(await invoke(dir, worker)).toMatchObject({ exit: 1, stderr: expect.stringContaining('private .oma directory') });
  chmodSync(oma, 0o700);
  renameSync(oma, join(dir, 'redirected'));
  symlinkSync(join(dir, 'redirected'), oma);
  expect(await invoke(dir, worker)).toMatchObject({ exit: 1, stderr: expect.stringContaining('private .oma directory') });
}));

test.skipIf(root)('legacy tunnel status rejects an unsafe project before reading its deployment record', () => project(async (dir, oma) => {
  writeFileSync(join(oma, 'oma-native-stack.json'), 'must not be read');
  chmodSync(dir, 0o770);
  expect(await invoke(dir, ['tunnel', 'status', '--output', 'json'])).toMatchObject({ exit: 1, stderr: expect.stringContaining('Unsafe OMA project directory') });
}));

test.skipIf(root || process.platform !== 'darwin')('owner registration uses the private installation pin, not ambient Docker or argv for the password', () => project(async (dir, oma) => {
  const args = ['register', '--email', 'owner@example.test', '--password-stdin'];
  const password = 'fixture-owner-password';
  const trace = join(oma, 'trace.json');
  const binary = join(oma, 'docker');
  const pin = join(oma, 'native-install.json');
  const host = 'unix:///fixture-pinned.sock';
  writeFileSync(binary, `#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === 'ps') console.log('${digest}');
else if (args[0] === 'exec') {
  await Bun.write(${JSON.stringify(trace)}, JSON.stringify({ args, host: process.env.DOCKER_HOST,
    context: process.env.DOCKER_CONTEXT ?? null, input: await Bun.stdin.text() }));
  console.log('oma-owner-bootstrap-v1:registered');
} else process.exit(1);
`, { mode: 0o700 });
  const identity = { uid: process.geteuid!(), gid: process.getegid!() };
  const record = { schema: 1, agentUser: 'fixture', identity, consoleIdentity: identity, settings: nativeDeploymentSettings(dir) };
  writeFileSync(pin, JSON.stringify(record), { mode: 0o600 });
  expect(await invoke(dir, args, `${password}\n`)).toMatchObject({ exit: 1, stderr: expect.stringContaining('pinned local Docker engine') });
  expect(existsSync(trace)).toBe(false);
  writeFileSync(pin, JSON.stringify({ ...record, docker: { binary, host } }));
  chmodSync(pin, 0o644);
  expect(await invoke(dir, args, `${password}\n`)).toMatchObject({ exit: 1, stderr: expect.stringContaining('private') });
  expect(existsSync(trace)).toBe(false);
  chmodSync(pin, 0o600);
  const result = await invoke(dir, args, `${password}\n`);
  expect(result).toEqual({ exit: 0, stdout: 'The Console owner is registered.\n', stderr: '' });
  expect(JSON.parse(readFileSync(trace, 'utf8'))).toEqual({
    args: ['exec', '-i', digest, 'node', '/app/.owner-bootstrap/scripts/owner-bootstrap.js', 'register'], host, context: null,
    input: JSON.stringify({ email: 'owner@example.test', password }),
  });
}));
