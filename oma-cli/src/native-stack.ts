import { randomBytes } from 'node:crypto';
import { existsSync, chmodSync, chownSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';

import { freeLoopbackPort, loopbackRequest, nativeAgent, nativeAgentServices, nativeCallerIdentity, resolveNativeAgentUser, resolveNativeInstallUser, validateNativeAgentProject, verifyInstallDockerAccess, type NativeAgentIdentity, type NativeAgentService } from './native-agent';
import { createForegroundSupervisor } from './foreground-supervisor';
import { agentSocket, queryAgentSupervisor, serveAgentSupervisor, startAgentSupervisor, stopAgentSupervisor, type AgentSupervisorStatus, type StartupScope } from './native-supervisor';
import { pruneNativeSnapshots, restoreNativeState, snapshotNativeState } from './native-backup';
import { nativeComposeSpec, nativeDeploymentSettings, defaultAppManagerPort, type NativeSettings } from './native-compose';
import { startNativeAppManager } from './native-app-manager';
import { CatalogDockerUnavailable, catalogConfigured, prepareConsoleBackend, probeConsoleIngress, stageCatalogUrlMigration, syncCatalogRuntime, validateCatalogIngress, withCatalogUpgradeLock } from './catalog-runtime';
import { prepareRelayDirectory, startConsoleRelay } from './console-relay';
import { createConsoleDomainControl } from './console-domain';
import { initializeOperatorConfig } from './operator-config';
import { managedConnectorStatePath } from './managed-tunnel-peer';
import { HELPER_IMAGE, TRAEFIK_IMAGE } from './app-manager/docker/images';
import { Context } from './app-manager/core/context';
import { publicAppAccessTargets, publicAppProbes } from './app-manager/apps/domains';
import { consolePublicProbe, readTunnelHealth } from './tunnel-health';
import { runPublicAccessVerification } from './public-access-check';
import { readCatalogHealth, recoverCatalogContainers } from './catalog-health';
import { incidentJournal, incidentSummary, type IncidentInput } from './incidents';
import { catalogSubject, coreSubject, dockerFailure, incidentMonitor } from './incident-monitor';
import { maintenanceEnabled, readMaintenanceSetting, setMaintenanceEnabled } from './maintenance-setting';
import { dockerImagePlatform, installedBaseEnv, installedDocker, type NativeDockerPin } from './native-docker';
import { run as runDocker } from './docker';
import { progress, trackProgress, warning } from './progress';
import { inInstallationDirectory, validateStackProjectDirectory } from './installation-directory';
import { AppBridgeError } from './host-app-manager';
import type { AppStage, ReportAppProgress } from './app-manager/core/progress';
import { nativeTransition } from './native-transition';
import { assertStackOperation, stackOperationIdentity, stackOperationRunning, withStackOperation } from './stack-operation';
import { operationLockDescriptors, withStartupLocks } from './file-lock';
import { consoleWatch, watchLocalCompose } from './console-watch';
import { checkoutAgentDirectory, checkoutArtifacts, checkoutConsoleImage, checkoutConsoleSource, checkoutVersion, composeFileName, composeProject,
  isCheckout, validateCheckout } from './checkout-runtime';
import { compare, nativeRegistryManifest, nativeReleases, stageNativeAgent, verifyNativeConsoleImage, withNativeAgentDownload, withNativeBundle,
  withNativeBundleDownload, type NativeManifest, parseNativeManifest } from './release';

export type StackTarget = 'agent' | 'console' | 'camofox';
export type StackRow = { name: string; state: string; health: string };
export type StackStatus = { version: string | null; ready: boolean; services: StackRow[]; credentials?: Record<string, string>;
  incidents?: { open: number; pending: number; enabled: boolean; maintenance: boolean } | { unavailable: true } };
type Container = { Service: string; State: string; Health?: string };
type RuntimeArtifacts = Pick<NativeManifest, 'version' | 'images'> & { generation?: string };

type NativePin = { schema: 1; agentUser: string; identity: NativeAgentIdentity; consoleIdentity: NativeAgentIdentity; settings: NativeSettings;
  docker?: NativeDockerPin; consoleImageId?: string; dev?: boolean; generation?: string };
async function releaseStep<T>(description: string, work: () => Promise<T>): Promise<T> {
  progress(description);
  try { return await work(); }
  catch (error) {
    if (error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name)) {
      throw new Error(`Timed out: ${description}. Check this host's connection to the OMA release server, or use a verified offline bundle.`, { cause: error });
    }
    throw error;
  }
}
const active = (state: string) => ['running', 'restarting', 'paused', 'active', 'activating', 'deactivating', 'refreshing', 'reloading', 'maintenance'].includes(state);
const read = (path: string) => {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || st.size > 128 * 1024 || st.uid !== process.geteuid?.() || (st.mode & 0o022)) throw new Error(`Unsafe OMA file: ${path}`);
    return readFileSync(fd, 'utf8');
  } finally { closeSync(fd); }
};
const nativeManifestName = 'oma-native-stack.json';
const retiredManifestName = 'oma-native-stack.uninstalled.json';
export function installedNative(oma: string) {
  const root = lstatSync(oma, { throwIfNoEntry: false });
  if (!root) return null;
  if (!root.isDirectory()) throw new Error('Refusing a symlinked or non-directory .oma path.');
  if (root.uid !== process.geteuid?.() || (root.mode & 0o022)) throw new Error('Run OMA as the account that owns this .oma directory.');
  if (lstatSync(join(oma, 'local-dev'), { throwIfNoEntry: false })) {
    throw new Error('This checkout has a local development install. Use a separate directory for a released stack.');
  }
  const path = join(oma, nativeManifestName);
  if (!lstatSync(path, { throwIfNoEntry: false })) {
    if (lstatSync(join(oma, 'oma-stack.json'), { throwIfNoEntry: false })) {
      throw new Error('Docker-agent installations are no longer supported. Use a new installation directory; existing data was not changed.');
    }
    return null;
  }
  return parseNativeManifest(read(path), 'installed');
}
export function nativeHostPlatform() {
  if ((process.platform === 'linux' || process.platform === 'darwin') && (process.arch === 'x64' || process.arch === 'arm64')) {
    return `${process.platform}/${process.arch === 'x64' ? 'amd64' : 'arm64'}`;
  }
  throw new Error('Native OMA production requires macOS or Linux on amd64 or arm64.');
}

function protectedDir(path: string, expected: NativeAgentIdentity, mode: number, create = false) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info && create) {
    mkdirSync(path, { mode });
    const created = lstatSync(path);
    if (created.uid !== expected.uid || created.gid !== expected.gid) chownSync(path, expected.uid, expected.gid);
    chmodSync(path, mode);
    return;
  }
  if (!info?.isDirectory() || info.uid !== expected.uid || info.gid !== expected.gid || (info.mode & 0o7777) !== mode) {
    throw new Error(`Unsafe OMA directory or unexpected owner: ${path}`);
  }
}
function atomic(path: string, data: string) {
  const stage = `${path}.stage-${randomBytes(8).toString('hex')}`;
  try { writeFileSync(stage, data, { flag: 'wx', mode: 0o600 }); renameSync(stage, path); }
  finally { rmSync(stage, { force: true }); }
}
const numeric = (input: string, label: string) => {
  if (!/^[1-9][0-9]*$/.test(input) || Number(input) >= 0xffffffff) throw new Error(`${label} must be a non-root numeric ID.`);
  return Number(input);
};
const account = (name: string) => process.env[name] || undefined;
const configPath = (oma: string) => join(oma, 'native-install.json');

