import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installedNative } from '../src/native-stack';

const cli = new URL('../src/cli.ts', import.meta.url).pathname;
function fixture(use: (directory: string) => void) {
  const directory = mkdtempSync(join(tmpdir(), 'oma-native-routing-'));
  try { use(directory); }
  finally { rmSync(directory, { recursive: true, force: true }); }
}

test('native metadata never follows a symlinked installation root', () => fixture(dir => {
  mkdirSync(join(dir, 'target'));
  symlinkSync('target', join(dir, '.oma'));
  expect(() => installedNative(join(dir, '.oma'))).toThrow(/symlinked/i);
}));

test('retired options and unprepared dev refuse a fresh directory without writing', () => fixture(cwd => {
  for (const [args, error] of [[['upgrade', '--migrate-agent'], /Unknown command/], [['install', '--native'], /Unknown command/], [['dev', '/checkout/oma-console'], /native development installation/]] as const) {
    const out = Bun.spawnSync([process.execPath, cli, ...args], { cwd, stdio: ['ignore','pipe','pipe'] });
    expect(out.exitCode).not.toBe(0);
    expect(out.stderr.toString()).toMatch(error);
    expect(existsSync(join(cwd, '.oma'))).toBe(false);
  }
}));

test('a retired installation is refused without touching its metadata', () => fixture(cwd => {
  mkdirSync(join(cwd, '.oma'));
  const marker = join(cwd, '.oma', 'oma-stack.json');
  writeFileSync(marker, '{"schema":1}');
  expect(() => installedNative(join(cwd, '.oma'))).toThrow(/Docker-agent installations are no longer supported/);
  // Explicit native development still resolves its own working directory.
  const out = Bun.spawnSync([process.execPath, cli, 'dev-clean'], { cwd });
  expect(out.exitCode).not.toBe(0);
  expect(out.stderr.toString()).toMatch(/Docker-agent installations are no longer supported/);
  expect(readFileSync(marker, 'utf8')).toBe('{"schema":1}');
}));

test('dev-clean leaves a fresh checkout unchanged and preserves console-only data', () => fixture(cwd => {
  const oma = join(cwd, '.oma');
  const clean = () => Bun.spawnSync([process.execPath, cli, 'dev-clean'], { cwd });
  const empty = clean();
  expect(empty.exitCode, empty.stderr.toString()).toBe(0);
  expect(empty.stdout.toString()).toContain('No native OMA development installation');
  expect(existsSync(oma)).toBe(false);

  const data = join(oma, 'console-only', 'keep');
  mkdirSync(join(oma, 'console-only'), { recursive: true });
  writeFileSync(data, 'fixture');
  const consoleOnly = clean();
  expect(consoleOnly.exitCode, consoleOnly.stderr.toString()).toBe(0);
  expect(readFileSync(data, 'utf8')).toBe('fixture');
}));

test.skipIf(process.getuid?.() === 0)('dev setup runs the bundler with the locked OMA tooling project', () => fixture(cwd => {
  const source = join(cwd, 'oma-agent'), tools = join(cwd, 'oma'), bin = join(cwd, 'bin');
  mkdirSync(join(source, 'scripts', 'bundles'), { recursive: true });
  writeFileSync(join(source, 'scripts', 'bundles', 'native.py'), '');
  mkdirSync(tools);
  writeFileSync(join(tools, 'pyproject.toml'), '');
  writeFileSync(join(tools, 'versions.yaml'), `components:\n  camofox:\n    image: ghcr.io/jo-inc/camofox-browser@sha256:${'a'.repeat(64)}\n`);
  mkdirSync(bin);
  writeFileSync(join(bin, 'python3'), '#!/bin/sh\nprintf "unexpected system Python\\n" >&2\nexit 46\n', { mode: 0o755 });
  writeFileSync(join(bin, 'uv'), '#!/bin/sh\nprintf "store=%s\\n" "$HERMES_RUNTIME_DIR" >&2\nprintf "%s\\n" "$(pwd -P)" "$UV_PROJECT_ENVIRONMENT" "$@" >&2\nexit 47\n', { mode: 0o755 });
  const setup = () => Bun.spawnSync([process.execPath, cli, 'dev-setup'], { cwd,
    env: { ...process.env, PATH: bin, HERMES_RUNTIME_DIR: join(cwd, 'unrelated-store') } });
  const stderr = setup().stderr.toString();
  expect(stderr).not.toContain('unexpected system Python');
  expect(stderr).toContain([realpathSync(source), join(realpathSync(cwd), '.oma', 'build-venv'), 'run', '--project',
    realpathSync(tools), '--locked', 'python', '-B', '-m', 'scripts.bundles.native'].join('\n'));
  const payload = stderr.split('\n--out\n')[1].split('\n')[0];
  expect(stderr).toContain(`store=${join(payload, 'tools')}\n`);
  expect(stderr).toContain('uv exited with 47');
  expect(existsSync(join(cwd, '.oma', 'local-dev'))).toBe(false);
  rmSync(join(bin, 'uv'));
  expect(setup().stderr.toString()).toContain('Install uv');
}));
