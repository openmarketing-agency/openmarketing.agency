import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse, stringify } from 'yaml';
import { ensureDeploymentId } from './app-manager/apps/deployments';
import { Context, type DockerOptions } from './app-manager/core/context';
import { fs, hash, now, write, writeJson } from './app-manager/core/fs';
import { init } from './app-manager/core/init';
import { acquireLock } from './app-manager/core/lock';
import { OmaError } from './app-manager/core/errors';
import { AppBridgeError } from './host-app-manager';
import { compose, composeArgs, containers, docker as dockerCommand, parseDockerJson, spawnDocker, up } from './app-manager/docker';
import { writeVolume } from './app-manager/docker/volumes';
import { refreshTraefikCompose } from './app-manager/apps/render';
import { completeUrlMigration, planUrlMigration } from './app-manager/apps/url-migration';
import { configureTraefik, consoleNetwork, consolePublicIdentityMiddleware, consoleRouteFile, consoleRoutes, publicHttpEntry, recoveryEntry, renderRoutes, syncRoutes, templateContext } from './app-manager/routing';
import { publicIdentity } from './public-access-check';
import { AppId, type InstalledApp } from './app-manager/schemas';
import { stopQuickTunnel } from './app-manager/tunnel';
import { startManagedConnector, stopManagedConnector } from './managed-tunnel-connector';
import { enrolledTunnelEntry, enrolledTunnelPort, enrolledTunnelRouter, readManagedConnectorState } from './managed-tunnel-peer';
import { checkManagerHome } from './native-app-operations';
import { consoleBackendName, planConsoleIngress, type ConsoleBackend, type NativeSettings } from './native-compose';
import { publicHttpConsoleOrigin } from './native-console-origin';

const consoleContext = (oma: string, docker?: DockerOptions) => new Context({ ...docker, home: join(oma, 'catalog-apps'), quiet: true, timeout: '25' });
const coreFiles = (ctx: Context) => [ctx.p('system', 'traefik', 'dynamic', consoleRouteFile), ctx.p('system', 'traefik', 'console-host.json')] as const;
const enrolledRoute = (ctx: Context) => ctx.p('system', 'traefik', 'dynamic', '_oma-enrolled-tunnel.yml');
const readOptional = (file: string) => fs.readFile(file, 'utf8').catch(error => { if (error.code === 'ENOENT') return undefined; throw error; });
const restoreFile = (file: string, value?: string) => value === undefined ? fs.rm(file, { force: true }) : write(file, value);
function routePeers(reservation?: string): unknown {
  try {
    const value = JSON.parse(reservation ?? '{}');
    return value.external_https === true ? value.trusted_peers ?? null : [];
  } catch { return null; }
}
function aliasEntrypoint(reservation?: string): string | undefined {
  try { return JSON.parse(reservation ?? '{}')?.app_alias_entrypoint; }
  catch { return undefined; }
}
async function runtimeLock(ctx: Context, command: string, timeout = 5_000) {
  await checkCatalogLock(ctx);
  return acquireLock(ctx.home, { pid: process.pid, opId: randomUUID(), command, started_at: now() }, timeout);
}

/** Explicit enrollment takes the same catalog -> connector lock order as stack startup. */
export async function withCatalogConnectorLock<T>(oma: string, docker: DockerOptions, run: () => Promise<T>) {
  if (!(await catalogConfigured(oma))) throw new Error('Start the local OMA stack before starting the enrolled connector.');
  const ctx = consoleContext(oma, docker);
  checkManagerHome(ctx);
  const release = await runtimeLock(ctx, 'stack-enrolled-connector');
  try { return await release.run(run); } finally { await release(); }
}

/** Fence catalog mutations, not app traffic, while the stack replaces its core. */
export async function withCatalogUpgradeLock<T>(oma: string, run: () => Promise<T>) {
  const ctx = consoleContext(oma);
  checkManagerHome(ctx);
  const release = await runtimeLock(ctx, 'stack-upgrade').catch(error => {
    if (error instanceof OmaError && error.code === 'LOCK_HELD') {
      throw new Error('Another catalog operation is in progress. Retry the stack upgrade when it completes.', { cause: error });
    }
    throw error;
  });
  try { return await release.run(run); } finally { await release(); }
}

