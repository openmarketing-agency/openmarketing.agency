import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { stringify } from 'yaml';
import { Context, type DockerOptions } from './app-manager/core/context';
import { exists, fs, now, write, writeJson } from './app-manager/core/fs';
import { init } from './app-manager/core/init';
import { acquireLock } from './app-manager/core/lock';
import { OmaError } from './app-manager/core/errors';
import { AppBridgeError } from './host-app-manager';
import { compose, containers, docker as dockerCommand, parseDockerJson, up } from './app-manager/docker';
import { refreshTraefikCompose } from './app-manager/apps/render';
import { configureTraefik, consoleNetwork, consoleRouteFile, consoleRoutes, renderRoutes, syncRoutes, templateContext } from './app-manager/routing';
import type { InstalledApp } from './app-manager/schemas';
import { stopQuickTunnel } from './app-manager/tunnel';
import { checkManagerHome } from './native-app-operations';
import { consoleBackendName, planConsoleIngress, type ConsoleBackend, type NativeSettings } from './native-compose';

export const catalogConfigured = (oma: string) => exists(join(oma, 'catalog-apps', 'omactl.yml'));
const consoleContext = (oma: string, docker?: DockerOptions) => new Context({ ...docker, home: join(oma, 'catalog-apps'), quiet: true, timeout: '25' });
const coreFiles = (ctx: Context) => [ctx.p('system', 'traefik', 'dynamic', consoleRouteFile), ctx.p('system', 'traefik', 'console-host.json')] as const;
const readOptional = (file: string) => fs.readFile(file, 'utf8').catch(error => { if (error.code === 'ENOENT') return undefined; throw error; });
const restoreFile = (file: string, value?: string) => value === undefined ? fs.rm(file, { force: true }) : write(file, value);
function routePeers(reservation?: string): unknown {
  try {
    const value = JSON.parse(reservation ?? '{}');
    return value.external_https === true ? value.trusted_peers ?? null : [];
  } catch { return null; }
}
const runtimeLock = (ctx: Context, command: string, timeout = 5_000) => acquireLock(ctx.home, {
  pid: process.pid, opId: randomUUID(), command, started_at: now(),
}, timeout);

/** Snapshot only ingress, never catalog desired state, data, or credentials. */
export async function snapshotCatalogIngress(oma: string, docker?: DockerOptions) {
  const ctx = consoleContext(oma, docker);
  checkManagerHome(ctx);
  const paths = coreFiles(ctx);
  const before = await (async () => {
    if (!(await catalogConfigured(oma))) return null;
    const release = await runtimeLock(ctx, 'stack-snapshot-ingress');
    try { return { config: await ctx.config(), files: await Promise.all(paths.map(readOptional)) }; }
    finally { await release(); }
  })();
  return async () => {
    if (!(await catalogConfigured(oma))) return;
    const release = await runtimeLock(ctx, 'stack-restore-ingress');
    try {
      const current = await ctx.config();
      if (!before) {
        // The failed candidate bootstrapped this catalog. Keep images, named
        // volumes and operation history, but release its published ports.
        if (!current.ingress.console_port) return;
        await compose(ctx, 'traefik', ['down']);
        await Promise.all([...paths, ctx.p('apps', 'traefik', 'app.lock.json'), ctx.p('omactl.yml')].map(file => restoreFile(file)));
        return;
      }
      const changed = !isDeepStrictEqual(current.ingress, before.config.ingress);
      const currentFiles = await Promise.all(paths.map(readOptional));
      if (!changed && currentFiles.every((file, index) => file === before.files[index])) return;
      await Promise.all(paths.map((file, index) => restoreFile(file, before.files[index])));
      const replaceAppRoutes = current.ingress.tls !== before.config.ingress.tls ||
        !isDeepStrictEqual(routePeers(currentFiles[1]), routePeers(before.files[1]));
      if (changed) await ctx.saveConfig({ ...current, ingress: before.config.ingress });
      if (replaceAppRoutes) for (const app of await ctx.apps()) await renderRoutes(ctx, app);
      if (!changed) { await syncRoutes(ctx, false); return; }
      await refreshTraefikCompose(ctx);
      await configureTraefik(ctx, false);
    } finally { await release(); }
  };
}

export async function validateCatalogIngress(oma: string, settings: NativeSettings) {
  const ctx = consoleContext(oma);
  checkManagerHome(ctx);
  const current = await catalogConfigured(oma) ? await ctx.config() : undefined;
  const plan = planConsoleIngress(settings, current);
  if (current) await checkConsoleClaims(ctx, plan);
  return plan;
}

