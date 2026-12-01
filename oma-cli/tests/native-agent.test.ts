import { describe, expect, test } from 'bun:test';
import { chmodSync, chownSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installedWorkerArgv, nativeAgent, resolveNativeAgentUser, type NativeAgentOptions, type NativeAgentRunner, type NativeAgentService } from '../src/native-agent';
import type { ForegroundCommand } from '../src/foreground-supervisor';

const uid = 7711;
const gid = 7712;
const consoleUid = 1000;
const prefix = 'oma-0123456789abcdef';
const account = `oma-agent:x:${uid}:${gid}::/nonexistent:/usr/sbin/nologin`;

function accountLookup(groups = 'oma-agent'): NativeAgentRunner {
  return async ([command, arg, value]) => {
    if (command === '/usr/bin/getent' && arg === 'passwd') {
      return { code: 0, stdout: `${account}\n` };
    }
    if (command === '/usr/bin/id' && arg === '-Gn' && value === 'oma-agent') {
      return { code: 0, stdout: `${groups}\n` };
    }
    if (command === '/usr/bin/id' && arg === '-G' && value === 'oma-agent') {
      return { code: 0, stdout: `${gid}\n` };
    }
    return { code: 1, stdout: '' };
  };
}

describe('runtime user', () => {
  test('resolves the account and rejects a changed numeric pin', async () => {
    expect(await resolveNativeAgentUser('oma-agent', consoleUid, undefined, accountLookup())).toEqual({ uid, gid });
    await expect(resolveNativeAgentUser('oma-agent', consoleUid, { uid, gid: gid + 1 }, accountLookup())).rejects.toThrow('changed');
  });

  test('rejects root, console UID and privileged groups', async () => {
    await expect(resolveNativeAgentUser('root', consoleUid, undefined, async () => {
      throw new Error('must reject before running a command');
    })).rejects.toThrow('dedicated');
    await expect(resolveNativeAgentUser('oma-agent', uid, undefined, accountLookup())).rejects.toThrow('dedicated');
    for (const group of ['sudo', 'wheel', 'docker']) {
      await expect(resolveNativeAgentUser('oma-agent', consoleUid, undefined, accountLookup(`oma-agent ${group}`))).rejects.toThrow('privileged');
    }
  });
});

test('installed worker sandbox keeps paths literal and masks the pinned Docker socket', () => {
  const home = '/srv/OMA site/.oma/agent';
  const launcher = '/srv/OMA site/.oma/agent-runtime/releases/1.2.3/bin/hermes';
  const args = installedWorkerArgv(home, [launcher, 'gateway', 'run'], '/run/custom/docker.sock');
  expect(args.join('\n')).toContain(`--bind\n${home}\n${home}`);
  expect(args.join('\n')).toContain('--ro-bind\n/\n/');
  expect(args.join('\n')).toContain('--ro-bind\n/dev/null\n/run/custom/docker.sock');
  expect(args.slice(-4)).toEqual(['--', launcher, 'gateway', 'run']);
  const privateDir = '/srv/OMA site/.oma/connector-private';
  const readerDir = '/srv/OMA site/.oma/app-inventory-private';
  const gateway = installedWorkerArgv(home, [launcher, 'gateway', 'run'], undefined, [privateDir, readerDir]);
  expect(gateway.join('\n')).toContain(`--perms\n0000\n--tmpfs\n${privateDir}\n--perms\n0000\n--tmpfs\n${readerDir}`);
  const workspace = installedWorkerArgv(home, [launcher, '--run-module', 'hermes_cli.oma_workspace.server'], undefined, [], privateDir);
  expect(workspace.join('\n')).toContain(`--bind\n${privateDir}\n${privateDir}`);
  expect(workspace).not.toContain(readerDir);
});

function chownFixture(path: string, gid: number, uid = 0) {
  if (process.getuid!() === 0) chownSync(path, uid, gid);
}

