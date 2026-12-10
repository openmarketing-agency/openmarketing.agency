import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, chownSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nativeAgent, nativeCallerIdentity, resolveNativeAgentUser, resolveNativeInstallUser, validateNativeAgentProject, verifyInstallDockerAccess, type NativeAgentIdentity, type NativeAgentOptions, type NativeAgentRunner, type NativeAgentService } from '../src/native-agent';
import type { ForegroundCommand } from '../src/foreground-supervisor';
import type { Incident } from '../src/incidents';

const uid = 7711;
const gid = 7712;
const consoleUid = 1000;
const prefix = 'oma-0123456789abcdef';
const account = `oma-agent:x:${uid}:${gid}::/nonexistent:/usr/sbin/nologin`;

function accountLookup(): NativeAgentRunner {
  return async ([command, arg]) => {
    if (command === '/usr/bin/getent' && arg === 'passwd') {
      return { code: 0, stdout: `${account}\n` };
    }
    if (command === '/usr/bin/id' && arg === '-P') {
      return { code: 0, stdout: `oma-agent:*:${uid}:${gid}::0:0:OMA Agent:/nonexistent:/usr/bin/false\n` };
    }

    return { code: 1, stdout: '' };
  };
}

describe('runtime user', () => {
  test('resolves the account and rejects a changed numeric pin', async () => {
    expect(await resolveNativeAgentUser('oma-agent', consoleUid, undefined, accountLookup())).toEqual({ uid, gid });
    await expect(resolveNativeAgentUser('oma-agent', consoleUid, { uid, gid: gid + 1 }, accountLookup())).rejects.toThrow('changed');
  });

  test('rejects root and an explicitly shared Console UID', async () => {
    await expect(resolveNativeAgentUser('root', consoleUid, undefined, async () => {
      throw new Error('must reject before running a command');
    })).rejects.toThrow('non-root');
    await expect(resolveNativeAgentUser('oma-agent', uid, undefined, accountLookup())).rejects.toThrow('distinct');
  });

  test('fresh installs use the sudo caller without requiring a separate account', async () => {
    expect(await resolveNativeInstallUser(String(uid), undefined, accountLookup())).toEqual({
      agentUser: String(uid), identity: { uid, gid }, consoleUid: 1000,
    });
    const user1000: NativeAgentRunner = async (argv) => {
      const result = await accountLookup()(argv);
      return { ...result, stdout: result.stdout.replace(`:${uid}:`, ':1000:') };
    };
    expect(await resolveNativeInstallUser('1000', undefined, user1000)).toEqual({
      agentUser: '1000', identity: { uid: 1000, gid }, consoleUid: 10001,
    });
    await expect(resolveNativeInstallUser('1000', 1000, user1000)).rejects.toThrow('distinct');
    for (const invalid of [undefined, '0', 'root']) {
      await expect(resolveNativeInstallUser(invalid, undefined, accountLookup())).rejects.toThrow('sudo oma install');
    }
  });
});

