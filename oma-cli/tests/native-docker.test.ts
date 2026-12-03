import { expect, test } from 'bun:test';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveMacDocker, trustedMacDocker } from '../src/native-docker';

const colima = 'unix:///Users/fixture/.colima/default/docker.sock';
const brew = '/opt/homebrew/bin/docker';
const cellar = '/opt/homebrew/Cellar/docker/29.10.0/bin/docker';

function discovery(host = colima) {
  const contexts: (string | undefined)[] = [];
  return {
    contexts,
    locate: () => brew,
    trust: (path: string) => ({ binary: path === brew ? cellar : path, pin: path }),
    socket: (_binary: string, context?: string) => { contexts.push(context); return host; },
  };
}

test('a fresh caller-owned macOS stack pins the active local Docker context', () => {
  const fixture = discovery();
  const result = resolveMacDocker(undefined, {}, 501, fixture);
  expect(result).toEqual({ binary: cellar, pin: { binary: brew, host: colima } });
  expect(fixture.contexts).toEqual([undefined]);
});

test('an existing installation keeps its pinned engine and ignores CLI and context overrides', () => {
  const fixture = discovery();
  const pin = { binary: brew, host: colima };
  expect(resolveMacDocker(pin, { OMA_DOCKER_BIN: '/bad/docker', DOCKER_HOST: 'tcp://bad:2375', DOCKER_CONTEXT: 'bad' }, 501, fixture)).toEqual({ binary: cellar, pin });
  expect(fixture.contexts).toEqual([]);
});

test('macOS Docker discovery refuses non-local contexts and honors an explicit socket', () => {
  const fixture = discovery('ssh://docker.example.test');
  expect(() => resolveMacDocker(undefined, { DOCKER_CONTEXT: 'remote' }, 501, fixture)).toThrow('local Unix Docker socket');
  expect(fixture.contexts).toEqual(['remote']);
  expect(resolveMacDocker(undefined, { DOCKER_HOST: colima }, 501, fixture).pin.host).toBe(colima);
  expect(fixture.contexts).toEqual(['remote']);
});

test('administrator-managed Docker does not use caller PATH or context configuration', () => {
  const fixture = discovery();
  expect(resolveMacDocker(undefined, { DOCKER_CONTEXT: 'user-context' }, 0, fixture)).toEqual({
    binary: '/usr/local/bin/docker', pin: { binary: '/usr/local/bin/docker', host: 'unix:///var/run/docker.sock' },
  });
  expect(fixture.contexts).toEqual([]);
});

test('only caller-owned standard Homebrew paths allow admin-group directory writes', () => {
  let gid = 80, mode = 0o775, target = cellar;
  const paths = {
    resolve: () => target,
    stat(path: string) {
      const groupWritable = ['/opt/homebrew/bin', '/opt/homebrew/Cellar'].includes(path);
      return { uid: path.startsWith('/opt/homebrew') ? 501 : 0, gid, mode: groupWritable ? mode : 0o755,
        isFile: () => path === target, isDirectory: () => path !== target && path !== brew, isSymbolicLink: () => path === brew };
    },
  };
  expect(trustedMacDocker(brew, 501, paths)).toEqual({ binary: cellar, pin: brew });
  expect(() => trustedMacDocker(brew, 0, paths)).toThrow('not publicly writable');
  gid = 20;
  expect(() => trustedMacDocker(brew, 501, paths)).toThrow('not publicly writable');
  gid = 80; mode = 0o777;
  expect(() => trustedMacDocker(brew, 501, paths)).toThrow('not publicly writable');
  mode = 0o775; target = '/opt/homebrew/Cellar/other/1.0/bin/docker';
  expect(() => trustedMacDocker(brew, 501, paths)).toThrow('not publicly writable');
});

for (const [fixture, diagnosis] of [
  ['missing', 'Docker socket not found'],
  ['dangling symlink', 'Docker socket not found'],
  ['regular file', 'Not a Docker socket'],
]) {
  test(`native Docker preflight explains a ${fixture} socket path`, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oma-docker-'));
    const socket = join(dir, 'docker.sock');
    try {
      if (fixture === 'dangling symlink') await symlink(join(dir, 'missing.sock'), socket);
      if (fixture === 'regular file') await writeFile(socket, 'not a socket');
      // Use the configurable macOS socket in an isolated process so the fixture
      // never depends on (or uses) the host's real Docker socket, even on Linux.
      const child = Bun.spawnSync([process.execPath, '-e', `
        import { installedDocker } from './src/native-docker';
        Object.defineProperty(process, 'platform', { value: 'darwin' });
        try {
          installedDocker({ binary: '/usr/bin/true', host: 'unix://' + process.argv[1] }).verify('linux/amd64');
        } catch (error) {
          console.error(error.message);
          process.exitCode = 1;
        }
      `, socket], { cwd: join(import.meta.dir, '..'), stdout: 'pipe', stderr: 'pipe' });
      const stderr = child.stderr.toString();
      expect(child.exitCode).toBe(1);
      expect(stderr).toContain(`${diagnosis} at ${socket}.`);
      expect(stderr).toContain('Docker Engine with Compose v2');
      expect(stderr).toContain('start your local Docker VM');
      expect(stderr).not.toContain('ENOENT');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
}
