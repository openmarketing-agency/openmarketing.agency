import { spawn } from 'node:child_process';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { DockerOptions } from './app-manager/core/context';
import { freeLoopbackPort, loopbackRequest, nativeAgent, nativeAgentServices, type NativeAgentService } from './native-agent';
import { startNativeAppManager } from './native-app-manager';
import { nativeComposeSpec, nativeDeploymentSettings, type NativeSettings } from './native-compose';
import { createForegroundSupervisor } from './foreground-supervisor';
import { devSocketEntry, queryDevSupervisor, requestDevDocker, requestDevHostingLifecycle, type DevLifecycleVerb } from './dev-control';
import { devDockerOptions, devOperationIdentity, devSessionDirectory, readDevReadySettings, runDevSession, withDevOperation, type DevDockerPin } from './dev-session';
import { createLocalCamofox } from './local-dev-camofox';
import { catalogConfigured, prepareConsoleBackend, probeConsoleIngress, syncCatalogRuntime } from './catalog-runtime';
import { prepareRelayDirectory, startConsoleRelay } from './console-relay';
import { createConsoleDomainControl } from './console-domain';
import { createHostingSettingsControl } from './hosting-settings';
import { queueHostingApply } from './hosting-settings-apply';
import { validateStackProjectDirectory } from './installation-directory';
import { initializeOperatorConfig, readOperatorConfigSource } from './operator-config';

export const localDevMarker = 'local-dev';
const consoleImage = (uid: number, gid: number) => `oma-console:dev-${uid}-${gid}`;
const identity = () => {
  const uid = process.geteuid?.() ?? 0, gid = process.getegid?.() ?? 0;
  if (!['darwin', 'linux'].includes(process.platform) || uid <= 0 || gid <= 0) {
    throw new Error('Run local OMA development as a non-root user on macOS or Linux.');
  }
  return { uid, gid };
};
const root = () => realpathSync(process.cwd());
const progress = (message: string) => console.error(`==> ${message}`);
const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false });

export function isLocalDev() {
  const dir = join(root(), '.oma');
  return stat(dir)?.isDirectory() && Boolean(stat(join(dir, localDevMarker)));
}

function localDirectory(dir: string, uid: number, create = false) {
  if (create && !stat(dir)) mkdirSync(dir, { mode: 0o700 });
  const entry = stat(dir);
  if (!entry?.isDirectory() || entry.uid !== uid || (entry.mode & 0o7777) !== 0o700) {
    throw new Error(`Local OMA requires a real, user-owned private directory: ${dir}`);
  }
}

function layout(create = false, dir = root()) {
  const account = identity(), oma = join(dir, '.oma');
  validateStackProjectDirectory(dir, account.uid);
  localDirectory(oma, account.uid, create);
  const marker = join(oma, localDevMarker);
  if (['native-install.json', 'oma-native-stack.json', 'oma-stack.json'].some(name => stat(join(oma, name)))) {
    throw new Error('This checkout already has an installed OMA stack; use a separate checkout for local development.');
  }
  const entry = stat(marker);
  if (entry && (!entry.isFile() || entry.uid !== account.uid || entry.nlink !== 1 || (entry.mode & 0o7777) !== 0o600 ||
      entry.size !== 2 || readFileSync(marker, 'utf8') !== '1\n')) {
    throw new Error('Unsafe local OMA dev marker.');
  }
  if (!entry && !create) throw new Error('Run make dev-install first.');
  const project = `oma-dev-${createHash('sha256').update(dir).digest('hex').slice(0, 16)}`;
  return { dir, oma, marker, account, project, installed: Boolean(entry), image: consoleImage(account.uid, account.gid),
    composeFile: join(oma, 'compose.local-dev.yaml'), lock: join(oma, '.operation'), session: join(oma, devSessionDirectory) };
}
type Layout = ReturnType<typeof layout>;

