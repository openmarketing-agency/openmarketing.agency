import { expect, test } from 'bun:test';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(import.meta.dir, '../..');

test('console builds explain missing Buildx before contacting the Docker daemon', () => {
  const bin = mkdtempSync(join(tmpdir(), 'oma-buildx-test-'));
  try {
    writeFileSync(join(bin, 'docker'), '#!/bin/sh\nif [ "$*" = "buildx version" ]; then exit 1; fi\nprintf "unexpected Docker command: %s\\n" "$*" >&2\nexit 125\n', { mode: 0o755 });
    for (const mode of ['console', 'console-dev']) {
      const result = Bun.spawnSync(['bash', 'oma/build.sh', mode], { cwd: root, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr.toString()).toContain('Docker Buildx is required');
      expect(result.stderr.toString()).not.toContain('unexpected Docker command');
    }
  } finally { rmSync(bin, { recursive: true, force: true }); }
});

test('standalone console builds from its own directory without moving its data', () => {
  const result = Bun.spawnSync(['docker', 'compose', '--project-directory', '.', '--env-file', '/dev/null', '-p', 'oma-test',
    '-f', 'oma-console/compose.dev.yaml', 'config', '--format', 'json'], { cwd: root,
    env: { ...process.env, COMPOSE_PROFILES: '', OMA_CONSOLE_DATA: './.oma/console-only' } });
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  const { services } = JSON.parse(result.stdout.toString());
  expect(Object.keys(services)).toEqual(['console']);
  expect(services.console.build).toMatchObject({ context: join(root, 'oma-console'), dockerfile: 'Dockerfile', target: 'oma-tooling' });
  expect(services.console.volumes).toContainEqual(expect.objectContaining({ source: join(root, '.oma/console-only'), target: '/app/data' }));
});

test('make dev invokes the CLI from the checkout without a separate installation directory', () => {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'oma-dev-test-')));
  try {
    for (const dir of ['bin', 'oma', 'oma-console']) mkdirSync(join(scratch, dir));
    copyFileSync(join(root, 'Makefile'), join(scratch, 'Makefile'));
    const trace = join(scratch, 'trace');
    writeFileSync(join(scratch, 'bin/uname'), '#!/bin/sh\nprintf "Linux\\n"\n', { mode: 0o755 });
    writeFileSync(join(scratch, 'oma/build.sh'), 'printf "build %s %s\\n" "$1" "$OMA_CONSOLE_IMAGE" >> "$TRACE"\n');
    writeFileSync(join(scratch, 'bin/sudo'), '#!/bin/sh\nprintf "%s\\n" "$(pwd -P)" "$@" >> "$TRACE"\n', { mode: 0o755 });
    const env = { ...process.env, OMA_BIN: '/test/bin/oma', PATH: `${scratch}/bin:${process.env.PATH}`, TRACE: trace };
    const { OMA_DEV_DIR: _retired, ...settings } = env as NodeJS.ProcessEnv;
    const result = Bun.spawnSync(['make', 'dev'], { cwd: scratch, env: settings });
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    expect(readFileSync(trace, 'utf8').trim().split('\n')).toEqual([
      'build console-dev oma-console:dev', scratch, '/test/bin/oma', 'dev', join(scratch, 'oma-console'),
    ]);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});
