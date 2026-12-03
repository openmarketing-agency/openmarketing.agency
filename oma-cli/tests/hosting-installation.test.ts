import { expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runManagedSetupWorker } from '../src/hosting-managed-setup';
import { nativeDeploymentSettings } from '../src/native-compose';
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