async function locked<T>(paths: Layout, operation: () => Promise<T>) {
  return withDevOperation(paths.dir, () => {
    if (stat(paths.session) || devSocketEntry(paths.dir)) throw new Error('OMA dev already owns this checkout. Run oma status or oma stop.');
    return operation();
  });
}

export function requireLocalDevHosting(directory: string): void {
  const paths = layout(false, directory);
  for (const relative of ['agent', 'console', 'agent-runtime', 'agent-runtime/releases']) {
    localDirectory(join(paths.oma, relative), paths.account.uid);
  }
  const release = stat(releaseDir(paths.oma));
  if (!release?.isDirectory() || release.uid !== paths.account.uid || (release.mode & 0o022)) throw new Error('Run make dev-install first.');
  for (const relative of ['oma-agent/scripts/bundles/native.py', 'oma/pyproject.toml', 'oma-console/scripts/compose-startup.cjs',
    '.oma/agent-runtime/releases/dev/manifest.json']) {
    const path = join(directory, relative), entry = stat(path);
    if (!entry?.isFile() || entry.uid !== paths.account.uid || (entry.mode & 0o022) || realpathSync(path) !== path) {
      throw new Error('Hosting requires a prepared, caller-owned OMA checkout. Run make dev-install first.');
    }
  }
  readOperatorConfigSource(paths.oma);
  devSocketEntry(directory);
}

/** The running supervisor's readiness-probed settings, never the staged config. */
export function localDevHostingSettings(directory: string): NativeSettings {
  requireLocalDevHosting(directory);
  return readDevReadySettings(directory);
}

export async function localDevHostingReady(directory: string): Promise<boolean> {
  requireLocalDevHosting(directory);
  try { readDevReadySettings(directory); }
  catch { return false; }
  return await queryDevSupervisor('status', directory) === 'ready';
}

export async function localDevHostingDocker(directory: string): Promise<DockerOptions> {
  requireLocalDevHosting(directory);
  return devDockerOptions(await requestDevDocker(directory));
}

/** Caller must own .operation across the transaction (including rollback).
 * Stop is idempotent; setup may be repeated while paused and never rebuilds the checkout. */
export async function localDevHostingLifecycle(directory: string, verb: DevLifecycleVerb): Promise<void> {
  requireLocalDevHosting(directory);
  await requestDevHostingLifecycle(directory, verb, devOperationIdentity(directory));
}

function command(args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv; signal?: AbortSignal; capture?: boolean; ignore?: boolean } = {}) {
  return new Promise<string>((resolve, reject) => {
    options.signal?.throwIfAborted();
    const child = spawn(args[0], args.slice(1), { cwd: options.cwd, env: options.env,
      signal: options.signal, stdio: ['ignore', options.capture ? 'pipe' : options.ignore ? 'ignore' : 'inherit', 'inherit'] });
    let stdout = '';
    child.stdout?.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.once('error', error => { if (!options.signal?.aborted) reject(error); });
    child.once('close', (code, signal) => {
      if (options.signal?.aborted) reject(options.signal.reason);
      else if (code === 0) resolve(stdout.trim());
      else reject(new Error(`${args[0]} exited with ${code ?? signal}.`));
    });
  });
}

