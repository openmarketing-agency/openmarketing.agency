import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { devDockerOptions, devOperationIdentity, readDevReadySettings as localDevHostingSettings, runDevSession, withDevOperation } from './fixtures/legacy-dev/dev-session';
import { queryDevSupervisor, requestDevDocker, requestDevHostingLifecycle, type DevLifecycleVerb } from './fixtures/legacy-dev/dev-control';
import { createHostingSettingsControl } from '../src/hosting-settings';
import { queueHostingApply, runQueuedHostingApply } from '../src/hosting-settings-apply';
import { startNativeAppManager } from '../src/native-app-manager';
import { nativeDeploymentSettings } from '../src/native-compose';

const skipped = !['darwin', 'linux'].includes(process.platform) || process.geteuid?.() === 0;

// Retain the previous checkout transport regression fixtures. The native CLI
// refuses an active legacy owner; new installs use tests/dev-runtime-parity.
async function localDevHostingReady(directory: string) {
  try { localDevHostingSettings(directory); } catch { return false; }
  return await queryDevSupervisor('status', directory) === 'ready';
}
const localDevHostingDocker = async (directory: string) => devDockerOptions(await requestDevDocker(directory));
async function localDevHostingLifecycle(directory: string, verb: DevLifecycleVerb) {
  await requestDevHostingLifecycle(directory, verb, devOperationIdentity(directory));
}

async function fixture(use: (cwd: string, oma: string) => Promise<void>) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'od-'))), oma = join(cwd, '.oma');
  try {
    for (const path of ['.oma', '.oma/console', '.oma/agent', '.oma/agent-runtime', '.oma/agent-runtime/releases',
      '.oma/agent-runtime/releases/dev', 'oma-agent', 'oma-agent/scripts', 'oma-agent/scripts/bundles', 'oma', 'oma-console', 'oma-console/scripts']) {
      mkdirSync(join(cwd, path), { mode: 0o700 });
    }
    for (const path of ['oma-agent/scripts/bundles/native.py', 'oma/pyproject.toml', 'oma-console/scripts/compose-startup.cjs',
      '.oma/agent-runtime/releases/dev/manifest.json']) writeFileSync(join(cwd, path), '{}', { mode: 0o600 });
    writeFileSync(join(oma, 'local-dev'), '1\n', { mode: 0o600 });
    await use(cwd, oma);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
}

async function until(ready: () => boolean) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (ready()) return;
    await Bun.sleep(10);
  }
  throw new Error('Dev session did not reach the expected state.');
}

test.skipIf(skipped)('Hosting restarts the same dev owner under a short-lived operation lock', async () => {
  await fixture(async (cwd, oma) => {
    const socket = join(cwd, 'docker.sock');
    const daemon = createServer();
    await new Promise<void>(resolve => daemon.listen(socket, resolve));
    const calls: string[] = [];
    const session = runDevSession(cwd, {
      async prepareDocker() { return { binary: '/bin/sh', host: `unix://${socket}`, home: cwd }; },
      async setup() { calls.push('setup'); },
      start() {
        const settings = nativeDeploymentSettings(cwd);
        calls.push(`start ${settings.console.OMA_APP_URL}`);
        return { applied: Promise.resolve(settings), async stop() { calls.push('stop'); } };
      },
    });
    try {
      await until(() => calls.length === 1 && !existsSync(join(oma, '.operation')));
      const previous = localDevHostingSettings(cwd);
      expect(previous.console.OMA_APP_URL).toBe('http://localhost:3000');
      writeFileSync(join(oma, 'config.yaml'), 'console:\n  url: http://127.0.0.1:3000\n', { mode: 0o600 });
      expect(localDevHostingSettings(cwd)).toEqual(previous);
      await expect(localDevHostingLifecycle(cwd, 'stop')).rejects.toThrow('.operation');
      await withDevOperation(cwd, async () => {
        await localDevHostingLifecycle(cwd, 'stop');
        await localDevHostingLifecycle(cwd, 'stop');
        expect(() => localDevHostingSettings(cwd)).toThrow('ready');
        expect(await localDevHostingDocker(cwd)).toEqual({ dockerBinary: '/bin/sh', dockerEnv: {
          HOME: cwd, LC_ALL: 'C', PATH: '/usr/local/bin:/usr/bin:/bin', DOCKER_HOST: `unix://${socket}`,
        } });
        await localDevHostingLifecycle(cwd, 'setup');
        await localDevHostingLifecycle(cwd, 'start');
        expect(localDevHostingSettings(cwd).console.OMA_APP_URL).toBe('http://127.0.0.1:3000');
      });
      expect(await queryDevSupervisor('status', cwd)).toBe('ready');
      expect(calls).toEqual(['start http://localhost:3000', 'stop', 'setup', 'start http://127.0.0.1:3000']);
    } finally {
      await queryDevSupervisor('stop', cwd);
      await session;
      daemon.close();
    }
    expect(() => localDevHostingSettings(cwd)).toThrow('ready');
  });
});

