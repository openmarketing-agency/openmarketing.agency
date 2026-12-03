import { expect, test } from 'bun:test';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
