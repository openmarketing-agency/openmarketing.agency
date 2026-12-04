import { expect, spyOn, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '../src/app-manager/core/context';
import { Manifest } from '../src/app-manager/schemas';
import { runCliHostingChange } from '../src/hosting-command';
import { createHostingSettingsControl, type HostingChangeResult } from '../src/hosting-settings';
import { queueHostingApply, readHostingApplyState, runQueuedHostingApply, type HostingApplyInput, type HostingLifecycleVerb } from '../src/hosting-settings-apply';
import { nativeDeploymentSettings } from '../src/native-compose';
import { withProgressOutput } from '../src/progress';
import * as connector from '../src/managed-tunnel-connector';
import { managedConnectorStatePath } from '../src/managed-tunnel-peer';

const previous = '# Before\r\n{}\r\n';
const next = 'console:\n  url: http://localhost:3001\nports:\n  console: 3001\n';
const local = { previous, next, mode: 'local', consoleUrl: 'http://localhost:3001' } as const;
const publicUrl = 'https://console.example.test';
const direct = { previous, next: `console:\n  url: ${publicUrl}\n  registrationEnabled: false\ningress:\n  mode: direct\n  acmeEmail: admin@example.test\n`,
  mode: 'direct', consoleUrl: publicUrl } as const;

function fixture(staged = next) {
  const dir = mkdtempSync(join(tmpdir(), 'oma-hosting-apply-'));
  const oma = join(dir, '.oma'), lock = join(oma, '.operation'), config = join(oma, 'config.yaml');
  mkdirSync(oma, { mode: 0o710 });
  writeFileSync(config, staged, { mode: 0o600 });
  const hold = () => mkdirSync(lock, { mode: 0o700 });
  const release = () => rmdirSync(lock);
  const enqueue = async (input: HostingApplyInput = local) => {
    hold();
    try { await queueHostingApply(dir, input, { launch: async () => {} }); }
    finally { release(); }
  };
  return { dir, oma, lock, config, hold, release, enqueue, close: () => rmSync(dir, { recursive: true, force: true }) };
}

test('failed local activation restores the exact prior operator file and restarts private recovery', async () => {
  const f = fixture();
  const calls: [HostingLifecycleVerb, string][] = [];
  try {
    await f.enqueue();
    await runQueuedHostingApply(f.dir, { responseGraceMs: 0, async lifecycle(verb) {
      calls.push([verb, readFileSync(f.config, 'utf8')]);
      if (verb === 'start' && calls.length === 3) throw new Error('some private subprocess output');
    } });
    expect(calls).toEqual([['stop', next], ['setup', next], ['start', next],
      ['stop', previous], ['setup', previous], ['start', previous]]);
    expect(readFileSync(f.config, 'utf8')).toBe(previous);
    expect(readHostingApplyState(f.dir)).toEqual({ state: 'failed', message: 'Hosting apply failed. The previous settings and local Console were restored.' });
    expect(readFileSync(join(f.oma, 'hosting-apply.json'), 'utf8')).not.toContain('some private subprocess output');
  } finally { f.close(); }
});

test.each([false, true])('connector retirement replays without restarting the ready replacement (cleanup failure: %s)', async fail => {
  const f = fixture();
  const owner = '26fe06fb-4532-42b1-b20e-b346722574b4';
  const old = `console: {url: ${publicUrl}, registrationEnabled: false}\ningress: {mode: tunnel}\n`;
  const journal = join(f.oma, 'hosting-apply.json');
  const disable = spyOn(connector, 'disableManagedConnector').mockImplementation(async () => {
    if (fail) throw new Error('synthetic Docker failure');
  });
  try {
    mkdirSync(join(f.oma, 'managed-tunnel'), { mode: 0o700 });
    writeFileSync(managedConnectorStatePath(f.oma), JSON.stringify({ version: 1, mode: 'own', owner, activation: 'active',
      enabled: true, consoleUrl: publicUrl, peer: '10.4.5.10' }), { mode: 0o600 });
    await f.enqueue({ ...local, previous: old, ownConnectorToDisable: owner });
    // Simulate interruption after the worker proved the replacement ready.
    writeFileSync(journal, JSON.stringify({ ...JSON.parse(readFileSync(journal, 'utf8')), phase: 'retiring' }));
    const calls: HostingLifecycleVerb[] = [];
    await runQueuedHostingApply(f.dir, { responseGraceMs: 0, docker: () => ({}), async lifecycle(verb) { calls.push(verb); } });
    expect(calls).toEqual([]);
    expect(disable.mock.calls).toEqual([[f.oma, {}, owner]]);
    expect(readFileSync(f.config, 'utf8')).toBe(next);
    expect(readHostingApplyState(f.dir)).toMatchObject(fail
      ? { state: 'failed', message: expect.stringContaining('replacement hosting mode is locally ready') } : { state: 'live' });
  } finally { disable.mockRestore(); f.close(); }
});

test('a failed rollback keeps enough private state for a later retry without restaging the candidate', async () => {
  const f = fixture();
  try {
    await f.enqueue({ ...local, previous: '', previousExisted: false });
    await runQueuedHostingApply(f.dir, { responseGraceMs: 0, async lifecycle(verb) {
      if (verb === 'setup') throw new Error('temporary fixture failure');
    } });
    expect(readHostingApplyState(f.dir)).toMatchObject({ state: 'failed', message: expect.stringContaining('could not restore') });
    expect(existsSync(f.config)).toBe(false);
    const calls: HostingLifecycleVerb[] = [];
    await runQueuedHostingApply(f.dir, { responseGraceMs: 0, async lifecycle(verb) {
      expect(existsSync(f.config)).toBe(false);
      calls.push(verb);
    } });
    expect(calls).toEqual(['stop', 'setup', 'start']);
    expect(readHostingApplyState(f.dir)).toMatchObject({ state: 'failed', message: expect.stringContaining('were restored') });
  } finally { f.close(); }
});

test('rollback does not overwrite operator settings edited outside the worker', async () => {
  const f = fixture();
  const edited = '# An independent operator edit\n{}\n';
  try {
    await f.enqueue();
    const calls: HostingLifecycleVerb[] = [];
    await runQueuedHostingApply(f.dir, { responseGraceMs: 0, async lifecycle(verb) {
      calls.push(verb);
      writeFileSync(f.config, edited);
      throw new Error('fixture failure after independent operator edit');
    } });
    expect(calls).toEqual(['stop']);
    expect(readFileSync(f.config, 'utf8')).toBe(edited);
    expect(readHostingApplyState(f.dir)).toMatchObject({ state: 'failed' });
  } finally { f.close(); }
});

test.each(['oma-native-stack.json', 'native-install.json'])('activation refuses changes to %s even with the staged settings unchanged', async name => {
  const f = fixture();
  const manifest = join(f.oma, name);
  try {
    writeFileSync(manifest, '{"version":"1.0.0"}', { mode: 0o600 });
    await f.enqueue();
    writeFileSync(manifest, '{"version":"2.0.0"}');
    const calls: HostingLifecycleVerb[] = [];
    await runQueuedHostingApply(f.dir, { responseGraceMs: 0, async lifecycle(verb) { calls.push(verb); } });
    expect(calls).toEqual([]);
    expect(readFileSync(f.config, 'utf8')).toBe(next);
    expect(readHostingApplyState(f.dir)).toMatchObject({ state: 'failed', message: expect.stringContaining('changed before activation') });
  } finally { f.close(); }
});

test('an old successfully applied private config does not verify a subsequent manual public config', async () => {
  const f = fixture();
  try {
    await f.enqueue();
    await runQueuedHostingApply(f.dir, { responseGraceMs: 0, async lifecycle() {} });
    expect(readHostingApplyState(f.dir)).toEqual({ state: 'live' });
    writeFileSync(f.config, direct.next);
    expect(readHostingApplyState(f.dir)).toBeUndefined();
  } finally { f.close(); }
});

test('successful public activation remains pending until HTTPS is verified by an operator', async () => {
  const f = fixture(direct.next);
  try {
    await f.enqueue(direct);
    const order: string[] = [];
    await runQueuedHostingApply(f.dir, { responseGraceMs: 0, preflight(settings) {
      expect(settings.console.OMA_APP_URL).toBe(publicUrl);
      order.push('preflight');
    }, async lifecycle(verb) { order.push(verb); } });
    expect(order).toEqual(['preflight', 'stop', 'setup', 'start']);
    expect(readHostingApplyState(f.dir)).toEqual({ state: 'pending',
      message: 'Local Console is ready. Verify HTTPS from an external network; public HTTPS has not been checked.' });
    expect(readFileSync(f.config, 'utf8')).toBe(direct.next);
  } finally { f.close(); }
});

test('CLI apply shows progress and waits for the Public HTTP worker, not external verification', async () => {
  const f = fixture(previous);
  const starting = Promise.withResolvers<void>(), ready = Promise.withResolvers<void>();
  const stdout = spyOn(console, 'log').mockImplementation(() => {});
  const ipUrl = 'http://192.0.2.20';
  let worker: Promise<void> | undefined;
  let applied: Promise<unknown> | undefined;
  try {
    chmodSync(f.oma, 0o700);
    const control = createHostingSettingsControl(f.dir, { running: nativeDeploymentSettings(f.dir), allowPublicHttp: true,
      hasOwner: () => true, activate: input => queueHostingApply(f.dir, input, { async launch() {
        worker = runQueuedHostingApply(f.dir, { responseGraceMs: 0, async lifecycle(verb) {
          if (verb === 'start') { starting.resolve(); await ready.promise; }
        } });
      } }) });
    const readStatus = () => createHostingSettingsControl(f.dir, { running: nativeDeploymentSettings(f.dir) }).status();
    let finished = false;
    applied = runCliHostingChange(f.dir, { action: 'apply', mode: 'public-http', consoleUrl: ipUrl }, control, { readStatus, pollMs: 5 })
      .finally(() => { finished = true; });
    await Promise.race([starting.promise, applied]);
    expect(finished).toBe(false);
    expect(stdout.mock.calls.flat().join('\n')).toMatch(/Applying hosting/i);
    expect(readHostingApplyState(f.dir)).toEqual({ state: 'applying' });
    ready.resolve();
    expect(await applied).toMatchObject({ mode: 'public-http', consoleUrl: ipUrl, applied: true, publicAccess: 'unconfirmed',
      httpPort: 80, recoveryPort: 3000, transition: { state: 'pending', message: expect.stringContaining('HTTP listener are ready') },
      appDomains: [], dnsRequired: false });
  } finally {
    ready.resolve();
    await Promise.allSettled([worker, applied]);
    stdout.mockRestore();
    f.close();
  }
});

test('CLI apply in JSON mode reports rollback or a bounded wait without emitting text progress', async () => {
  const f = fixture(direct.next);
  const stdout = spyOn(console, 'log').mockImplementation(() => {});
  const control = { change: async (): Promise<HostingChangeResult> => ({ mode: 'direct', consoleUrl: publicUrl, applied: false,
    managed: false, appDomains: [], dnsRequired: true, transition: { state: 'applying' } }) };
  const input = { action: 'apply', mode: 'direct' } as const;
  try {
    await f.enqueue(direct);
    await expect(withProgressOutput(true, () => runCliHostingChange(f.dir, input, control, { pollMs: 1, timeoutMs: 10 })))
      .rejects.toThrow(/timed out.*oma hosting status/i);
    expect(readHostingApplyState(f.dir)).toEqual({ state: 'applying' });
    let starts = 0;
    await runQueuedHostingApply(f.dir, { responseGraceMs: 0, async lifecycle(verb) {
      if (verb === 'start' && starts++ === 0) throw new Error('test failure');
    } });
    await expect(withProgressOutput(true, () => runCliHostingChange(f.dir, input, control)))
      .rejects.toThrow('The previous settings and local Console were restored.');
    expect(stdout).not.toHaveBeenCalled();
  } finally { stdout.mockRestore(); f.close(); }
});

test('local readiness does not commit hosting when the post-start connector check fails', async () => {
  const f = fixture(direct.next);
  const calls: string[] = [];
  try {
    await f.enqueue(direct);
    await runQueuedHostingApply(f.dir, { responseGraceMs: 0, async lifecycle(verb) { calls.push(verb); }, verify(mode) {
      expect(mode).toBe('direct');
      calls.push('verify');
      throw new Error('Fixture readiness check did not pass');
    } });
    expect(calls).toEqual(['stop', 'setup', 'start', 'verify', 'stop', 'setup', 'start']);
    expect(readFileSync(f.config, 'utf8')).toBe(previous);
    expect(readHostingApplyState(f.dir)).toMatchObject({ state: 'failed' });
  } finally { f.close(); }
});

test('a catalog alias claimed after queuing prevents any service disruption', async () => {
  const f = fixture(direct.next);
  const calls: HostingLifecycleVerb[] = [];
  try {
    await f.enqueue(direct);
    const home = join(f.oma, 'catalog-apps');
    mkdirSync(home, { mode: 0o700 });
    const ctx = new Context({ home, quiet: true });
    await ctx.saveConfig({ instance_id: 'inst_hosting', base_domain: 'example.test',
      ingress: { http_port: 18080, https_port: 18443, private_port: 18090, tls: 'off', acme_email: null },
      channel: 'pinned', release_url: 'https://example.test', updates: 'off',
      backup: { repository: null, policy: 'self-managed', nightly_window: '01:00-05:00' }, heartbeat: { url: null } });
    const id = 'fixture-app', hook = { service: id, script: 'hooks/verify.sh' };
    await ctx.saveApp({ id, version: '1', catalog: 'fixture', fingerprint: 'fixture',
      manifest: Manifest.parse({ id, name: id, version: '1', description: '', main_service: id,
        resources: { memory_mb: 0, disk_mb: 0 }, routes: [{ service: id, name: 'web', host: '{appId}.{base_domain}', port: 8080 }],
        hooks: { setup: hook, verify: hook } }), desired_state: 'running', state: 'running', links: {},
      domains: { web: [new URL(publicUrl).hostname] }, outputs: [], installed_at: '', updated_at: '', last_verify: null, last_backup: null });
    await runQueuedHostingApply(f.dir, { responseGraceMs: 0, async lifecycle(verb) { calls.push(verb); } });
    expect(calls).toEqual([]);
    expect(readFileSync(f.config, 'utf8')).toBe(previous);
    expect(readHostingApplyState(f.dir)).toMatchObject({ state: 'failed' });
  } finally { f.close(); }
});

test('queued local activation waits for staging to release the native operation lock', async () => {
  const f = fixture();
  const calls: HostingLifecycleVerb[] = [];
  try {
    expect(readHostingApplyState(f.dir)).toBeUndefined();
    f.hold();
    await queueHostingApply(f.dir, local, { launch: async () => {} });
    const worker = runQueuedHostingApply(f.dir, { responseGraceMs: 0, async lifecycle(verb) {
      expect(existsSync(f.lock)).toBe(true);
      calls.push(verb);
    } });
    await Bun.sleep(30);
    expect(readHostingApplyState(f.dir)).toMatchObject({ state: 'applying' });
    expect(calls).toEqual([]);
    await expect(queueHostingApply(f.dir, local, { launch: async () => { throw new Error('duplicate ran'); } })).rejects.toThrow('already queued');
    f.release();
    await worker;
    expect(calls).toEqual(['stop', 'setup', 'start']);
    expect(readHostingApplyState(f.dir)).toEqual({ state: 'live' });
    expect(existsSync(f.lock)).toBe(false);
  } finally { f.close(); }
});

test('recovery resumes after an interrupted worker without clearing another operation lock', async () => {
  const f = fixture();
  let child: ReturnType<typeof Bun.spawn> | undefined;
  try {
    await f.enqueue();
    const entry = join(f.dir, 'interrupted.ts');
    writeFileSync(entry, `import { writeFileSync } from 'node:fs';
import { runQueuedHostingApply } from ${JSON.stringify(join(import.meta.dir, '../src/hosting-settings-apply.ts'))};
await runQueuedHostingApply(process.cwd(), { responseGraceMs: 0, async lifecycle() {
  writeFileSync('.oma/interrupted', 'in lifecycle');
  await Bun.sleep(5000);
} });`);
    child = Bun.spawn([process.execPath, entry], { cwd: f.dir, stdout: 'ignore', stderr: 'inherit' });
    const deadline = performance.now() + 2000;
    while (!existsSync(join(f.oma, 'interrupted')) && performance.now() < deadline) await Bun.sleep(20);
    expect(existsSync(join(f.oma, 'interrupted'))).toBe(true);
    child.kill('SIGKILL');
    await child.exited;
    await runQueuedHostingApply(f.dir, { responseGraceMs: 0, lockTimeoutMs: 100, async lifecycle() {} });
    expect(readHostingApplyState(f.dir)).toEqual({ state: 'live' });
    expect(existsSync(f.lock)).toBe(false);
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await child.exited; }
    f.close();
  }
});

