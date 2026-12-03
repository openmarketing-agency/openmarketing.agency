import { expect, test } from 'bun:test';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HELPER_IMAGE, TRAEFIK_IMAGE } from '../../oma-cli/src/app-manager/docker/images';

const root = join(import.meta.dir, '../..');

test('native CI preloads the offline smoke dependencies on the verified rootful Docker socket', () => {
  const bin = mkdtempSync(join(tmpdir(), 'oma-ci-docker-'));
  try {
    writeFileSync(join(bin, 'sudo'), `#!/bin/sh
printf '%s\n' "$*" >> "$TRACE"
case "$*" in
  'apt-get '*update*)
    attempts=$(wc -l < "$TRACE")
    if [ "$attempts" -le "$FAILED_UPDATES" ]; then exit 100; fi ;;
  'apt-get install '*|'systemctl restart docker') ;;
  '/usr/bin/docker --host unix:///var/run/docker.sock version '*) printf '%s\n' "$CLIENT_API $SERVER_API" ;;
  '/usr/bin/docker --host unix:///var/run/docker.sock pull '*) ;;
  *) exit 125 ;;
esac
`, { mode: 0o755 });
    writeFileSync(join(bin, 'docker'), `#!/bin/sh
case "$*" in 'buildx version'|'compose version') printf '%s\n' "$*" >> "$TRACE" ;; *) exit 125 ;; esac
`, { mode: 0o755 });
    writeFileSync(join(bin, 'sleep'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    for (const [client, server, failures] of [
      ['1.49', '1.52', 0], ['1.48', '1.52', 0], ['1.52', '1.48', 0], ['1.49', '1.52', 1], ['1.49', '1.52', 3],
    ] as const) {
      const trace = join(bin, 'trace');
      writeFileSync(trace, '');
      const result = Bun.spawnSync(['bash', 'tests/runtime/setup-native-docker.sh'], { cwd: root, env: {
        ...process.env, PATH: `${bin}:${process.env.PATH}`, TRACE: trace, CLIENT_API: client, SERVER_API: server,
        FAILED_UPDATES: String(failures),
      } });
      const calls = readFileSync(trace, 'utf8');
      expect(calls.match(/^apt-get .*\bupdate\b.*$/gm)).toHaveLength(Math.min(failures + 1, 3));
      if (failures === 3) {
        expect(result.exitCode).toBe(100);
        expect(calls).not.toContain('apt-get install');
      } else if (client === '1.48' || server === '1.48') {
        expect(result.exitCode).not.toBe(0);
        expect(result.stderr.toString()).toContain('Docker API 1.49 or later');
        expect(calls).not.toMatch(/buildx version|compose version/);
        expect(calls).not.toContain(' pull ');
      } else {
        expect(result.exitCode, result.stderr.toString()).toBe(0);
        const packages = calls.match(/moby-engine=([^ ]+) moby-cli=([^\s]+)/);
        expect(packages?.[1]).toMatch(/^29\./);
        expect(packages?.[1]).toBe(packages?.[2]);
        expect(calls).toMatch(/moby-buildx=\S+ moby-compose=\S+/);
        expect(calls).toContain('systemctl restart docker\n/usr/bin/docker --host unix:///var/run/docker.sock version');
        expect(calls).toContain('buildx version\ncompose version');
        expect(calls.trimEnd().split('\n').slice(-2)).toEqual([HELPER_IMAGE, TRAEFIK_IMAGE].map(
          image => `/usr/bin/docker --host unix:///var/run/docker.sock pull ${image}`));
      }
    }
  } finally { rmSync(bin, { recursive: true, force: true }); }
});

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
}, 20_000); // Allow the first Docker Compose plugin invocation on a cold hosted runner.

test.each([
  ['dev builds the checkout CLI on Linux', 'dev', false, 'Linux'],
  ['dev uses absolute OMA_BIN on macOS', 'dev', true, 'Darwin'],
  ['dev-background builds the checkout CLI on macOS', 'dev-background', false, 'Darwin'],
  ['dev-install prepares a stopped stack without a bundle', 'dev-install', false, 'Darwin'],
  ['dev-clean does not build an image or install an Agent', 'dev-clean', false, 'Linux'],
] as const)('make %s', (_case: string, target: string, override: boolean, platform: string) => {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'oma-dev-test-')));
  try {
    for (const dir of ['bin', 'oma', 'oma-cli', 'oma-console']) mkdirSync(join(scratch, dir));
    copyFileSync(join(root, 'Makefile'), join(scratch, 'Makefile'));
    copyFileSync(join(root, 'oma/dev-foreground.py'), join(scratch, 'oma/dev-foreground.py'));
    const trace = join(scratch, 'trace');
    writeFileSync(trace, '');
    const pathBinary = join(scratch, 'bin/oma');
    const cliFixture = join(scratch, 'cli-fixture');
    writeFileSync(cliFixture, '#!/bin/sh\nprintf "%s\\n" "$(pwd -P)" "$0" "$@" >> "$TRACE"\n', { mode: 0o755 });
    copyFileSync(cliFixture, pathBinary);
    writeFileSync(join(scratch, 'bin/uname'), `#!/bin/sh\nprintf '${platform}\\n'\n`, { mode: 0o755 });
    writeFileSync(join(scratch, 'bin/id'), '#!/bin/sh\ncase "$1" in -u) echo 501;; -g) echo 1000;; esac\n', { mode: 0o755 });
    writeFileSync(join(scratch, 'bin/bun'), '#!/bin/sh\nprintf "bun %s: %s\\n" "$(pwd -P)" "$*" >> "$TRACE"\nif [ "$1" = run ]; then mkdir -p dist && cp "$CLI_FIXTURE" dist/oma; fi\n', { mode: 0o755 });
    writeFileSync(join(scratch, 'oma/build.sh'), 'printf "build %s %s\\n" "$1" "$OMA_CONSOLE_IMAGE" >> "$TRACE"\n');
    writeFileSync(join(scratch, 'bin/sudo'), '#!/bin/sh\nexit 125\n', { mode: 0o755 });
    const env = { ...Bun.env, OMA_BIN: override ? pathBinary : '', PATH: `${scratch}/bin:${Bun.env.PATH}`, TRACE: trace, CLI_FIXTURE: cliFixture };
    const result = Bun.spawnSync(['make', target], { cwd: scratch, env });
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    const cliDir = join(scratch, 'oma-cli');
    const binary = override ? pathBinary : join(cliDir, 'dist/oma');
    expect(readFileSync(trace, 'utf8').trim().split('\n')).toEqual([
      ...(override ? [] : [`bun ${cliDir}: install --frozen-lockfile`, `bun ${cliDir}: run build --current`]),
      ...(['dev', 'dev-background'].includes(target) ? ['build console-dev oma-console:dev-501-1000'] : []),
      scratch, binary,
      ...(target === 'dev' ? ['dev', join(scratch, 'oma-console')]
        : target === 'dev-background' ? ['dev-start'] : target === 'dev-install' ? ['dev-setup'] : ['dev-clean']),
    ]);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});
