import { expect, spyOn, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquireLock } from '../src/app-manager/core/lock';
import * as catalog from '../src/catalog-runtime';
import * as relay from '../src/console-relay';
import * as dockerRunner from '../src/docker';
import * as agent from '../src/native-agent';
import * as bridge from '../src/native-app-manager';
import { nativeDeploymentSettings, planConsoleIngress } from '../src/native-compose';
import * as docker from '../src/native-docker';
import { installedNative, nativeHostPlatform, nativeStack } from '../src/native-stack';
import * as control from '../src/native-supervisor';
import * as release from '../src/release';
import { upgradeAppRoute } from './fixtures/upgrade-app-route';

const digest = 'ab'.repeat(32);
const previous = '1.2.3', candidate = '1.2.4';
const manifest = (version: string): release.NativeManifest => {
  const platform = release.nativePlatform(nativeHostPlatform());
  return { schema: 2, version, platform, images: { console: { ref: release.bundledConsoleRef(version), id: `sha256:${digest}` },
    camofox: `ghcr.io/jo-inc/camofox-browser@sha256:${digest}` },
    agent: { [platform]: { asset: release.nativeAgentAsset(version, platform), sha256: digest } } };
};

for (const rollback of [false, true]) {
  test.skipIf(process.geteuid?.() === 0)(`an installed core upgrade preserves app traffic ${rollback ? 'during rollback' : 'on success'}`, async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'oma-upgrade-'))), oma = join(dir, '.oma');
    const cwd = process.cwd(), mask = process.umask();
    mkdirSync(oma, { mode: 0o700 });
    for (const name of ['logs', 'agent', 'console', 'catalog-apps']) mkdirSync(join(oma, name), { mode: 0o700 });
    const identity = agent.nativeCallerIdentity();
    const settings = nativeDeploymentSettings(dir, false);
    const write = (name: string, data: string) => writeFileSync(join(oma, name), data, { mode: 0o600 });
    write('oma-native-stack.json', JSON.stringify(manifest(previous)));
    write('native-install.json', JSON.stringify({ schema: 1, agentUser: String(identity.uid), identity, consoleIdentity: identity, settings }));
    write('config.yaml', 'ports: {console: 32000}\n');
    write('compose.native.yaml', '{}');
    write('logs/oma-supervisor.log', '');
    write('agent/fixture', 'previous agent data');
    write('catalog-apps/omactl.yml', '');
    write('catalog-apps/fixture', 'app data');

    let consoleRunning = false, catalogRunning = false, launches = 0, stoppedAppStarts = 0, failCandidateProbe = rollback;
    const app = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response(catalogRunning ? 'catalog app' : 'unavailable', { status: catalogRunning ? 200 : 503 }) });
    let route: ReturnType<typeof upgradeAppRoute> | undefined, routeUrl: URL | undefined;
    const check = async () => {
      const response = await fetch(routeUrl ?? app.url, { headers: route && { Host: route.hostname }, signal: AbortSignal.timeout(1_000) });
      if (response.status !== 200 || await response.text() !== 'catalog app') throw new Error(`catalog traffic interrupted (HTTP ${response.status})`);
    };
    const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
    const stack = nativeStack(dir, 'oma-0123456789abcdef');
    const supervisors: Promise<void>[] = [];
    const run = dockerRunner.run;
    const mocks = [
      spyOn(agent, 'freeLoopbackPort').mockResolvedValue(true),
      spyOn(agent, 'nativeAgent').mockImplementation(({ releaseDir }) => ({
        async start() { return { credentialsChanged: false }; },
        async readiness() { return { ready: true, services: { gateway: true, kanban: true, workspace: true } }; },
        async maintenance() { return null; },
        async appManagerCredentials() { return { operatorKey: '', inventoryKey: '', workspaceKey: '', provisionKey: '' }; },
        async setup() {
          if (releaseDir.endsWith(`/${candidate}`) && launches === 1) {
            write('agent/fixture', 'candidate Agent data');
            entered.resolve();
            await resume.promise;
          }
          return { credentialsChanged: false };
        },
        async configureCamofox() {},
      }) as unknown as ReturnType<typeof agent.nativeAgent>),
      spyOn(relay, 'startConsoleRelay').mockResolvedValue(async () => {}),
      spyOn(bridge, 'startNativeAppManager').mockReturnValue({ hostname: '127.0.0.1', port: 0, async close() {} }),
      spyOn(catalog, 'validateCatalogIngress').mockImplementation(async (_oma, settings) => planConsoleIngress(settings)),
      spyOn(catalog, 'prepareConsoleBackend').mockResolvedValue({ network: 'fixture' }),
      spyOn(catalog, 'probeConsoleIngress').mockResolvedValue(undefined),
      spyOn(catalog, 'syncCatalogRuntime').mockImplementation(async (_oma, action) => {
        catalogRunning = action === 'start';
        const address = route?.action(action);
        if (address) routeUrl = address;
        if (catalogRunning && launches > 1) stoppedAppStarts++;
      }),
      spyOn(release, 'withNativeBundle').mockImplementation(async (_archive, _platform, _runtime, use) =>
        use(manifest(candidate), { agent: 'agent.tar.gz', images: 'images.tar' })),
      spyOn(release, 'stageNativeAgent').mockResolvedValue('/fixture/staged-agent'),
      spyOn(release, 'verifyNativeConsoleImage').mockResolvedValue(`sha256:${digest}`),
      spyOn(dockerRunner, 'run').mockImplementation((command, ...args) => command === '/fixture/docker' ? '' : run(command, ...args)),
      spyOn(docker, 'installedDocker').mockReturnValue({ binary: '/fixture/docker', env: { ...docker.installedBaseEnv, DOCKER_HOST: 'unix:///fixture.sock' },
        pin: { binary: '/fixture/docker', host: 'unix:///fixture.sock' }, verify() {}, command(args) {
          if (args[0] === 'image') return '';
          if (args.includes('ps')) return JSON.stringify([{ Service: 'console', State: consoleRunning ? 'running' : 'exited' }]);
          if (args.includes('stop')) { consoleRunning = false; return ''; }
          if (args.includes('up')) { consoleRunning = true; return ''; }
          if (args.includes('create')) return '';
          if (args.includes('exec')) {
            if (launches === 2 && failCandidateProbe) { failCandidateProbe = false; throw new Error('candidate probe failed'); }
            return '';
          }
          throw new Error(`Unexpected Docker command: ${args.join(' ')}`);
        } }),
      spyOn(control, 'startAgentSupervisor').mockImplementation(async (version, _cwd, _log, owner, scope?: 'stack' | 'core') => {
        launches++;
        let failure: unknown;
        supervisors.push(stack.supervise(version, owner, scope).catch(error => { failure = error; }));
        for (let attempt = 0; attempt < 100; attempt++) {
          if ((await control.queryAgentSupervisor(control.agentSocket, 'status'))?.phase === 'ready') return false;
          if (failure) throw failure;
          await Bun.sleep(10);
        }
        throw new Error('Fixture supervisor did not become ready.');
      }),
    ];
    const terminal = new AbortController();
    let foreground: Promise<void> | undefined, foregroundEnded = false, foregroundError: unknown;
    try {
      process.chdir(dir);
      if (process.env.OMA_TEST_DOCKER === '1') route = upgradeAppRoute(dir);
      if (rollback) await stack.lifecycle(manifest(previous), 'start');
      else {
        foreground = stack.foreground(manifest(previous), terminal.signal)
          .catch(error => { foregroundError = error; }).finally(() => { foregroundEnded = true; });
        for (let attempt = 0; attempt < 100 && !consoleRunning && !foregroundEnded; attempt++) await Bun.sleep(10);
        if (foregroundError) throw foregroundError;
        expect(consoleRunning).toBe(true);
      }
      for (let attempt = 0; route && attempt < 40; attempt++) {
        if (await check().then(() => true, () => false)) break;
        await Bun.sleep(50);
      }
      await check();
      const identityBefore = route?.identity();
      let samples = 0, done = false;
      const checks: string[] = [];
      const traffic = (async () => {
        while (!done) {
          try { await check(); samples++; } catch (error) { checks.push(String(error)); }
          await Bun.sleep(10);
        }
      })();
      const upgrade = stack.apply('upgrade', { bundle: 'fixture' }).then(value => ({ value }), error => ({ error }));
      try {
        expect(await Promise.race([entered.promise.then(() => 'cutover'), upgrade])).toBe('cutover');
        expect(consoleRunning).toBe(false);
        await check();
        await expect(acquireLock(join(oma, 'catalog-apps'), { pid: process.pid, opId: 'fixture-app-operation',
          command: 'app mutation', started_at: new Date().toISOString() }, 0)).rejects.toHaveProperty('code', 'LOCK_HELD');
      } finally {
        resume.resolve();
        await upgrade;
        done = true;
        await traffic;
      }
      if (rollback) expect(await upgrade).toHaveProperty('error.message', 'The console could not reach or authenticate to a native OMA service. Run oma doctor.');
      else expect(await upgrade).toEqual({ value: { version: candidate, changed: true } });
      expect(checks).toEqual([]);
      expect(samples).toBeGreaterThan(0);
      expect(stoppedAppStarts).toBe(0);
      expect(route?.identity()).toBe(identityBefore);
      expect(installedNative(oma)?.version).toBe(rollback ? previous : candidate);
      expect(readFileSync(join(oma, 'agent/fixture'), 'utf8')).toBe(rollback ? 'previous agent data' : 'candidate Agent data');
      expect(readFileSync(join(oma, 'catalog-apps/fixture'), 'utf8')).toBe('app data');
      expect(JSON.parse(readFileSync(join(oma, 'native-install.json'), 'utf8')).settings).toEqual(settings);
      expect(existsSync(join(oma, 'catalog-apps/state/lock'))).toBe(false);
      if (foreground) {
        // The foreground watcher must follow the new supervisor, not stop the
        // stack just because the version changed. Ctrl+C still stops everything.
        await Bun.sleep(300);
        expect(foregroundEnded).toBe(false);
        terminal.abort();
        await foreground;
        if (foregroundError) throw foregroundError;
      } else await stack.lifecycle(manifest(previous), 'stop');
      expect(catalogRunning).toBe(false);
      await expect(check()).rejects.toThrow();
    } finally {
      terminal.abort();
      await foreground;
      await control.queryAgentSupervisor(control.agentSocket, 'stop');
      await Promise.all(supervisors);
      for (const mock of mocks.reverse()) mock.mockRestore();
      await app.stop(true);
      route?.cleanup();
      process.chdir(cwd);
      process.umask(mask);
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);
}
