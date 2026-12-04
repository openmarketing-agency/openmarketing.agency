import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquireLock } from '../src/app-manager/core/lock';
import { operationLockDescriptors } from '../src/file-lock';
import { stackOperationRunning, withStackOperation } from '../src/stack-operation';

const stackLock = new URL('../src/stack-operation.ts', import.meta.url).pathname;
const docker = new URL('../src/docker.ts', import.meta.url).pathname;
const fileLock = new URL('../src/file-lock.ts', import.meta.url).pathname;

async function waitFor(check: () => boolean) {
  for (let attempts = 0; attempts < 200; attempts++) {
    if (check()) return;
    await Bun.sleep(20);
  }
  throw new Error('Timed out waiting for the lock fixture');
}

test('a native stack lock remains held by a Docker subprocess after its CLI is killed', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'oma-stack-lock-'));
  const fixture = join(cwd, 'cli.ts');
  writeFileSync(fixture, `
    import { withStackOperation } from ${JSON.stringify(stackLock)};
    import { run } from ${JSON.stringify(docker)};
    await withStackOperation(process.cwd(), () => run('/bin/sh', [
      '-c', 'printf "%s\\n" "$$" > ready; exec /bin/sleep 8',
    ]));
  `);
  const cli = Bun.spawn([process.execPath, fixture], { cwd, stderr: 'pipe' });
  const stderr = new Response(cli.stderr).text();
  let writer = 0;
  try {
    const ready = join(cwd, 'ready');
    await waitFor(() => existsSync(ready) && readFileSync(ready, 'utf8').trim() !== '');
    writer = Number(readFileSync(ready, 'utf8'));
    expect(writer).toBeGreaterThan(1);
    cli.kill('SIGKILL');
    await cli.exited;
    await expect(withStackOperation(cwd, () => {})).rejects.toThrow('Another OMA stack operation');

    process.kill(writer, 'SIGKILL');
    writer = 0;
    await waitFor(() => !stackOperationRunning(cwd));
    expect(await stderr).toBe('');
    expect(await withStackOperation(cwd, () => 'retried')).toBe('retried');
    expect(existsSync(join(cwd, '.operation'))).toBe(false);
  } finally {
    if (writer > 1) process.kill(writer, 'SIGKILL');
    if (cli.exitCode === null && cli.signalCode === null) cli.kill('SIGKILL');
    await cli.exited;
    rmSync(cwd, { recursive: true, force: true });
  }
}, 12_000);

test('a detached supervisor drops its inherited startup lock while it remains running', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'oma-supervisor-lock-'));
  const fixture = join(cwd, 'supervisor.ts');
  writeFileSync(fixture, `
    import { existsSync, writeFileSync } from 'node:fs';
    import { withStartupLocks } from ${JSON.stringify(fileLock)};
    await withStartupLocks(1, async ready => {
      while (!existsSync('finish-startup')) await Bun.sleep(20);
      ready();
      writeFileSync('ready', '');
      await Bun.sleep(8000);
    });
  `);
  try {
    const supervisor = await withStackOperation(cwd, () => Bun.spawn([process.execPath, fixture], {
      cwd, detached: true, stdio: ['ignore', 'ignore', 'inherit', ...operationLockDescriptors()],
    }));
    try {
      await expect(withStackOperation(cwd, () => {})).rejects.toThrow('Another OMA stack operation');
      writeFileSync(join(cwd, 'finish-startup'), '');
      await waitFor(() => existsSync(join(cwd, 'ready')));
      expect(supervisor.exitCode).toBeNull();
      expect(await withStackOperation(cwd, () => 'acquired')).toBe('acquired');
    } finally {
      if (supervisor.exitCode === null && supervisor.signalCode === null) supervisor.kill('SIGTERM');
      await supervisor.exited;
    }
  } finally { rmSync(cwd, { recursive: true, force: true }); }
}, 12_000);

test('concurrent Catalog retries recover a legacy lock only once and keep the winner exclusive', async () => {
  const home = mkdtempSync(join(tmpdir(), 'oma-catalog-lock-'));
  const lock = join(home, 'state', 'lock');
  const owner = { pid: process.pid, opId: 'new-owner', command: 'fixture', started_at: new Date().toISOString() };
  try {
    mkdirSync(lock, { mode: 0o700, recursive: true });
    writeFileSync(join(lock, 'owner.json'), JSON.stringify({ ...owner, pid: 2147483647 }), { mode: 0o600 });
    let recoveries = 0;
    const contenders = ['first', 'second'].map(opId => acquireLock(home, { ...owner, opId }, 0, () => { recoveries++; }));
    const results = await Promise.allSettled(contenders);
    const successful = results.filter(result => result.status === 'fulfilled');
    try {
      expect(successful).toHaveLength(1);
      expect(recoveries).toBe(1);
      expect(results.find(result => result.status === 'rejected')).toMatchObject({ reason: { code: 'LOCK_HELD' } });
      expect(JSON.parse(readFileSync(join(lock, 'owner.json'), 'utf8'))).toMatchObject({ pid: 1, kernel_owner_pid: process.pid });
      await expect(acquireLock(home, owner, 0)).rejects.toMatchObject({ code: 'LOCK_HELD', details: { owner: { pid: process.pid } } });
    } finally {
      for (const result of successful) await result.value();
    }
    const release = await acquireLock(home, owner, 0);
    await release();
    expect(existsSync(lock)).toBe(false);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
