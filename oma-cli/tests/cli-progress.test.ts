import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const installHost = ['linux', 'darwin'].includes(process.platform) && process.getuid?.() !== 0;

test.skipIf(!installHost)('install sends progress only to text stdout and preflight failures to stderr', () => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'oma-progress-')));
  try {
    const preflight = '==> Checking the local Docker Engine and Compose';
    // Refuse the endpoint without contacting a real Docker engine or writing OMA state.
    const env = { ...process.env, DOCKER_HOST: 'tcp://127.0.0.1:1', OMA_DOCKER_BIN: '/nonexistent/oma-test-docker' };
    for (const json of [false, true]) {
      const args = json ? ['--output', 'json'] : [];
      const result = Bun.spawnSync([process.execPath, cli, 'install', ...args], { cwd, env });
      expect(result.exitCode).toBe(1);
      expect(result.stderr.toString()).toMatch(/^oma:.*Docker/);
      expect(result.stderr.toString()).not.toContain(preflight);
      expect(result.stdout.toString().trim()).toBe(json ? '' : preflight);
    }
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

test('Docker transfer stdout does not pollute JSON; warnings remain on stderr', () => {
  for (const json of [false, true]) {
    const result = Bun.spawnSync([process.execPath, '-e', `
      import { run } from './src/docker';
      import { progress, warning, withProgressOutput } from './src/progress';
      await withProgressOutput(${json}, async () => {
        await Promise.resolve();
        progress('Pulling Console');
        run('/bin/sh', ['-c', 'echo loaded; echo "Warning: Docker fixture" >&2'], 'progress');
        warning('OMA fixture');
      });
      if (${json}) console.log(JSON.stringify({ changed: true }));
    `], { cwd: fileURLToPath(new URL('..', import.meta.url)) });
    expect(result.exitCode).toBe(0);
    expect(result.stderr.toString()).toBe('Warning: Docker fixture\nWarning: OMA fixture\n');
    const stdout = result.stdout.toString();
    if (json) expect(JSON.parse(stdout)).toEqual({ changed: true });
    else expect(stdout).toBe('==> Pulling Console\nloaded\n');
  }
});
