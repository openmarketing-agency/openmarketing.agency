import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { ensureDeploymentId } from './app-manager/apps/deployments';
import { Context, type DockerOptions } from './app-manager/core/context';
import { fs, now } from './app-manager/core/fs';
import { acquireLock } from './app-manager/core/lock';
import { compose, composeArgs, spawnDocker, up } from './app-manager/docker';
import { AppId, type InstalledApp } from './app-manager/schemas';
import { stopQuickTunnel } from './app-manager/tunnel';
import { checkManagerHome } from './native-app-operations';

async function checkEntry(path: string, kind: 'directory' | 'file') {
  const entry = await fs.lstat(path).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (entry && ((kind === 'directory' ? !entry.isDirectory() : !entry.isFile()) ||
    entry.uid !== process.geteuid?.() || (entry.mode & 0o022))) {
    throw new Error('Unsafe catalog manager state.');
  }
  return !!entry;
}

export async function catalogConfigured(oma: string) {
  const home = join(oma, 'catalog-apps');
  return await checkEntry(home, 'directory') && await checkEntry(join(home, 'omactl.yml'), 'file');
}

export async function checkCatalogLock(ctx: Context) {
  await checkEntry(ctx.p('state'), 'directory');
  await checkEntry(ctx.p('state', 'lock'), 'directory');
}

export async function readCatalogApps(ctx: Context) {
  if (await checkEntry(ctx.p('apps'), 'directory')) {
    for (const id of await fs.readdir(ctx.p('apps'))) {
      if (!AppId.safeParse(id).success) continue;
      await checkEntry(ctx.appDir(id), 'directory');
      await checkEntry(ctx.p('apps', id, 'app.lock.json'), 'file');
    }
  }
  return ctx.apps();
}

export async function catalogComposeArgs(ctx: Context, id: string) {
  for (const file of ['compose.yml', 'compose.generated.yml', '.env', 'compose.override.yml']) {
    if (!(await checkEntry(ctx.p('apps', id, file), 'file')) && file !== 'compose.override.yml') {
      throw new Error(`Incomplete catalog Compose state for ${id}.`);
    }
  }
  return composeArgs(ctx, id);
}

export function catalogDependencies(app: InstalledApp) {
  return new Set([...app.manifest.requires, ...Object.values(app.links),
    ...(app.id !== 'traefik' && app.manifest.routes.length ? ['traefik'] : [])]);
}

export function catalogStartOrder(apps: InstalledApp[]) {
  const enabled = new Map(apps.filter(app => app.desired_state === 'running').map(app => [app.id, app]));
  const visiting = new Set<string>(), sorted = new Set<string>();
  function visit(id: string) {
    if (!enabled.has(id) || sorted.has(id)) return;
    if (visiting.has(id)) throw new Error(`Catalog app dependency cycle at ${id}.`);
    const app = enabled.get(id)!;
    visiting.add(id);
    for (const provider of catalogDependencies(app)) visit(provider);
    visiting.delete(id);
    sorted.add(id);
  }
  // Ingress also serves apps whose older installed definitions omit the dependency.
  visit('traefik');
  for (const id of enabled.keys()) visit(id);
  return sorted;
}

export type CatalogStartupFailure = { instanceId: string; appId: string; deploymentId: string; blockedBy?: string };

export class CatalogDockerUnavailable extends Error {
  constructor() {
    super('Catalog Docker backend is unavailable.');
    this.name = 'CatalogDockerUnavailable';
  }
}

const denied = /permission denied|access denied|authorization denied|refus(?:e|ing)\b|unsafe/i;
const unavailable = /cannot connect to (?:the )?docker daemon|connection refused|dial unix .*no such file/i;

export async function runCatalogDocker(ctx: Context, args: string[], options: {
  cwd?: string; signal?: AbortSignal; timeout?: number; capture: 'stdout' | 'stderr';
}) {
  const { cwd, signal, timeout, capture } = options;
  signal?.throwIfAborted();
  const spawn = () => spawnDocker(ctx, args, { cwd, detached: true, killSignal: 'SIGKILL', maxBuffer: 256 * 1024,
    stdin: 'ignore', stdout: capture === 'stdout' ? 'pipe' : 'ignore', stderr: capture === 'stderr' ? 'pipe' : 'ignore' });
  let child: ReturnType<typeof spawn>;
  try { child = spawn(); }
  catch { throw new Error('Could not launch the catalog Docker CLI.'); }

  // Docker runs Compose as a child that inherits its pipes. Kill the whole
  // process group on cancellation; killing the CLI alone can leave Compose running.
  const kill = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } };
  const timer = timeout === undefined ? undefined : setTimeout(kill, timeout);
  signal?.addEventListener('abort', kill, { once: true });
  if (signal?.aborted) kill();
  try {
    const [code, output] = await Promise.all([child.exited, new Response(child[capture]).text()]);
    signal?.throwIfAborted();
    return { code, output };
  } catch {
    kill();
    await child.exited.catch(() => {});
    signal?.throwIfAborted();
    throw new Error('Could not run the catalog Docker command.');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', kill);
  }
}