/** Stop Compose Watch and its CLI plugin together before the development stack tears down. */
export async function watchLocalCompose(args: readonly [string, ...string[]], options: {
  cwd: string; env: NodeJS.ProcessEnv; signal: AbortSignal;
}) {
  const { cwd, env, signal } = options;
  signal.throwIfAborted();
  const child = spawn(args[0], args.slice(1), { cwd, env, detached: true, stdio: ['ignore', 'inherit', 'inherit'] });
  const exited = new Promise<{ code: number | null; exitSignal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, exitSignal) => resolve({ code, exitSignal }));
  });
  let onAbort!: () => void;
  const aborted = new Promise<void>(resolve => { onAbort = resolve; });
  signal.addEventListener('abort', onAbort, { once: true });
  function signalGroup(value: NodeJS.Signals | 0) {
    if (!child.pid) return false;
    try { return process.kill(-child.pid, value); }
    catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === 'ESRCH') return false;
      // macOS can report EPERM when checking a group whose leader has just exited.
      if (code === 'EPERM' && value === 0 && process.platform === 'darwin') {
        return child.exitCode === null && child.signalCode === null;
      }
      throw error;
    }
  }
  try {
    const result = await Promise.race([exited, aborted]);
    signal.throwIfAborted();
    if (result && result.code !== 0) throw new Error(`${args[0]} exited with ${result.code ?? result.exitSignal}.`);
  } finally {
    signal.removeEventListener('abort', onAbort);
    // The Docker CLI can exit before its Compose plugin. Drain the entire owned group.
    if (signalGroup('SIGINT')) {
      const deadline = performance.now() + 2_000;
      while (performance.now() < deadline && signalGroup(0)) await Bun.sleep(25);
      if (signalGroup(0)) signalGroup('SIGKILL');
      const stopped = await Promise.race([exited.then(() => true, () => true), Bun.sleep(1_000).then(() => false)]);
      if (!stopped) throw new Error('Could not stop Docker Compose Watch.');
    }
  }
}

const releaseDir = (oma: string) => join(oma, 'agent-runtime', 'releases', 'dev');
function localAgent(paths: Layout, foreground: ReturnType<typeof createForegroundSupervisor<NativeAgentService>>, signal?: AbortSignal) {
  const settings = nativeDeploymentSettings(paths.dir, Boolean(stat(join(paths.oma, 'camofox.key'))));
  return { settings, agent: nativeAgent({ project: paths.project.replace('oma-dev-', 'oma-'), omaDir: paths.oma,
    releaseDir: releaseDir(paths.oma), identity: paths.account, consoleIdentity: paths.account,
    ports: settings.ports }, { localDev: true, foreground, signal }) };
}

export async function setupLocalDev() {
  const paths = layout(true);
  await locked(paths, async () => {
    const source = join(paths.dir, 'oma-agent');
    const tools = join(paths.dir, 'oma');
    if (!stat(join(source, 'scripts', 'bundles', 'native.py'))?.isFile() || !stat(join(tools, 'pyproject.toml'))?.isFile()) {
      throw new Error('Run make dev-install from the OMA source checkout.');
    }
    for (const dir of ['agent', 'console', 'agent-runtime', 'agent-runtime/releases', 'dev-cache']) {
      localDirectory(join(paths.oma, dir), paths.account.uid, true);
    }
    const target = releaseDir(paths.oma);
    const previous = stat(target);
    if (previous && (!previous.isDirectory() || previous.uid !== paths.account.uid || (previous.mode & 0o022))) {
      throw new Error('Unsafe local OMA dev runtime directory.');
    }
    if (!Bun.which('uv')) throw new Error('Install uv and make it available on PATH, then rerun make dev-install.');
    const stage = mkdtempSync(join(paths.oma, 'agent-runtime', 'releases', '.build-'));
    const payload = join(stage, 'payload'), backup = join(stage, 'previous');
    let keepBackup = false;
    try {
      // Build separately so an interrupted or failed build leaves the active runtime intact.
      const env: NodeJS.ProcessEnv = { ...process.env, HERMES_HOME: join(stage, 'home'),
        HERMES_RUNTIME_DIR: join(payload, 'tools'),
        UV_CACHE_DIR: join(paths.oma, 'dev-cache'), UV_PROJECT_ENVIRONMENT: join(paths.oma, 'build-venv') };
      progress('Building a fresh native Agent runtime from the checkout');
      await command(['uv', 'run', '--project', tools, '--locked', 'python', '-B', '-m', 'scripts.bundles.native', '--out', payload,
        '--source', source, '--repo-name', 'oma-agent', '--local-candidate'], { cwd: source, env });

      if (previous) renameSync(target, backup);
      let installedCandidate = false;
      try {
        renameSync(payload, target);
        installedCandidate = true;
        initializeOperatorConfig(paths.oma);
        const { agent } = localAgent(paths, createForegroundSupervisor<NativeAgentService>());
        progress(paths.installed ? 'Preparing the replacement runtime with the existing dev workspace' : 'Preparing the Agent workspace and local service credentials');
        await agent.setup({ provisionMissing: !paths.installed });
        if (!paths.installed) writeFileSync(paths.marker, '1\n', { flag: 'wx', mode: 0o600 });
      } catch (error) {
        try {
          if (installedCandidate) renameSync(target, payload);
          if (previous) renameSync(backup, target);
        } catch (rollbackError) {
          keepBackup = true;
          throw new AggregateError([error, rollbackError], `Could not restore the previous dev runtime. Check ${stage}.`);
        }
        throw error;
      }
    } finally {
      if (!keepBackup) rmSync(stage, { recursive: true, force: true });
    }
    progress('Local development prepared. Run make dev or make dev-background.');
  });
}