function fixture() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'oma native test '));
  const omaDir = join(root, '.oma');
  const releaseDir = join(omaDir, 'agent-runtime', 'releases', '1.2.3');
  const agentHome = join(omaDir, 'agent');
  const paths = { storePython: 'tools/python', sitePackages: 'app/site', repoDir: 'app/repo', commands: { hermes: 'bin/hermes' } };
  const manifest = join(releaseDir, 'manifest.json');
  mkdirSync(agentHome, { recursive: true, mode: 0o700 });
  chmodSync(omaDir, 0o710);
  mkdirSync(join(releaseDir, paths.sitePackages), { recursive: true });
  mkdirSync(join(releaseDir, paths.repoDir));
  mkdirSync(join(releaseDir, 'tools'));
  mkdirSync(join(releaseDir, 'bin'));
  for (const relative of [paths.storePython, paths.commands.hermes]) {
    writeFileSync(join(releaseDir, relative), 'fixture executable', { mode: 0o755 });
  }
  writeFileSync(manifest, JSON.stringify({ runtime: paths }));

  const administrator = process.getuid!();
  const primaryGroup = lstatSync(omaDir).gid;
  if (administrator === 0) {
    // The child runner is mocked; root CI still exercises actual file ownership.
    chownFixture(omaDir, gid);
  }
  const options: NativeAgentOptions = { project: prefix, omaDir, releaseDir,
    identity: { uid, gid: primaryGroup || gid }, consoleIdentity: { uid: administrator || consoleUid, gid: primaryGroup || gid },
    ports: { gateway: 8642, workspace: 8643, dashboard: 9119, console: 3000 } };
  const gateway = 'gateway-test-value-that-must-stay-private';
  const workspace = 'a'.repeat(64);
  const dashboard = 'dashboard-test-value-that-must-stay-private';
  const keys = join(omaDir, 'keys');
  const calls: Parameters<NativeAgentRunner>[] = [];
  let original = { code: 0, stdout: JSON.stringify({ gateway, workspace }), stderr: '' };
  const run: NativeAgentRunner = async (argv, settings) => {
    calls.push([argv, settings]);
    if (argv.includes('--read-native-credentials')) return original;
    if (argv.at(-1) === join(agentHome, '.oma-dashboard-token')) return { code: 0, stdout: dashboard };
    return { code: 0, stdout: '' };
  };
  return { root, options, agentHome, administrator, keys, paths, manifest, calls, run, gateway, workspace, dashboard,
    setOriginal: (value: typeof original) => { original = value; } };
}