// Relative for the Unix socket path limit, like agentSocket. Keep the listener
// inside the root-only logs directory as well as setting its socket mode.
const browserSocket = './.oma/logs/camofox.sock';
function browserSocketEntry() {
  const parent = lstatSync('./.oma/logs', { throwIfNoEntry: false });
  if (!parent) return;
  if (!parent.isDirectory() || parent.uid !== process.geteuid?.() || (parent.mode & 0o7777) !== 0o700) {
    throw new Error('Unsafe OMA supervisor logs directory.');
  }
  const entry = lstatSync(browserSocket, { throwIfNoEntry: false });
  if (entry && (!entry.isSocket() || entry.uid !== process.geteuid?.() || (entry.mode & 0o777) !== 0o600)) {
    throw new Error('Unsafe OMA Camofox supervisor socket.');
  }
  return entry;
}
type SupervisedBrowser = {
  pause(): Promise<void>; resume(): Promise<void>; signal: AbortSignal;
  cancelled: AbortSignal; expected?: boolean; report?: ReportAppProgress;
};
function readPin(oma: string): NativePin {
  const pin: NativePin = JSON.parse(read(configPath(oma)));
  if (pin?.schema !== 1 || typeof pin.agentUser !== 'string' || !pin.identity || !pin.consoleIdentity || !pin.settings?.ports || !pin.settings.console) throw new Error('Invalid native OMA identity or configuration.');
  if (pin.docker && (typeof pin.docker.binary !== 'string' || typeof pin.docker.host !== 'string')) throw new Error('Invalid pinned OMA Docker settings.');
  if (pin.consoleImageId !== undefined && (typeof pin.consoleImageId !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(pin.consoleImageId))) {
    throw new Error('Invalid pinned OMA Console image ID.');
  }
  pin.settings.ports.appManager ??= defaultAppManagerPort;
  return pin;
}
const composeInvocation = (dir: string, oma: string, project: string, file: string, args: string[], browser: boolean) => {
  read(file);
  let key = '';
  if (browser) {
    const file = join(oma, 'camofox.key');
    if ((lstatSync(file).mode & 0o7777) !== 0o600) throw new Error('Expected a private Camofox key file (0600).');
    key = read(file).trim();
    if (!/^[0-9a-f]{64}$/.test(key)) throw new Error('Invalid managed Camofox key.');
  }
  const command = ['compose', '--project-name', project, '--project-directory', dir, '--env-file', '/dev/null', '-f', file,
    ...(browser ? ['--profile', 'browser'] : []), ...args];
  return { command, env: { OMA_CAMOFOX_API_KEY: key } };
};
export function installedCatalogDocker(dir: string) {
  const oma = join(dir, '.oma');
  if (isCheckout(dir)) {
    validateCheckout(dir);
    checkoutArtifacts(oma);
    if (!lstatSync(configPath(oma), { throwIfNoEntry: false })) throw new Error('Start the checkout once to pin its local Docker engine.');
  } else {
    if (!lstatSync(join(oma, nativeManifestName), { throwIfNoEntry: false })) return;
    if (!installedNative(oma)) return;
  }
  validateStackProjectDirectory(dir);
  const docker = installedDocker(readPin(oma).docker);
  return { dockerEnv: docker.env, dockerBinary: docker.binary };
}
export function installedTunnelSettings(dir: string): NativeSettings {
  validateStackProjectDirectory(dir);
  return readPin(join(dir, '.oma')).settings;
}
function containerList(raw: string): Container[] {
  const text = raw.trim();
  return text ? text.startsWith('[') ? JSON.parse(text) : text.split('\n').map(line => JSON.parse(line)) : [];
}
export const consoleProbe = `
const fs = require('node:fs');
async function test(base, key, route, valid) {
  const response = await fetch(base + route, {headers: {Authorization: 'Bearer ' + fs.readFileSync(key, 'utf8').trim()}, signal: AbortSignal.timeout(3000)});
  if (!response.ok || !valid(await response.json())) process.exitCode = 1;
}
async function testAppManager() {
  // A previous Console Compose spec can be restored during an upgrade rollback.
  if (!process.env.OMA_APP_MANAGER_URL) return;
  const response = await fetch(process.env.OMA_APP_MANAGER_URL + '/apps/operations/' + '0'.repeat(32), {headers: {Authorization: 'Bearer ' + fs.readFileSync(process.env.OMA_APP_MANAGER_API_KEY_FILE, 'utf8').trim()}, redirect: 'error', signal: AbortSignal.timeout(3000)});
  const data = await response.json();
  // A known-missing operation proves reachability and operator authentication
  // without requiring Docker/catalog access or an initialized manager.
  if (response.status !== 404 || data.error !== 'App-manager request not found or expired.') process.exitCode = 1;
}
Promise.all([
  test(process.env.OMA_AGENT_URL, process.env.OMA_AGENT_API_KEY_FILE, '/v1/models', data => Array.isArray(data.data)),
  test(process.env.OMA_WORKSPACE_URL, process.env.OMA_WORKSPACE_API_KEY_FILE, '/health', data => data.status === 'ok'),
  testAppManager(),
]).catch(() => {process.exitCode = 1;});
`;

