import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(import.meta.dir, '../..');
const cli = (...args: string[]) => Bun.spawnSync([process.execPath, 'src/cli.ts', ...args], { cwd: join(root, 'oma-cli') });
const retiredEnv = ['HERMES_HOME', 'OPENROUTER_API_KEY', 'OMA_LITELLM_URL', 'OMA_LITELLM_KEY', 'OMA_HERMES_MODEL',
  'OMA_HERMES_CLARIFY_TIMEOUT', 'OMA_HERMES_GATEWAY_SEED', 'OMA_CUSTOM_MCP_URLS', 'CAMOFOX_API_KEY',
  'OMA_SECRET_KEY', 'OMA_INTEGRATION_ENCRYPTION_KEY', 'OMA_AGENT_URL', 'OMA_AGENT_API_KEY', 'OMA_INIT_CATALOG', 'OMA_FRONTEND_PORT'];

test('local builds explain missing Buildx before attempting a build', () => {
  const bin = mkdtempSync(join(tmpdir(), 'oma-buildx-test-'));
  try {
    writeFileSync(join(bin, 'docker'), '#!/bin/sh\nif [ "$*" = "buildx version" ]; then exit 1; fi\nprintf "unexpected Docker command: %s\\n" "$*" >&2\nexit 125\n', { mode: 0o755 });
    for (const mode of ['dev', 'production']) {
      const result = Bun.spawnSync(['bash', 'oma/build.sh', mode], {
        cwd: root, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      });
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr.toString()).toContain('Docker Buildx is required');
      expect(result.stderr.toString()).not.toContain('unexpected Docker command');
    }
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
});

test('stack and binary download commands are retired without removing local apps', () => {
  for (const args of [['install'], ['upgrade'], ['versions'], ['updates'], ...['install', 'upgrade', 'versions', 'updates'].map(verb => ['cli', verb]), ['apps', 'self-update']]) {
    const result = cli(...args);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr.toString()).toMatch(/unknown command/i);
  }
  expect(cli('--version').stdout.toString().trim()).toBe('0.2.0');
  expect(cli('apps', 'catalog', 'list', '--help').exitCode).toBe(0);
  expect(cli('apps', 'update', '--help').exitCode).toBe(0);
});

test('make dev replays recent logs only when attaching to a running outer container', () => {
  const bin = mkdtempSync(join(tmpdir(), 'oma-dev-logs-test-'));
  try {
    writeFileSync(join(bin, 'docker'), `#!/bin/sh
case "$*" in
  'buildx version'|'buildx bake -f oma/docker-bake.hcl dev') ;;
  *' ps --status running -q oma') printf '%s' "$TEST_RUNNING_CONTAINER" ;;
  *' logs --tail 80 oma') printf '%s\\n' 'Previously logged OMA startup' ;;
  *' up --pull never') printf '%s\\n' 'Attached to OMA' ;;
  *) printf 'Unexpected Docker command: %s\\n' "$*" >&2; exit 1 ;;
esac
`, { mode: 0o755 });
    for (const container of ['running-id', '']) {
      const result = Bun.spawnSync(['make', 'dev'], {
        cwd: root, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, OMA_BUILD_PLATFORM: 'linux/arm64', TEST_RUNNING_CONTAINER: container },
      });
      expect(result.stderr.toString()).toBe('');
      expect(result.exitCode).toBe(0);
      const stdout = result.stdout.toString();
      expect(stdout).toContain('Attached to OMA');
      if (container) expect(stdout).toMatch(/Previously logged OMA startup[\s\S]*Attached to OMA/);
      else expect(stdout).not.toContain('Previously logged OMA startup');
    }
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
});

test('production and development persist app and engine state on a single Linux volume', () => {
  for (const files of [['oma/compose.yaml'], ['oma/compose.yaml', 'oma/compose.dev.yaml']]) {
    const result = Bun.spawnSync(['docker', 'compose', '--project-directory', '.', '--env-file', '/dev/null', ...files.flatMap(file => ['-f', file]), 'config', '--format', 'json'], {
      cwd: root, env: { ...process.env, ...Object.fromEntries(retiredEnv.map(name => [name, 'poison'])), OMA_IMAGE: '', COMPOSE_PROJECT_NAME: '', OMA_DATA_VOLUME: '', OMA_STATE_DIR: '', OMA_CONSOLE_PORT: '13000' },
    });
    expect(result.stderr.toString()).toBe('');
    const { name, services, volumes } = JSON.parse(result.stdout.toString());
    expect(name).toBe('oma');
    expect(Object.keys(services)).toEqual(['oma']);
    expect(services.oma).toMatchObject({ container_name: 'oma', hostname: 'oma', image: 'oma' });
    expect(volumes).toMatchObject({ data: { name: 'oma' } });
    expect(Object.keys(volumes)).toEqual(['data']);
    expect(services.oma.volumes.some((mount: { target: string }) => mount.target.includes('docker.sock'))).toBe(false);
    expect(services.oma.volumes).toContainEqual(expect.objectContaining({ type: 'volume', source: 'data', target: '/opt/data', volume: { nocopy: true } }));
    expect(services.oma.volumes).toHaveLength(files.length);
    if (files.length === 2) expect(services.oma.volumes).toContainEqual(expect.objectContaining({ type: 'bind', target: '/work/oma-console' }));
    expect(services.oma.ports).toContainEqual(expect.objectContaining({ published: '13000', target: 3000 }));
    for (const name of retiredEnv) expect(services.oma.environment).not.toHaveProperty(name);
  }
});

test('isolated projects keep their own data volume and existing installs can retain the old name', () => {
  const args = ['docker', 'compose', '--project-directory', '.', '--env-file', '/dev/null', '-f', 'oma/compose.yaml', 'config', '--format', 'json'];
  for (const [project, override, expected] of [['oma-test', '', 'oma-test'], ['oma', 'oma_data', 'oma_data']]) {
    const result = Bun.spawnSync(args, { cwd: root, env: { ...process.env, COMPOSE_PROJECT_NAME: project, OMA_DATA_VOLUME: override } });
    expect(result.stderr.toString()).toBe('');
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout.toString()).volumes.data.name).toBe(expected);
  }
});

test('the Linux host bind override replaces the named volume rather than adding a mount', () => {
  const args = ['docker', 'compose', '--project-directory', '.', '--env-file', '/dev/null', '-f', 'oma/compose.yaml', '-f', 'oma/compose.bind.yaml', 'config', '--format', 'json'];
  const env = { ...process.env, OMA_STATE_DIR: '/home/node/.oma' };
  const result = Bun.spawnSync(args, { cwd: root, env });
  expect(result.stderr.toString()).toBe('');
  expect(result.exitCode).toBe(0);
  const config = JSON.parse(result.stdout.toString());
  expect(config.services.oma.volumes).toHaveLength(1);
  const [mount] = config.services.oma.volumes;
  expect(mount).toMatchObject({ type: 'bind', source: '/home/node/.oma', target: '/opt/data' });
  // Older Compose versions omit false fields from the normalized JSON.
  expect(mount.bind?.create_host_path ?? false).toBe(false);
  expect(Object.keys(config.volumes ?? {})).toEqual([]);

  const missing = Bun.spawnSync(args, { cwd: root, env: { ...env, OMA_STATE_DIR: '' } });
  expect(missing.exitCode).not.toBe(0);
  expect(missing.stderr.toString()).toContain('OMA_STATE_DIR');
});
