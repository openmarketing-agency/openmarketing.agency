import { expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createForegroundSupervisor, WorkerFailure } from '../src/foreground-supervisor';

async function until(check: () => boolean) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await Bun.sleep(20);
  }
  throw new Error('Worker did not reach the expected state');
}

const contents = (path: string) => {
  try { return readFileSync(path, 'utf8'); } catch { return ''; }
};

test('foreground supervisor restarts a crash and stops its owned process group', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oma-supervisor-'));
  const starts = join(dir, 'starts');
  const stopped = join(dir, 'stopped');
  const supervisor = createForegroundSupervisor<'gateway'>({ retryDelayMs: 20, stopTimeoutMs: 300 });
  try {
    supervisor.start('gateway', { cwd: dir, env: {}, argv: ['/bin/sh', '-c',
      'if [ ! -e starts ]; then printf "crashed\\n" >> starts; exit 7; fi; trap \'printf stopped > stopped; exit 0\' TERM; printf "restarted\\n" >> starts; while :; do /bin/sleep 1; done'] });
    await until(() => contents(starts).includes('restarted'));
    expect(supervisor.state('gateway')).toBe('active');
    await supervisor.shutdown();
    expect(supervisor.state('gateway')).toBe('inactive');
    expect(contents(stopped)).toBe('stopped');
    expect(contents(starts)).toBe('crashed\nrestarted\n');
  } finally {
    await supervisor.shutdown();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('foreground supervisor reports exhaustion instead of restarting forever', async () => {
  const supervisor = createForegroundSupervisor<'workspace'>({ retries: 1, retryDelayMs: 10, stopTimeoutMs: 300 });
  try {
    supervisor.start('workspace', { cwd: '/', env: {}, argv: ['/bin/sh', '-c', 'exit 7'] });
    const failure = await Promise.race([supervisor.failure, Bun.sleep(1500).then(() => undefined)]);
    expect(failure?.message).toMatch(/workspace.*restart limit/i);
    expect(failure).toBeInstanceOf(WorkerFailure);
    expect(failure).toMatchObject({ worker: 'workspace', reason: 'restart_limit', exitCode: 7 });
    expect(supervisor.state('workspace')).toBe('failed');
  } finally { await supervisor.shutdown(); }
});

test('foreground supervisor attaches only the checked private input as a regular descriptor', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oma-supervisor-'));
  const path = join(dir, 'private-input');
  const linked = join(dir, 'link');
  const signal = join(dir, 'verified');
  const supervisor = createForegroundSupervisor<'workspace'>({ stopTimeoutMs: 300 });
  try {
    const spec = { cwd: dir, env: {}, argv: ['/bin/sh', '-c',
      'test -f /dev/fd/0 && test "$(wc -c </dev/fd/0)" -eq 64 || exit 1; printf verified > verified; exec /bin/sleep 60'] as const };
    const attachment = (path: string) => ({ ...spec, privateInput: { path, uid: process.geteuid!() } });
    writeFileSync(path, 'a'.repeat(64), { mode: 0o600 });
    symlinkSync(path, linked);
    expect(() => supervisor.start('workspace', attachment(linked))).toThrow();
    expect(() => supervisor.start('workspace', attachment(path))).toThrow('Unsafe OMA private worker input');
    chmodSync(path, 0o400);
    supervisor.start('workspace', attachment(path));
    await until(() => contents(signal) === 'verified');
    expect(supervisor.state('workspace')).toBe('active');
  } finally {
    await supervisor.shutdown();
    rmSync(dir, { recursive: true, force: true });
  }
});