async function selectDevDocker(paths: Layout, signal?: AbortSignal): Promise<DevDockerPin> {
  const resolved = Bun.which('docker');
  if (!resolved) throw new Error('Install Docker and make it available on PATH for local development.');
  const binary = realpathSync(resolved);
  const endpoint = process.env.DOCKER_HOST && !process.env.DOCKER_CONTEXT ? process.env.DOCKER_HOST :
    await command([binary, 'context', 'inspect', '--format', '{{(index .Endpoints "docker").Host}}'], { cwd: paths.dir, capture: true, signal });
  if (!endpoint.startsWith('unix:///') || /[\p{Cc}]/u.test(endpoint)) {
    throw new Error('Local OMA development requires a local Unix Docker socket.');
  }
  // Bun on macOS can stat and connect to sockets whose leaf realpath returns ENOTSUP.
  const pin = { binary, host: endpoint, home: homedir() };
  devDockerOptions(pin);
  return pin;
}

function composeCommand(paths: Layout, pin: DevDockerPin) {
  // Pin the binary and daemon for every command, including detached Hosting workers.
  const runtimeDocker = devDockerOptions(pin);
  const { dockerBinary: binary, dockerEnv: env } = runtimeDocker;
  const docker = (args: string[], options: { capture?: boolean; key?: string; signal?: AbortSignal } = {}) =>
    command([binary, ...args], { cwd: paths.dir, env: options.key ? { ...env, OMA_CAMOFOX_API_KEY: options.key } : env,
      signal: options.signal, capture: options.capture });
  const composeArgs = ['compose', '--project-name', paths.project, '--project-directory', paths.dir,
    '--env-file', '/dev/null', '-f', paths.composeFile];
  const compose = (args: string[], options?: { capture?: boolean; key?: string; signal?: AbortSignal }) => docker([...composeArgs, ...args], options);
  const watchConsole = (signal: AbortSignal) => watchLocalCompose([binary, ...composeArgs, 'watch', '--no-up', 'console'],
    { cwd: paths.dir, env, signal });
  return { runtimeDocker, compose, docker, watchConsole };
}

function checkoutCamofoxImage(dir: string) {
  const versions = Bun.YAML.parse(readFileSync(join(dir, 'oma', 'versions.yaml'), 'utf8')) as
    { components?: { camofox?: { image?: unknown } } } | undefined;
  const image = versions?.components?.camofox?.image;
  if (typeof image !== 'string' || !/^ghcr\.io\/jo-inc\/camofox-browser@sha256:[a-f0-9]{64}$/.test(image)) {
    throw new Error('Expected a pinned Camofox image in oma/versions.yaml.');
  }
  return image;
}

async function verifyCamofoxLoopback(port: number, signal: AbortSignal) {
  const deadline = performance.now() + 10_000;
  do {
    signal.throwIfAborted();
    try {
      const response = await loopbackRequest(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.any([signal, AbortSignal.timeout(1_000)]) });
      const health = await response.json();
      if (response.ok && health.ok === true && health.browserConnected === true && health.browserRunning === true) return;
    } catch { /* A local VM's port forward may take a moment to appear. */ }
    await Bun.sleep(200);
  } while (performance.now() < deadline);
  throw new Error(`Camofox is not reachable at 127.0.0.1:${port}; check local Docker loopback port forwarding.`);
}