test.skipIf(skipped)('the dev Hosting bridge reports exact private rollback after a journaled restart', async () => {
  await fixture(async (cwd, oma) => {
    const config = join(oma, 'config.yaml'), previous = '# prior private settings\r\n{}\r\n';
    writeFileSync(config, previous, { mode: 0o600 });
    const operatorKey = 'a'.repeat(64), credentials = { operatorKey, inventoryKey: 'b'.repeat(64),
      provisionKey: 'c'.repeat(64), workspaceKey: 'd'.repeat(64), incidentKey: 'e'.repeat(64) };
    const caller = async (port: number, body?: object) => {
      const client = Bun.spawn(['/usr/bin/curl', '--disable', '--noproxy', '*', '--silent', '--show-error', '--max-time', '3',
        '--header', `Authorization: Bearer ${operatorKey}`, '--header', 'Content-Type: application/json',
        ...(body ? ['--data', JSON.stringify(body)] : []), `http://127.0.0.1:${port}/console/hosting`], { stdout: 'pipe' });
      const reply = await new Response(client.stdout).json();
      expect(await client.exited).toBe(0);
      return reply;
    };
    const ports: number[] = [], calls: string[] = [];
    let launches = 0;
    const session = runDevSession(cwd, {
      async prepareDocker() { return { binary: '/bin/sh', host: `unix://${join(cwd, 'unused.sock')}`, home: cwd }; },
      async setup() { calls.push('setup'); },
      start(_pin, { ready }) {
        const settings = nativeDeploymentSettings(cwd), url = settings.console.OMA_APP_URL;
        calls.push(`start ${url}`);
        if (url !== 'http://localhost:3000') return {
          applied: Promise.reject(new Error('fixture Console readiness failure')),
          async stop() { calls.push('cleanup failed start'); },
        };
        const hosting = createHostingSettingsControl(cwd, { running: settings, ready, hasOwner: async () => true,
          activate: transition => queueHostingApply(cwd, transition, { launch: async () => { launches++; } }) });
        const bridge = startNativeAppManager({ oma, ports: { appManager: 0, workspace: 18643 }, credentials, hosting });
        ports.push(bridge.port);
        return { applied: Promise.resolve(settings), async stop() { calls.push('stop'); await bridge.close(); } };
      },
    });
    try {
      await until(() => ports.length === 1 && !existsSync(join(oma, '.operation')));
      expect(await localDevHostingReady(cwd)).toBe(true);
      const candidate = { mode: 'direct', consoleUrl: 'https://unreachable.example.test', acmeEmail: 'ops@example.test' };
      expect(await caller(ports[0], { action: 'plan', ...candidate })).toMatchObject({ applied: false, mode: 'direct' });
      expect(readFileSync(config, 'utf8')).toBe(previous);
      expect(await caller(ports[0], { action: 'apply', ...candidate })).toMatchObject({ transition: { state: 'applying' } });
      expect(launches).toBe(1);
      await runQueuedHostingApply(cwd, { responseGraceMs: 0, lifecycle: verb => localDevHostingLifecycle(cwd, verb) });
      expect(ports).toHaveLength(2);
      expect(calls).toEqual(['start http://localhost:3000', 'stop', 'setup', 'start https://unreachable.example.test',
        'cleanup failed start', 'setup', 'start http://localhost:3000']);
      expect(readFileSync(config, 'utf8')).toBe(previous);
      expect(localDevHostingSettings(cwd).console.OMA_APP_URL).toBe('http://localhost:3000');
      expect(await caller(ports[1])).toMatchObject({ mode: 'local', applied: true,
        transition: { state: 'failed', message: expect.stringContaining('were restored') } });
    } finally {
      await queryDevSupervisor('stop', cwd);
      await session;
    }
  });
});

