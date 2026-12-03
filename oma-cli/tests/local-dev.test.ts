/** Exercises restart and cancellation of local development sessions with isolated sockets and child processes. */

import { expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { watchLocalCompose } from '../src/console-watch';

const cli = new URL('../src/cli.ts', import.meta.url).pathname;
const supported = ['darwin', 'linux'].includes(process.platform);

async function fixture<T>(use: (cwd: string) => Promise<T>) {
  const cwd = mkdtempSync(join(tmpdir(), 'od-'));
  try { return await use(cwd); }
  finally { rmSync(cwd, { recursive: true, force: true }); }
}

async function checkout(use: (cwd: string, lock: string) => Promise<void>) {
  await fixture(async cwd => {
    const oma = join(cwd, '.oma'), lock = join(oma, '.operation');
    mkdirSync(oma, { mode: 0o700 });
    mkdirSync(lock, { mode: 0o700 });
    mkdirSync(join(oma, 'console'), { mode: 0o700 });
    writeFileSync(join(oma, 'local-dev'), '1\n', { mode: 0o600 });
    mkdirSync(join(cwd, 'oma-console', 'scripts'), { recursive: true });
    writeFileSync(join(cwd, 'oma-console', 'scripts', 'compose-startup.cjs'), '');
    await use(cwd, lock);
  });
}

async function withControl(cwd: string, reply: (request: string) => string, use: () => Promise<void>) {
  const path = join(cwd, '.oma', 'supervisor.sock');
  const clients = new Set<Socket>();
  const server = createServer(socket => {
    clients.add(socket);
    socket.on('error', () => socket.destroy());
    socket.once('close', () => clients.delete(socket));
    let request = '';
    socket.on('data', chunk => {
      request += String(chunk);
      if (request.endsWith('\n')) socket.end(`${reply(request)}\n`);
    });
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, resolve);
    });
    chmodSync(path, 0o600);
    await use();
  } finally {
    for (const client of clients) client.destroy();
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

function spawnStart(cwd: string, command: 'dev' | 'dev-start') {
  // An isolated PATH prevents a mistaken duplicate start from reaching any real Docker daemon.
  const args = command === 'dev' ? ['dev', join(cwd, 'oma-console')] : [command];
  return Bun.spawn([process.execPath, cli, ...args], { cwd, env: { PATH: cwd }, stderr: 'pipe', stdout: 'ignore' });
}

async function start(cwd: string, command: 'dev' | 'dev-start') {
  const child = spawnStart(cwd, command);
  const [exitCode, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  return { exitCode, stderr };
}

test.skipIf(!supported || process.getuid?.() === 0)('neither checkout entry point starts a second stack alongside a legacy owner', async () => {
  await checkout(async (cwd, lock) => {
    const requests: string[] = [];
    await withControl(cwd, request => { requests.push(request); return 'ready'; }, async () => {
      const foreground = await start(cwd, 'dev');
      expect(foreground.exitCode, foreground.stderr).toBe(1);
      expect(foreground.stderr).toContain('Stop it with the previous CLI');
      const background = await start(cwd, 'dev-start');
      expect(background.exitCode, background.stderr).toBe(1);
      expect(background.stderr).toContain('Stop it with the previous CLI');
      expect(requests).toEqual([]);
      expect(existsSync(lock)).toBe(true);
    });
  });
});

test.skipIf(!supported || process.getuid?.() === 0)('a legacy checkout needs migration before it can start the native supervisor', async () => {
  await checkout(async (cwd, lock) => {
    const result = await start(cwd, 'dev');
    expect(result.exitCode, result.stderr).not.toBe(0);
    expect(result.stderr).toContain('Run make dev-install');
    expect(existsSync(lock)).toBe(true);
  });
});

async function until(check: () => boolean) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (check()) return;
    await Bun.sleep(20);
  }
  throw new Error('Fixture child did not reach the expected state.');
}

function killFixtureChild(pidFile: string) {
  if (!existsSync(pidFile)) return;
  const pid = Number(readFileSync(pidFile, 'utf8'));
  if (Number.isInteger(pid) && pid > 0) {
    try { process.kill(pid, 'SIGKILL'); } catch { /* The fixture child already exited. */ }
  }
}


test.skipIf(!supported)('cancelling Compose Watch stops a descendant that outlives its Docker leader', async () => {
  await fixture(async cwd => {
    const leader = join(cwd, 'leader.pid'), plugin = join(cwd, 'plugin.pid');
    writeFileSync(join(cwd, 'plugin.js'), `
      import { writeFileSync } from 'node:fs';
      process.on('SIGINT', async () => {
        writeFileSync('interrupted', 'yes');
        await Bun.sleep(2200);
        writeFileSync('watch-drained', 'yes');
        process.exit(0);
      });
      setInterval(() => {}, 1000);
      writeFileSync('plugin.pid', String(process.pid));
    `);
    const abort = new AbortController(), reason = new Error('stop Watch');
    const result = watchLocalCompose(['/bin/sh', '-c',
      'trap "exit 0" INT; "$1" ./plugin.js & printf "%s" "$$" > leader.pid; wait', 'watch', process.execPath],
    { cwd, env: {}, signal: abort.signal }).then(() => undefined, error => error);
    try {
      await until(() => existsSync(leader) && existsSync(plugin));
      abort.abort(reason);
      expect(await result).toBe(reason);
      expect(readFileSync(join(cwd, 'interrupted'), 'utf8')).toBe('yes');
      expect(readFileSync(join(cwd, 'watch-drained'), 'utf8')).toBe('yes');
      const pid = readFileSync(plugin, 'utf8');
      await until(() => {
        if (process.platform === 'linux') {
          try { return /^State:\s+Z\b/m.test(readFileSync(`/proc/${pid}/status`, 'utf8')); }
          catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true; throw error; }
        }
        const status = Bun.spawnSync(['ps', '-o', 'state=', '-p', pid], { stderr: 'ignore' });
        return status.exitCode !== 0 || status.stdout.toString().trim().startsWith('Z');
      });
    } finally {
      abort.abort(reason);
      for (const path of [plugin, leader]) killFixtureChild(path);
      await result;
    }
  });
}, 12_000);