export async function runLocalDev(source: string, watch: boolean, consoleProbe: string) {
  const paths = layout();
  const devSource = realpathSync(source);
  if (!stat(join(devSource, 'scripts', 'compose-startup.cjs'))?.isFile()) throw new Error('Select the oma-console source directory.');
  if (watch && await reuseLocalDev(paths)) return;
  await runDevSession(paths.dir, {
    prepareDocker: signal => {
      localDirectory(join(paths.oma, 'console'), paths.account.uid);
      return selectDevDocker(paths, signal);
    },
    async setup(signal) {
      const { agent } = localAgent(paths, createForegroundSupervisor<NativeAgentService>(), signal);
      await agent.setup();
    },
    start(pin, control) { return runDevStack(paths, devSource, watch, consoleProbe, pin, control); },
  });
}

function runDevStack(paths: Layout, devSource: string, watch: boolean, consoleProbe: string, pin: DevDockerPin,
  { signal, ready, failed }: { signal: AbortSignal; ready(): boolean; failed(error: unknown): void }) {
  const supervisor = createForegroundSupervisor<NativeAgentService>();
  void supervisor.failure.then(failed);
  const { agent, settings } = localAgent(paths, supervisor, signal);
  const { compose, docker, runtimeDocker, watchConsole } = composeCommand(paths, pin);
  let watchWork: Promise<void> | undefined, watchCleanupFailure: unknown;
  let consoleStarted = false, catalogStarted = false;
  let stopCamofox: (() => Promise<void>) | undefined;
  let bridge: ReturnType<typeof startNativeAppManager> | undefined;
  let closeRelay: (() => Promise<void>) | undefined;
  const applied = (async () => {
    const ingressBackend = await prepareConsoleBackend(paths.oma, settings, runtimeDocker);
    const relay = process.platform === 'linux';
    if (relay) {
      const port = settings.ingress!.backendPort;
      if (!(await freeLoopbackPort(port))) throw new Error(`OMA Console backend port ${port} is already in use.`);
      prepareRelayDirectory(paths.oma, paths.account.gid);
    }
    signal.throwIfAborted();
    const camofoxImage = checkoutCamofoxImage(paths.dir);
    const camofox = createLocalCamofox({ oma: paths.oma, uid: paths.account.uid, ports: settings.ports, signal,
      compose: (args, key, signal) => compose(['--profile', 'browser', ...args], { key, signal, capture: args[0] === 'ps' }),
      async preparePort() {
        // Older Docker engines may route localhost-published ports from the local network.
        const version = await docker(['version', '--format', '{{.Server.Version}}'], { capture: true, signal });
        if (Number(/^([0-9]+)\./.exec(version)?.[1] ?? 0) < 28) throw new Error('Local Camofox requires Docker Engine 28 or later for loopback publishing.');
        if (!(await freeLoopbackPort(settings.ports.camofox))) throw new Error(`Camofox port ${settings.ports.camofox} is already in use on loopback.`);
      },
      verifyHost: () => verifyCamofoxLoopback(settings.ports.camofox, signal),
      configure: enabled => agent.configureCamofox(enabled),
      async pause() { for (const name of [...nativeAgentServices].reverse()) await supervisor.stop(name); },
      async resume() { signal.throwIfAborted(); await agent.start(); },
    });
    stopCamofox = camofox.stop;
    signal.throwIfAborted();
    const spec = nativeComposeSpec({ consoleImage: paths.image, camofox: camofoxImage, uid: paths.account.uid, gid: paths.account.gid,
      settings, devSource, bridgeDev: process.platform === 'darwin', localDev: true, ingressBackend });
    const entry = stat(paths.composeFile);
    if (entry && (!entry.isFile() || entry.uid !== paths.account.uid || entry.nlink !== 1 || (entry.mode & 0o777) !== 0o600)) {
      throw new Error('Unsafe local OMA dev Compose file.');
    }
    writeFileSync(paths.composeFile, spec, { mode: 0o600 });
    if (stat(join(paths.oma, 'camofox.key'))) progress('Restoring the optional Camofox browser');
    await camofox.restore();
    progress('Starting native Gateway, Kanban, Workspace API, and host app manager');
    await agent.start();
    signal.throwIfAborted();
    if (relay) closeRelay = await startConsoleRelay(paths.oma, settings.ingress!.backendPort, paths.account.uid, paths.account.gid);
    progress('Starting Traefik and restoring enabled catalog apps');
    catalogStarted = true;
    await syncCatalogRuntime(paths.oma, 'start', runtimeDocker, signal, settings, ({ appId, blockedBy }) => {
      progress(blockedBy ? `Catalog app ${appId} did not start because its dependency ${blockedBy} failed.`
        : `Catalog app ${appId} did not start. Other apps will continue to start.`);
    });
    signal.throwIfAborted();

    const browser = () => Boolean(stat(join(paths.oma, 'camofox.key')));
    bridge = startNativeAppManager({ oma: paths.oma, ports: settings.ports, credentials: await agent.appManagerCredentials(), docker: runtimeDocker,
      consoleDomain: createConsoleDomainControl(paths.dir, { running: settings, ready, browser }),
      hosting: createHostingSettingsControl(paths.dir, {
        running: settings, docker: runtimeDocker, browser, ready,
        activate: transition => queueHostingApply(paths.dir, transition),
        hasOwner: async () => (await import('./owner-bootstrap')).consoleOwnerBootstrap(paths.dir,
          { binary: runtimeDocker.dockerBinary, env: runtimeDocker.dockerEnv }, 'dev').hasInstallationOwner(),
      }),
      camofox: {
        status: camofox.status,
        async set(enabled, expected, report) {
          try {
            await withDevOperation(paths.dir, async () => {
              if (!ready()) throw new Error('Local dev services are not ready.');
              await camofox.set(enabled, expected, report);
            });
          }
          catch (error) {
            // The bridge serves a generic error; keep the failure and stage on the dev host only.
            progress(`Camofox change failed: ${error instanceof Error ? error.message : 'unknown error'}`);
            throw error;
          }
        },
      },
    });
    signal.throwIfAborted();
    consoleStarted = true;
    progress('Starting the Docker console and checking its authenticated Agent connections');
    await compose(['up', '-d', '--pull', 'never', '--wait', '--wait-timeout', '150', 'console'], { signal });
    await compose(['exec', '-T', 'console', 'node', '-e', consoleProbe], { signal });
    await probeConsoleIngress(paths.oma, signal);
    progress(`Console ready at ${settings.console.OMA_APP_URL}`);
    if (watch) watchWork = watchConsole(signal).then(
      () => failed(new DOMException('Docker Compose Watch exited.', 'AbortError')), error => {
        if (!signal.aborted) failed(error);
        else if (error !== signal.reason) watchCleanupFailure = error;
      });
    return settings;
  })();
  const shutdown = [
    async () => { await watchWork; if (watchCleanupFailure) throw watchCleanupFailure; },
    async () => { await bridge?.close(); },
    async () => { await closeRelay?.(); },
    async () => { if (consoleStarted) await compose(['stop', 'console', ...(process.platform === 'linux' ? ['console-relay'] : [])]); },
    async () => { if (catalogStarted) await syncCatalogRuntime(paths.oma, 'stop', runtimeDocker); },
    () => supervisor.shutdown(),
    async () => { await stopCamofox?.(); },
  ];
  return { applied, async stop() {
    const errors: unknown[] = [], remaining: typeof shutdown = [];
    for (const cleanup of shutdown) {
      try { await cleanup(); }
      catch (error) { remaining.push(cleanup); errors.push(error); }
    }
    shutdown.splice(0, shutdown.length, ...remaining);
    if (errors.length) throw new AggregateError(errors, 'Could not fully stop the local dev services.');
  } };
}