describe('native setup', () => {
  test('runs the embedded bootstrap and seed as the pinned UID, then mirrors exact bytes without rewriting identical copies', async () => {
    const f = fixture();
    try {
      const agent = nativeAgent(f.options, { run: f.run, adminUid: f.administrator });
      const gatewayCopy = join(f.keys, 'gateway.key');
      const workspaceCopy = join(f.keys, 'workspace.key');
      expect(await agent.setup({ provisionMissing: true })).toEqual({ credentialsChanged: true });
      const [[bootstrap, bootOptions], [seed], [read]] = f.calls;
      expect(bootstrap[0]).toBe('/usr/bin/setpriv');
      expect(bootstrap).toContain(`--reuid=${uid}`);
      expect(bootstrap).toContain('--clear-groups');
      expect(bootstrap).toContain(join(f.options.releaseDir, f.paths.storePython));
      expect(bootstrap.slice(-2)).toEqual(['--native', '--provision-missing']);
      expect(bootOptions?.stdin).toContain('def bootstrap_native(');
      expect(bootOptions?.env?.HERMES_HOME).toBe(f.agentHome);
      expect(bootOptions?.env?.OMA_GATEWAY_PORT).toBe('8642');
      expect(bootOptions?.env).not.toHaveProperty('OPENROUTER_API_KEY');
      expect(seed.slice(-5)).toEqual(['hermes_cli.oma_campaigns.standalone', 'seed', '--install-dir',
        join(f.options.releaseDir, f.paths.repoDir), '--ensure-maintenance']);
      expect(read.at(-1)).toBe('--read-native-credentials');
      expect(read[0]).toBe('/usr/bin/setpriv');
      expect(JSON.stringify(f.calls)).not.toContain(f.gateway);
      expect(readFileSync(gatewayCopy, 'utf8')).toBe(f.gateway);
      expect(readFileSync(workspaceCopy, 'utf8')).toBe(f.workspace);
      expect(lstatSync(f.keys).mode & 0o777).toBe(0o700);
      expect(lstatSync(gatewayCopy).mode & 0o777).toBe(0o400);
      const gatewayInode = lstatSync(gatewayCopy).ino;
      f.calls.length = 0;
      expect(await agent.setup()).toEqual({ credentialsChanged: false });
      expect(lstatSync(gatewayCopy).ino).toBe(gatewayInode);
      expect(f.calls.some(([args]) => args.includes('--provision-missing'))).toBe(false);
      rmSync(gatewayCopy);
      rmSync(workspaceCopy);
      writeFileSync(workspaceCopy, 'b'.repeat(64), { mode: 0o400 });
      chownFixture(workspaceCopy, f.options.consoleIdentity.gid, f.options.consoleIdentity.uid);
      expect(await agent.credentialDiagnostics()).toEqual({ gateway: 'missing-copy', workspace: 'mismatched-copy', kanban: 'ok' });
      const staleInode = lstatSync(workspaceCopy).ino;
      expect(await agent.setup()).toEqual({ credentialsChanged: true });
      expect(lstatSync(workspaceCopy).ino).not.toBe(staleInode);
      expect(readFileSync(gatewayCopy, 'utf8')).toBe(f.gateway);
      expect(readFileSync(workspaceCopy, 'utf8')).toBe(f.workspace);
    } finally { rmSync(f.root, { recursive: true, force: true }); }
  });

  test('does not regenerate a missing original or leak rejected helper output', async () => {
    const f = fixture();
    try {
      const agent = nativeAgent(f.options, { run: f.run, adminUid: f.administrator });
      await agent.setup({ provisionMissing: true });
      f.calls.length = 0;
      f.setOriginal({ code: 12, stdout: f.gateway, stderr: f.gateway });
      await expect(agent.setup()).rejects.toThrow(/^Workspace original credential is missing\.$/);
      expect(f.calls).toHaveLength(1);
      expect(await agent.credentialDiagnostics()).toEqual({ gateway: 'unavailable', workspace: 'missing-original', kanban: 'unavailable' });
      expect(readFileSync(join(f.keys, 'gateway.key'), 'utf8')).toBe(f.gateway);
      expect(readFileSync(join(f.keys, 'workspace.key'), 'utf8')).toBe(f.workspace);
    } finally { rmSync(f.root, { recursive: true, force: true }); }
  });

  test('rejects a manifest traversal or escaping executable symlink before spawning', async () => {
    const f = fixture();
    try {
      const agent = nativeAgent(f.options, { run: f.run, adminUid: f.administrator });
      writeFileSync(f.manifest, JSON.stringify({ runtime: { ...f.paths, repoDir: '../outside' } }));
      await expect(agent.setup()).rejects.toThrow('repoDir');
      writeFileSync(f.manifest, JSON.stringify({ runtime: f.paths }));
      const outside = join(f.root, 'outside-hermes');
      writeFileSync(outside, '', { mode: 0o755 });
      const launcher = join(f.options.releaseDir, f.paths.commands.hermes);
      rmSync(launcher);
      symlinkSync(outside, launcher);
      await expect(agent.setup()).rejects.toThrow('commands.hermes');
      expect(f.calls).toHaveLength(0);
    } finally { rmSync(f.root, { recursive: true, force: true }); }
  });

  test('will not follow or replace a credential copy that is a symlink', async () => {
    const f = fixture();
    try {
      const agent = nativeAgent(f.options, { run: f.run, adminUid: f.administrator });
      await agent.setup({ provisionMissing: true });
      const gatewayCopy = join(f.keys, 'gateway.key');
      const unrelated = join(f.root, 'unrelated');
      writeFileSync(unrelated, 'unchanged');
      rmSync(gatewayCopy);
      symlinkSync(unrelated, gatewayCopy);
      expect(await agent.credentialDiagnostics()).toEqual({ gateway: 'invalid-copy', workspace: 'ok', kanban: 'ok' });
      await expect(agent.setup()).rejects.toThrow('Unsafe gateway credential copy');
      expect(lstatSync(gatewayCopy).isSymbolicLink()).toBe(true);
      expect(readFileSync(unrelated, 'utf8')).toBe('unchanged');
    } finally { rmSync(f.root, { recursive: true, force: true }); }
  });
});