test.each([['Bun source', false], ['compiled executable', true]] as const)('a detached %s worker applies after the queuing process exits', async (_, compiled) => {
  const f = fixture();
  try {
    const entry = join(f.dir, 'fixture entry.ts');
    writeFileSync(entry, `import { mkdirSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs';
import { queueHostingApply, runQueuedHostingApply } from ${JSON.stringify(join(import.meta.dir, '../src/hosting-settings-apply.ts'))};
if (process.argv[2] === '_hosting-apply') {
  await runQueuedHostingApply(process.cwd(), { responseGraceMs: 0, async lifecycle(verb) {
    const parent = Number(readFileSync('.oma/launcher', 'utf8'));
    const deadline = performance.now() + 2000;
    for (;;) {
      try { process.kill(parent, 0); } catch (error) { if (error.code === 'ESRCH') break; throw error; }
      if (performance.now() >= deadline) throw new Error('Launcher is still running');
      await Bun.sleep(10);
    }
    writeFileSync('.oma/transcript', verb + '\\n', { flag: 'a' });
  } });
} else {
  writeFileSync('.oma/launcher', String(process.pid));
  mkdirSync('.oma/.operation', { mode: 0o700 });
  try { await queueHostingApply(process.cwd(), ${JSON.stringify(local)}); }
  finally { rmdirSync('.oma/.operation'); }
}`);
    const executable = join(f.dir, 'compiled-fixture');
    if (compiled) {
      const build = Bun.spawn([process.execPath, 'build', '--compile', entry, '--outfile', executable],
        { cwd: f.dir, stdout: 'ignore', stderr: 'inherit' });
      expect(await build.exited).toBe(0);
    }
    const launcher = Bun.spawn(compiled ? [executable] : [process.execPath, entry], { cwd: f.dir, stdout: 'ignore', stderr: 'inherit' });
    expect(await launcher.exited).toBe(0);
    const deadline = performance.now() + 3000;
    while (readHostingApplyState(f.dir)?.state === 'applying' && performance.now() < deadline) await Bun.sleep(25);
    expect(readHostingApplyState(f.dir)).toEqual({ state: 'live' });
    expect(readFileSync(join(f.oma, 'transcript'), 'utf8')).toBe('stop\nsetup\nstart\n');
    const journal = join(f.oma, 'hosting-apply.json');
    expect(statSync(journal).mode & 0o777).toBe(0o600);
    expect(readFileSync(journal, 'utf8')).not.toContain('Before');
  } finally { f.close(); }
}, 15_000);