export async function cleanLocalDev() {
  const paths = layout();
  // Carry the active daemon pin through shutdown before removing Compose containers.
  const pin = devSocketEntry(paths.dir) && stat(paths.session) ? await requestDevDocker(paths.dir) as DevDockerPin : undefined;
  await stopLocalDev();
  await locked(paths, async () => {
    if (stat(paths.composeFile)) await composeCommand(paths, pin ?? await selectDevDocker(paths)).compose(['--profile', 'browser', 'down']);
  });
}

export async function localDevStatus() {
  const paths = layout();
  return await queryDevSupervisor('status') ?? (stat(paths.session) || stat(paths.lock) ? 'busy' : 'stopped');
}

async function waitForLocalDevStop(lock: string, timeout = 60_000) {
  const deadline = performance.now() + timeout;
  while (stat(lock) && performance.now() < deadline) await Bun.sleep(100);
  if (stat(lock)) throw new Error('OMA dev did not stop in time. Check its logs.');
}

async function reuseLocalDev(paths: Layout) {
  const lock = stat(paths.session) ? paths.session : paths.lock; // Older owners held .operation.
  let state = await queryDevSupervisor('status');
  if (state === 'starting') {
    const deadline = performance.now() + 60_000;
    while (state === 'starting' && performance.now() < deadline) {
      await Bun.sleep(100);
      state = await queryDevSupervisor('status');
    }
    if (state === 'starting') throw new Error('OMA development is still starting. Check its status before retrying.');
  }
  // A second launch can arrive before the foreground owner's Ctrl+C has finished shutting down.
  if (state === 'stopping') {
    await waitForLocalDevStop(lock);
    state = await queryDevSupervisor('status');
  }
  if (state !== 'ready') return false;
  progress('Local OMA development is already running.');
  return true;
}

