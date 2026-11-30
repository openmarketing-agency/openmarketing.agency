import { spawn } from 'node:child_process';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { nativeAgent, type NativeAgentService } from './native-agent';
import { startNativeAppManager } from './native-app-manager';
import { nativeComposeSpec, nativeDeploymentSettings } from './native-compose';
import { createForegroundSupervisor } from './foreground-supervisor';
import { devSocket, listenForDevControl, queryDevSupervisor, type DevState } from './dev-control';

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
  if (!entry?.isDirectory() || entry.uid !== uid || (entry.mode & 0o777) !== 0o700) {
    throw new Error(`Local OMA requires a real, user-owned private directory: ${dir}`);
  }
}

function layout(create = false) {
  const dir = root(), oma = join(dir, '.oma'), account = identity();
  localDirectory(oma, account.uid, create);
  const marker = join(oma, localDevMarker);
  if (['native-install.json', 'oma-native-stack.json', 'oma-stack.json'].some(name => stat(join(oma, name)))) {
    throw new Error('This checkout already has an installed OMA stack; use a separate checkout for local development.');
  }
  const entry = stat(marker);
  if (entry && (!entry.isFile() || entry.uid !== account.uid || entry.nlink !== 1 || (entry.mode & 0o777) !== 0o600)) {
    throw new Error('Unsafe local OMA dev marker.');
  }
  if (!entry && !create) throw new Error('Run make dev-install first.');
  const project = `oma-dev-${createHash('sha256').update(dir).digest('hex').slice(0, 16)}`;
  return { dir, oma, marker, account, project, installed: Boolean(entry), image: consoleImage(account.uid, account.gid),
    composeFile: join(oma, 'compose.local-dev.yaml'), lock: join(oma, '.operation') };
}
type Layout = ReturnType<typeof layout>;