/** Caller holds the catalog lock and has stopped the connector before removing its public route. */
export async function clearEnrolledTunnelOrigin(oma: string, docker: DockerOptions | undefined) {
  const ctx = consoleContext(oma, docker), file = enrolledRoute(ctx);
  const oldRoute = await readOptional(file);
  if (oldRoute === undefined) return;
  await restoreFile(file);
  try { await syncRoutes(ctx, false); }
  catch (error) { await restoreFile(file, oldRoute); throw error; }
}

/** Caller owns the catalog lock. The enrolled entrypoint has no recovery/default router and no host port. */
export async function configureEnrolledTunnelOrigin(oma: string, docker: DockerOptions | undefined, peer: string,
  origin: URL | undefined, beforeChanges: () => Promise<void>, reload: () => Promise<void>) {
  const ctx = consoleContext(oma, docker);
  const staticFile = ctx.p('system', 'traefik', 'traefik.yml');
  const routeFile = enrolledRoute(ctx);
  const oldRoute = await readOptional(routeFile);
  const config = parse(await fs.readFile(staticFile, 'utf8'));
  if (config?.entryPoints?.web?.address !== ':80') throw new Error('Could not verify the installed Traefik ingress configuration.');
  let route: string | undefined;
  if (origin) {
    const reservation = JSON.parse(await fs.readFile(coreFiles(ctx)[1], 'utf8'));
    if (reservation.host !== origin.hostname || reservation.external_https !== true ||
      !isDeepStrictEqual(reservation.trusted_peers, [peer])) throw new Error('Enrolled connector denied: applied Console ingress does not match.');
    route = stringify({ http: { routers: { [enrolledTunnelRouter]: {
      rule: `Host(\`${origin.hostname}\`) && ClientIP(\`${peer}\`)`, entryPoints: [enrolledTunnelEntry], service: 'oma-core-console',
      middlewares: ['oma-core-console-peer', 'oma-core-console-origin', 'oma-core-console-identity',
        ...(reservation.public_identity ? [consolePublicIdentityMiddleware] : [])],
    } } } });
  }
  const entry = { address: `:${enrolledTunnelPort}` };
  const entryPoints = { ...config.entryPoints, [enrolledTunnelEntry]: entry };
  // Traefik otherwise places routers without explicit entrypoints on *all*
  // HTTP entrypoints. Preserve the old defaults without including this one.
  if (!Object.values(entryPoints).some(point => (point as { asDefault?: boolean })?.asDefault)) {
    for (const [name, point] of Object.entries(config.entryPoints)) {
      if (name !== 'traefik' && name !== enrolledTunnelEntry) entryPoints[name] = { ...(point as object), asDefault: true };
    }
  }
  const staticChanged = !isDeepStrictEqual(config.entryPoints, entryPoints);
  if (!staticChanged && route === oldRoute) return;
  await beforeChanges();
  if (route !== oldRoute) {
    await restoreFile(routeFile, route);
    try { await syncRoutes(ctx, false); }
    catch (error) { await restoreFile(routeFile, oldRoute); throw error; }
  }
  if (staticChanged) {
    const text = stringify({ ...config, entryPoints });
    await writeVolume(ctx, ctx.volume('traefik', 'config'), { 'traefik.yml': text });
    await reload();
    await write(staticFile, text);
  }
}

export async function validateCatalogIngress(oma: string, settings: NativeSettings) {
  const ctx = consoleContext(oma);
  checkManagerHome(ctx);
  const current = await catalogConfigured(oma) ? await ctx.config() : undefined;
  const plan = planConsoleIngress(settings, current);
  if (current) await checkConsoleClaims(ctx, plan);
  return plan;
}

