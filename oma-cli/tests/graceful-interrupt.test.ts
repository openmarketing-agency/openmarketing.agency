import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const relay = new URL('../src/graceful-interrupt.ts', import.meta.url).pathname;

test.skipIf(!['darwin', 'linux'].includes(process.platform))('terminal-group signals cannot interrupt the lifecycle runner or its Docker subprocess', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'oma-relay-'));
  const fixture = join(cwd, 'fixture.ts');
  writeFileSync(fixture, `
    import { spawnSync } from 'node:child_process';
    import { writeFileSync } from 'node:fs';
    import { withGracefulInterrupt } from ${JSON.stringify(relay)};
    await withGracefulInterrupt([], async signal => {
      const stopping = new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
      writeFileSync('ready', '');
      await stopping;
      const done = spawnSync('/bin/sh', ['-c', 'touch draining; while [ ! -f allow-stop ]; do sleep .05; done']);
      if (done.status !== 0) throw new Error('shutdown subprocess was interrupted');
      writeFileSync('closed', '');
    });
  `);
  const child = Bun.spawn([process.execPath, fixture], { cwd, detached: true, stderr: 'pipe' });
  const stderr = new Response(child.stderr).text();
  const until = async (name: string) => {
    for (let i = 0; i < 200 && !existsSync(join(cwd, name)); i++) await Bun.sleep(20);
    expect(existsSync(join(cwd, name))).toBe(true);
  };
  try {
    await until('ready');
    process.kill(-child.pid, 'SIGINT');
    await until('draining');
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGINT'] as const) {
      process.kill(-child.pid, signal);
      await Bun.sleep(40);
    }
    expect(child.exitCode).toBeNull();
    expect(existsSync(join(cwd, 'closed'))).toBe(false);
    writeFileSync(join(cwd, 'allow-stop'), '');
    expect(await child.exited, await stderr).toBe(0);
    expect(existsSync(join(cwd, 'closed'))).toBe(true);
  } finally {
    writeFileSync(join(cwd, 'allow-stop'), '');
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await child.exited;
    rmSync(cwd, { recursive: true, force: true });
  }
}, 12_000);