test.skipIf(skipped)('a dev startup cannot publish ready after its Hosting operation lock is replaced', async () => {
  await fixture(async (cwd, oma) => {
    const lock = join(oma, '.operation'), stale = join(oma, 'stale-operation');
    const release = Promise.withResolvers<void>();
    let starts = 0;
    const session = runDevSession(cwd, {
      async prepareDocker() { return { binary: '/bin/sh', host: `unix://${join(cwd, 'unused.sock')}`, home: cwd }; },
      async setup() {},
      start() {
        const settings = nativeDeploymentSettings(cwd);
        return { applied: ++starts === 1 ? Promise.resolve(settings) : release.promise.then(() => settings), async stop() {} };
      },
    });
    try {
      await until(() => starts === 1 && !existsSync(lock));
      mkdirSync(lock, { mode: 0o700 });
      await localDevHostingLifecycle(cwd, 'stop');
      const pending = localDevHostingLifecycle(cwd, 'start');
      await until(() => starts === 2);
      renameSync(lock, stale);
      mkdirSync(lock, { mode: 0o700 });
      release.resolve();
      await expect(pending).rejects.toThrow('Hosting operation failed');
      expect(await localDevHostingReady(cwd)).toBe(false);
    } finally {
      release.resolve();
      await queryDevSupervisor('stop', cwd);
      await session;
    }
  });
});

test.skipIf(skipped)('Ctrl+C during dev Hosting apply cancels startup and leaves the checkout stopped', async () => {
  await fixture(async (cwd, oma) => {
    const entry = join(cwd, 'supervise.ts'), config = join(oma, 'config.yaml'), starting = join(oma, 'fixture-starting');
    const previous = '# previous private policy\n{}\n', next = 'console:\n  url: http://127.0.0.1:3000\n';
    writeFileSync(config, previous, { mode: 0o600 });
    writeFileSync(entry, `
      import { writeFileSync } from 'node:fs';
      import { runDevSession } from ${JSON.stringify(new URL('./fixtures/legacy-dev/dev-session.ts', import.meta.url).pathname)};
      import { nativeDeploymentSettings } from ${JSON.stringify(new URL('../src/native-compose.ts', import.meta.url).pathname)};
      const cwd = process.cwd();
      await runDevSession(cwd, {
        async prepareDocker() { return { binary: '/bin/sh', host: 'unix:///unused.sock', home: cwd }; },
        async setup() {},
        start(_pin, { signal }) {
          const settings = nativeDeploymentSettings(cwd);
          const applied = settings.console.OMA_APP_URL === 'http://localhost:3000' ? Promise.resolve(settings) : new Promise((_, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
            writeFileSync(${JSON.stringify(starting)}, 'starting');
          });
          return { applied, async stop() {} };
        },
      });
    `, { mode: 0o600 });
    const child = Bun.spawn([process.execPath, entry], { cwd, stderr: 'pipe' });
    const stderr = new Response(child.stderr).text();
    let worker: Promise<void> | undefined;
    try {
      await until(() => existsSync(join(oma, '.dev-session', 'ready.json')) && !existsSync(join(oma, '.operation')));
      await withDevOperation(cwd, async () => {
        writeFileSync(config, next);
        await queueHostingApply(cwd, { previous, next, mode: 'local', consoleUrl: 'http://127.0.0.1:3000' }, { launch: async () => {} });
      });
      worker = runQueuedHostingApply(cwd, { responseGraceMs: 0, lifecycle: verb => localDevHostingLifecycle(cwd, verb) });
      await until(() => existsSync(starting));
      expect(await localDevHostingReady(cwd)).toBe(false);
      child.kill('SIGINT');
      expect(await child.exited, await stderr).toBe(0);
      await worker;
      expect(readFileSync(config, 'utf8')).toBe(previous);
      for (const path of ['.dev-session', '.operation', 'supervisor.sock']) expect(existsSync(join(oma, path))).toBe(false);
      expect(await localDevHostingReady(cwd)).toBe(false);
    } finally {
      if (child.exitCode === null) child.kill('SIGKILL');
      await child.exited;
      await worker;
    }
  });
});