export async function stageCatalogUrlMigration(oma: string, settings: NativeSettings, docker?: DockerOptions) {
  const ctx = consoleContext(oma, docker);
  checkManagerHome(ctx);
  if (!settings.ingress || !await catalogConfigured(oma)) return [];
  const release = await runtimeLock(ctx, 'stage-url-migration');
  try {
    const plan = planConsoleIngress(settings, await ctx.config());
    const reservation = await readOptional(coreFiles(ctx)[1]);
    let legacyRoutes = true;
    try { legacyRoutes = JSON.parse(reservation ?? '{}').private_app_routes_version !== 1; } catch { /* Rebuild a legacy reservation. */ }
    const journal = await planUrlMigration(ctx, await readCatalogApps(ctx), plan.config, { legacyRoutes });
    return journal.apps.map(app => app.id);
  } finally { await release(); }
}

async function checkConsoleClaims(ctx: Context, plan: ReturnType<typeof planConsoleIngress>) {
  const directEntry = plan.config.tls === 'acme' ? 'websecure' : 'web';
  const webHosts = new Set<string>();
  if (plan.entrypoint === 'web') webHosts.add(plan.origin.hostname);
  if (plan.config.console_port === plan.config.http_port) webHosts.add('localhost');
  const hosts = directEntry === 'web' ? webHosts : new Set(plan.entrypoint === 'websecure' ? [plan.origin.hostname] : []);
  const privateHosts = new Set(['localhost', ...(plan.origin.hostname === '127.0.0.1' ? ['127.0.0.1'] : [])]);
  const canonicalHost = (host: string) => host.toLowerCase().replace(/\.$/, '');
  for (const app of await readCatalogApps(ctx)) {
    const templates = await templateContext(ctx, app.manifest, {}, {}, false);
    for (const route of app.manifest.routes.filter(route => !route.private)) {
      const generated = templates.routes![route.name].host;
      const conflict = privateHosts.has(canonicalHost(generated)) ? generated
        : app.domains[route.name]?.find(host => hosts.has(canonicalHost(host)));
      if (conflict) throw new ConsoleHostnameClaimed(`Console hostname ${conflict} is already used by catalog app ${app.id}/${route.name}.`);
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
  const version = await dockerCommand(ctx, ['version', '--format', '{{.Server.Version}}'], { allowFailure: true });
  checkDockerVersionResult(version.exitCode, version.stderr || version.stdout);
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

async function applyConsoleIngress(ctx: Context, plan: ReturnType<typeof planConsoleIngress>, settings: NativeSettings,
  connector: ReturnType<typeof readManagedConnectorState>, startTraefik: () => Promise<void>, afterStart: () => Promise<void>) {
  await checkConsoleClaims(ctx, plan);
  const previous = await ctx.config();
  const [file, reservation] = coreFiles(ctx);
  const [oldRoute, oldReservation] = await Promise.all([readOptional(file), readOptional(reservation)]);
  const isolated = plan.origin.protocol === 'https:' && plan.trustedPeers.length === 1 && plan.trustedPeers[0] === connector?.peer &&
    (connector?.mode === 'own' && connector.activation !== 'disabled' && settings.ingress?.tunnel && connector.consoleUrl === plan.origin.origin ||
      connector?.mode === 'cloud' && settings.platformManaged && (!connector.consoleUrl || connector.consoleUrl === plan.origin.origin));
  const entrypoint = isolated ? enrolledTunnelEntry : plan.config.public_console_port !== undefined ? publicHttpEntry : undefined;
  // Preserve alias attestations across ordinary startup, but not after an applied
  // hosting target changes and later returns to the same address and listeners.
  const aliasMode = isolated ? settings.platformManaged ? 'managed-tunnel' : 'tunnel'
    : entrypoint === publicHttpEntry ? 'public-http' : plan.config.tls === 'acme' ? 'direct'
      : plan.trustedPeers.length ? settings.ingress?.tunnel ? 'legacy-tunnel' : 'external' : 'local';
  const aliasTarget = hash(JSON.stringify([aliasMode, plan.origin.origin, plan.config.bind_address, plan.config.http_port,
    plan.config.https_port, plan.config.public_console_port, [...plan.trustedPeers].sort(),
    settings.ingress?.tunnel ? connector?.owner : undefined]));
  let previousAliasHosting, identityVersion, privateRoutesVersion;
  try {
    ({ app_alias_hosting: previousAliasHosting, public_identity_version: identityVersion, private_app_routes_version: privateRoutesVersion }
      = JSON.parse(oldReservation ?? '{}'));
  }
  catch { /* A replacement reservation has a new target. */ }
  const aliasRevision = previousAliasHosting?.target === aliasTarget && typeof previousAliasHosting.revision === 'string'
    ? previousAliasHosting.revision : randomUUID();
  const identity = aliasMode === 'local' ? undefined : publicIdentity(previous.instance_id, aliasRevision, plan.origin.origin);
  const spec = stringify(consoleRoutes(plan, `http://${consoleBackendName}:${settings.ingress!.backendPort}`, identity));
  const nextReservation = { host: plan.origin.hostname, recovery_host: 'localhost', private_app_routes_version: 1,
    external_https: plan.trustedPeers.length > 0,
    app_alias_hosting: { mode: aliasMode, target: aliasTarget, revision: aliasRevision },
    ...(identity ? { public_identity: identity, public_identity_version: 1 } : {}),
    ...(entrypoint ? { app_alias_entrypoint: entrypoint } : {}),
    ...(plan.trustedPeers.length ? { trusted_peers: plan.trustedPeers } : {}) };
  const entrypointChanged = entrypoint !== aliasEntrypoint(oldReservation);
  const staticChanged = entrypointChanged || !isDeepStrictEqual(previous.ingress, plan.config);
  const tlsChanged = previous.ingress.tls !== plan.config.tls;
  const generatedRoutesChanged = privateRoutesVersion !== 1 || recoveryEntry(previous.ingress) !== recoveryEntry(plan.config);
  const policyChanged = entrypointChanged || !isDeepStrictEqual(routePeers(oldReservation), plan.trustedPeers);
  const appRoutes = generatedRoutesChanged || tlsChanged || policyChanged || identity && identityVersion !== 1
    ? (await readCatalogApps(ctx)).filter(app => app.manifest.routes.some(route =>
      !route.private && (generatedRoutesChanged || tlsChanged || app.domains[route.name]?.length))) : [];
  if (!staticChanged && spec === oldRoute && !appRoutes.length) {
    if (oldReservation !== JSON.stringify(nextReservation, null, 2) + '\n') await writeJson(reservation, nextReservation);
    await startTraefik();
    await afterStart();
    return;
  }

  const previousAppRoutes = await Promise.all(appRoutes.map(async ({ id }) => {
    const path = ctx.p('system', 'traefik', 'dynamic', `${id}.yml`);
    return [path, await readOptional(path)] as const;
  }));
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
    for (const app of appRoutes) {
      if (identity) app.deployment_id = await ensureDeploymentId(ctx, app);
      await renderRoutes(ctx, app);
    }
    if (staticChanged) await configureTraefik(ctx, false);
    else await syncRoutes(ctx, false);
    // Loading static configuration and checking the existing Traefik health
    // check are part of the transaction; the Console container comes later.
    candidateStarting = staticChanged;
    await startTraefik();
    await afterStart();
  } catch (cause) {
    try {
      if (candidateStarting) await compose(ctx, 'traefik', ['stop']);
      await restoreFile(file, oldRoute);
      await restoreFile(reservation, oldReservation);
      if (staticChanged) await ctx.saveConfig(previous);
      for (const [path, value] of previousAppRoutes) await restoreFile(path, value);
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
  const ctx = consoleContext(oma);
  const { ingress } = await ctx.config();
  const listeners = [{ port: ingress.console_port, host: `localhost:${ingress.console_port}` }];
  if (ingress.public_console_port !== undefined) {
    const { host } = JSON.parse(await fs.readFile(coreFiles(ctx)[1], 'utf8'));
    const url = publicHttpConsoleOrigin(`http://${host}:${ingress.public_console_port}`);
    listeners.push({ port: ingress.public_console_port, host: url.host });
  }
  const deadline = performance.now() + timeout;
  for (const { port, host } of listeners) {
    let ready = false;
    do {
      signal?.throwIfAborted();
      try {
        const limit = AbortSignal.timeout(Math.min(2_000, Math.max(1, Math.ceil(deadline - performance.now()))));
        const response = await fetch(`http://127.0.0.1:${port}/health/ready`, {
          headers: { Host: host }, redirect: 'error', signal: signal ? AbortSignal.any([signal, limit]) : limit,
        });
        ready = response.ok && response.headers.get('X-OMA-Core') === 'console';
        await response.body?.cancel();
      } catch { /* Wait for file provider reload and the Console backend. */ }
      if (ready) break;
      if (performance.now() < deadline) await Bun.sleep(100);
    } while (performance.now() < deadline);
    signal?.throwIfAborted();
    if (!ready) throw new Error(`Traefik could not reach the Console on http://${host}.`);
  }
}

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
type StartupFailureHandler = (failure: CatalogStartupFailure) => void;

export class CatalogDockerUnavailable extends Error {
  constructor() {
    super('Catalog Docker backend is unavailable.');
    this.name = 'CatalogDockerUnavailable';
  }
}

const denied = /permission denied|access denied|authorization denied|refus(?:e|ing)\b|unsafe/i;
const unavailable = /cannot connect to (?:the )?docker daemon|connection refused|dial unix .*no such file/i;

function checkDockerVersionResult(code: number, output: string) {
  if (code === 0) return;
  if (!denied.test(output) && unavailable.test(output)) throw new CatalogDockerUnavailable();
  throw new Error('Could not verify the catalog Docker backend.');
}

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

// A nonzero `up` becomes an app-local failure only after Docker and Compose are verified.
async function startCheckedApp(ctx: Context, app: InstalledApp, args: string[], signal?: AbortSignal) {
  const { id, manifest: { ready_timeout: readyTimeout } } = app;
  const result = await startCommand(ctx, [...args, 'up', '-d', '--wait', '--wait-timeout', String(readyTimeout)],
    Math.max(ctx.timeout, (readyTimeout + 15) * 1000), signal, ctx.appDir(id));
  if (result.code === 0) return true;
  // A successful daemon check cannot rule out a denied mutating API call.
  if (denied.test(result.output)) throw new Error(`Catalog Docker startup was denied for ${id}.`);
  const server = await startCommand(ctx, ['version', '--format', '{{.Server.Version}}'], 5_000, signal);
  checkDockerVersionResult(server.code, server.output);
  const config = await startCommand(ctx, [...args, 'config', '--quiet'], 5_000, signal, ctx.appDir(id));
  if (config.code !== 0) throw new Error(`Could not validate catalog Compose configuration for ${id}.`);
  return false;
}

async function startIsolated(ctx: Context, apps: InstalledApp[], order: ReadonlySet<string>, signal: AbortSignal | undefined, onFailure: StartupFailureHandler) {
  if (!order.size) return;
  const { instance_id: instanceId } = await ctx.config();
  const byId = new Map(apps.map(app => [app.id, app]));
  const failed = new Set<string>();
  for (const id of order) {
    signal?.throwIfAborted();
    const app = byId.get(id)!;
    const args = await catalogComposeArgs(ctx, id);
    const blockedBy = [...catalogDependencies(app)].find(provider => failed.has(provider));
    if (!blockedBy && await startCheckedApp(ctx, app, args, signal)) continue;
    const deploymentId = await ensureDeploymentId(ctx, app);
    signal?.throwIfAborted();
    failed.add(id);
    onFailure({ instanceId, appId: id, deploymentId, ...(blockedBy ? { blockedBy } : {}) });
  }
}

// Stack operations are temporary; only explicit `oma apps start/stop` changes app preferences.
export async function syncCatalogRuntime(oma: string, action: 'start' | 'stop', docker?: DockerOptions, signal?: AbortSignal,
  settings?: NativeSettings, onFailure?: StartupFailureHandler) {
  const core = action === 'start' && settings?.ingress ? settings : undefined;
  if (action === 'start') signal?.throwIfAborted();
  if (!core && !(await catalogConfigured(oma))) return;
  const ctx = consoleContext(oma, docker);
  checkManagerHome(ctx);
  signal?.throwIfAborted();
  if (core) {
    await prepareConsoleBackend(oma, core, docker);
    signal?.throwIfAborted();
    if (!(await catalogConfigured(oma))) {
      await checkCatalogLock(ctx);
      await init(ctx, {}, undefined, planConsoleIngress(core).config);
    }
  }
  const release = await runtimeLock(ctx, `stack-${action}`);
  const apply = async () => {
    const { isActivatingHostingRoutes, isPreservingOwnHostingConnector } = await import('./hosting-settings-apply');
    const preserveOwnConnector = isPreservingOwnHostingConnector(oma);
    const apps = await readCatalogApps(ctx);
    if (action === 'start') {
      signal?.throwIfAborted();
      const order = catalogStartOrder(apps);
      if (core) {
        const traefik = apps.find(app => app.id === 'traefik');
        if (!traefik) throw new Error('The catalog has no installed Traefik. Repair it before starting OMA.');
        // Core ingress is required even when no catalog apps are enabled; it
        // must be healthy before startup can isolate optional app failures.
        const args = await catalogComposeArgs(ctx, traefik.id);
        const startTraefik = async () => {
          if (!await startCheckedApp(ctx, traefik, args, signal)) throw new Error('Could not start catalog app traefik.');
        };
        const current = await ctx.config();
        const plan = planConsoleIngress(core, current);
        const migration = await planUrlMigration(ctx, apps, plan.config);
        const activatingHosting = isActivatingHostingRoutes(oma);
        const connector = readManagedConnectorState(oma);
        const requireOwnConnector = activatingHosting && core.ingress?.tunnel && connector?.mode === 'own';
        if (activatingHosting) {
          const { assertNoHostingAliasExposure } = await import('./hosting-settings');
          const previous = { config: current.ingress, trustedPeers: routePeers(await readOptional(coreFiles(ctx)[1])) };
          assertNoHostingAliasExposure(apps, previous, plan);
        }
        await applyConsoleIngress(ctx, plan, core, connector, startTraefik, async () => {
          await completeUrlMigration(ctx, migration, apps.filter(app => order.has(app.id)), async (app, restoring) => {
            if (!await startCheckedApp(ctx, app, await catalogComposeArgs(ctx, app.id), restoring ? undefined : signal))
              throw new Error(`Could not start ${app.id} for URL migration.`);
          }, signal);
          for (const entry of migration.apps) order.delete(entry.id);
        });
        // Ordinary boot keeps private recovery even if the public edge fails.
        // A queued first activation, however, must roll back if proof fails.
        try {
          if (!preserveOwnConnector) await startManagedConnector(oma, docker, core, signal);
          if (requireOwnConnector && !readManagedConnectorState(oma)?.enabled) throw new Error('Own tunnel did not prove its isolated Console origin.');
        } catch (error) {
          signal?.throwIfAborted();
          if (requireOwnConnector) throw error;
          console.error('Managed Cloudflare connector is degraded. The private Console remains available; run oma doctor.');
        }
        order.delete(traefik.id);
      }
      if (onFailure) {
        await startIsolated(ctx, apps, order, signal, onFailure);
        return;
      }
      for (const id of order) {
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
    try { if (!preserveOwnConnector) await stopManagedConnector(oma, docker); }
    catch { failures.push('managed Cloudflare connector'); }
    const stop = async (app: InstalledApp) => {
      if (app.tunnel) {
        try { await stopQuickTunnel(ctx, app.id); }
        catch { failures.push(`${app.id} tunnel`); }
      }
      try { await compose(ctx, app.id, ['stop', '--timeout', '-1'], { timeout: 0 }); }
      catch { failures.push(app.id); }
    };
    await Promise.all(apps.filter(app => app.id !== 'traefik').map(stop));
    const ingress = apps.find(app => app.id === 'traefik');
    if (ingress) await stop(ingress);
    if (failures.length) throw new Error(`Could not stop catalog apps: ${failures.sort().join(', ')}.`);
  };
  try { await release.run(apply); }
  finally { await release(); }
}
