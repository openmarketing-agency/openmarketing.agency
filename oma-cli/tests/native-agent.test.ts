import { describe, expect, test } from 'bun:test';
import { chmodSync, chownSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nativeAgent, resolveNativeAgentUser, transientArgs, type NativeAgentOptions, type NativeAgentRunner } from '../src/native-agent';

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

describe('systemd transient argv', () => {
  const home = '/srv/OMA site/.oma/agent';
  const log = '/srv/OMA site/.oma/logs/oma-gateway.log';
  const launcher = '/srv/OMA site/.oma/agent-runtime/releases/1.2.3/bin/hermes';
  const argsFor = (project: string, env = { HERMES_HOME: home, OMA_GATEWAY_PORT: '8642' }) => transientArgs(
    `${project}-gateway.service`, uid, gid, home, log, env, [launcher, 'gateway', 'run'],
  );

  test('keeps space-containing paths whole and scopes each unit to its installation', () => {
    const args = argsFor(prefix);
    expect(args).toContain(`--unit=${prefix}-gateway.service`);
    expect(argsFor('oma-aaaaaaaaaaaaaaaa')).toContain('--unit=oma-aaaaaaaaaaaaaaaa-gateway.service');
    expect(args).toContain(`--working-directory=${home}`);
    expect(args).toContain(`--property=ReadWritePaths="${home}"`);
    expect(args).toContain(`--property=StandardOutput=append:${log}`);
    expect(args).toContain('--property=ProtectSystem=strict');
    expect(args).toContain('--property=KillMode=control-group');
    expect(args).toContain('--expand-environment=no');
    expect(args.slice(-4)).toEqual(['--', launcher, 'gateway', 'run']);
  });

  test('refuses unscoped names, root and unapproved environment entries', () => {
    expect(() => argsFor('other')).toThrow('unit');
    expect(() => transientArgs(`${prefix}-gateway.service`, 0, gid, home, log, {}, [launcher])).toThrow('identity');
    expect(() => argsFor(prefix, { HERMES_HOME: home, OMA_GATEWAY_PORT: '$(not-a-port)' })).toThrow('environment');
    expect(() => transientArgs(`${prefix}-gateway.service`, uid, gid, home, log,
      { API_SERVER_KEY: 'redaction-fixture' }, [launcher])).toThrow('environment');
  });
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

function lifecycleFixture(initial: string[] = [], healthy = true) {
  const f = fixture();
  const active = new Set(initial.map(service => `${prefix}-${service}.service`));
  const operations: string[] = [];
  const probes: string[] = [];
  let time = 0;
  const run: NativeAgentRunner = async (argv, options) => {
    if (argv[0] === '/usr/bin/systemd-run') {
      const unit = argv.find(arg => arg.startsWith('--unit='))!.slice(7);
      operations.push(`start ${unit}`);
      active.add(unit);
    } else if (argv[0] === '/usr/bin/systemctl' && argv[2] === 'stop') {
      operations.push(`stop ${argv[3]}`);
      active.delete(argv[3]);
    } else if (argv[0] === '/usr/bin/systemctl' && argv[2] === 'show') {
      return { code: 0, stdout: active.has(argv[3]) ? 'active\n' : 'inactive\n' };
    }
    return f.run(argv, options);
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
  const agent = nativeAgent(f.options, { adminUid: f.administrator, run, request, portAvailable: async () => true,
    now: () => time, sleep: async ms => { time += ms * (healthy ? 1 : 100); } });
  return { ...f, agent, operations, probes, active };
}

describe('native lifecycle', () => {
  test('starts in dependency order after setup, probes authenticated shapes, and stops in reverse', async () => {
    const f = lifecycleFixture();
    try {
      expect(await f.agent.start()).toEqual({ credentialsChanged: true });
      const byVerb = (verb: string, names: string[]) => names.map(name => `${verb} ${prefix}-${name}.service`);
      expect(f.operations).toEqual(byVerb('start', ['gateway', 'kanban', 'workspace']));
      expect(f.probes).toEqual(['/v1/models', '/api/plugins/kanban/boards', '/health']);
      expect(f.calls.findIndex(([args]) => args.includes('--ensure-maintenance')))
        .toBeLessThan(f.calls.findIndex(([args]) => args[0] === '/usr/bin/systemd-run'));
      expect(f.calls.flatMap(([args]) => args).filter(arg => arg.startsWith('--setenv='))).toContain('--setenv=OMA_WORKSPACE_HOST=127.0.0.1');
      expect(JSON.stringify(f.calls)).not.toContain(f.dashboard);
      expect(lstatSync(f.agent.logPath('gateway')).mode & 0o777).toBe(0o600);
      expect(await f.agent.status()).toEqual({ gateway: 'active', kanban: 'active', workspace: 'active' });
      expect(await f.agent.readiness()).toEqual({ ready: true, services: { gateway: true, kanban: true, workspace: true } });
      await f.agent.stop();
      expect(f.operations.slice(3)).toEqual(byVerb('stop', ['workspace', 'kanban', 'gateway']));
      f.probes.length = 0;
      expect((await f.agent.readiness()).ready).toBe(false);
      expect(f.probes).toHaveLength(0);
    } finally { rmSync(f.root, { recursive: true, force: true }); }
  });

  test('a failed readiness probe rolls back only units started by this call', async () => {
    const f = lifecycleFixture(['gateway'], false);
    try {
      await expect(f.agent.start()).rejects.toThrow('workspace');
      expect(f.operations).toEqual([
        `start ${prefix}-kanban.service`, `start ${prefix}-workspace.service`,
        `stop ${prefix}-workspace.service`, `stop ${prefix}-kanban.service`,
      ]);
      expect([...f.active]).toEqual([`${prefix}-gateway.service`]);
      expect(f.probes.filter(path => path === '/health').length).toBeGreaterThan(1);
    } finally { rmSync(f.root, { recursive: true, force: true }); }
  });

  test('does not start a unit when its loopback port belongs to another process', async () => {
    const f = fixture();
    try {
      const run: NativeAgentRunner = (argv, options) => argv[0] === '/usr/bin/systemctl'
        ? Promise.resolve({ code: 0, stdout: 'inactive\n' }) : f.run(argv, options);
      const agent = nativeAgent(f.options, { adminUid: f.administrator, run, portAvailable: async port => port !== 8643 });
      await expect(agent.start()).rejects.toThrow('8643');
      expect(f.calls).toHaveLength(0);
    } finally { rmSync(f.root, { recursive: true, force: true }); }
  });

  test('refuses to open a log symlink in the system manager', async () => {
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
    const run: NativeAgentRunner = (argv, opts) => argv[0] === '/usr/bin/systemctl'
      ? Promise.resolve({ code: 0, stdout: argv[3].endsWith('-workspace.service') ? 'active\n' : 'inactive\n' })
      : f.run(argv, opts);
    const state = await nativeAgent(f.options, { adminUid: f.administrator, run }).readiness();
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