function lifecycleFixture(initial: NativeAgentService[] = [], healthy = true, bridge = false) {
  const f = fixture();
  const active = new Set(initial);
  const operations: string[] = [];
  const probes: string[] = [];
  const launches: ForegroundCommand[] = [];
  let time = 0;
  const foreground = {
    start(service: NativeAgentService, command: ForegroundCommand) {
      expect(f.calls.some(([args]) => args.includes('--ensure-maintenance'))).toBe(true);
      launches.push(command);
      operations.push(`start ${service}`);
      active.add(service);
    },
    async stop(service: NativeAgentService) { operations.push(`stop ${service}`); active.delete(service); },
    state: (service: NativeAgentService) => active.has(service) ? 'active' as const : 'inactive' as const,
  };
  const request = async (url: string, options: RequestInit) => {
    const { pathname } = new URL(url);
    const headers = new Headers(options.headers);
    probes.push(pathname);
    expect(options.redirect).toBe('error');
    expect(options.signal).toBeInstanceOf(AbortSignal);
    if (pathname === '/v1/models') {
      expect(headers.get('authorization')).toBe(`Bearer ${f.gateway}`);
      return Response.json({ data: [] });
    }
    if (pathname === '/api/plugins/kanban/boards') {
      expect(headers.get('X-Hermes-Session-Token')).toBe(f.dashboard);
      return Response.json({ boards: [] });
    }
    expect(pathname).toBe('/health');
    expect(headers.get('authorization')).toBe(`Bearer ${f.workspace}`);
    return Response.json({ status: healthy ? 'ok' : 'bad-shape' });
  };
  const localDev = bridge && f.administrator !== 0;
  const identity = localDev ? { uid: f.administrator, gid: process.getegid!() } : f.options.identity;
  if (localDev) chmodSync(f.options.omaDir, 0o700);
  const options = { ...f.options, identity, consoleIdentity: localDev ? identity : f.options.consoleIdentity,
    ports: { ...f.options.ports, ...(bridge ? { appManager: 8644 } : {}) } };
  const agent = nativeAgent(options, { adminUid: f.administrator, localDev, run: f.run, foreground, request, portAvailable: async () => true,
    now: () => time, sleep: async ms => { time += ms * (healthy ? 1 : 100); } });
  return { ...f, options, agent, operations, probes, active, launches };
}