async function checkConsoleClaims(ctx: Context, plan: ReturnType<typeof planConsoleIngress>) {
  const directEntry = plan.config.tls === 'acme' ? 'websecure' : 'web';
  const webHosts = new Set<string>();
  if (plan.entrypoint === 'web') webHosts.add(plan.origin.hostname);
  if (plan.config.console_port === plan.config.http_port) webHosts.add('localhost');
  const hosts = directEntry === 'web' ? webHosts : new Set(plan.entrypoint === 'websecure' ? [plan.origin.hostname] : []);
  for (const app of await ctx.apps()) {
    const templates = await templateContext(ctx, app.manifest, {}, {}, false);
    for (const route of app.manifest.routes.filter(route => !route.private)) {
      for (const host of [templates.routes![route.name].host, ...(app.domains[route.name] ?? [])]) {
        if (hosts.has(host.toLowerCase().replace(/\.$/, ''))) {
          throw new ConsoleHostnameClaimed(`Console hostname ${host} is already used by catalog app ${app.id}/${route.name}.`);
        }
      }
    }
    if (app.tunnel && webHosts.has(new URL(app.tunnel.url).hostname)) throw new ConsoleHostnameClaimed(`Console hostname is already used by the ${app.id} tunnel.`);
  }
}

class ConsoleHostnameClaimed extends Error {}

/** Check claims and save under the catalog mutation lock; this does not reserve a route. */
export async function stageConsoleIngress(oma: string, settings: NativeSettings, persist: () => Promise<void>) {
  const ctx = consoleContext(oma);
  checkManagerHome(ctx);
  const release = await runtimeLock(ctx, 'stage-console-domain', 0).catch(error => {
    if (error instanceof OmaError && error.code === 'LOCK_HELD') throw new AppBridgeError('consoleDomainBusy');
    throw error;
  });
  try {
    const current = await catalogConfigured(oma) ? await ctx.config() : undefined;
    let plan: ReturnType<typeof planConsoleIngress>;
    try { plan = planConsoleIngress(settings, current); }
    catch { throw new AppBridgeError('consoleDomainInvalid'); }
    if (current) await checkConsoleClaims(ctx, plan).catch(error => {
      if (error instanceof ConsoleHostnameClaimed) throw new AppBridgeError('consoleDomainClaimed');
      throw error;
    });
    await persist();
  } finally { await release(); }
}

export async function prepareConsoleBackend(oma: string, settings: NativeSettings, docker?: DockerOptions): Promise<ConsoleBackend> {
  await validateCatalogIngress(oma, settings);
  const ctx = consoleContext(oma, docker);
  const version = await dockerCommand(ctx, ['version', '--format', '{{.Server.Version}}']);
  if (Number(/^([0-9]+)\./.exec(version.stdout.trim())?.[1] ?? 0) < 28) {
    throw new Error('Unified ingress requires Docker Engine 28 or later for safe loopback-only port publishing.');
  }
  const network = consoleNetwork(ctx);
  const inspect = () => dockerCommand(ctx, ['network', 'inspect', network], { allowFailure: true });
  let result = await inspect();
  if (result.exitCode !== 0) {
    await dockerCommand(ctx, ['network', 'create', '--driver', 'bridge', '--internal', '--label', 'oma.managed=true',
      '--label', `oma.core.console=${ctx.namespace}`, network]);
    result = await inspect();
  }
  const candidate = parseDockerJson(result.stdout)[0];
  if (result.exitCode || candidate?.Name !== network || candidate.Driver !== 'bridge' || candidate.Internal !== true ||
    candidate.Labels?.['oma.core.console'] !== ctx.namespace) throw new Error('Refusing an unmanaged or non-private OMA Console Docker network.');
  return { network };
}

