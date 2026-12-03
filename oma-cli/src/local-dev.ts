import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkoutAgentDirectory, checkoutArtifactFile, checkoutConsoleSource, checkoutVersion, pinnedCamofox, validateCheckout } from './checkout-runtime';
import { nativeAgent } from './native-agent';
import { nativeDeploymentSettings } from './native-compose';
import { installedBaseEnv } from './native-docker';
import { nativeStack } from './native-stack';
import { agentSocket, queryAgentSupervisor } from './native-supervisor';
import { initializeOperatorConfig } from './operator-config';
import { lifecycle } from './stack';
import { withStackOperation } from './stack-operation';

const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false });
const progress = (message: string) => console.error(`==> ${message}`);
const projectId = (dir: string) => `oma-${createHash('sha256').update(dir).digest('hex').slice(0, 16)}`;

/** Build and stage artifacts only. All service operations go through nativeStack. */
export async function setupLocalDev() {
  const { dir, oma } = validateCheckout(realpathSync(process.cwd()), true);
  const project = projectId(dir);
  await withStackOperation(oma, async () => {
    const { account, marker, installed } = validateCheckout(dir, true);
    await nativeStack(dir, project, true).assertCheckoutStopped();
    const source = join(dir, 'oma-agent'), tools = join(dir, 'oma');
    if (!stat(join(source, 'scripts', 'bundles', 'native.py'))?.isFile() || !stat(join(tools, 'pyproject.toml'))?.isFile()) {
      throw new Error('Run make dev-install from the OMA source checkout.');
    }
    const versions = Bun.YAML.parse(readFileSync(join(tools, 'versions.yaml'), 'utf8')) as
      { components?: { camofox?: { image?: unknown } } } | undefined;
    const camofox = versions?.components?.camofox?.image;
    if (!pinnedCamofox(camofox)) throw new Error('Expected a pinned Camofox image in oma/versions.yaml.');
    for (const name of ['agent', 'console', 'agent-runtime', 'agent-runtime/releases', 'dev-cache']) {
      const path = join(oma, name);
      if (!stat(path)) mkdirSync(path, { mode: 0o700 });
      const info = stat(path);
      if (!info?.isDirectory() || info.uid !== account.uid || info.gid !== account.gid || (info.mode & 0o7777) !== 0o700) {
        throw new Error(`Local OMA requires a real, user-owned private directory: ${path}`);
      }
    }
    const target = checkoutAgentDirectory(oma), previous = stat(target);
    if (previous && (!previous.isDirectory() || previous.uid !== account.uid || (previous.mode & 0o022))) {
      throw new Error('Unsafe local OMA dev runtime directory.');
    }
    const uv = Bun.which('uv');
    if (!uv) throw new Error('Install uv and make it available on PATH, then rerun make dev-install.');
    const stage = mkdtempSync(join(oma, 'agent-runtime', 'releases', '.build-'));
    const payload = join(stage, 'payload'), backup = join(stage, 'previous');
    const artifact = join(stage, 'artifact'), artifactPath = join(oma, checkoutArtifactFile);
    let keepBackup = false;
    try {
      const env = { ...process.env, HERMES_HOME: join(stage, 'home'), HERMES_RUNTIME_DIR: join(payload, 'tools'),
        UV_CACHE_DIR: join(oma, 'dev-cache'), UV_PROJECT_ENVIRONMENT: join(oma, 'build-venv') };
      progress('Building a fresh native Agent runtime from the checkout');
      const build = Bun.spawn([uv, 'run', '--project', tools, '--locked', 'python', '-B', '-m', 'scripts.bundles.native', '--out', payload,
        '--source', source, '--repo-name', 'oma-agent', '--local-candidate'], { cwd: source, env, stdout: 'inherit', stderr: 'inherit' });
      if (await build.exited !== 0) throw new Error(`uv exited with ${build.exitCode ?? build.signalCode}.`);
      writeFileSync(artifact, JSON.stringify({ generation: randomUUID(), camofox }) + '\n', { flag: 'wx', mode: 0o600 });
      if (previous) renameSync(target, backup);
      let moved = false, marked = false;
      try {
        renameSync(payload, target);
        moved = true;
        initializeOperatorConfig(oma);
        const browser = existsSync(join(oma, 'camofox.key'));
        const settings = nativeDeploymentSettings(dir, browser);
        const agent = nativeAgent({ project, omaDir: oma, releaseDir: target, identity: account, consoleIdentity: account,
          ports: { ...settings.ports, camofox: browser ? settings.ports.camofox : undefined } }, { callerOwned: true });
        progress(installed ? 'Preparing the replacement runtime with the existing dev workspace' : 'Preparing the Agent workspace and local service credentials');
        await agent.setup({ provisionMissing: !installed });
        if (!installed) { writeFileSync(marker, '1\n', { flag: 'wx', mode: 0o600 }); marked = true; }
        renameSync(artifact, artifactPath);
      } catch (error) {
        try {
          if (marked) rmSync(marker);
          if (moved) renameSync(target, payload);
          if (previous) renameSync(backup, target);
        } catch (rollbackError) {
          keepBackup = true;
          throw new AggregateError([error, rollbackError], `Could not restore the previous dev runtime. Check ${stage}.`);
        }
        throw error;
      }
    } finally { if (!keepBackup) rmSync(stage, { recursive: true, force: true }); }
    progress('Local development prepared. Run make dev or make dev-background.');
  });
}

/** Foreground convenience only: follow the detached supervisor and stop on interrupt. */
export async function runLocalDev(source: string) {
  const dir = realpathSync(process.cwd()), { oma } = validateCheckout(dir);
  checkoutConsoleSource(dir, source);
  const before = await queryAgentSupervisor(agentSocket, 'status');
  if (before?.phase === 'ready' && before.version === checkoutVersion) {
    // The Agent may have been started without Console via a targeted operation.
    await lifecycle('start', undefined, dir);
    progress('Local OMA development is already running.');
    return;
  }
  let interrupted = false;
  const interrupt = () => { interrupted = true; };
  const lock = join(oma, '.operation');
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  let started = false, follow: ReturnType<typeof spawn> | undefined;
  try {
    await lifecycle('start', undefined, dir);
    started = true;
    if (interrupted) return;
    progress('Following the supervisor log; Ctrl+C stops the stack.');
    follow = spawn('/usr/bin/tail', ['-n', '20', '-F', '--', join(oma, 'logs', 'oma-supervisor.log')],
      { cwd: dir, env: installedBaseEnv, detached: true, stdio: ['ignore', 'inherit', 'inherit'] });
    let followerError: Error | undefined;
    follow.once('error', error => { followerError = error; });
    while (!interrupted) {
      if (followerError || follow.exitCode !== null) throw new Error('Could not follow the supervisor log.', { cause: followerError });
      if (!existsSync(lock) && !(await queryAgentSupervisor(agentSocket, 'status')) && !existsSync(lock)) return;
      await Bun.sleep(250);
    }
  } finally {
    follow?.kill('SIGTERM');
    try {
      if (started && interrupted) {
        const deadline = performance.now() + 360_000;
        while (existsSync(lock)) {
          if (performance.now() >= deadline) throw new Error('An OMA operation is still in progress. Run oma stop once it finishes.');
          await Bun.sleep(100);
        }
        await lifecycle('stop', undefined, dir);
      }
    } finally {
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', interrupt);
    }
  }
}