// Use the host's actual passwd tools and records, without adding or editing accounts.
test('OS account lookup agrees by name and UID for the daemon account', async () => {
  const lookup: NativeAgentRunner = async ([command, ...args]) => {
    const result = spawnSync(command, args, { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', LANG: 'C' } });
    return { code: result.status ?? -1, stdout: result.stdout ?? '' };
  };
  expect(await resolveNativeAgentUser('daemon', consoleUid, undefined, lookup)).toEqual({ uid: 1, gid: 1 });
  expect(await resolveNativeAgentUser('1', consoleUid, { uid: 1, gid: 1 }, lookup)).toEqual({ uid: 1, gid: 1 });
  if (process.platform === 'darwin' && process.getuid!() !== 0) {
    const current = String(process.getuid!());
    expect(await resolveNativeAgentUser(current, undefined, undefined, lookup)).toEqual({
      uid: process.getuid!(), gid: process.getgid!(),
    });
  }
});

test.skipIf(process.geteuid?.() !== 0)('installed launcher probes project access as the pinned account', async () => {
  const identity = await resolveNativeAgentUser('daemon', consoleUid);
  await validateNativeAgentProject('/usr', identity);
  const rootHome = process.platform === 'darwin' ? '/private/var/root' : '/root';
  const permissions = lstatSync(rootHome, { throwIfNoEntry: false })?.mode;
  if (permissions !== undefined && (permissions & 0o777) === 0o700) {
    await expect(validateNativeAgentProject(rootHome, identity)).rejects.toThrow('must be traversable');
  }
});

const testCallerUid = process.env.SUDO_UID;
test.skipIf(process.geteuid?.() !== 0 || !testCallerUid)('installed launcher preserves access through a supplementary group', async () => {
  const { identity } = await resolveNativeInstallUser(testCallerUid);
  const groups = spawnSync('/usr/bin/id', ['-G', testCallerUid!], { encoding: 'utf8' });
  expect(groups.status).toBe(0);
  const group = groups.stdout.trim().split(/\s+/).map(Number).find(gid => gid > 0 && gid !== identity.gid);
  expect(group).toBeDefined();
  // A private temp directory below a writable parent would fail the production path check.
  const parent = process.platform === 'darwin' ? '/private/var' : '/';
  const project = mkdtempSync(join(parent, 'oma-group-probe-'));
  try {
    chownSync(project, 0, group!);
    chmodSync(project, 0o750);
    await validateNativeAgentProject(project, identity);
  } finally { rmSync(project, { recursive: true }); }
});

test('fresh install requires Docker daemon access under the invoking identity and pinned socket', async () => {
  const binary = '/usr/bin/docker';
  const host = 'unix:///var/run/docker.sock';
  await expect(verifyInstallDockerAccess({ uid, gid }, { binary, host }, async (argv, options) => {
    expectInstalledArgv(argv, { uid, gid }, binary);
    expect(argv.slice(-4)).toEqual([binary, 'version', '--format', '{{.Server.Version}}']);
    expect(options?.env?.DOCKER_HOST).toBe(host);
    expect(options?.cwd).toBe('/');
    return { code: 0, stdout: '29.0.0' };
  })).resolves.toBeUndefined();
  await expect(verifyInstallDockerAccess({ uid, gid }, { binary, host }, async () => ({
    code: 1, stdout: '', stderr: 'dial unix /var/run/docker.sock: connect: permission denied',
  }))).rejects.toThrow(/UID 7711.*does not have permission to access Docker.*\/var\/run\/docker\.sock/);
  await expect(verifyInstallDockerAccess({ uid, gid }, { binary, host }, async () => ({
    code: 1, stdout: '', stderr: 'dial unix /var/run/docker.sock: connect: connection refused',
  })))
    .rejects.toThrow(/UID 7711.*\/var\/run\/docker\.sock.*without sudo/);
});

function expectInstalledArgv(argv: readonly string[], identity: { uid: number; gid: number }, command: string) {
  expect(argv).toContain(command);
  if (process.platform === 'linux') {
    expect(argv.slice(0, 5)).toEqual(['/usr/bin/setpriv', `--reuid=${identity.uid}`, `--regid=${identity.gid}`,
      '--init-groups', '--']);
  } else {
    expect(argv[0]).toBe('/usr/bin/ruby');
    expect(argv.slice(argv.indexOf('--') + 1, argv.indexOf(command))).toEqual([String(identity.uid), String(identity.gid)]);
  }
}

function chownFixture(path: string, gid: number, uid = 0) {
  if (process.getuid!() === 0) chownSync(path, uid, gid);
}

function fixture(agentIdentity?: NativeAgentIdentity) {
  // The real launcher probe needs a parent traversable by a different user on macOS.
  const parent = agentIdentity && process.platform === 'darwin' ? '/private/var' : realpathSync(tmpdir());
  const root = mkdtempSync(join(parent, 'oma native test '));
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
  const primaryGroup = lstatSync(omaDir).gid || gid;
  const identity = agentIdentity ?? { uid, gid: primaryGroup };
  if (administrator === 0) {
    // The child runner is mocked; root CI still exercises actual file ownership.
    chownFixture(omaDir, identity.gid);
  }
  const options: NativeAgentOptions = { project: prefix, omaDir, releaseDir,
    identity, consoleIdentity: { uid: administrator || consoleUid, gid: primaryGroup },
    ports: { gateway: 18642, workspace: 18643, dashboard: 19119, console: 3000 } };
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

test.skipIf(process.geteuid?.() === 0)('recovery dispatch requires a ready broker and runs before releasing its pipe', async () => {
  const f = fixture();
  try {
    chmodSync(f.options.omaDir, 0o700);
    const executable = join(f.options.releaseDir, f.paths.commands.hermes);
    writeFileSync(executable, `#!/bin/sh
case "$*" in '--run-module hermes_cli.oma_maintenance gate-recovery') ;; *) exit 2 ;; esac
[ "$HERMES_KANBAN_HOME" = "$PWD" ] || exit 2
IFS= read -r grant || exit 2
printf '%s' "$grant" > gate-input
[ -f gate-open ] || exit 1
printf 'ready\n'
IFS= read -r expected_eof && exit 2
touch gate-closed
`);
    const identity = nativeCallerIdentity();
    const agent = nativeAgent({ ...f.options, identity, consoleIdentity: identity }, { callerOwned: true });
    const incident: Incident = { id: 'cdc5d2c4-8261-4614-9d1e-cb0375dc0a03', task_id: 't_original',
      source: 'catalog', target: 'wordpress', app_id: 'wordpress', instance_id: 'local', deployment_id: null,
      first_seen: 1, last_seen: 1, occurrences: 1, state: 'open', delivery: 'delivered', evidence: { reason: 'exited' } };
    const grant = 'a'.repeat(64);
    const admit = agent.authorizeRecovery(grant);
    let dispatched = 0;
    const dispatch = async () => {
      expect(existsSync(join(f.agentHome, 'gate-closed'))).toBe(false);
      dispatched++;
      return 'started' as const;
    };
    expect(await admit(incident, dispatch)).toBe('refused');
    expect(dispatched).toBe(0);
    writeFileSync(join(f.agentHome, 'gate-open'), '');
    expect(await admit(incident, dispatch)).toBe('started');
    expect(dispatched).toBe(1);
    expect(existsSync(join(f.agentHome, 'gate-closed'))).toBe(true);
    expect(JSON.parse(readFileSync(join(f.agentHome, 'gate-input'), 'utf8'))).toEqual({ incident_id: incident.id, task_id: incident.task_id, ticket: grant });
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

describe('native setup', () => {
  test('runs the embedded bootstrap and seed as the pinned UID, then mirrors exact bytes without rewriting identical copies', async () => {
    const f = fixture();
    try {
      const agent = nativeAgent(f.options, { run: f.run, adminUid: f.administrator });
      const gatewayCopy = join(f.keys, 'gateway.key');
      const workspaceCopy = join(f.keys, 'workspace.key');
      expect(await agent.setup({ provisionMissing: true })).toEqual({ credentialsChanged: true });
      const [[bootstrap, bootOptions], [seed], [read]] = f.calls;
      expectInstalledArgv(bootstrap, f.options.identity, join(f.options.releaseDir, f.paths.storePython));
      expect(bootstrap.slice(-2)).toEqual(['--native', '--provision-missing']);
      expect(bootOptions?.stdin).toContain('def bootstrap_native(');
      expect(bootOptions?.env?.HERMES_HOME).toBe(f.agentHome);
      expect(bootOptions?.env?.OMA_GATEWAY_PORT).toBe('18642');
      expect(bootOptions?.env).not.toHaveProperty('OPENROUTER_API_KEY');
      expect(seed.slice(-5)).toEqual(['hermes_cli.oma_campaigns.standalone', 'seed', '--install-dir',
        join(f.options.releaseDir, f.paths.repoDir), '--ensure-maintenance']);
      expect(read.at(-1)).toBe('--read-native-credentials');
      expectInstalledArgv(read, f.options.identity, join(f.options.releaseDir, f.paths.storePython));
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

function lifecycleFixture(initial: NativeAgentService[] = [], healthy = true, bridge = false, localDev = false, agentIdentity?: NativeAgentIdentity) {
  const f = fixture(agentIdentity);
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
  const identity = localDev ? { uid: f.administrator, gid: process.getegid!() } : f.options.identity;
  if (localDev) chmodSync(f.options.omaDir, 0o700);
  const options = { ...f.options, identity, consoleIdentity: localDev ? identity : f.options.consoleIdentity,
    ports: { ...f.options.ports, ...(bridge ? { appManager: 8644 } : {}) } };
  const agent = nativeAgent(options, { adminUid: f.administrator, callerOwned: localDev, run: f.run, foreground, request, portAvailable: async () => true,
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
      expect(f.launches[0].env.API_SERVER_PORT).toBe('18642');
      expect(f.launches[1].argv.slice(-2)).toEqual(['--port', '19119']);
      const workspace = f.launches[2];
      expect(workspace.env.OMA_WORKSPACE_HOST).toBe('127.0.0.1');
      expect(workspace.env.OMA_WORKSPACE_PORT).toBe('18643');
      expect(workspace.env.HERMES_DASHBOARD_PORT).toBe('19119');
      const launcher = join(f.options.releaseDir, f.paths.commands.hermes);
      expectInstalledArgv(workspace.argv, f.options.identity, launcher);
      expect(workspace.argv.slice(-3)).toEqual([launcher, '--run-module', 'hermes_cli.oma_workspace.server']);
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

  test.skipIf(process.platform !== 'darwin' || process.geteuid?.() === 0)('the macOS installed launcher fails closed without root', async () => {
    const f = lifecycleFixture();
    try {
      await f.agent.start();
      const { argv, cwd, env } = f.launches[0];
      const result = spawnSync(argv[0], argv.slice(1), { cwd, env, encoding: 'utf8' });
      expect(result.status).toBe(1);
      expect(result.stderr.trim()).toBe('Invalid OMA agent identity.');
    } finally { rmSync(f.root, { recursive: true, force: true }); }
  });

  async function checkWorkspaceCredentials(localDev: boolean) {
    const f = lifecycleFixture([], true, true, localDev);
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
      // Every worker, and the agents it runs, can publish public files the Console serves.
      expect(new Set(f.launches.map(({ env }) => env.OMA_STATIC_DIR))).toEqual(new Set([join(f.options.omaDir, 'static')]));
      const externalKey = join(privateDir, 'external-mcp-admin.key');
      const consoleKey = join(f.keys, 'external-mcp-admin.key');
      expect(workspace.env.OMA_CONNECTOR_PRIVATE_DIR).toBe(privateDir);
      expect(workspace.env.OMA_EXTERNAL_MCP_ADMIN_KEY_FILE).toBe(externalKey);
      expect(readFileSync(externalKey, 'utf8')).toMatch(/^[a-f0-9]{64}$/);
      expect(readFileSync(consoleKey, 'utf8')).toBe(readFileSync(externalKey, 'utf8'));
      expect(lstatSync(privateDir).mode & 0o777).toBe(0o700);
      expect(lstatSync(privateDir).uid).toBe(f.options.identity.uid);
      expect(lstatSync(provisionDir).mode & 0o777).toBe(localDev ? 0o700 : 0o710);
      expect(lstatSync(provisionDir).uid).toBe(f.administrator);
      expect(lstatSync(provisionPath).mode & 0o777).toBe(0o400);
      expect(lstatSync(provisionPath).uid).toBe(f.options.identity.uid);
      const provisionValue = readFileSync(provisionPath, 'utf8');
      const externalValue = readFileSync(consoleKey, 'utf8');
      expect(provisionValue).toMatch(/^[a-f0-9]{64}$/);
      expect(credentials.provisionKey).toBe(provisionValue);
      expect(new Set([provisionValue, credentials.inventoryKey, credentials.operatorKey, credentials.workspaceKey, f.gateway, externalValue]).size).toBe(6);
      expect(JSON.stringify(f.launches)).not.toContain(provisionValue);
      expect(JSON.stringify(f.launches)).not.toContain(externalValue);
      expect(Object.values(credentials)).not.toContain(externalValue);
      expect(workspace.env.OMA_APP_MANAGER_PROVISION_KEY_FILE).toBe(provisionPath);
      expect(workspace).not.toHaveProperty('privateInput');
      expect(workspace.env.OMA_APP_MANAGER_URL).toBe('http://127.0.0.1:8644');
      expect(workspace.env.OMA_APP_MANAGER_INVENTORY_KEY_FILE).toBe(inventoryKey);
      const inventoryValue = readFileSync(inventoryKey, 'utf8');
      const operatorPath = join(f.keys, 'app-manager.key');
      const operatorValue = readFileSync(operatorPath, 'utf8');
      const incidentPath = join(f.keys, 'incidents.key');
      expect(readFileSync(incidentPath, 'utf8')).toBe(credentials.incidentKey);
      expect(lstatSync(incidentPath).mode & 0o777).toBe(0o400);
      expect(Object.values({ ...credentials, operatorKey: undefined })).not.toContain(operatorValue);
      expect(JSON.stringify(f.launches)).not.toContain(incidentPath);
      expect(JSON.stringify(f.launches)).not.toContain(credentials.incidentKey);
      expect(inventoryValue).toMatch(/^[a-f0-9]{64}$/);
      expect(operatorValue).toMatch(/^[a-f0-9]{64}$/);
      expect(operatorValue).not.toBe(inventoryValue);
      expect(lstatSync(inventoryKey).mode & 0o777).toBe(0o400);
      expect(lstatSync(operatorPath).mode & 0o777).toBe(0o400);

      const recoveryPath = join(readerDir, 'recovery.key');
      const recoveryValue = readFileSync(recoveryPath, 'utf8');
      expect(lstatSync(recoveryPath).mode & 0o777).toBe(0o400);
      expect(lstatSync(recoveryPath).uid).toBe(f.options.identity.uid);
      expect(recoveryValue).toBe(credentials.recoveryKey);
      expect(new Set(Object.values(credentials).filter(value => typeof value === 'string')).size).toBe(6);
      expect(JSON.stringify(f.launches)).not.toContain(recoveryValue);
      expect(workspace.env.OMA_APP_MANAGER_RECOVERY_KEY_FILE).toBeUndefined();
      for (const worker of f.launches.slice(0, 2)) {
        expect(Object.entries(worker.env).filter(([key]) => /^OMA_(CONNECTOR|APP_MANAGER|EXTERNAL_MCP_ADMIN)/.test(key)))
          .toEqual([['OMA_APP_MANAGER_URL', 'http://127.0.0.1:8644'], ['OMA_APP_MANAGER_RECOVERY_KEY_FILE', recoveryPath]]);
        expect(worker).not.toHaveProperty('privateInput');
      }
      const launcher = join(f.options.releaseDir, f.paths.commands.hermes);
      for (const { argv } of f.launches) {
        if (localDev) expect(argv[0]).toBe(launcher);
        else expectInstalledArgv(argv, f.options.identity, launcher);
      }
      expect(JSON.stringify(f.launches)).not.toContain(operatorPath);
      expect(JSON.stringify(f.launches)).not.toContain(operatorValue);
      expect(JSON.stringify(f.launches)).not.toContain(inventoryValue);
      expect(await f.agent.setup()).toEqual({ credentialsChanged: false });
    } finally { rmSync(f.root, { recursive: true, force: true }); }
  }

  test.skipIf(process.geteuid?.() !== 0)('installed Workspace gets distinct credentials through protected paths', () => checkWorkspaceCredentials(false));
  test.skipIf(process.geteuid?.() === 0)('checkout Workspace gets distinct credentials and runs without a privilege wrapper', () => checkWorkspaceCredentials(true));

  test.skipIf(process.geteuid?.() !== 0)('legacy provision parent gains traversal without rotating keys or granting Console read access', async () => {
    const agent = await resolveNativeAgentUser('daemon', consoleUid);
    const f = lifecycleFixture([], true, true, false, agent);
    try {
      await f.agent.setup();
      const parent = join(f.options.omaDir, 'app-provision-private');
      const provision = join(parent, 'provision.key');
      const consoleOperator = join(f.keys, 'app-manager.key');
      const consoleAdmin = join(f.keys, 'external-mcp-admin.key');
      const agentInventory = join(f.options.omaDir, 'app-inventory-private', 'inventory.key');
      const agentAdmin = join(f.options.omaDir, 'connector-private', 'external-mcp-admin.key');
      const originals = [provision, consoleOperator, consoleAdmin, agentInventory, agentAdmin];
      const snapshot = (path: string) => {
        const { ino, mode, uid, gid } = lstatSync(path);
        return { ino, mode, uid, gid, value: readFileSync(path, 'utf8') };
      };
      const previous = originals.map(snapshot);
      chmodSync(parent, 0o700);
      const hardlink = join(parent, 'duplicate');
      linkSync(provision, hardlink);
      await expect(f.agent.start()).rejects.toThrow('invalid app-manager bridge credential');
      expect(lstatSync(parent).mode & 0o777).toBe(0o700);
      expect(f.launches).toHaveLength(0);
      rmSync(hardlink);

      expect(await f.agent.start()).toEqual({ credentialsChanged: true });
      expect(lstatSync(parent).mode & 0o777).toBe(0o710);
      expect(originals.map(snapshot)).toEqual(previous);
      expect(await f.agent.setup()).toEqual({ credentialsChanged: false });

      chmodSync(f.root, 0o755);
      const { argv, env } = f.launches[2];
      const index = argv.indexOf(join(f.options.releaseDir, f.paths.commands.hermes));
      const runAsAgent = (command: string, ...args: string[]) =>
        spawnSync(argv[0], [...argv.slice(1, index), command, ...args], { env, encoding: 'utf8' });
      expect(runAsAgent('/usr/bin/id', '-u').stdout.trim()).toBe(String(agent.uid));
      expect(runAsAgent('/usr/bin/id', '-G').stdout.trim().split(/\s+/)).toContain(String(agent.gid));
      for (const path of [provision, agentInventory, agentAdmin]) expect(runAsAgent('/bin/test', '-r', path).status).toBe(0);
      for (const path of [consoleOperator, consoleAdmin]) expect(runAsAgent('/bin/test', '-r', path).status).toBe(1);
      // The Console runs with numeric container IDs, not a native passwd entry.
      expect(spawnSync('/bin/test', ['-r', provision], { ...f.options.consoleIdentity, env }).status).toBe(1);
    } finally { rmSync(f.root, { recursive: true, force: true }); }
  });

  test.skipIf(process.geteuid?.() === 0)('ordinary dev start backfills missing credentials and preserves existing files', async () => {
    const f = lifecycleFixture([], true, true, true);
    try {
      await f.agent.setup();
      const connector = join(f.options.omaDir, 'connector-private');
      const provision = join(f.options.omaDir, 'app-provision-private');
      const consoleAdmin = join(f.keys, 'external-mcp-admin.key');
      const workspaceAdmin = join(connector, 'external-mcp-admin.key');
      // Model an existing checkout that predates the two new credential audiences.
      for (const path of [connector, provision, consoleAdmin]) rmSync(path, { recursive: true, force: true });
      const existing = [join(f.keys, 'gateway.key'), join(f.keys, 'workspace.key'), join(f.keys, 'app-manager.key'),
        join(f.options.omaDir, 'app-inventory-private', 'inventory.key')];
      const snapshot = (path: string) => [lstatSync(path).ino, readFileSync(path, 'utf8')] as const;
      const before = existing.map(snapshot);

      expect(await f.agent.start()).toEqual({ credentialsChanged: true });
      expect(existing.map(snapshot)).toEqual(before);
      expect(f.calls.some(([args]) => args.includes('--provision-missing'))).toBe(false);

      const allKeys = [...existing, join(provision, 'provision.key'), consoleAdmin, workspaceAdmin];
      const after = allKeys.map(snapshot);
      f.active.clear();
      expect(await f.agent.start()).toEqual({ credentialsChanged: false });
      expect(allKeys.map(snapshot)).toEqual(after);

      // Either missing copy can be restored without rotating the surviving admin key.
      for (const [missing, survivor] of [[consoleAdmin, workspaceAdmin], [workspaceAdmin, consoleAdmin]]) {
        const survivingKey = snapshot(survivor);
        rmSync(missing);
        f.active.clear();
        expect(await f.agent.start()).toEqual({ credentialsChanged: true });
        expect(snapshot(survivor)).toEqual(survivingKey);
        expect(readFileSync(missing, 'utf8')).toBe(survivingKey[1]);
      }
    } finally { rmSync(f.root, { recursive: true, force: true }); }
  });

  test.skipIf(process.geteuid?.() === 0)('dev start refuses non-private or symlinked credential directories', async () => {
    const f = lifecycleFixture([], true, true, true);
    try {
      const outside = join(f.root, 'outside');
      mkdirSync(outside, { mode: 0o700 });
      for (const name of ['connector-private', 'app-provision-private']) {
        const path = join(f.options.omaDir, name);
        mkdirSync(path, { mode: 0o755 });
        await expect(f.agent.start()).rejects.toThrow('Unsafe OMA workspace private directory');
        expect(lstatSync(path).mode & 0o777).toBe(0o755);
        rmSync(path, { recursive: true });
        symlinkSync(outside, path);
        await expect(f.agent.start()).rejects.toThrow('Unsafe OMA workspace private directory');
        expect(lstatSync(path).isSymbolicLink()).toBe(true);
        expect(existsSync(join(outside, 'external-mcp-admin.key')) || existsSync(join(outside, 'provision.key'))).toBe(false);
        rmSync(path);
      }
      expect(f.launches).toHaveLength(0);
    } finally { rmSync(f.root, { recursive: true, force: true }); }
  });

  test.skipIf(process.geteuid?.() === 0)('existing dev External MCP copies must match and stay separate from other audiences', async () => {
    const f = lifecycleFixture([], true, true, true);
    try {
      await f.agent.setup();
      const consoleAdmin = join(f.keys, 'external-mcp-admin.key');
      const workspaceAdmin = join(f.options.omaDir, 'connector-private', 'external-mcp-admin.key');
      const replace = (path: string, value: string) => { rmSync(path); writeFileSync(path, value, { mode: 0o400 }); };
      const previous = readFileSync(consoleAdmin, 'utf8');
      replace(workspaceAdmin, f.workspace);
      await expect(f.agent.start()).rejects.toThrow('do not match');
      expect(readFileSync(consoleAdmin, 'utf8')).toBe(previous);
      expect(readFileSync(workspaceAdmin, 'utf8')).toBe(f.workspace);
      replace(consoleAdmin, f.workspace);
      await expect(f.agent.start()).rejects.toThrow('audiences must use different keys');
      expect(f.launches).toHaveLength(0);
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
      const agent = nativeAgent(f.options, { adminUid: f.administrator, run: f.run, foreground, portAvailable: async port => port !== 18643 });
      await expect(agent.start()).rejects.toThrow('18643');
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

test('supervisor shutdown cancels a stalled authenticated readiness probe', async () => {
  const f = fixture();
  const stop = new AbortController();
  const entered = Promise.withResolvers<void>();
  const response = Promise.withResolvers<Response>();
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(request) {
    if (request.headers.get('X-Hermes-Session-Token') !== f.dashboard || new URL(request.url).pathname !== '/api/plugins/kanban/boards') {
      return new Response(null, { status: 401 });
    }
    entered.resolve();
    return response.promise;
  } });
  try {
    f.options.ports.dashboard = server.port!;
    const check = nativeAgent(f.options, { adminUid: f.administrator, run: f.run, signal: stop.signal,
      serviceStates: async () => ({ gateway: 'inactive', kanban: 'active', workspace: 'inactive' }) }).readiness();
    await entered.promise;
    stop.abort();
    await expect(check).rejects.toMatchObject({ name: 'AbortError' });
  } finally {
    response.resolve(Response.json({ boards: [] }));
    server.stop(true);
    rmSync(f.root, { recursive: true, force: true });
  }
});