describe('native lifecycle', () => {
  test('starts workers in dependency order after setup and probes authenticated shapes', async () => {
    const f = lifecycleFixture();
    try {
      expect(await f.agent.start()).toEqual({ credentialsChanged: true });
      expect(f.operations).toEqual(['start gateway', 'start kanban', 'start workspace']);
      expect(f.probes).toEqual(['/v1/models', '/api/plugins/kanban/boards', '/health']);
      const workspace = f.launches[2];
      expect(workspace.env.OMA_WORKSPACE_HOST).toBe('127.0.0.1');
      expect(workspace.argv).toContain(`/usr/bin/setpriv`);
      expect(workspace.argv).toContain(`--reuid=${f.options.identity.uid}`);
      expect(workspace.argv).toContain(`--regid=${f.options.identity.gid}`);
      expect(workspace.argv).toContain('--clear-groups');
      expect(workspace.argv).toContain('--no-new-privs');
      expect(JSON.stringify(f.launches)).not.toContain(f.dashboard);
      expect(lstatSync(f.agent.logPath('gateway')).mode & 0o777).toBe(0o600);
      expect(await f.agent.status()).toEqual({ gateway: 'active', kanban: 'active', workspace: 'active' });
      expect(await f.agent.readiness()).toEqual({ ready: true, services: { gateway: true, kanban: true, workspace: true } });
      f.active.clear();
      f.probes.length = 0;
      expect((await f.agent.readiness()).ready).toBe(false);
      expect(f.probes).toHaveLength(0);
    } finally { rmSync(f.root, { recursive: true, force: true }); }
  });

  test('only sandboxed Workspace receives the provision key; same-user mode never creates it', async () => {
    const f = lifecycleFixture([], true, true);
    try {
      await f.agent.start();
      const workspace = f.launches[2];
      const privateDir = join(f.options.omaDir, 'connector-private');
      const readerDir = join(f.options.omaDir, 'app-inventory-private');
      const inventoryKey = join(readerDir, 'inventory.key');
      const provisionDir = join(f.options.omaDir, 'app-provision-private');
      const provisionPath = join(provisionDir, 'provision.key');
      const credentials = await f.agent.appManagerCredentials();
      const endpointRegistry = join(f.options.omaDir, 'external-mcp-endpoints.json');
      expect(f.launches.map(({ env }) => env.OMA_EXTERNAL_MCP_ENDPOINTS_FILE)).toEqual([
        endpointRegistry, endpointRegistry, endpointRegistry,
      ]);
      if (f.administrator === 0) {
        expect(workspace.env.OMA_CONNECTOR_PRIVATE_DIR).toBe(privateDir);
        const externalKey = join(privateDir, 'external-mcp-admin.key');
        const consoleKey = join(f.keys, 'external-mcp-admin.key');
        expect(workspace.env.OMA_EXTERNAL_MCP_ADMIN_KEY_FILE).toBe(externalKey);
        expect(f.launches.slice(0, 2).every(({ env, argv }) => !env.OMA_EXTERNAL_MCP_ADMIN_KEY_FILE &&
          argv.join('\n').includes(`--perms\n0000\n--tmpfs\n${privateDir}`))).toBe(true);
        expect(readFileSync(externalKey, 'utf8')).toMatch(/^[a-f0-9]{64}$/);
        expect(readFileSync(consoleKey, 'utf8')).toBe(readFileSync(externalKey, 'utf8'));
        expect(lstatSync(privateDir).mode & 0o777).toBe(0o700);
        expect(lstatSync(privateDir).uid).toBe(f.options.identity.uid);
        expect(workspace.env.OMA_APP_MANAGER_PROVISION_KEY_FILE).toBe('/proc/self/fd/0');
        expect(workspace.privateInput).toEqual({ path: provisionPath, uid: f.options.identity.uid });
        expect(lstatSync(provisionDir).mode & 0o777).toBe(0o700);
        expect(lstatSync(provisionDir).uid).toBe(0);
        expect(lstatSync(provisionPath).mode & 0o777).toBe(0o400);
        expect(lstatSync(provisionPath).uid).toBe(f.options.identity.uid);
        const provisionValue = readFileSync(provisionPath, 'utf8');
        expect(provisionValue).toMatch(/^[a-f0-9]{64}$/);
        expect(credentials.provisionKey).toBe(provisionValue);
        expect(new Set([credentials.provisionKey, credentials.inventoryKey, credentials.operatorKey, credentials.workspaceKey]).size).toBe(4);
        expect(JSON.stringify(f.launches)).not.toContain(provisionValue);
        expect(workspace.argv.join('\n')).toContain(`--perms\n0000\n--tmpfs\n${provisionDir}`);
      } else {
        expect(workspace.env.OMA_CONNECTOR_PRIVATE_DIR).toBeUndefined();
        expect(workspace.env.OMA_EXTERNAL_MCP_ADMIN_KEY_FILE).toBeUndefined();
        expect(existsSync(join(f.keys, 'external-mcp-admin.key'))).toBe(false);
        expect(existsSync(privateDir)).toBe(false);
        expect(workspace.env.OMA_APP_MANAGER_PROVISION_KEY_FILE).toBeUndefined();
        expect(workspace.privateInput).toBeUndefined();
        expect(credentials.provisionKey).toBeUndefined();
        expect(existsSync(provisionDir)).toBe(false);
      }
      expect(workspace.env.OMA_APP_MANAGER_URL).toBe('http://127.0.0.1:8644');
      expect(workspace.env.OMA_APP_MANAGER_INVENTORY_KEY_FILE).toBe(inventoryKey);
      const inventoryValue = readFileSync(inventoryKey, 'utf8');
      const operatorPath = join(f.keys, 'app-manager.key');
      const operatorValue = readFileSync(operatorPath, 'utf8');
      expect(inventoryValue).toMatch(/^[a-f0-9]{64}$/);
      expect(operatorValue).toMatch(/^[a-f0-9]{64}$/);
      expect(operatorValue).not.toBe(inventoryValue);
      expect(lstatSync(inventoryKey).mode & 0o777).toBe(0o400);
      expect(lstatSync(operatorPath).mode & 0o777).toBe(0o400);

      for (const worker of f.launches.slice(0, 2)) {
        expect(Object.keys(worker.env).some(key => /^OMA_(CONNECTOR|APP_MANAGER)/.test(key))).toBe(false);
        expect(worker.privateInput).toBeUndefined();
        if (f.administrator === 0) {
          expect(worker.argv).toContain(privateDir);
          expect(worker.argv.join('\n')).toContain(`--perms\n0000\n--tmpfs\n${provisionDir}`);
        }
      }
      expect(JSON.stringify(f.launches)).not.toContain(operatorPath);
      expect(JSON.stringify(f.launches)).not.toContain(operatorValue);
      expect(JSON.stringify(f.launches)).not.toContain(inventoryValue);
      expect(await f.agent.setup()).toEqual({ credentialsChanged: false });
    } finally { rmSync(f.root, { recursive: true, force: true }); }
  });

  test('a failed readiness probe rolls back only workers started by this call', async () => {
    const f = lifecycleFixture(['gateway'], false);
    try {
      await expect(f.agent.start()).rejects.toThrow('workspace');
      expect(f.operations).toEqual([
        'start kanban', 'start workspace', 'stop workspace', 'stop kanban',
      ]);
      expect([...f.active]).toEqual(['gateway']);
      expect(f.probes.filter(path => path === '/health').length).toBeGreaterThan(1);
    } finally { rmSync(f.root, { recursive: true, force: true }); }
  });

  test('does not start a worker when its loopback port belongs to another process', async () => {
    const f = fixture();
    try {
      const foreground = { state: () => 'inactive' as const, stop: async () => {}, start: () => { throw new Error('unexpected start'); } };
      const agent = nativeAgent(f.options, { adminUid: f.administrator, run: f.run, foreground, portAvailable: async port => port !== 8643 });
      await expect(agent.start()).rejects.toThrow('8643');
      expect(f.calls).toHaveLength(0);
    } finally { rmSync(f.root, { recursive: true, force: true }); }
  });

  test('refuses to open a log symlink in the supervisor', async () => {
    const f = lifecycleFixture();
    try {
      const bad = join(f.options.omaDir, 'logs');
      mkdirSync(bad, { mode: 0o700 });
      symlinkSync(f.manifest, join(bad, 'oma-workspace.log'));
      await expect(f.agent.start()).rejects.toThrow('Unsafe workspace log');
      expect(f.operations).toHaveLength(0);
    } finally { rmSync(f.root, { recursive: true, force: true }); }
  });
});

