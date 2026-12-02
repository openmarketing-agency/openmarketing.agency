import { expect, spyOn, test } from 'bun:test';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as catalog from '../src/catalog-runtime';
import * as relay from '../src/console-relay';
import * as foreground from '../src/foreground-supervisor';
import * as agent from '../src/native-agent';
import * as bridge from '../src/native-app-manager';
import { nativeDeploymentSettings } from '../src/native-compose';
import * as docker from '../src/native-docker';
import { nativeStack } from '../src/native-stack';
import * as control from '../src/native-supervisor';
import type { NativeManifest } from '../src/release';

const digest = 'ab'.repeat(32);
const version = '1.2.3';
const manifest: NativeManifest = { schema: 2, version, images: {
  console: { ref: `ghcr.io/openmarketing-agency/oma-console@sha256:${digest}` },
  camofox: `ghcr.io/jo-inc/camofox-browser@sha256:${digest}`,
}, agent: {
  'linux/amd64': { asset: `oma-agent-v${version}-linux-amd64.tar.gz`, sha256: digest },
  'linux/arm64': { asset: `oma-agent-v${version}-linux-arm64.tar.gz`, sha256: digest },
} };

async function withFixture(enabled: boolean, use: (fixture: {
  cli: ReturnType<typeof nativeStack>; start(): Promise<void>; browser(): boolean; running(): boolean;
  consoleDomain(): Parameters<typeof bridge.startNativeAppManager>[0]['consoleDomain'];
  profile(): boolean; failNextConfigure(): void; failNextResume(): void; assertUndisturbed(supervised?: boolean): Promise<void>;
  workers(): string[]; key(): string; holdConfigure(): { entered: Promise<void>; release(): void }; hasLock(): boolean;
}) => Promise<void>, consoleUrlOverride?: true) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'oma-camofox-'));
  const cwd = process.cwd(), mask = process.umask(), oma = join(dir, '.oma');
  const settings = nativeDeploymentSettings(dir, {}, enabled);
  const browserFile = join(oma, 'camofox.key');
  fs.mkdirSync(oma, { mode: 0o710 });
  fs.chmodSync(oma, 0o710);
  fs.mkdirSync(join(oma, 'logs'), { mode: 0o700 });
  const identity = { uid: 1001, gid: fs.lstatSync(oma).gid };
  fs.writeFileSync(join(oma, 'native-install.json'), JSON.stringify({ schema: 1, agentUser: 'test-agent', identity,
    consoleIdentity: { uid: 1002, gid: 1002 }, settings, consoleUrlOverride }));
  fs.writeFileSync(join(oma, '.env'), 'OMA_APP_URL=http://saved.example.test:3000\n', { mode: 0o600 });
  fs.writeFileSync(join(oma, 'oma-native-stack.json'), JSON.stringify(manifest));
  fs.writeFileSync(join(oma, 'compose.native.yaml'), 'fixture');
  if (enabled) fs.writeFileSync(browserFile, '12'.repeat(32), { mode: 0o600 });
  const tunnel = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('catalog fixture') });
  const url = new URL('/fixture-tunnel', tunnel.url).href;
  let tunnelUrl = url, appRunning = true, camofoxRunning = enabled, profiled = enabled;
  let failConfigure = false, failResume = false;
  let configureGate: (() => Promise<void>) | undefined;
  const stops: string[] = [];
  const states = new Set<agent.NativeAgentService>();
  let consoleDomain: Parameters<typeof bridge.startNativeAppManager>[0]['consoleDomain'];
  const lstat = fs.lstatSync, fstat = fs.fstatSync;
  // Exercise the real filesystem and Unix socket on unprivileged CI; model only root ownership.
  const mocks = [spyOn(process, 'geteuid').mockReturnValue(0),
    spyOn(fs, 'fstatSync').mockImplementation(((...args: Parameters<typeof fstat>) => {
      const info = fstat(...args); return Object.assign(info, { uid: 0 });
    }) as typeof fstat),
    spyOn(fs, 'lstatSync').mockImplementation(((...args: Parameters<typeof lstat>) => {
      const info = lstat(...args); return info ? Object.assign(info, { uid: 0 }) : info;
    }) as typeof lstat),
    spyOn(agent, 'resolveNativeAgentUser').mockResolvedValue(identity), spyOn(agent, 'validateNativeAgentProject').mockResolvedValue(undefined),
    spyOn(agent, 'freeLoopbackPort').mockResolvedValue(true),
    spyOn(agent, 'nativeAgent').mockImplementation(() => ({
      async start() {
        if (failResume) { failResume = false; throw new Error('fixture worker resume failed'); }
        for (const name of agent.nativeAgentServices) states.add(name);
        return { credentialsChanged: false };
      },
      async appManagerCredentials() { return { operatorKey: '', inventoryKey: '', workspaceKey: '', provisionKey: '' }; },
      async configureCamofox(value: boolean) {
        profiled = value;
        if (configureGate) {
          const wait = configureGate;
          configureGate = undefined;
          await wait();
        }
        if (failConfigure) { failConfigure = false; throw new Error('fixture profile sync failed'); }
      },
    }) as ReturnType<typeof agent.nativeAgent>),
    spyOn(foreground, 'createForegroundSupervisor').mockImplementation((() => ({
      state: (name: agent.NativeAgentService) => states.has(name) ? 'active' : 'inactive',
      async stop(name: agent.NativeAgentService) { states.delete(name); },
      async shutdown() { states.clear(); }, failure: new Promise(() => {}),
    })) as typeof foreground.createForegroundSupervisor),
    spyOn(bridge, 'startNativeAppManager').mockImplementation(options => {
      consoleDomain = options.consoleDomain;
      return { async close() {}, hostname: '127.0.0.1', port: 0 };
    }),
    // Relay ownership and transport are covered by the dedicated ingress fixture.
    spyOn(relay, 'startConsoleRelay').mockResolvedValue(async () => {}),
    spyOn(catalog, 'catalogConfigured').mockResolvedValue(true),
    spyOn(catalog, 'syncCatalogRuntime').mockImplementation(async (_oma, action) => {
      if (action === 'stop') { stops.push(action); await tunnel.stop(true); appRunning = false; tunnelUrl = ''; }
    }),
    spyOn(control, 'startAgentSupervisor').mockResolvedValue(false),
    spyOn(docker, 'installedDocker').mockReturnValue({ binary: '/fixture/docker', env: { ...docker.installedBaseEnv, DOCKER_HOST: '' }, pin: { binary: '/fixture/docker', host: '' },
      verify() {}, command(args) {
        if (!args.includes('ps')) throw new Error(`Unexpected Docker command: ${args.join(' ')}`);
        return JSON.stringify([{ Service: 'camofox', State: camofoxRunning ? 'running' : 'exited' }]);
      } }),
    spyOn(Bun, 'spawn').mockImplementation(((argv: string[]) => {
      if (argv[0] !== '/fixture/docker') throw new Error(`Unexpected subprocess: ${argv.join(' ')}`);
      if (argv.includes('up')) camofoxRunning = true;
      if (argv.includes('stop')) camofoxRunning = false;
      return { exited: Promise.resolve(0) };
    }) as typeof Bun.spawn),
  ];
  let supervisor: Promise<void> | undefined;
  let supervisorError: unknown;
  try {
    process.chdir(dir);
    const stack = () => nativeStack(dir, 'oma-0123456789abcdef');
    await use({ cli: stack(), async start() {
      supervisor = stack().supervise(version).catch(error => { supervisorError = error; });
      for (let attempt = 0; attempt < 100; attempt++) {
        if ((await control.queryAgentSupervisor(control.agentSocket, 'status'))?.phase === 'ready') return;
        if (supervisorError) throw supervisorError;
        await Bun.sleep(10);
      }
      throw new Error('Fixture supervisor did not become ready.');
    }, browser: () => fs.existsSync(browserFile), running: () => camofoxRunning, profile: () => profiled,
    failNextConfigure: () => { failConfigure = true; }, failNextResume: () => { failResume = true; },
    key: () => fs.readFileSync(browserFile, 'utf8'), workers: () => [...states],
    hasLock: () => fs.existsSync(join(oma, '.operation')), consoleDomain: () => consoleDomain,
    holdConfigure() {
      const entered = Promise.withResolvers<void>(), released = Promise.withResolvers<void>();
      configureGate = () => { entered.resolve(); return released.promise; };
      return { entered: entered.promise, release: released.resolve };
    }, async assertUndisturbed(supervised = true) {
      expect(stops).toEqual([]);
      expect(appRunning).toBe(true);
      expect(tunnelUrl).toBe(url);
      expect(await (await fetch(url)).text()).toBe('catalog fixture');
      expect((await control.queryAgentSupervisor(control.agentSocket, 'status'))?.phase).toBe(supervised ? 'ready' : undefined);
    } });
  } finally {
    try {
      if (supervisor) { await control.queryAgentSupervisor(control.agentSocket, 'stop'); await supervisor; }
    } finally {
      await tunnel.stop(true);
      for (const mock of mocks.reverse()) mock.mockRestore();
      process.chdir(cwd);
      process.umask(mask);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}

test('the installed supervisor reports an environment override from its pin, not the staged file', async () => {
  await withFixture(false, async fixture => {
    await fixture.start();
    const domain = fixture.consoleDomain();
    expect(domain).toBeDefined();
    expect(await domain!.status()).toEqual({ url: 'http://localhost:3000', applied: true });
  }, true);
});

for (const enable of [true, false]) {
  test(`installed CLI ${enable ? 'enables' : 'disables'} Camofox without stopping the catalog or fixture tunnel`, async () => {
    await withFixture(!enable, async fixture => {
      await fixture.start();
      await fixture.cli.setBrowser(manifest, enable);
      await fixture.assertUndisturbed();
      expect(fixture.browser()).toBe(enable);
      expect(fixture.running()).toBe(enable);
      expect(fixture.profile()).toBe(enable);
      expect(fixture.workers()).toEqual([...agent.nativeAgentServices]);
    });
  });
}

test('failed enable restores the disabled sidecar, profiles, and workers without touching the catalog', async () => {
  await withFixture(false, async fixture => {
    await fixture.start();
    fixture.failNextConfigure();
    await expect(fixture.cli.setBrowser(manifest, true)).rejects.toThrow('fixture profile sync failed');
    expect(fixture.browser()).toBe(false);
    expect(fixture.running()).toBe(false);
    expect(fixture.profile()).toBe(false);
    expect(fixture.workers()).toEqual([...agent.nativeAgentServices]);
    expect(fixture.hasLock()).toBe(false);
    await fixture.assertUndisturbed();
  });
});

test('failed disable restores the same key, sidecar, and profiles before resuming workers', async () => {
  await withFixture(true, async fixture => {
    await fixture.start();
    const key = fixture.key();
    fixture.failNextResume();
    await expect(fixture.cli.setBrowser(manifest, false)).rejects.toThrow('fixture worker resume failed');
    expect(fixture.key()).toBe(key);
    expect(fixture.running()).toBe(true);
    expect(fixture.profile()).toBe(true);
    expect(fixture.workers()).toEqual([...agent.nativeAgentServices]);
    expect(fixture.hasLock()).toBe(false);
    await fixture.assertUndisturbed();
  });
});

test('a stopped stack updates Camofox configuration without starting the sidecar or workers', async () => {
  await withFixture(false, async fixture => {
    await fixture.cli.setBrowser(manifest, true);
    expect(fixture.browser()).toBe(true);
    expect(fixture.profile()).toBe(true);
    expect(fixture.running()).toBe(false);
    expect(fixture.workers()).toEqual([]);
    await fixture.cli.setBrowser(manifest, false);
    expect(fixture.browser()).toBe(false);
    expect(fixture.profile()).toBe(false);
    expect(fixture.running()).toBe(false);
    expect(fixture.workers()).toEqual([]);
    await fixture.assertUndisturbed(false);
  });
});

test('the synchronous CLI waits under the operation mutex until profiles and workers are ready', async () => {
  await withFixture(false, async fixture => {
    await fixture.start();
    const held = fixture.holdConfigure();
    let done = false;
    const toggle = fixture.cli.setBrowser(manifest, true).finally(() => { done = true; });
    try {
      await Promise.race([held.entered, toggle]);
      expect(done).toBe(false);
      expect(fixture.workers()).toEqual([]);
      expect(fixture.hasLock()).toBe(true);
      await expect(fixture.cli.setBrowser(manifest, false)).rejects.toThrow('Another OMA stack operation is in progress.');
      await fixture.assertUndisturbed();
    } finally { held.release(); await toggle; }
    expect(fixture.workers()).toEqual([...agent.nativeAgentServices]);
    expect(fixture.hasLock()).toBe(false);
  });
});

test('a disconnected CLI rolls back the change without cancelling worker recovery', async () => {
  await withFixture(false, async fixture => {
    await fixture.start();
    const unix = './.oma/logs/camofox.sock';
    expect(fs.lstatSync(unix).mode & 0o777).toBe(0o600);
    const held = fixture.holdConfigure();
    const signal = new AbortController();
    const toggle = fetch(`http://localhost/${version}/enable`, { unix, method: 'POST', signal: signal.signal });
    try {
      await Promise.race([held.entered, toggle]);
      signal.abort();
      await expect(toggle).rejects.toThrow();
      // Let the peer observe the closed connection before releasing the mocked profile sync.
      await Bun.sleep(25);
    } finally { held.release(); }
    for (let i = 0; fixture.hasLock() && i < 100; i++) await Bun.sleep(10);
    expect(fixture.hasLock()).toBe(false);
    expect(fixture.browser()).toBe(false);
    expect(fixture.running()).toBe(false);
    expect(fixture.profile()).toBe(false);
    expect(fixture.workers()).toEqual([...agent.nativeAgentServices]);
    await fixture.assertUndisturbed();
  });
});

test('the CLI refuses to tear down an older running supervisor when worker-only control is unavailable', async () => {
  await withFixture(false, async fixture => {
    let stopped = false;
    const close = await control.serveAgentSupervisor(control.agentSocket, () => ({ version, phase: 'ready', credentialsChanged: false,
      services: { gateway: 'active', kanban: 'active', workspace: 'active' } }), () => { stopped = true; });
    try {
      await expect(fixture.cli.setBrowser(manifest, true)).rejects.toThrow('does not support this Camofox command');
      expect(stopped).toBe(false);
      expect(fixture.browser()).toBe(false);
      await fixture.assertUndisturbed();
    } finally { await close(); }
  });
});