export function nativeStack(dir: string, project: string, checkout = false) {
  const uid = process.geteuid!();
  const callerOwned = uid !== 0;
  const oma = join(dir, '.oma');
  const projectName = composeProject(project, checkout), composeFile = join(oma, composeFileName(checkout));
  const currentArtifacts = (): RuntimeArtifacts | null => {
    if (!checkout) return installedNative(oma);
    const { account } = validateCheckout(dir);
    const { generation, camofox } = checkoutArtifacts(oma);
    return { version: checkoutVersion, generation, images: { console: { ref: checkoutConsoleImage(account) }, camofox } };
  };
  const isCurrentRelease = (artifacts: RuntimeArtifacts) => {
    const current = currentArtifacts();
    return current?.version === artifacts.version && current.generation === artifacts.generation;
  };
  const runtimeDir = join(oma, 'agent-runtime');
  const browserFile = join(oma, 'camofox.key');
  const browser = () => Boolean(lstatSync(browserFile, { throwIfNoEntry: false }));
  let dockerConfig: ReturnType<typeof installedDocker> | undefined;
  const hasPin = () => Boolean(lstatSync(configPath(oma), { throwIfNoEntry: false }));
  const hostDocker = () => dockerConfig ??= installedDocker(hasPin() ? readPin(oma).docker : undefined);
  const docker = (args: string[], extra?: NodeJS.ProcessEnv) => hostDocker().command(args, extra);
  const dockerProgress = (args: string[]) => {
    const { binary, env } = hostDocker();
    runDocker(binary, args, 'progress', env);
  };
  const catalogDocker = () => ({ dockerBinary: hostDocker().binary, dockerEnv: hostDocker().env });
  function verifyNativeHost() {
    const platform = nativeHostPlatform();
    if (callerOwned) nativeCallerIdentity();
    hostDocker().verify(dockerImagePlatform(platform));
    return platform;
  }
  async function dockerBackground(args: string[], extras: NodeJS.ProcessEnv = {}) {
    const { binary, env } = hostDocker();
    const job = Bun.spawn([binary, ...args], { env: { ...env, ...extras },
      stdio: ['ignore', 'ignore', 'ignore', ...operationLockDescriptors()] });
    const timer = setTimeout(() => job.kill('SIGKILL'), 300_000);
    try { if (await job.exited !== 0) throw new Error('Docker could not complete the Camofox operation.'); }
    finally { clearTimeout(timer); }
  }
  const compose = (args: string[], enable = browser()) => {
    const { command, env } = composeInvocation(dir, oma, projectName, composeFile, args, enable);
    try { return docker(command, env); }
    catch (error) { if (enable) throw new Error(`Docker Compose ${args[0]} failed; inspect the project logs.`); throw error; }
  };
  const containers = () => lstatSync(composeFile, { throwIfNoEntry: false }) ? containerList(compose(['ps', '--all', '--format', 'json'])) : [];
  async function supervisorStatus(version: string) {
    const state = await queryAgentSupervisor(agentSocket, 'status');
    if (state && state.version !== version) throw new Error(`OMA agent supervisor owns release ${state.version}, not ${version}.`);
    return state;
  }
  const withAgent = (version: string, pin: NativePin, dependencies?: Parameters<typeof nativeAgent>[1]) => nativeAgent({ project, omaDir: oma,
    releaseDir: checkout ? checkoutAgentDirectory(oma, checkoutArtifacts(oma).release) : join(runtimeDir, 'releases', version),
    identity: pin.identity, consoleIdentity: pin.consoleIdentity,
    ports: { ...pin.settings.ports, camofox: browser() ? pin.settings.ports.camofox : undefined },
    consoleUrl: pin.settings.console.OMA_APP_URL }, { callerOwned, ...(dependencies ?? {
    serviceStates: async () => (await supervisorStatus(version))?.services ?? { gateway: 'inactive', kanban: 'inactive', workspace: 'inactive' },
  }) });
  async function verifyOwner(pin: NativePin) {
    if (callerOwned) {
      const { uid, gid } = nativeCallerIdentity();
      if (pin.agentUser !== String(uid) || pin.identity.uid !== uid || pin.identity.gid !== gid ||
          pin.consoleIdentity.uid !== uid || pin.consoleIdentity.gid !== gid) {
        throw new Error('Run OMA as the account that owns this installation.');
      }
    } else {
      await resolveNativeAgentUser(pin.agentUser, pin.consoleIdentity.uid, pin.identity);
    }
  }
  async function verifyPin(pin: NativePin) {
    await verifyOwner(pin);
    if (callerOwned) validateStackProjectDirectory(dir);
    else await validateNativeAgentProject(dir, pin.identity);
    protectedDir(oma, { uid, gid: pin.identity.gid }, callerOwned ? 0o700 : 0o710);
  }
  const writePin = (pin: NativePin) => atomic(configPath(oma), JSON.stringify(pin) + '\n');
  async function writeCompose(manifest: RuntimeArtifacts, pin: NativePin, devSource?: string, devImage?: string) {
    prepareStaticDir(pin);
    const ingressBackend = pin.settings.ingress ? await prepareConsoleBackend(oma, pin.settings, catalogDocker()) : undefined;
    if (ingressBackend && process.platform === 'linux') prepareRelayDirectory(oma, pin.consoleIdentity.gid);
    atomic(composeFile, nativeComposeSpec({
      consoleImage: devImage ?? pin.consoleImageId ?? manifest.images.console.id ?? manifest.images.console.ref, camofox: manifest.images.camofox,
      uid: pin.consoleIdentity.uid, gid: pin.consoleIdentity.gid, settings: pin.settings, devSource: checkout ? checkoutConsoleSource(dir) : devSource,
      bridgeDev: process.platform === 'darwin', ingressBackend,
    }));
  }
  async function assertNoUnmanagedAgent(version: string, pin: NativePin) {
    if (await supervisorStatus(version)) return;
    const { gateway, dashboard, workspace, appManager } = pin.settings.ports;
    if (!(await Promise.all([gateway, dashboard, workspace, appManager].map(freeLoopbackPort))).every(Boolean)) {
      throw new Error('An unmanaged process owns an OMA agent port. Stop any older OMA install with its original CLI before changing this installation.');
    }
  }
  async function running(manifest: RuntimeArtifacts): Promise<StackTarget[]> {
    const state = await supervisorStatus(manifest.version);
    const live = containers().filter(row => active(row.State)).map(row => row.Service);
    return [...(live.includes('camofox') ? ['camofox' as const] : []), ...(state ? ['agent' as const] : []),
      ...(live.includes('console') ? ['console' as const] : [])];
  }
  async function stop(manifest: RuntimeArtifacts, pin: NativePin, targets: readonly StackTarget[], scope: StartupScope = 'stack') {
    if (targets.includes('agent')) await assertNoUnmanagedAgent(manifest.version, pin);
    try {
      if (targets.includes('console') && lstatSync(composeFile, { throwIfNoEntry: false })) {
        try { if (checkout && await supervisorStatus(manifest.version)) await queryAgentSupervisor(agentSocket, 'watch-off'); }
        finally { compose(['stop', '--timeout', '-1', 'console', ...(pin.settings.ingress && process.platform === 'linux' ? ['console-relay'] : [])]); }
      }
    } finally {
      try {
        if (targets.includes('agent')) {
          await stopAgentSupervisor(manifest.version);
          await assertNoUnmanagedAgent(manifest.version, pin);
          if (scope === 'stack') await syncCatalogRuntime(oma, 'stop', catalogDocker());
        }
      } finally {
        if (targets.includes('camofox') && browser() && lstatSync(composeFile, { throwIfNoEntry: false })) compose(['stop', '--timeout', '-1', 'camofox']);
      }
    }
  }
  const upContainer = (target: 'console' | 'camofox', recreate = false) => compose(['up', '-d', '--pull', 'never', '--wait', '--wait-timeout', '150',
    ...(recreate ? ['--force-recreate'] : []), target]);
  const verifyBrowserEngine = () => {
    if (!(Number(docker(['version', '--format', '{{.Server.Version}}']).trim().split('.')[0]) >= 28)) {
      throw new Error('Camofox requires Docker Engine 28 or later for safe loopback publishing.');
    }
  };
  async function verifyBrowserPort(pin: NativePin, signal?: AbortSignal) {
    const { camofox } = pin.settings.ports, deadline = performance.now() + 10_000;
    do {
      signal?.throwIfAborted();
      try {
        const timeout = AbortSignal.timeout(1_000);
        const response = await loopbackRequest(`http://127.0.0.1:${camofox}/health`, { signal: signal ? AbortSignal.any([timeout, signal]) : timeout });
        const health = await response.json();
        if (response.ok && health.ok === true && health.browserConnected === true && health.browserRunning === true) return;
      } catch { /* A local VM's port forward may take a moment to appear. */ }
      await Bun.sleep(200);
    } while (performance.now() < deadline);
    throw new Error(`Camofox is not reachable at 127.0.0.1:${camofox}; check local Docker loopback port forwarding.`);
  }
  async function start(manifest: RuntimeArtifacts, pin: NativePin, targets: readonly StackTarget[], scope: StartupScope = 'stack') {
    prepareStaticDir(pin);
    if (pin.settings.ingress) await validateCatalogIngress(oma, pin.settings);
    const agent = withAgent(manifest.version, pin);
    const dockerTargets = targets.filter(name => name === 'console' || (name === 'camofox' && browser()));
    if (dockerTargets.length) {
      const live = containers().filter(row => active(row.State)).map(row => row.Service);
      for (const target of dockerTargets) {
        const port = target === 'console' && pin.settings.ingress
          ? process.platform === 'linux' ? pin.settings.ingress.backendPort : undefined
          : pin.settings.ports[target === 'console' ? 'console' : 'camofox'];
        if (port && !live.includes(target) && !(await freeLoopbackPort(port))) {
          throw new Error(`Native OMA ${target} port ${port} is already in use.`);
        }
      }
    }
    let changed = false;
    if (targets.includes('camofox') && browser()) {
      verifyBrowserEngine();
      progress('Starting Camofox');
      upContainer('camofox');
      await verifyBrowserPort(pin);
    }
    if (targets.includes('agent')) {
      progress('Starting native Gateway, Kanban, Workspace API, and host app manager');
      const current = await supervisorStatus(manifest.version);
      if (current) {
        if (current.phase !== 'ready') throw new Error('OMA agent is not ready. Run oma doctor or oma restart agent.');
        ({ credentialsChanged: changed } = await agent.setup());
        if (!(await agent.readiness()).ready) throw new Error('OMA agent is not ready. Run oma doctor or oma restart agent.');
      } else {
        await assertNoUnmanagedAgent(manifest.version, pin);
        const logDir = join(oma, 'logs');
        protectedDir(logDir, { uid, gid: lstatSync(logDir, { throwIfNoEntry: false })?.gid ?? process.getegid!() }, 0o700, true);
        changed = await startAgentSupervisor(manifest.version, dir, join(logDir, 'oma-supervisor.log'), stackOperationIdentity(oma), scope);
      }
    }
    if (targets.includes('console') || (changed && containers().some(s => s.Service === 'console' && active(s.State)))) {
      if (!(await agent.readiness()).ready) throw new Error('Start the OMA agent first.');
      progress('Starting the console and checking its authenticated agent connections');
      upContainer('console', changed);
      try { compose(['exec', '-T', 'console', 'node', '-e', consoleProbe]); }
      catch { throw new Error('The console could not reach or authenticate to a native OMA service. Run oma doctor.'); }
      if (pin.settings.ingress) await probeConsoleIngress(oma);
      progress(`Console ready at ${pin.settings.console.OMA_APP_URL}`);
    }
    if (checkout && (targets.includes('console') || targets.includes('agent') && containers().some(row => row.Service === 'console' && row.Health === 'healthy'))) {
      if (!(await queryAgentSupervisor(agentSocket, 'watch-on'))) throw new Error('The OMA supervisor stopped before Console Watch could start.');
    }
  }
  async function supervise(version: string, operation?: string, scope: StartupScope = 'stack', startupComplete = () => {}) {
    nativeHostPlatform();
    if (operation) assertStackOperation(oma, operation);
    const artifacts = checkout ? currentArtifacts() : undefined;
    if (checkout && artifacts?.version !== version) throw new Error('Invalid OMA checkout supervisor release.');
    const pin = readPin(oma);
    await verifyPin(pin);
    const monitoring = pin.settings.incidentMonitoring !== false;
    // Read live so `oma maintenance` and Console Settings apply without a restart.
    // Disabled Maintenance still records incidents; it only withholds them from the Maintenance agent.
    const delivering = () => maintenanceEnabled(oma);
    process.umask(0o077);

    const supervisor = createForegroundSupervisor<NativeAgentService>();
    const abort = new AbortController();
    const stop = () => abort.abort();
    const agent = withAgent(version, pin, { foreground: supervisor, signal: abort.signal });
    let phase: AgentSupervisorStatus['phase'] = 'starting';
    let credentialsChanged = false;
    const watch = checkout ? consoleWatch(signal => {
      const { binary, env } = hostDocker();
      const { command } = composeInvocation(dir, oma, projectName, composeFile, ['watch', '--no-up', 'console'], false);
      return watchLocalCompose([binary, ...command], { cwd: dir, env, signal });
    }, warning) : undefined;
    let watchControl = Promise.resolve();
    const setWatch = (enabled: boolean) => {
      const work = watchControl.then(async () => {
        if (enabled) {
          abort.signal.throwIfAborted();
          if (phase !== 'ready') throw new Error('The supervisor is not ready.');
          watch?.start();
        } else await watch?.stop();
      });
      watchControl = work.catch(error => { warning(error instanceof Error ? error.message : 'Console Watch operation failed.'); });
      return work;
    };
    const ended = new Promise<void>(done => abort.signal.addEventListener('abort', () => done(), { once: true }));
    const close = await serveAgentSupervisor(agentSocket, () => ({ version, phase, credentialsChanged,
      services: { gateway: supervisor.state('gateway'), kanban: supervisor.state('kanban'), workspace: supervisor.state('workspace') },
    }), stop, watch ? setWatch : undefined);
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    let journal: ReturnType<typeof incidentJournal> | undefined;
    let monitorWork: Promise<void> | undefined;
    let lastWarning = Number.NEGATIVE_INFINITY;
    const warn = (message: string) => {
      if (performance.now() - lastWarning < 60_000) return;
      lastWarning = performance.now();
      warning(message);
    };
    const recordIncident = (incident: IncidentInput) => {
      if (!monitoring) return;
      try { journal?.record(incident); }
      catch { warn('The host could not persist an OMA incident. Check host storage and permissions.'); }
    };
    void supervisor.failure.then(error => {
      recordIncident({ ...coreSubject(error.worker), evidence: { reason: error.reason,
        services: [{ service: error.worker, state: 'exited', ...(error.exitCode === null ? {} : { exit_code: error.exitCode }) }] } });
      abort.abort(error);
    });
    let bridge: ReturnType<typeof startNativeAppManager> | undefined;
    let publicAccessWork: Promise<void> | undefined;
    let closeRelay: (() => Promise<void>) | undefined;
    let browserControl: ReturnType<typeof Bun.serve> | undefined;
    let browserWork: Promise<void> | undefined;
    async function setSupervisedBrowser(enabled: boolean, options: Pick<SupervisedBrowser, 'expected' | 'report'> = {},
      cancelled = abort.signal, fromCli = false) {
      cancelled.throwIfAborted();
      if (phase !== 'ready' || browserWork) {
        if (fromCli) throw new Error('OMA supervisor is not ready or another stack operation is in progress.');
        throw new AppBridgeError('busy');
      }
      verifyNativeHost();
      const work = withLock(async () => {
        const manifest = currentArtifacts();
        if (!manifest || manifest.version !== version) throw new AppBridgeError('stale');
        const current = readPin(oma);
        await verifyPin(current);
        await changeBrowser(manifest, current, enabled, {
          async pause() { for (const name of [...nativeAgentServices].reverse()) await supervisor.stop(name); },
          async resume() { abort.signal.throwIfAborted(); await withAgent(version, current, { foreground: supervisor, signal: abort.signal }).start(); },
          signal: abort.signal, cancelled, ...options,
        });
      }, !fromCli);
      browserWork = work;
      try { await work; } finally { browserWork = undefined; }
    }
    try {
      try { journal = incidentJournal(oma); }
      catch { warn('The OMA incident journal is unavailable. Check host storage and permissions.'); }
      ({ credentialsChanged } = await agent.start());
      abort.signal.throwIfAborted();
      try { if (monitoring) for (const worker of nativeAgentServices) journal?.recover(coreSubject(worker)); }
      catch { warn('The OMA incident journal could not be updated.'); }
      try { await agent.maintenance(); }
      catch { warn('The Maintenance board is unavailable. Check the Maintenance profile and board.'); }
      abort.signal.throwIfAborted();
      if (pin.settings.ingress && process.platform === 'linux') {
        closeRelay = await startConsoleRelay(oma, pin.settings.ingress.backendPort, pin.consoleIdentity.uid, pin.consoleIdentity.gid);
      }
      if (scope === 'stack' && (pin.settings.ingress || await catalogConfigured(oma))) {
        progress('Starting Traefik and restoring enabled catalog apps');
        await syncCatalogRuntime(oma, 'start', catalogDocker(), abort.signal, pin.settings, ({ instanceId, appId, deploymentId, blockedBy }) => {
          if (blockedBy) warning(`Catalog app ${appId} did not start because its dependency ${blockedBy} failed.`);
          else {
            warning(`Catalog app ${appId} did not start. Other apps will continue to start.`);
            recordIncident({ ...catalogSubject(instanceId, appId, deploymentId), evidence: { reason: 'startup' } });
          }
        }).catch(error => {
          if (error instanceof CatalogDockerUnavailable) recordIncident(dockerFailure);
          throw error;
        });
      }
      abort.signal.throwIfAborted();
      const { createHostingSettingsControl } = await import('./hosting-settings');
      const isCurrent = () => (artifacts ? isCurrentRelease(artifacts) : installedNative(oma)?.version === version) && isDeepStrictEqual(readPin(oma), pin);
      const hosting = createHostingSettingsControl(dir, {
        running: pin.settings, docker: catalogDocker(), browser, ready: () => phase === 'ready', isCurrent,
        hasOwner: async () => (await import('./owner-bootstrap')).consoleOwnerBootstrap(dir, hostDocker(), checkout ? 'dev' : 'installed').hasInstallationOwner(),
        activate: async transition => (await import('./hosting-settings-apply')).queueHostingApply(dir, transition),
      });
      const catalogBlocked = () => Boolean(browserWork) || stackOperationRunning(oma);
      const recoveryJournal = journal;
      bridge = startNativeAppManager({ oma, ports: pin.settings.ports, credentials: await agent.appManagerCredentials(), docker: catalogDocker(),
        incidents: journal ?? { list() { throw new AppBridgeError('unavailable'); }, get() { throw new AppBridgeError('unavailable'); } },
        recoverIncident: recoveryJournal ? (id, ticket) => recoverCatalogContainers(oma, id, recoveryJournal,
          { docker: catalogDocker(), signal: abort.signal, blocked: catalogBlocked, authorize: agent.authorizeRecovery(ticket) }) : undefined,
        consoleDomain: createConsoleDomainControl(dir, {
          running: pin.settings, browser, ready: () => phase === 'ready',
          isCurrent,
        }),
        hosting,
        maintenance: { status: async () => readMaintenanceSetting(oma), set: enabled => setMaintenanceEnabled(oma, enabled) },
        camofox: { status: () => browserStatus(), set: (enabled, expected, report) => setSupervisedBrowser(enabled, { expected, report }) },
      });
      // This supervisor already holds the installation's primary socket, so a
      // matching Camofox socket left by an earlier process is stale.
      if (browserSocketEntry()) rmSync(browserSocket);
      const mask = process.umask(0o177);
      try {
        browserControl = Bun.serve({ unix: browserSocket, development: false, maxRequestBodySize: 1,
          async fetch(request, server) {
            const route = new URL(request.url).pathname;
            if (request.method !== 'POST' || ![`/${version}/enable`, `/${version}/disable`].includes(route)) {
              return new Response('Invalid OMA Camofox request.', { status: 404 });
            }
            server.timeout(request, 0); // Docker and worker readiness checks have their own deadlines.
            try {
              await setSupervisedBrowser(route.endsWith('/enable'), {}, AbortSignal.any([abort.signal, request.signal]), true);
              return new Response(null, { status: 204 });
            } catch (error) {
              return new Response(error instanceof Error ? error.message : 'Camofox could not be changed.', { status: 500 });
            }
          },
        });
      } finally { process.umask(mask); }
      abort.signal.throwIfAborted();
      if (operation) assertStackOperation(oma, operation);
      startupComplete();
      phase = 'ready';
      publicAccessWork = runPublicAccessVerification({ oma, signal: abort.signal, async targets() {
        if (!isCurrent() || stackOperationRunning(oma)) return [];
        const ctx = new Context({ home: join(oma, 'catalog-apps'), quiet: true, lockTimeout: '0' });
        const [core, apps] = await Promise.all([
          hosting.publicAccessTarget().catch(() => undefined), publicAppAccessTargets(ctx).catch(() => []),
        ]);
        return core ? [core, ...apps] : apps;
      } });
      if (journal && monitoring) monitorWork = incidentMonitor(journal, warn).run({ signal: abort.signal,
        blocked: catalogBlocked, delivering,
        probeCore: async () => (await agent.readiness()).services,
        probe: () => readCatalogHealth(oma, catalogDocker(), abort.signal),
        probeTunnel: () => readTunnelHealth({ oma, signal: abort.signal,
          async probes() {
            const ctx = new Context({ home: join(oma, 'catalog-apps'), quiet: true, lockTimeout: '0' });
            const [core, apps] = await Promise.all([consolePublicProbe(oma, pin.settings.console.OMA_APP_URL), publicAppProbes(ctx).catch(() => [])]);
            return core ? [core, ...apps] : apps;
          },
          async connectorReady() {
            const { managedConnectorStatus } = await import('./managed-tunnel-connector');
            return (await managedConnectorStatus(oma, catalogDocker())).state === 'ready';
          } }),
        publish: incident => agent.maintenance(incident) });
      await ended;
      abort.signal.throwIfAborted();
    } catch (error) {
      if (!(abort.signal.aborted && abort.signal.reason?.name === 'AbortError')) throw error;
    } finally {
      phase = 'stopping';
      abort.abort();
      try {
        const closed = await Promise.allSettled([bridge?.close(), browserControl?.stop(), browserWork?.catch(() => {}), closeRelay?.(), monitorWork, publicAccessWork,
          watchControl.then(() => watch?.stop())]);
        journal?.close();
        for (const result of closed) if (result.status === 'rejected') throw result.reason;
      } finally {
        // Catalog services outlive an Agent supervisor. Only a full stack
        // lifecycle operation stops them.
        try { await supervisor.shutdown(); }
        finally {
          process.off('SIGINT', stop);
          process.off('SIGTERM', stop);
          await close();
        }
      }
    }
  }
  // Public files: the Agent writes them, the Console (possibly another user) serves them read-only.
  function prepareStaticDir(pin: NativePin) {
    protectedDir(join(oma, 'static'), pin.identity, 0o755, true);
  }
  function prepareState(pin: NativePin) {
    protectedDir(join(oma, 'agent'), pin.identity, 0o700, true);
    protectedDir(join(oma, 'console'), pin.consoleIdentity, 0o700, true);
    initializeOperatorConfig(oma);
  }
  async function withLock<T>(work: () => T | Promise<T>, bridge = false) {
    return withStackOperation(oma, work, bridge);
  }
  async function apply(command: 'install' | 'upgrade', args: { requested?: string; bundle?: string; dev?: boolean; createProject?: boolean }) {
    if (callerOwned) validateStackProjectDirectory(dir);
    refuseRetiredState();
    const current = installedNative(oma);
    if (args.dev && current) throw new Error('Use a new, separate directory for a development installation.');
    if (command === 'install' && current) {
      if (args.requested && current.version !== args.requested || args.bundle) {
        if (!args.bundle) throw new Error(`OMA ${current.version} is installed. Use oma upgrade.`);
      } else return { version: current.version, changed: false };
    }
    if (command === 'upgrade' && !current) throw new Error('OMA is not installed. Run oma install first.');
    progress('Checking the local Docker Engine and Compose');
    const platform = verifyNativeHost();
    const beforePin = current ? readPin(oma) : undefined;
    if (beforePin) await verifyOwner(beforePin);
    const configuredConsoleUid = callerOwned || beforePin ? undefined : account('OMA_CONSOLE_UID');
    const caller = callerOwned ? nativeCallerIdentity() : undefined;
    const { agentUser, identity, consoleUid } = beforePin
      ? { agentUser: beforePin.agentUser, identity: beforePin.identity, consoleUid: beforePin.consoleIdentity.uid }
      : caller ? { agentUser: String(caller.uid), identity: caller, consoleUid: caller.uid }
        : await resolveNativeInstallUser(account('SUDO_UID'), configuredConsoleUid === undefined ? undefined : numeric(configuredConsoleUid, 'OMA_CONSOLE_UID'));
    const consoleIdentity = beforePin?.consoleIdentity ?? caller ?? { uid: consoleUid, gid: numeric(account('OMA_CONSOLE_GID') ?? '1000', 'OMA_CONSOLE_GID') };
    if (!current && !callerOwned) {
      progress(`Checking Docker access for the installing account (UID ${identity.uid})`);
      await verifyInstallDockerAccess(identity, hostDocker().pin);
    }
    progress(`Preparing the installation at ${dir}`);
    if (!callerOwned) await validateNativeAgentProject(dir, identity, args.createProject && !current);
    const existing = lstatSync(oma, { throwIfNoEntry: false });
    const owner = { uid, gid: identity.gid }, mode = callerOwned ? 0o700 : 0o710;
    if (existing && (!existing.isDirectory() || existing.uid !== uid || (existing.mode & 0o022))) throw new Error('Expected a real .oma directory owned by the stack operator and not writable by other users.');
    if (current || callerOwned || !existing) protectedDir(oma, owner, mode, !current);
    return inInstallationDirectory(dir, () => withLock(async () => {
      refuseRetiredState();
      if (JSON.stringify(installedNative(oma)) !== JSON.stringify(current)) throw new Error('The native release changed; retry the command.');
      if (beforePin && !isDeepStrictEqual(readPin(oma), beforePin)) throw new Error('The applied OMA settings changed; retry the command.');
      if (!current && !callerOwned) { chownSync(oma, 0, identity.gid); chmodSync(oma, mode); }
      protectedDir(runtimeDir, { uid, gid: caller?.gid ?? 0 }, 0o755, true);
      const settings = beforePin?.settings ?? nativeDeploymentSettings(dir, browser());
      await validateCatalogIngress(oma, settings);
      const pin: NativePin = { schema: 1, agentUser, identity, consoleIdentity, settings, dev: beforePin?.dev ?? args.dev,
        ...(process.platform === 'darwin' ? { docker: hostDocker().pin } : {}) };
      const prior = current?.version;
      const stage = async (manifest: NativeManifest, archive: string, images?: string) => {
        if (current && command === 'install') {
          if (current.version === manifest.version) return null;
          throw new Error(`OMA ${current.version} is installed. Use oma upgrade.`);
        }
        if (prior && compare(manifest.version, prior) <= 0) {
          if (current && !args.requested && !args.bundle) return null;
          throw new Error(`Native upgrade must be newer than installed OMA ${prior}.`);
        }
        progress('Verifying and staging the native agent release');
        await trackProgress(() => stageNativeAgent(manifest, platform, archive, runtimeDir, identity.uid, identity.gid));
        const image = manifest.images.console;
        progress(images ? 'Loading the bundled Console image into Docker' : 'Pulling the Console image into Docker');
        if (browser()) {
          try { docker(['image', 'inspect', manifest.images.camofox]); }
          catch { if (args.bundle) throw new Error('Camofox is enabled but its image is not local; load it separately before offline installation.'); dockerProgress(['pull', manifest.images.camofox]); }
        }
        if (images) dockerProgress(['load', '-i', images]); else dockerProgress(['pull', image.ref]);
        // Existing catalog installations keep their active Traefik pin.
        for (const dependency of [HELPER_IMAGE, ...(!(await catalogConfigured(oma)) ? [TRAEFIK_IMAGE] : [])]) {
          try { docker(['image', 'inspect', dependency]); }
          catch {
            if (args.bundle) throw new Error(`Offline OMA requires the pinned ingress image ${dependency}; load it before installing this bundle.`);
            progress(`Pulling required image ${dependency}`);
            dockerProgress(['pull', dependency]);
          }
        }
        const inspect = docker(['image', 'inspect', '--format', '{{.Id}} {{.Os}}/{{.Architecture}}', image.ref]);
        const verifiedId = await verifyNativeConsoleImage(inspect, dockerImagePlatform(platform), image.id, images);
        // The release's config digest can prove identity without being a usable Docker reference.
        // Keep the daemon's verified ID in the local pin, not in the release manifest.
        return { manifest, consoleImageId: image.id ? verifiedId : undefined };
      };
      const activate = async (staged: Awaited<ReturnType<typeof stage>>) => {
        if (!staged) return { version: current!.version, changed: false };
        const { manifest, consoleImageId } = staged;
        pin.consoleImageId = consoleImageId;
        const transition = () => nativeTransition<StackTarget>(Boolean(prior), {
          running: async () => {
            if (!current || !beforePin) return [];
            await assertNoUnmanagedAgent(current.version, beforePin);
            return running(current);
          },
          stopPrevious: async targets => { if (current && beforePin) await stop(current, beforePin, targets, 'core'); },
          backup: () => snapshotNativeState(oma, prior ?? 'fresh'),
          configure: async () => {
            progress('Configuring the Agent and preparing Console containers');

            prepareState(pin);
            const agent = withAgent(manifest.version, pin);
            await agent.setup({ provisionMissing: !current });
            await agent.configureCamofox(browser());
            await writeCompose(manifest, pin);
            writePin(pin);
            compose(['create', '--pull', 'never']);
          },
          startCandidate: targets => start(manifest, pin, targets, 'core'),
          commit: () => atomic(join(oma, nativeManifestName), `${JSON.stringify(manifest, null, 2)}\n`),
          stopCandidate: () => stop(manifest, pin, ['console', 'agent', 'camofox'], 'core'),
          restore: path => restoreNativeState(oma, path),
          resumePrevious: async targets => {
            if (current && beforePin) await start(current, beforePin, targets, 'core');
          },
        });
        if (prior) await withCatalogUpgradeLock(oma, transition);
        else await transition();
        // Each snapshot copies the Agent's data; without pruning, upgrades fill the disk.
        try { pruneNativeSnapshots(oma); }
        catch (error) { warning(`Could not prune old upgrade snapshots in .oma/backups: ${error instanceof Error ? error.message : String(error)}`); }
        return { version: manifest.version, changed: true };
      };
      // Release the multi-gigabyte private archives before stopping writers or taking a snapshot.
      if (args.bundle) {
        progress('Verifying and unpacking the offline bundle');
        return activate(await withNativeBundle(args.bundle, platform, runtimeDir, (m, files) => stage(m, files.agent, files.images)));
      }
      const releases = await releaseStep('Checking the OMA release index', () => nativeReleases(platform));
      const selected = args.requested ? releases.find(release => release.version === args.requested) : releases[0];
      if (!selected) throw new Error(args.requested ? `No native OMA release ${args.requested} in the R2 index.`
        : 'No matching native OMA release in R2. Use a verified local bundle.');
      const { version, format } = selected;
      if (current && !args.requested && compare(version, current.version) <= 0) return { version: current.version, changed: false };
      if (prior && compare(version, prior) <= 0) throw new Error(`Native upgrade must be newer than installed OMA ${prior}.`);
      if (format === 'bundle') {
        const staged = await releaseStep(`Downloading the OMA ${version} stack bundle for ${platform}`, () =>
          withNativeBundleDownload(version, platform, runtimeDir, (manifest, files) => stage(manifest, files.agent, files.images)));
        return activate(staged);
      }
      const manifest = await releaseStep(`Fetching the OMA ${version} manifest`, () => nativeRegistryManifest(version));
      const staged = await releaseStep(`Downloading the OMA ${version} Agent for ${platform}`, () =>
        withNativeAgentDownload(manifest, platform, runtimeDir, archive => stage(manifest, archive)));
      return activate(staged);
    }));
  }
  function refuseRetiredState() {
    if (lstatSync(join(oma, retiredManifestName), { throwIfNoEntry: false })) {
      throw new Error(`An uninstalled OMA stack has retained data at ${oma}. Restore its saved manifest or choose a separate protected installation directory.`);
    }
  }

  async function uninstall(manifest: NativeManifest) {
    progress('Checking the local Docker Engine and Compose');
    verifyNativeHost();
    await withLock(async () => {
      refuseRetiredState();
      const pin = readPin(oma);
      await verifyPin(pin);
      if (!isDeepStrictEqual(installedNative(oma), manifest)) throw new Error('The native release changed; retry the command.');
      progress('Stopping OMA and removing its core containers');
      await stop(manifest, pin, ['console', 'agent', 'camofox']);
      // Keep volumes and images, and leave catalog data at its pinned paths.
      compose(['down']);
      renameSync(join(oma, nativeManifestName), join(oma, retiredManifestName));
    });
    return oma;
  }

  type LifecycleVerb = 'setup' | 'reconfigure' | 'start' | 'stop' | 'restart' | 'dev-clean';
  const heldOperation = Symbol('caller holds .operation');
  function checkoutInitialPin(pinDocker = true): NativePin {
    const { account } = validateCheckout(dir);
    return { schema: 1, agentUser: String(account.uid), identity: account, consoleIdentity: account, dev: true,
      settings: nativeDeploymentSettings(dir, browser()), ...(pinDocker && process.platform === 'darwin' ? { docker: hostDocker().pin } : {}) };
  }
  async function lifecycle(manifest: RuntimeArtifacts, command: LifecycleVerb, target?: StackTarget, lock?: typeof heldOperation) {
    verifyNativeHost();
    const run = async () => {
      const initial = checkout && !hasPin();
      let pin = initial ? checkoutInitialPin() : readPin(oma);
      if (command === 'dev-clean' && pin.dev !== true) throw new Error('Dev cleanup requires an installation prepared with oma install --dev.');
      await verifyPin(pin);
      if (!isCurrentRelease(manifest)) throw new Error('The native release changed; retry the command.');
      if (target === 'camofox' && !browser()) throw new Error('Camofox is disabled. Run oma camofox enable.');
      const replacingArtifacts = checkout && manifest.generation !== pin.generation;
      const configure = command === 'setup' || command === 'reconfigure';
      if (configure || replacingArtifacts && (command === 'start' || command === 'restart')) {
        await assertNoUnmanagedAgent(manifest.version, pin);
        if ((await running(manifest)).length) throw new Error('Stop OMA services before running oma reconfigure.');
        const next: NativePin = { ...pin, generation: manifest.generation,
          settings: configure || initial ? nativeDeploymentSettings(dir, browser()) : pin.settings };
        await validateCatalogIngress(oma, next.settings);
        const prepared = withAgent(manifest.version, next);
        const { credentialsChanged } = await prepared.setup();
        await prepared.configureCamofox(browser());
        await writeCompose(manifest, next);
        if (configure) compose(['create', '--pull', 'never', ...(credentialsChanged ? ['--force-recreate'] : [])]);
        if (command === 'reconfigure') {
          const apps = await stageCatalogUrlMigration(oma, next.settings, catalogDocker());
          if (apps.length) progress(`Staged generated URL migrations for the next app start: ${apps.join(', ')}`);
        }
        writePin(next);
        pin = next;
        if (configure) return;
      }
      if (command === 'dev-clean') {
        progress('Stopping the development stack and removing its containers');
        await stop(manifest, pin, ['console', 'agent', 'camofox']);
        if (lstatSync(composeFile, { throwIfNoEntry: false })) compose(['down']);
        return;
      }
      const targets: StackTarget[] = target ? [target] : ['camofox', 'agent', 'console'];
      if (command !== 'start') await stop(manifest, pin, targets);
      if (command !== 'stop') {
        const existing = await running(manifest);
        try { await start(manifest, pin, targets); }
        catch (error) { await stop(manifest, pin, targets.filter(name => !existing.includes(name))); throw error; }
      }
    };
    await (lock === heldOperation ? run() : withLock(run));
  }
  async function foreground(manifest: RuntimeArtifacts, signal: AbortSignal) {
    const started = await withLock(async () => {
      if (signal.aborted) return false;
      verifyNativeHost();
      if ((await running(manifest)).length) throw new Error('OMA is already running. Use oma logs agent --follow, or stop it before starting in the foreground.');
      if (signal.aborted) return false;
      await lifecycle(manifest, 'start', undefined, heldOperation);
      return true;
    });
    if (!started) return;
    try {
      if (!signal.aborted) {
        progress('Following the supervisor log; Ctrl+C stops the stack.');
        const tail = new AbortController();
        const cancel = () => tail.abort();
        signal.addEventListener('abort', cancel, { once: true });
        const watch = async () => {
          while (!tail.signal.aborted) {
            if (!stackOperationRunning(oma) && !await queryAgentSupervisor(agentSocket, 'status') && !stackOperationRunning(oma)) return;
            await Bun.sleep(250);
          }
        };
        try {
          const follow = waitFor('/usr/bin/tail', ['-n', '20', '-F', '--', join(oma, 'logs', 'oma-supervisor.log')], installedBaseEnv, tail.signal);
          await Promise.race([follow, watch()]);
          cancel();
          await follow;
        } finally { signal.removeEventListener('abort', cancel); cancel(); }
      }
    } finally {
      if (signal.aborted) {
        await withStackOperation(oma, async () => {
          const current = currentArtifacts();
          if (current) await lifecycle(current, 'stop', undefined, heldOperation);
        }, false, true);
        progress('OMA stack stopped.');
      }
    }
  }
  async function applyQueuedHosting(manifest: RuntimeArtifacts) {
    const { runQueuedHostingApply, verifyHostingConnector } = await import('./hosting-settings-apply');
    await runQueuedHostingApply(dir, {
      lifecycle: verb => lifecycle(manifest, verb, undefined, heldOperation),
      verify: mode => verifyHostingConnector(oma, catalogDocker(), mode),
      docker: catalogDocker,
    });
  }
  async function status(manifest: RuntimeArtifacts, doctor = false): Promise<StackStatus> {
    const pin = checkout && !hasPin() ? checkoutInitialPin(false) : readPin(oma);
    await verifyPin(pin);
    const agent = withAgent(manifest.version, pin);
    const [workers, probes, credentials] = await Promise.all([agent.status(), agent.readiness(), doctor ? agent.credentialDiagnostics() : undefined]);
    const services: StackRow[] = [{ name: 'agent', state: probes.ready || Object.values(workers).some(active) ? 'running' : 'stopped', health: probes.ready ? 'healthy' : 'not ready' },
      ...nativeAgentServices.map(name => ({ name, state: workers[name], health: probes.services[name] ? 'healthy' : 'not ready' }))];
    let items: Container[] | undefined;
    try { items = containers(); } catch (error) { if (!doctor) throw error; }
    for (const name of ['console', ...(browser() ? ['camofox'] : [])]) {
      const row = items?.find(item => item.Service === name);
      services.push({ name, state: row?.State ?? (items ? 'stopped' : 'unknown'), health: row?.Health ?? 'not ready' });
    }
    if (pin.settings.ingress) {
      const healthy = probes.ready && await probeConsoleIngress(oma, undefined, 750).then(() => true, () => false);
      services.push({ name: 'ingress', state: healthy ? 'running' : 'not ready', health: healthy ? 'healthy' : 'not ready' });
    }
    const localReady = services.every(row => row.health === 'healthy');
    if (doctor && (existsSync(managedConnectorStatePath(oma)) || existsSync(join(oma, 'managed-tunnel.json')))) {
      const { managedConnectorStatus } = await import('./managed-tunnel-connector');
      const { state } = await managedConnectorStatus(oma, catalogDocker()).catch(() => ({ state: 'unavailable' }));
      services.push({ name: 'tunnel', state, health: state === 'ready' ? 'healthy' : state === 'disabled' ? 'disabled' : 'connector not ready' });
    }
    let incidents: StackStatus['incidents'];
    if (doctor) {
      try { incidents = { ...incidentSummary(oma), enabled: pin.settings.incidentMonitoring !== false,
        maintenance: readMaintenanceSetting(oma).enabled }; }
      catch { incidents = { unavailable: true }; }
    }
    return { version: manifest.version, ready: localReady && (!credentials || Object.values(credentials).every(s => s === 'ok')),
      services, ...(credentials ? { credentials } : {}), ...(incidents ? { incidents } : {}) };
  }
  async function logs(manifest: RuntimeArtifacts, target: string, follow: boolean) {
    const pin = readPin(oma);
    await verifyPin(pin);
    if (target === 'console' || target === 'camofox') {
      const args = ['compose', '--project-name', projectName, '--project-directory', dir,
        '--env-file', '/dev/null', '-f', composeFile, ...(target === 'camofox' ? ['--profile', 'browser'] : []), 'logs', '--tail', '100', ...(follow ? ['-f'] : []), target];
      return waitFor(hostDocker().binary, args, hostDocker().env);
    }
    const agent = withAgent(manifest.version, pin);
    const names = target === 'agent' ? nativeAgentServices : [target as NativeAgentService];
    const paths = [...(target === 'agent' ? [join(oma, 'logs', 'oma-supervisor.log')] : []),
      ...names.map(name => agent.logPath(name))].filter(path => existsSync(path));
    if (!paths.length) throw new Error('No native agent logs yet. Run oma start agent.');
    return waitFor('/usr/bin/tail', ['-n', '100', ...(follow ? ['-F'] : []), '--', ...paths], installedBaseEnv);
  }
  async function setBrowser(manifest: RuntimeArtifacts, enable: boolean) {
    verifyNativeHost();
    const supervised = await withLock(async () => {
      const pin = readPin(oma);
      await verifyPin(pin);
      if (!isCurrentRelease(manifest)) throw new Error('The native release changed; retry the command.');
      // Preserve CLI validation of operator settings, including YAML port overrides.
      const next = { ...pin, settings: nativeDeploymentSettings(dir, enable) };
      if (JSON.stringify(next.settings.ports) !== JSON.stringify(pin.settings.ports)) throw new Error('Apply port settings with oma reconfigure before changing Camofox.');
      const state = await supervisorStatus(manifest.version);
      if (state) {
        if (state.phase !== 'ready') throw new Error('OMA agent supervisor is not ready; retry once it is steady.');
        return true;
      }
      await changeBrowser(manifest, next, enable);
      return false;
    });
    if (!supervised) return;
    // The supervisor acquires the operation lock for the entire mutation and
    // rollback. Never fall back to stopping a running (possibly older) supervisor.
    if (!browserSocketEntry()) throw new Error('The running OMA supervisor does not support this Camofox command. Use Console Apps or restart OMA at a convenient time.');
    let response: Response;
    try {
      const verb = enable ? 'enable' : 'disable';
      response = await fetch(`http://localhost/${manifest.version}/${verb}`, { unix: browserSocket, method: 'POST', redirect: 'error' });
    } catch (error) {
      throw new Error('Lost contact with the OMA supervisor. Check oma camofox status before retrying.', { cause: error });
    }
    if (response.status !== 204) throw new Error(await response.text());
  }
  // Called with the operation lock, either by the supervisor (both entry points)
  // or by the CLI when there are no supervised workers to pause.
  async function changeBrowser(manifest: RuntimeArtifacts, pin: NativePin, enable: boolean, live?: SupervisedBrowser) {
    live?.cancelled.throwIfAborted();
    const wasEnabled = browser();
    if (live?.expected !== undefined && wasEnabled !== live.expected) throw new AppBridgeError('stale');
    await assertNoUnmanagedAgent(manifest.version, pin);
    const before = await running(manifest);
    if (before.includes('agent') !== Boolean(live)) throw new Error('The OMA supervisor changed; retry the command.');
    if (enable && new Set(Object.values(pin.settings.ports)).size !== Object.keys(pin.settings.ports).length) {
      throw new Error('Set a distinct Camofox port with oma reconfigure before enabling it.');
    }
    const step = async (stage: AppStage, work: () => void | Promise<void>) => {
      live?.report?.({ ...stage, status: 'running' });
      try { live?.cancelled.throwIfAborted(); await work(); }
      catch (error) { live?.report?.({ ...stage, status: 'failed' }); throw error; }
      live?.report?.({ ...stage, status: 'succeeded' });
    };
    const browserCompose = async (args: string[]) => {
      const { command, env } = composeInvocation(dir, oma, projectName, composeFile, args, true);
      await dockerBackground(command, env);
    };
    const startBrowser = async (signal?: AbortSignal) => {
      verifyBrowserEngine();
      if (!containers().some(row => row.Service === 'camofox' && active(row.State)) && !(await freeLoopbackPort(pin.settings.ports.camofox))) {
        throw new Error(`Native OMA camofox port ${pin.settings.ports.camofox} is already in use.`);
      }
      await browserCompose(['up', '-d', '--pull', 'never', '--wait', '--wait-timeout', '150', 'camofox']);
      await verifyBrowserPort(pin, signal);
    };
    const stopBrowser = () => browserCompose(['stop', 'camofox']);
    const configure = (enabled: boolean) => withAgent(manifest.version, pin).configureCamofox(enabled);
    const browserStage = (stage: 'pulling_images' | 'starting_app' | 'stopping_app'): AppStage => ({ stage, app_id: 'camofox' });
    let paused = false, resuming = false, configuring = false, keyCreated = false, sidecarChange = false;
    try {
      if (enable && !wasEnabled) {
        verifyBrowserEngine();
        progress('Preparing Camofox');
        await step(browserStage('pulling_images'), async () => {
          await dockerBackground(['pull', manifest.images.camofox]);
          live?.cancelled.throwIfAborted();
          atomic(browserFile, randomBytes(32).toString('hex'));
          keyCreated = true;
        });
      }
      // Keep the existing workers running while Docker downloads and starts the sidecar.
      if (enable && before.length) await step(browserStage('starting_app'), () => { sidecarChange = true; return startBrowser(live?.cancelled); });
      if (live) await step({ stage: 'pausing_agents' }, async () => { paused = true; await live.pause(); });
      if (!enable && wasEnabled) await step(browserStage('stopping_app'), () => { sidecarChange = true; return stopBrowser(); });
      await step({ stage: 'syncing_agent_profiles' }, async () => {
        configuring = true;
        progress(enable ? 'Configuring Camofox for OMA agents' : 'Removing managed Camofox access from OMA agents');
        await configure(enable);
      });
      if (live) await step({ stage: 'resuming_agents' }, async () => { resuming = true; await live.resume(); });
      live?.cancelled.throwIfAborted();
      if (!enable && wasEnabled) rmSync(browserFile);
    } catch (error) {
      const failures: unknown[] = [];
      const restore = async (work: () => void | Promise<void>) => {
        try { await work(); } catch (failure) { failures.push(failure); }
      };
      // Cancellation or a failed final key removal can land after workers
      // resumed. Quiesce them again before touching their profile state.
      if (resuming && live) await restore(() => live.pause());
      if (sidecarChange && enable && !before.includes('camofox')) await restore(stopBrowser);
      if (sidecarChange && !enable && before.includes('camofox')) await restore(startBrowser);
      if (configuring && enable !== wasEnabled) await restore(() => configure(wasEnabled));
      if (keyCreated) await restore(() => rmSync(browserFile, { force: true }));
      // A disconnected CLI cancels the change, not recovery. On supervisor
      // shutdown, let the normal teardown own the workers instead.
      if (paused && live && !live.signal.aborted) await restore(() => live.resume());
      if (failures.length) {
        throw new AggregateError([error, ...failures], 'Could not change Camofox and fully restore its previous state. Check oma logs agent.');
      }
      throw error;
    }
  }
  async function browserStatus() {
    await verifyPin(checkout && !hasPin() ? checkoutInitialPin(false) : readPin(oma));
    const enabled = browser();
    const row = enabled ? containers().find(item => item.Service === 'camofox') : undefined;
    return { enabled, running: row?.State === 'running', healthy: row?.Health === 'healthy' };
  }
  async function dev(manifest: NativeManifest, source: string, image: string, signal: AbortSignal) {
    verifyNativeHost();
    if (!/^oma-console:[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/.test(image)) throw new Error('Use a locally built oma-console:TAG development image.');
    const dirSource = realpathSync(source);
    if (!lstatSync(dirSource).isDirectory() || !existsSync(join(dirSource, 'scripts', 'compose-startup.cjs'))) throw new Error('Select the oma-console source directory.');
    await withLock(async () => {
      const pin = readPin(oma);
      if (!pin.dev) throw new Error('Development requires a separate installation prepared with oma install --dev.');
      await verifyPin(pin);
      docker(['image', 'inspect', image]);
      if ((await running(manifest)).length) throw new Error('Stop OMA before starting in the foreground.');
      if (signal.aborted) return;
      await writeCompose(manifest, pin, dirSource, image);
      try {
        await start(manifest, pin, ['camofox', 'agent', 'console']);
        if (!signal.aborted) {
          progress('Watching Console source; Ctrl+C stops the stack.');
          const { binary, env } = hostDocker();
          const { command } = composeInvocation(dir, oma, projectName, composeFile, ['watch', '--no-up', 'console'], false);
          try { await watchLocalCompose([binary, ...command], { cwd: dir, env, signal }); }
          catch (error) { if (error !== signal.reason) throw error; }
        }
      } finally {
        await stop(manifest, pin, ['console', 'agent', 'camofox']);
        await writeCompose(manifest, pin);
      }
      progress('OMA stack stopped.');
    });
  }
  async function assertCheckoutStopped() {
    if (!checkout) throw new Error('Checkout artifact setup requires a local development install.');
    if (await supervisorStatus(checkoutVersion) || hasPin() && containers().some(row => active(row.State))) {
      throw new Error('Stop OMA before rebuilding checkout artifacts.');
    }
  }
  return { apply, uninstall, currentArtifacts, assertCheckoutStopped, foreground, lifecycle: (manifest: RuntimeArtifacts, command: LifecycleVerb, target?: StackTarget) => lifecycle(manifest, command, target),
    withHostingLifecycle: <T>(artifacts: RuntimeArtifacts, work: (run: (verb: 'stop' | 'setup' | 'start') => Promise<void>) => Promise<T>) =>
      withLock(() => work(verb => lifecycle(artifacts, verb, undefined, heldOperation))),
    applyQueuedHosting, status, logs, setBrowser, browserStatus, dev,
    supervise: (version: string, operation?: string, scope?: StartupScope, lockCount = 0) =>
      withStartupLocks(lockCount, ready => supervise(version, operation, scope, ready)) };
}

function waitFor(command: string, args: string[], env: Record<string, string>, stopping?: AbortSignal) {
  return new Promise<void>((accept, reject) => {
    const child = spawn(command, args, { env, stdio: ['inherit', 'inherit', 'inherit', ...operationLockDescriptors()], detached: Boolean(stopping) });
    const interrupt = () => { child.kill('SIGINT'); };
    const terminate = () => { child.kill('SIGTERM'); };
    if (stopping) {
      stopping.addEventListener('abort', interrupt, { once: true });
      if (stopping.aborted) interrupt();
    } else { process.on('SIGINT', interrupt); process.on('SIGTERM', terminate); }
    child.on('error', reject);
    child.on('close', (code, signal) => {
      process.off('SIGINT', interrupt); process.off('SIGTERM', terminate);
      stopping?.removeEventListener('abort', interrupt);
      if (code === 0 || code === 130 || signal === 'SIGINT' || signal === 'SIGTERM') accept();
      else reject(new Error(`${command} exited with ${code ?? signal}.`));
    });
  });
}
