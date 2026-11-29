import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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
  for (const command of ['install', 'start', 'status', 'dev-clean']) {
    const out = Bun.spawnSync([process.execPath, cli, command], { cwd });
    expect(out.exitCode).not.toBe(0);
    expect(out.stderr.toString()).toMatch(/Docker-agent installations are no longer supported/);
  }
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
