import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { linuxDockerHelp, resolveMacDocker, trustedMacDocker, unsupportedLinuxDocker } from '../src/native-docker';

const colima = 'unix:///Users/fixture/.colima/default/docker.sock';
const brew = '/opt/homebrew/bin/docker';
const cellar = '/opt/homebrew/Cellar/docker/29.10.0/bin/docker';
const desktopLink = '/usr/local/bin/docker';
const desktopBinary = '/Applications/Docker.app/Contents/Resources/bin/docker';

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

function desktopPaths({ binary = desktopBinary, bundleUid = 501, overrides = {} }: {
  binary?: string;
  bundleUid?: number;
  overrides?: Record<string, Partial<{ uid: number; gid: number; mode: number }>>;
} = {}) {
  return {
    resolve: (path: string) => path === desktopLink ? binary : path,
    stat(path: string) {
      return {
        uid: path.startsWith('/Applications/') ? bundleUid : 0,
        gid: path === '/Applications' ? 80 : 0,
        mode: path === '/Applications' ? 0o775 : 0o755,
        isFile: () => path === binary,
        isDirectory: () => path !== binary && path !== desktopLink,
        isSymbolicLink: () => path === desktopLink,
        ...overrides[path],
      };
    },
  };
}

test('caller-owned macOS stacks trust Docker Desktop and revalidate its canonical pin', () => {
  const paths = desktopPaths();
  const host = 'unix:///Users/fixture/.docker/run/docker.sock';
  const fixture = {
    locate: () => desktopLink,
    trust: (path: string, uid: number) => trustedMacDocker(path, uid, paths),
    socket: () => host,
  };
  const expected = { binary: desktopBinary, pin: { binary: desktopBinary, host } };
  const result = resolveMacDocker(undefined, {}, 501, fixture);
  expect(result).toEqual(expected);
  expect(resolveMacDocker(result.pin, {}, 501, fixture)).toEqual(expected);
});

test('administrator-managed macOS stacks still reject admin-group writes for Docker Desktop', () => {
  expect(() => trustedMacDocker(desktopLink, 0, desktopPaths({ bundleUid: 0 }))).toThrow('not publicly writable');
});

test('Docker Desktop trust requires the exact bundle path and safe ownership and permissions', () => {
  const unsafe = [
    desktopPaths({ binary: '/Applications/Other.app/Contents/Resources/bin/docker' }),
    desktopPaths({ overrides: { '/Applications': { uid: 501 } } }),
    desktopPaths({ overrides: { '/Applications': { gid: 20 } } }),
    desktopPaths({ overrides: { '/Applications': { mode: 0o777 } } }),
    desktopPaths({ overrides: { '/Applications/Docker.app': { mode: 0o775 } } }),
    desktopPaths({ overrides: { [desktopBinary]: { mode: 0o775 } } }),
    desktopPaths({ bundleUid: 502 }),
  ];
  for (const paths of unsafe) {
    expect(() => trustedMacDocker(desktopLink, 501, paths)).toThrow('not publicly writable');
  }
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

test.each([
  [{ DOCKER_CONTEXT: 'desktop-linux' }, 'Docker Desktop for Linux is not supported'],
  [{ DOCKER_HOST: 'unix:///home/owner/.docker/desktop/docker.sock' }, 'Docker Desktop for Linux is not supported'],
  [{ DOCKER_CONTEXT: 'rootless' }, 'Rootless Docker is not supported'],
  [{ DOCKER_HOST: 'unix:///tmp/xdg/docker.sock' }, 'Rootless Docker is not supported'],
  [{ DOCKER_HOST: 'tcp://remote.example.test:2375' }, undefined],
] as const)('Linux preflight rejects Docker override %p', (override, diagnosis) => {
  const child = Bun.spawnSync([process.execPath, '-e', `
    import { installedDocker } from './src/native-docker';
    Object.defineProperty(process, 'platform', { value: 'linux' });
    installedDocker().verify('linux/amd64');
  `], {
    cwd: join(import.meta.dir, '..'),
    env: { HOME: '/home/owner', XDG_RUNTIME_DIR: '/tmp/xdg', ...override },
    stdout: 'pipe', stderr: 'pipe',
  });
  const stderr = child.stderr.toString();
  expect(child.exitCode).toBe(1);
  expect(stderr).toContain('Native OMA requires the local rootful Docker socket');
  expect(stderr).toContain('Unset DOCKER_HOST and DOCKER_CONTEXT');
  if (diagnosis) expect(stderr).toContain(diagnosis);
  else {
    expect(stderr).not.toContain('Docker Desktop for Linux is not supported');
    expect(stderr).not.toContain('Rootless Docker is not supported');
  }
});

describe('unsupported Linux Docker setups get a specific diagnosis', () => {
  const host = (paths: string[], files: Record<string, string> = {}, env: NodeJS.ProcessEnv = { HOME: '/home/owner' }) => ({
    exists: (path: string) => paths.includes(path), read: (path: string) => files[path], env, uid: 1000,
  });
  test.each([
    [['/snap/bin/docker'], {}, 'Snap-packaged Docker', 'sudo snap remove docker'],
    [['/var/snap/docker'], {}, 'Found /var/snap/docker', 'snap list docker'],
    [['/var/snap/docker', '/run/user/1000/docker.sock'], {}, 'Rootless Docker', '/var/run/docker.sock'],
    [['/var/snap/docker', '/home/owner/.docker/desktop/docker.sock'], {}, 'Docker Desktop for Linux', 'docker context use default'],
    [['/home/owner/.docker/desktop/docker.sock'], {}, 'Docker Desktop for Linux', 'docker context use default'],
    [[], { '/home/owner/.docker/config.json': '{"auths":{},"currentContext": "desktop-linux"}' }, 'Docker Desktop for Linux', 'docker context use default'],
    [['/run/user/1000/docker.sock'], {}, 'Rootless Docker', '/var/run/docker.sock'],
    [['/usr/bin/podman'], {}, 'Podman is not supported', 'Docker-compatible socket'],
  ] as const)('%p', (paths, files, kind, hint) => {
    const fake = host([...paths], { ...files });
    expect(unsupportedLinuxDocker(fake)).toContain(kind);
    expect(unsupportedLinuxDocker(fake)).toContain(hint);
    expect(linuxDockerHelp(fake)).toContain('https://docs.docker.com/engine/install/');
  });

  test('rootless detection follows XDG_RUNTIME_DIR', () => {
    expect(unsupportedLinuxDocker(host(['/tmp/xdg/docker.sock'], {}, { HOME: '/home/owner', XDG_RUNTIME_DIR: '/tmp/xdg' }))).toContain('Rootless');
  });

  test('a plain host with no Docker only gets install guidance', () => {
    expect(unsupportedLinuxDocker(host([]))).toBeUndefined();
    expect(linuxDockerHelp(host([]))).toStartWith('Install Docker Engine');
  });
});
