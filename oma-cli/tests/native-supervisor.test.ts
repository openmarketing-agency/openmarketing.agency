import { expect, test } from 'bun:test';
import { lstatSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createForegroundSupervisor } from '../src/foreground-supervisor';
import { queryAgentSupervisor, serveAgentSupervisor } from '../src/native-supervisor';

const empty = { gateway: 'inactive', kanban: 'inactive', workspace: 'inactive' } as const;

test('installed supervisor reports worker state, then shuts down over its private socket', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oma-agent-test-'));
  const path = join(dir, 'agent.sock');
  const supervisor = createForegroundSupervisor<'gateway'>({ stopTimeoutMs: 300 });
  let stop!: () => void;
  const stopping = new Promise<void>(resolve => { stop = resolve; });
  try {
    expect(await queryAgentSupervisor(path, 'status')).toBeNull();
    supervisor.start('gateway', { argv: ['/bin/sleep', '60'], cwd: dir, env: {} });
    const close = await serveAgentSupervisor(path, () => ({ version: '1.2.3', phase: 'ready',
      services: { ...empty, gateway: supervisor.state('gateway') }, credentialsChanged: false }), stop);
    try {
      expect(lstatSync(path).mode & 0o777).toBe(0o600);
      const reply = await queryAgentSupervisor(path, 'status');
      expect(reply).toMatchObject({ version: '1.2.3', phase: 'ready', services: { gateway: 'active' } });
      await queryAgentSupervisor(path, 'stop');
      await stopping;
      await supervisor.shutdown();
      expect(supervisor.state('gateway')).toBe('inactive');
    } finally { await close(); }
    expect(await queryAgentSupervisor(path, 'status')).toBeNull();
  } finally {
    await supervisor.shutdown();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('supervisor control refuses a substituted non-socket without modifying it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oma-agent-test-'));
  try {
    const path = join(dir, 'agent.sock');
    writeFileSync(path, 'do not unlink', { mode: 0o600 });
    await expect(queryAgentSupervisor(path, 'stop')).rejects.toThrow('Unsafe');
    expect(lstatSync(path).isFile()).toBe(true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