async function applyConsoleIngress(ctx: Context, plan: ReturnType<typeof planConsoleIngress>, settings: NativeSettings) {
  await checkConsoleClaims(ctx, plan);
  const previous = await ctx.config();
  const [file, reservation] = coreFiles(ctx);
  const spec = stringify(consoleRoutes(plan, `http://${consoleBackendName}:${settings.ingress!.backendPort}`));
  const staticChanged = !isDeepStrictEqual(previous.ingress, plan.config);
  const [oldRoute, oldReservation] = await Promise.all([readOptional(file), readOptional(reservation)]);
  const nextReservation = { host: plan.origin.hostname,
    ...(plan.config.console_port === plan.config.http_port ? { recovery_host: 'localhost' } : {}),
    external_https: plan.trustedPeers.length > 0,
    ...(plan.trustedPeers.length ? { trusted_peers: plan.trustedPeers } : {}) };
  const tlsChanged = previous.ingress.tls !== plan.config.tls;
  const policyChanged = !isDeepStrictEqual(routePeers(oldReservation), plan.trustedPeers);
  const appRoutes = tlsChanged || policyChanged ? (await ctx.apps()).filter(app =>
    app.manifest.routes.some(route => !route.private && (tlsChanged || app.domains[route.name]?.length))) : [];
  if (!staticChanged && spec === oldRoute && !appRoutes.length) {
    if (oldReservation !== JSON.stringify(nextReservation, null, 2) + '\n') await writeJson(reservation, nextReservation);
    return;
  }

  let running = false, candidateStarting = false;
  try {
    if (staticChanged) {
      running = (await containers(ctx, 'traefik')).some(container => container.State === 'running');
      if (running) await compose(ctx, 'traefik', ['stop']);
      await ctx.saveConfig({ ...previous, ingress: plan.config });
      await refreshTraefikCompose(ctx);
    }
    await write(file, spec);
    await writeJson(reservation, nextReservation);
    for (const app of appRoutes) await renderRoutes(ctx, app);
    if (staticChanged) await configureTraefik(ctx, false);
    else await syncRoutes(ctx, false);
    // Loading static configuration and checking the existing Traefik health
    // check are part of the transaction; the Console container comes later.
    if (staticChanged) { candidateStarting = true; await up(ctx, 'traefik'); }
  } catch (cause) {
    try {
      if (candidateStarting) await compose(ctx, 'traefik', ['stop']);
      await restoreFile(file, oldRoute);
      await restoreFile(reservation, oldReservation);
      if (staticChanged) await ctx.saveConfig(previous);
      for (const app of appRoutes) await renderRoutes(ctx, app);
      if (staticChanged) {
        await refreshTraefikCompose(ctx);
        await configureTraefik(ctx, false);
        if (running) await up(ctx, 'traefik');
      } else await syncRoutes(ctx, false);
    } catch (cleanup) { throw new AggregateError([cause, cleanup], 'Could not apply or restore Console ingress.'); }
    throw cause;
  }
}

export async function probeConsoleIngress(oma: string, signal?: AbortSignal, timeout = 15_000) {
  const { ingress } = await consoleContext(oma).config();
  const deadline = performance.now() + timeout;
  do {
    signal?.throwIfAborted();
    try {
      const response = await fetch(`http://127.0.0.1:${ingress.console_port}/health/ready`, {
        headers: { Host: `localhost:${ingress.console_port}` }, redirect: 'error',
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(2_000)]) : AbortSignal.timeout(Math.min(timeout, 2_000)),
      });
      const ready = response.ok && response.headers.get('X-OMA-Core') === 'console';
      await response.body?.cancel();
      if (ready) return;
    } catch { /* Wait for file provider reload and the Console backend. */ }
    if (performance.now() < deadline) await Bun.sleep(100);
  } while (performance.now() < deadline);
  signal?.throwIfAborted();
  throw new Error(`Traefik could not reach the Console on http://localhost:${ingress.console_port}.`);
}

function startOrder(apps: InstalledApp[], core = false) {
  const enabled = new Map(apps.filter(app => app.desired_state === 'running' || (core && app.id === 'traefik')).map(app => [app.id, app]));
  const visiting = new Set<string>(), sorted = new Set<string>();
  function visit(id: string) {
    if (!enabled.has(id) || sorted.has(id)) return;
    if (visiting.has(id)) throw new Error(`Catalog app dependency cycle at ${id}.`);
    const app = enabled.get(id)!;
    visiting.add(id);
    for (const provider of new Set([...app.manifest.requires, ...Object.values(app.links)])) visit(provider);
    visiting.delete(id);
    sorted.add(id);
  }
  // Ingress also serves apps whose older installed definitions omit the dependency.
  visit('traefik');
  for (const id of enabled.keys()) visit(id);
  return sorted;
}

// Stack operations are temporary; only explicit `oma apps start/stop` changes app preferences.
export async function syncCatalogRuntime(oma: string, action: 'start' | 'stop', docker?: DockerOptions, signal?: AbortSignal, settings?: NativeSettings) {
  const core = action === 'start' && settings?.ingress;
  if (!core && !(await catalogConfigured(oma))) return;
  const ctx = consoleContext(oma, docker);
  checkManagerHome(ctx);
  signal?.throwIfAborted();
  if (core) await prepareConsoleBackend(oma, settings!, docker);
  if (core && !(await catalogConfigured(oma))) {
    await init(ctx, {}, undefined, planConsoleIngress(settings!).config);
  }
  const release = await runtimeLock(ctx, `stack-${action}`);
  try {
    const apps = await ctx.apps();
    if (action === 'start') {
      signal?.throwIfAborted();
      if (core) {
        if (!apps.some(app => app.id === 'traefik')) throw new Error('The catalog has no installed Traefik. Repair it before starting OMA.');
        await applyConsoleIngress(ctx, planConsoleIngress(settings!, await ctx.config()), settings!);
      }
      for (const id of startOrder(apps, Boolean(core))) {
        signal?.throwIfAborted();
        try { await up(ctx, id); }
        catch (cause) { throw new Error(`Could not start catalog app ${id}.`, { cause }); }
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
