import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createForegroundSupervisor } from '../src/foreground-supervisor';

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
    expect(supervisor.state('workspace')).toBe('failed');
  } finally { await supervisor.shutdown(); }
});
