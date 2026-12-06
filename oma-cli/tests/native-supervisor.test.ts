import { expect, test } from 'bun:test';
import { lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createForegroundSupervisor } from '../src/foreground-supervisor';
import { queryAgentSupervisor, serveAgentSupervisor, supervisorEnv } from '../src/native-supervisor';

const empty = { gateway: 'inactive', kanban: 'inactive', workspace: 'inactive' } as const;

test('installed supervisor reports worker state, then shuts down over its private socket', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oma-agent-test-'));
  const path = join(dir, 'agent.sock');
  const supervisor = createForegroundSupervisor<'gateway'>();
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

test.skipIf(process.platform !== 'linux')('stop waits for the supervisor to close after a status poll is reset', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oma-agent-test-'));
  mkdirSync(join(dir, '.oma'), { mode: 0o700 });
  const supervisor = Bun.spawn(['python3', '-u', '-c', `
import json, os, select, socket

path = '.oma/agent.sock'
with socket.socket(socket.AF_UNIX) as listener:
    listener.settimeout(5)
    listener.bind(path)
    os.chmod(path, 0o600)
    listener.listen()
    print('ready')

    def reply(command, phase):
        client, _ = listener.accept()
        with client, client.makefile('rb') as source:
            client.settimeout(5)
            assert source.readline() == (command + '\\n').encode()
            status = dict(version='1.2.3', phase=phase, credentialsChanged=False,
                          services=dict(gateway='inactive', kanban='inactive', workspace='inactive'))
            client.sendall(json.dumps(status).encode())

    reply('status', 'ready')
    reply('stop', 'stopping')
    client, _ = listener.accept()
    with client:
        # Linux sends ECONNRESET when a Unix stream closes with unread data.
        assert select.select([client], [], [], 5)[0]
    reply('status', 'stopping')
    reply('status', 'stopping')
    os.unlink(path)
`], { cwd: dir, stdout: 'pipe', stderr: 'pipe' });
  const readiness = supervisor.stdout.getReader();
  try {
    expect(new TextDecoder().decode((await readiness.read()).value).trim()).toBe('ready');
    const modulePath = new URL('../src/native-supervisor.ts', import.meta.url).pathname;
    const stop = Bun.spawn([process.execPath, '-e', `await (await import(${JSON.stringify(modulePath)})).stopAgentSupervisor('1.2.3')`],
      { cwd: dir, stdout: 'pipe', stderr: 'pipe' });
    const [code, error] = await Promise.all([stop.exited, new Response(stop.stderr).text()]);
    expect(code, error).toBe(0);
    const [fixtureCode, fixtureError] = await Promise.all([supervisor.exited, new Response(supervisor.stderr).text()]);
    expect(fixtureCode, fixtureError).toBe(0);
  } finally {
    readiness.releaseLock();
    supervisor.kill();
    await supervisor.exited;
    rmSync(dir, { recursive: true, force: true });
  }
}, 10_000);

test('only the development supervisor lets single-arch apps run under emulation', () => {
  expect(supervisorEnv('dev').OMA_APPS_ALLOW_EMULATION).toBe('1');
  expect(supervisorEnv('1.4.0').OMA_APPS_ALLOW_EMULATION).toBeUndefined();
  expect(Object.keys(supervisorEnv('1.4.0')).sort()).toEqual(['HOME', 'LC_ALL', 'PATH']);
});
