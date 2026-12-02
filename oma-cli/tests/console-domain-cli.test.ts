import { expect, test } from 'bun:test';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const cli = new URL('../src/cli.ts', import.meta.url).pathname;
function fixture(run: (cwd: string, file: string) => void) {
  const cwd = mkdtempSync(join(tmpdir(), 'oma-console-domain-'));
  try {
    mkdirSync(join(cwd, '.oma'), { mode: 0o700 });
    run(cwd, join(cwd, '.oma', '.env'));
  } finally { rmSync(cwd, { recursive: true, force: true }); }
}
function command(cwd: string, ...args: string[]) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('OMA_')) delete env[key];
  const result = Bun.spawnSync([process.execPath, cli, 'console', 'domain', ...args], { cwd, env });
  return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
}

test('console domain set stages the canonical origin without changing other settings', () => fixture((cwd, file) => {
  writeFileSync(file, '# keep this comment\nOMA_COOKIE_SECURE=true\nOMA_APP_URL=http://localhost:3000\n', { mode: 0o600 });
  const result = command(cwd, 'set', 'https://Console.Example.com/', '--output', 'json');
  expect(result.code).toBe(0);
  expect(JSON.parse(result.out)).toEqual({ url: 'https://console.example.com', applied: false });
  expect(readFileSync(file, 'utf8')).toBe('# keep this comment\nOMA_COOKIE_SECURE=true\nOMA_APP_URL=https://console.example.com\n');
  expect(lstatSync(file).mode & 0o777).toBe(0o600);
  const status = command(cwd, 'show', '--output=json');
  expect(status.code).toBe(0);
  expect(JSON.parse(status.out).url).toBe('https://console.example.com');
}));

test('console domain set refuses invalid origins, symlinks and active stack operations', () => fixture((cwd, file) => {
  for (const origin of ['https://console.example.com/account', 'https://user:pass@console.example.com', 'https://*.example.com', 'https://console.example.com?x=1', 'https://console.example.com/../', 'https://bad_host.example']) {
    const result = command(cwd, 'set', origin);
    expect(result.code).toBe(1);
    expect(result.err).toContain('OMA_APP_URL');
  }
  const outside = join(cwd, 'outside');
  writeFileSync(outside, 'untouched\n');
  symlinkSync(outside, file);
  expect(command(cwd, 'set', 'https://console.example.com').code).toBe(1);
  expect(readFileSync(outside, 'utf8')).toBe('untouched\n');
  rmSync(file);
  mkdirSync(join(cwd, '.oma', '.operation'));
  expect(command(cwd, 'set', 'https://console.example.com').err).toContain('retry');
}));
