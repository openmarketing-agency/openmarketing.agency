import { afterAll, beforeAll, expect, test } from 'bun:test';
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { version } from '../package.json';
import { cliAsset, hostNativePlatform, sha256 } from '../src/release';

const root = process.getuid?.() === 0;
let scratch: string;
let binary: string;
function compile(entry: string, output: string) {
  const compiled = Bun.spawnSync([process.execPath, 'build', '--compile', '--no-compile-autoload-dotenv',
    '--no-compile-autoload-bunfig', '--define', 'OMA_COMPILED=true', entry, '--outfile', output],
  { cwd: join(import.meta.dir, '..'), stdout: 'pipe', stderr: 'pipe' });
  expect(compiled.exitCode, compiled.stderr.toString()).toBe(0);
}
beforeAll(() => {
  if (root) return;
  scratch = realpathSync(mkdtempSync(join(tmpdir(), 'oma-user-cli-')));
  binary = join(scratch, 'compiled-oma');
  compile('./src/cli.ts', binary);
}, 30_000);
afterAll(() => { if (scratch) rmSync(scratch, { recursive: true, force: true }); });

function run(binary: string, home: string, path: string, ...args: string[]) {
  return Bun.spawnSync([binary, ...args], { cwd: home, env: { HOME: home, PATH: path }, stdout: 'pipe', stderr: 'pipe' });
}

test.skipIf(root)('compiled CLI installs and runs as the caller, without editing shell files', () => {
  const home = mkdtempSync(join(scratch, 'home-'));
  const dir = join(home, '.local', 'bin'), exe = join(dir, 'oma');
  const first = run(binary, home, '/usr/bin:/bin', 'cli', 'install', '--output', 'json');
  expect(first.exitCode, first.stderr.toString()).toBe(0);
  expect(JSON.parse(first.stdout.toString())).toEqual({ version, changed: true });
  expect(first.stderr.toString()).toContain('export PATH="$HOME/.local/bin:$PATH"');
  expect(lstatSync(exe).uid).toBe(process.getuid!());
  expect(lstatSync(exe).mode & 0o777).toBe(0o755);
  expect(lstatSync(join(home, '.zshrc'), { throwIfNoEntry: false })).toBeUndefined();
  expect(lstatSync(join(home, '.bashrc'), { throwIfNoEntry: false })).toBeUndefined();
  const second = run(binary, home, `${dir}:/usr/bin:/bin`, 'cli', 'install', '--output', 'json');
  expect(second.exitCode, second.stderr.toString()).toBe(0);
  expect(second.stderr.toString()).toBe('');
  expect(JSON.parse(second.stdout.toString())).toEqual({ version, changed: false });
  expect(JSON.parse(run(exe, home, dir, 'cli', 'status', '--output', 'json').stdout.toString())).toEqual({ version, executable: exe });
  const other = run(binary, home, dir, 'cli', 'uninstall');
  expect(other.exitCode).toBe(1);
  expect(other.stderr.toString()).toContain(`Run ${exe} cli uninstall`);
  const marker = join(home, '.oma');
  mkdirSync(marker);
  const removed = run(exe, home, dir, 'cli', 'uninstall', '--output', 'json');
  expect(removed.exitCode, removed.stderr.toString()).toBe(0);
  expect(JSON.parse(removed.stdout.toString())).toEqual({ changed: true, executable: exe });
  expect(lstatSync(exe, { throwIfNoEntry: false })).toBeUndefined();
  expect(lstatSync(marker).isDirectory()).toBe(true);
  expect(JSON.parse(run(binary, home, dir, 'cli', 'uninstall', '--output', 'json').stdout.toString())).toEqual({ changed: false, executable: exe });
});

test.skipIf(root)('compiled install refuses symlinked directories and conflicting binaries without overwriting them', () => {
  const home = mkdtempSync(join(scratch, 'home-'));
  const outside = mkdtempSync(join(scratch, 'outside-'));
  const local = join(home, '.local');
  symlinkSync(outside, local);
  const symlink = run(binary, home, '/usr/bin:/bin', 'cli', 'install');
  expect(symlink.exitCode).toBe(1);
  expect(symlink.stderr.toString()).toContain('not a symlink');
  expect(lstatSync(join(outside, 'bin'), { throwIfNoEntry: false })).toBeUndefined();
  rmSync(local);
  const dir = join(local, 'bin'), executable = join(dir, 'oma');
  mkdirSync(dir, { recursive: true });
  writeFileSync(executable, 'existing', { mode: 0o755 });
  const conflict = run(binary, home, '/usr/bin:/bin', 'cli', 'install');
  expect(conflict.exitCode).toBe(1);
  expect(conflict.stderr.toString()).toContain('already exists');
  expect(readFileSync(executable, 'utf8')).toBe('existing');
});

test.skipIf(root)('compiled upgrade verifies the release and replaces only the managed user binary', async () => {
  const home = mkdtempSync(join(scratch, 'home-'));
  const releases = mkdtempSync(join(scratch, 'releases-'));
  const driver = join(home, 'driver');
  compile('./tests/fixtures/self-update-driver.ts', driver);
  const dir = join(home, '.local', 'bin'), exe = join(dir, 'oma');
  const install = run(driver, home, dir, 'install');
  expect(install.exitCode, install.stderr.toString()).toBe(0);
  const current = await sha256(exe);
  copyFileSync(binary, join(releases, 'oma'));
  const asset = cliAsset(version, hostNativePlatform()), archive = join(releases, asset);
  const tar = Bun.spawnSync(['/usr/bin/tar', '-czf', archive, '-C', releases, 'oma']);
  expect(tar.exitCode, tar.stderr.toString()).toBe(0);
  const sums = join(releases, 'SHA256SUMS');
  writeFileSync(sums, `${'0'.repeat(64)}  ${asset}\n`);
  const rejected = run(exe, home, dir, 'upgrade', releases);
  expect(rejected.exitCode).toBe(1);
  expect(rejected.stderr.toString()).toContain('SHA-256 verification failed');
  expect(await sha256(exe)).toBe(current);
  writeFileSync(sums, `${await sha256(archive)}  ${asset}\n`);
  const upgraded = run(exe, home, dir, 'upgrade', releases);
  expect(upgraded.exitCode, upgraded.stderr.toString()).toBe(0);
  expect(await sha256(exe)).toBe(await sha256(binary));
  expect(run(exe, home, dir, '--version').stdout.toString().trim()).toBe(version);
}, 30_000);
