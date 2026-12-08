import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkoutAgentDirectory, checkoutArtifactFile, checkoutArtifacts, checkoutConsoleSource, checkoutVersion, pinnedCamofox, validateCheckout } from './checkout-runtime';
import { withDevInstallLock } from './dev-install-lock';
import { nativeAgent } from './native-agent';
import { nativeDeploymentSettings } from './native-compose';
import { nativeStack } from './native-stack';
import { initializeOperatorConfig } from './operator-config';
import { signalOwnedGroup, waitForOwnedGroup } from './owned-process-group';
import { startForeground } from './stack';
import { progress } from './progress';

const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false });
const projectId = (dir: string) => `oma-${createHash('sha256').update(dir).digest('hex').slice(0, 16)}`;
// A Hermes session or an activated oma-agent shell exports its own home, profile and interpreter;
// none of it may reach the build of a separate runtime.
const hostRuntimeVariable = (name: string) => /^_*HERMES_/.test(name) || ['PYTHONHOME', 'PYTHONPATH', 'VIRTUAL_ENV'].includes(name);
const buildEnvironment = (overrides: Record<string, string>): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !hostRuntimeVariable(name))), ...overrides,
});

async function buildRuntime(args: [string, ...string[]], cwd: string, env: NodeJS.ProcessEnv, signal: AbortSignal, lockFd: number) {
  const mask = process.umask();
  let child: ReturnType<typeof spawn>;
  // The native loader rejects group- or world-writable runtime files.
  process.umask(mask | 0o022);
  try {
    child = spawn(args[0], args.slice(1), { cwd, env, detached: true, stdio: ['ignore', 'inherit', 'inherit', lockFd] });
  } finally { process.umask(mask); }

  const stopBuild = () => { signalOwnedGroup(child, 'SIGTERM'); };
  signal.addEventListener('abort', stopBuild, { once: true });
  try {
    const status = await new Promise<{ code: number | null; exitSignal: NodeJS.Signals | null }>((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code, exitSignal) => resolve({ code, exitSignal }));
    });
    signal.throwIfAborted();
    if (status.code !== 0) throw new Error(`uv exited with ${status.code ?? status.exitSignal}.`);
  } finally {
    signal.removeEventListener('abort', stopBuild);
    if (signal.aborted) await waitForOwnedGroup(child);
  }
}

/** Build and stage artifacts only. All service operations go through nativeStack. */
export async function setupLocalDev(signal: AbortSignal) {
  signal.throwIfAborted();
  const { dir, oma } = validateCheckout(realpathSync(process.cwd()), true);
  const project = projectId(dir);
  await withDevInstallLock(oma, async lockFd => {
    const { account, marker, installed } = validateCheckout(dir, true);
    await nativeStack(dir, project, true).assertCheckoutStopped();
    signal.throwIfAborted();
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
    const artifactPath = join(oma, checkoutArtifactFile);
    const previousPath = checkoutAgentDirectory(oma, stat(artifactPath) ? checkoutArtifacts(oma).release : undefined);
    const previous = stat(previousPath);
    if (previous && (!previous.isDirectory() || previous.uid !== account.uid || (previous.mode & 0o022))) {
      throw new Error('Unsafe local OMA dev runtime directory.');
    }
    const uv = Bun.which('uv');
    if (!uv) throw new Error('Install uv and make it available on PATH, then rerun make dev-install.');
    const stage = mkdtempSync(join(oma, 'agent-runtime', 'releases', '.build-'));
    const generation = randomUUID(), release = `${checkoutVersion}-${generation}`;
    const payload = join(stage, 'payload'), target = checkoutAgentDirectory(oma, release);
    const artifact = join(stage, 'artifact');
    try {
      const env = buildEnvironment({ HERMES_HOME: join(stage, 'home'), HERMES_RUNTIME_DIR: join(payload, 'tools'),
        UV_CACHE_DIR: join(oma, 'dev-cache'), UV_PROJECT_ENVIRONMENT: join(oma, 'build-venv') });
      progress('Building a fresh native Agent runtime from the checkout');
      await buildRuntime([uv, 'run', '--project', tools, '--locked', 'python', '-B', '-m', 'scripts.bundles.native', '--out', payload,
        '--source', source, '--repo-name', 'oma-agent', '--local-candidate'], source, env, signal, lockFd);
      // Keep the previous runtime usable until the descriptor points to the completed replacement.
      writeFileSync(artifact, JSON.stringify({ generation, camofox, release }) + '\n', { flag: 'wx', mode: 0o600 });
      renameSync(payload, target);
      try {
        initializeOperatorConfig(oma);
        const browser = existsSync(join(oma, 'camofox.key'));
        const settings = nativeDeploymentSettings(dir, browser);
        const agent = nativeAgent({ project, omaDir: oma, releaseDir: target, identity: account, consoleIdentity: account,
          ports: { ...settings.ports, camofox: browser ? settings.ports.camofox : undefined } }, { callerOwned: true, lockFd });
        progress(installed ? 'Preparing the replacement runtime with the existing dev workspace' : 'Preparing the Agent workspace and local service credentials');
        await agent.setup({ provisionMissing: !installed, signal });
        signal.throwIfAborted();
        if (!installed) writeFileSync(marker, '1\n', { flag: 'wx', mode: 0o600 });
        renameSync(artifact, artifactPath);
      } catch (error) {
        if (!installed && stat(marker)) rmSync(marker);
        rmSync(target, { recursive: true });
        signal.throwIfAborted();
        throw error;
      }
      if (previous) rmSync(previousPath, { recursive: true });
    } finally { rmSync(stage, { recursive: true, force: true }); }
    progress('Local development prepared. Run make dev or make dev-background.');
  });
}

export function runLocalDev(source: string, signal: AbortSignal) {
  const { dir } = validateCheckout(realpathSync(process.cwd()));
  checkoutConsoleSource(dir, source);
  return startForeground(signal, dir);
}