const startCommand = (ctx: Context, args: string[], timeout: number, signal?: AbortSignal, cwd?: string) =>
  runCatalogDocker(ctx, args, { timeout, signal, cwd, capture: 'stderr' });

async function startIsolated(ctx: Context, apps: InstalledApp[], signal: AbortSignal | undefined, onFailure: (failure: CatalogStartupFailure) => void) {
  const order = catalogStartOrder(apps);
  if (!order.size) return;
  const { instance_id: instanceId } = await ctx.config();
  const byId = new Map(apps.map(app => [app.id, app]));
  const failed = new Set<string>();
  for (const id of order) {
    signal?.throwIfAborted();
    const app = byId.get(id)!;
    const args = await catalogComposeArgs(ctx, id);
    const blockedBy = [...catalogDependencies(app)].find(provider => failed.has(provider));
    if (!blockedBy) {
      const readyTimeout = app.manifest.ready_timeout;
      const result = await startCommand(ctx, [...args, 'up', '-d', '--wait', '--wait-timeout', String(readyTimeout)],
        Math.max(ctx.timeout, (readyTimeout + 15) * 1000), signal, ctx.appDir(id));
      if (result.code === 0) continue;
      // A successful daemon check cannot rule out a denied mutating API call.
      if (denied.test(result.output)) throw new Error(`Catalog Docker startup was denied for ${id}.`);
      const server = await startCommand(ctx, ['version', '--format', '{{.Server.Version}}'], 5_000, signal);
      if (server.code !== 0) {
        if (!denied.test(server.output) && unavailable.test(server.output)) throw new CatalogDockerUnavailable();
        throw new Error('Could not verify the catalog Docker backend.');
      }
      const config = await startCommand(ctx, [...args, 'config', '--quiet'], 5_000, signal, ctx.appDir(id));
      if (config.code !== 0) throw new Error(`Could not validate catalog Compose configuration for ${id}.`);
    }
    const deploymentId = await ensureDeploymentId(ctx, app);
    signal?.throwIfAborted();
    failed.add(id);
    onFailure({ instanceId, appId: id, deploymentId, ...(blockedBy ? { blockedBy } : {}) });
  }
}

// Stack operations are temporary; only explicit `oma apps start/stop` changes app preferences.
export async function syncCatalogRuntime(oma: string, action: 'start' | 'stop', docker?: DockerOptions, signal?: AbortSignal,
  onFailure?: (failure: CatalogStartupFailure) => void) {
  if (action === 'start') signal?.throwIfAborted();
  if (!(await catalogConfigured(oma))) return;
  const ctx = new Context({ ...docker, home: join(oma, 'catalog-apps'), quiet: true, timeout: '25' });
  checkManagerHome(ctx);
  await checkCatalogLock(ctx);
  const release = await acquireLock(ctx.home, {
    pid: process.pid, opId: randomUUID(), command: `stack-${action}`, started_at: now(),
  }, 5_000);
  try {
    if (action === 'start' && onFailure) {
      signal?.throwIfAborted();
      await startIsolated(ctx, await readCatalogApps(ctx), signal, onFailure);
      return;
    }
    const apps = await ctx.apps();
    if (action === 'start') {
      for (const id of catalogStartOrder(apps)) {
        signal?.throwIfAborted();
        try { await up(ctx, id); }
        catch {
          signal?.throwIfAborted();
          throw new Error(`Could not start catalog app ${id}.`);
        }
        signal?.throwIfAborted();
      }
      return;
    }
    const failures: string[] = [];
    const stop = async (app: InstalledApp) => {
      if (app.tunnel) {
        try { await stopQuickTunnel(ctx, app.id); }
        catch { failures.push(`${app.id} tunnel`); }
      }
      try { await compose(ctx, app.id, ['stop']); }
      catch { failures.push(app.id); }
    };
    await Promise.all(apps.filter(app => app.id !== 'traefik').map(stop));
    const ingress = apps.find(app => app.id === 'traefik');
    if (ingress) await stop(ingress);
    if (failures.length) throw new Error(`Could not stop catalog apps: ${failures.sort().join(', ')}.`);
  } finally { await release(); }
}