export async function stopLocalDev() {
  const paths = layout();
  const session = stat(paths.session);
  const state = await queryDevSupervisor('stop');
  if (state) {
    await waitForLocalDevStop(session ? paths.session : paths.lock, 120_000);
    if (session) return; // The owner already stopped on its pinned daemon.
  } else if (session || stat(paths.lock)) {
    throw new Error('OMA dev is busy or the supervisor exited without cleaning up. Check its logs.');
  }
  // Also catch leftovers from older supervisors, which did not stop catalog apps.
  if (await catalogConfigured(paths.oma)) await locked(paths, async () => {
    await syncCatalogRuntime(paths.oma, 'stop', devDockerOptions(await selectDevDocker(paths)));
  });

}

export async function startLocalBackground(self: string[]) {
  const paths = layout();
  if (await reuseLocalDev(paths)) return;
  if (stat(paths.lock) || stat(paths.session) || devSocketEntry(paths.dir)) throw new Error('OMA dev is already starting or stopping; check oma status.');
  const logs = join(paths.oma, 'logs');
  localDirectory(logs, paths.account.uid, true);
  const log = join(logs, 'oma-supervisor.log');
  const fd = openSync(log, constants.O_CREAT | constants.O_APPEND | constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
  let child;
  try {
    const entry = fstatSync(fd);
    if (!entry.isFile() || entry.uid !== paths.account.uid || entry.nlink !== 1 || (entry.mode & 0o777) !== 0o600) throw new Error('Unsafe OMA supervisor log.');
    child = spawn(self[0], [...self.slice(1), '_dev-supervisor'], { cwd: paths.dir, detached: true, stdio: ['ignore', fd, fd] });
  } finally { closeSync(fd); }
  let error: Error | undefined;
  child.once('error', reason => { error = reason; });
  const deadline = performance.now() + 360_000;
  while (performance.now() < deadline) {
    if (error || child.exitCode !== null || child.signalCode !== null) break;
    if (await queryDevSupervisor('status') === 'ready') { child.unref(); return; }
    await Bun.sleep(100);
  }
  if (!error && child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
  throw new Error(`OMA dev did not become ready. Check ${log}.`, { cause: error });
}