test('Camofox uses a private, temporary file instead of copying its key into argv or env', async () => {
  const f = fixture();
  try {
    const key = 'synthetic-camofox-credential';
    const keyPath = join(f.options.omaDir, 'camofox.key');
    writeFileSync(keyPath, key, { mode: 0o600 });
    if (f.administrator !== 0) {
      f.options.identity.uid = f.administrator;
      f.options.consoleIdentity.uid = f.administrator + 1;
    }
    f.options.ports.camofox = 9377;
    let stagedPath = '';
    const run: NativeAgentRunner = async (argv, opts) => {
      if (argv.at(-1) === '--configure-native-camofox') {
        expect(opts?.env?.CAMOFOX_URL).toBe('http://127.0.0.1:9377');
        stagedPath = opts?.env?.OMA_CAMOFOX_KEY_FILE ?? '';
        expect(stagedPath).not.toBe(keyPath);
        expect(readFileSync(stagedPath, 'utf8')).toBe(key);
        expect(lstatSync(stagedPath).uid).toBe(f.options.identity.uid);
        expect(lstatSync(stagedPath).mode & 0o777).toBe(0o400);
        expect(JSON.stringify([argv, opts?.env])).not.toContain(key);
        return { code: 1, stdout: key, stderr: key };
      }
      expect(argv.at(-1)).toBe('--disable-native-camofox');
      expect(opts?.env).not.toHaveProperty('OMA_CAMOFOX_KEY_FILE');
      return { code: 0, stdout: '' };
    };
    const agent = nativeAgent(f.options, { run, adminUid: f.administrator });
    await expect(agent.configureCamofox(true)).rejects.toThrow(/^Could not configure managed Camofox\.$/);
    expect(stagedPath).not.toBe('');
    expect(lstatSync(stagedPath, { throwIfNoEntry: false })).toBeUndefined();
    await agent.configureCamofox(false);
    expect(readFileSync(keyPath, 'utf8')).toBe(key);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('authenticated readiness connects directly to loopback even when HTTP_PROXY is configured', async () => {
  const f = fixture();
  const proxyEnv = { HTTP_PROXY: 'http://127.0.0.1:2', http_proxy: 'http://127.0.0.1:2', NO_PROXY: '', no_proxy: '' };
  const saved = Object.entries(proxyEnv).map(([key]) => [key, process.env[key]] as const);
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: request => {
    if (request.headers.get('authorization') !== `Bearer ${f.workspace}`) return new Response(null, { status: 401 });
    return Response.json({ status: 'ok' });
  } });
  try {
    Object.assign(process.env, proxyEnv);
    f.options.ports.workspace = server.port!;
    const state = await nativeAgent(f.options, { adminUid: f.administrator, run: f.run,
      serviceStates: async () => ({ gateway: 'inactive', kanban: 'inactive', workspace: 'active' }) }).readiness();
    expect(state.services.workspace).toBe(true);
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    server.stop(true);
    rmSync(f.root, { recursive: true, force: true });
  }
});