async function locked<T>(paths: Layout, operation: () => Promise<T>) {
  try { mkdirSync(paths.lock, { mode: 0o700 }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('OMA dev already owns this checkout. Run oma status or oma stop.');
    throw error;
  }
  try { return await operation(); }
  finally { rmSync(paths.lock, { recursive: true }); }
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

const releaseDir = (oma: string) => join(oma, 'agent-runtime', 'releases', 'dev');
function localAgent(paths: Layout, foreground: ReturnType<typeof createForegroundSupervisor<NativeAgentService>>, signal?: AbortSignal) {
  const settings = nativeDeploymentSettings(paths.dir);
  return { settings, agent: nativeAgent({ project: paths.project.replace('oma-dev-', 'oma-'), omaDir: paths.oma,
    releaseDir: releaseDir(paths.oma), identity: paths.account, consoleIdentity: paths.account,
    ports: settings.ports }, { localDev: true, foreground, signal }) };
}

export async function setupLocalDev() {
  const paths = layout(true);
  await locked(paths, async () => {
    if (stat(paths.marker)) { progress('Local OMA development is already prepared.'); return; }
    const source = join(paths.dir, 'oma-agent');
    const tools = join(paths.dir, 'oma');
    if (!stat(join(source, 'scripts', 'bundles', 'native.py'))?.isFile() || !stat(join(tools, 'pyproject.toml'))?.isFile()) {
      throw new Error('Run make dev-install from the OMA source checkout.');
    }
    for (const dir of ['agent', 'console', 'agent-runtime', 'agent-runtime/releases', 'dev-cache']) {
      localDirectory(join(paths.oma, dir), paths.account.uid, true);
    }
    const target = releaseDir(paths.oma);
    if (!stat(target)) {
      if (!Bun.which('uv')) throw new Error('Install uv and make it available on PATH, then rerun make dev-install.');
      const stage = mkdtempSync(join(paths.oma, 'agent-runtime', 'releases', '.build-'));
      const payload = join(stage, 'payload');
      try {
        // npm resolves its pinned Node dependency through the PM runtime store.
        const env: NodeJS.ProcessEnv = { ...process.env, HERMES_HOME: join(stage, 'home'),
          HERMES_RUNTIME_DIR: join(payload, 'tools'),
          UV_CACHE_DIR: join(paths.oma, 'dev-cache'), UV_PROJECT_ENVIRONMENT: join(paths.oma, 'build-venv') };
        progress('Building the native Agent for this host');
        await command(['uv', 'run', '--project', tools, '--locked', 'python', '-B', '-m', 'scripts.bundles.native', '--out', payload,
          '--source', source, '--repo-name', 'oma-agent', '--local-candidate'], { cwd: source, env });
        renameSync(payload, target);
      } finally { rmSync(stage, { recursive: true, force: true }); }
    }
    const env = join(paths.oma, '.env');
    if (!stat(env)) writeFileSync(env, '# Local OMA development settings\n', { flag: 'wx', mode: 0o600 });
    const { agent } = localAgent(paths, createForegroundSupervisor<NativeAgentService>());
    progress('Preparing the Agent workspace and local service credentials');
    await agent.setup({ provisionMissing: true });
    writeFileSync(paths.marker, '1\n', { flag: 'wx', mode: 0o600 });
    progress('Local development prepared. Run make dev or make dev-background.');
  });
}

async function composeCommand(paths: Layout) {
  const endpoint = process.env.DOCKER_HOST && !process.env.DOCKER_CONTEXT ? process.env.DOCKER_HOST :
    await command(['docker', 'context', 'inspect', '--format', '{{(index .Endpoints "docker").Host}}'], { capture: true });
  if (!endpoint.startsWith('unix:///') || !statSync(endpoint.slice('unix://'.length), { throwIfNoEntry: false })?.isSocket()) {
    throw new Error('Local OMA development requires a local Unix Docker socket.');
  }
  // Pin this daemon for every command, including cleanup. Never send bind mounts to a remote context.
  const env = { ...process.env, DOCKER_HOST: endpoint };
  delete (env as NodeJS.ProcessEnv).DOCKER_CONTEXT;
  return Object.assign((args: string[], signal?: AbortSignal) => command(['docker', 'compose', '--project-name', paths.project,
    '--project-directory', paths.dir, '--env-file', '/dev/null', '-f', paths.composeFile, ...args], { cwd: paths.dir, env, signal }), { endpoint });
}

export async function runLocalDev(source: string, watch: boolean, consoleProbe: string) {
  const paths = layout();
  const devSource = realpathSync(source);
  if (!stat(join(devSource, 'scripts', 'compose-startup.cjs'))?.isFile()) throw new Error('Select the oma-console source directory.');
  await locked(paths, async () => {
    localDirectory(join(paths.oma, 'console'), paths.account.uid);
    const abort = new AbortController();
    const supervisor = createForegroundSupervisor<NativeAgentService>();
    const { agent, settings } = localAgent(paths, supervisor, abort.signal);
    const compose = await composeCommand(paths);
    let state: DevState = 'starting';
    const stop = () => { state = 'stopping'; abort.abort(); };
    const close = await listenForDevControl(() => state, stop);
    void supervisor.failure.then(error => { state = 'stopping'; abort.abort(error); });
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    let consoleStarted = false;
    let bridge: ReturnType<typeof startNativeAppManager> | undefined;
    try {
      const spec = nativeComposeSpec({ consoleImage: paths.image, uid: paths.account.uid, gid: paths.account.gid,
        settings, devSource, bridgeDev: process.platform === 'darwin' });
      const entry = stat(paths.composeFile);
      if (entry && (!entry.isFile() || entry.uid !== paths.account.uid || entry.nlink !== 1 || (entry.mode & 0o777) !== 0o600)) {
        throw new Error('Unsafe local OMA dev Compose file.');
      }
      writeFileSync(paths.composeFile, spec, { mode: 0o600 });
      progress('Starting native Gateway, Kanban, Workspace API, and host app manager');
      await agent.start();
      abort.signal.throwIfAborted();
      process.env.DOCKER_HOST = compose.endpoint;
      delete process.env.DOCKER_CONTEXT;
      bridge = startNativeAppManager({ oma: paths.oma, ports: settings.ports, credentials: await agent.appManagerCredentials() });
      abort.signal.throwIfAborted();
      consoleStarted = true;
      progress('Starting the Docker console and checking its authenticated Agent connections');
      await compose(['up', '-d', '--pull', 'never', '--wait', '--wait-timeout', '150', 'console'], abort.signal);
      await compose(['exec', '-T', 'console', 'node', '-e', consoleProbe], abort.signal);
      state = 'ready';
      progress(`Console ready at ${settings.console.OMA_APP_URL}`);
      if (watch) await compose(['watch', '--no-up', 'console'], abort.signal);
      else if (!abort.signal.aborted) await new Promise<void>(resolve => abort.signal.addEventListener('abort', () => resolve(), { once: true }));
      abort.signal.throwIfAborted();
    } catch (error) {
      if (!(abort.signal.aborted && abort.signal.reason?.name === 'AbortError')) throw error;
    } finally {
      state = 'stopping';
      try { await bridge?.close(); }
      finally {
        try { if (consoleStarted) await compose(['stop', 'console']); }
        finally {
          try { await supervisor.shutdown(); }
          finally {
            process.off('SIGINT', stop);
            process.off('SIGTERM', stop);
            await close();
          }
        }
      }
    }
  });
}

export async function cleanLocalDev() {
  await stopLocalDev();
  const paths = layout();
  await locked(paths, async () => {
    if (stat(paths.composeFile)) await (await composeCommand(paths))(['down']);
  });
}

export async function localDevStatus() {
  const paths = layout();
  return await queryDevSupervisor('status') ?? (stat(paths.lock) ? 'busy' : 'stopped');
}

export async function stopLocalDev() {
  const paths = layout();
  const state = await queryDevSupervisor('stop');
  if (!state) {
    if (stat(paths.lock)) throw new Error('OMA dev is busy or the supervisor exited without cleaning up. Check its logs.');
    return;
  }
  const deadline = performance.now() + 60_000;
  while (stat(paths.lock) && performance.now() < deadline) await Bun.sleep(100);
  if (stat(paths.lock)) throw new Error('OMA dev did not stop in time. Check its logs.');
}

export async function startLocalBackground(self: string[]) {
  const paths = layout();
  if (await queryDevSupervisor('status') === 'ready') return;
  if (stat(paths.lock) || stat(devSocket)) throw new Error('OMA dev is already starting or stopping; check oma status.');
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
