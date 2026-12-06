import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Context, type DockerOptions } from './app-manager/core/context';
import { OmaError } from './app-manager/core/errors';
import { now } from './app-manager/core/fs';
import { acquireLock } from './app-manager/core/lock';
import type { InstalledApp } from './app-manager/schemas';
import { catalogComposeArgs, catalogConfigured, catalogDependencies, catalogStartOrder, checkCatalogLock, readCatalogApps, runCatalogDocker } from './catalog-runtime';
import type { Incident, incidentJournal } from './incidents';

type ServiceObservation = {
  service: string; state: string; health?: string; exit_code?: number;
  oom_killed?: boolean; restarts?: number; container_id?: string;
};
export type CatalogObservation = {
  appId: string; deploymentId: string;
  state: 'healthy' | 'bad' | 'unknown' | 'inactive';
  reason: 'unhealthy' | 'exited' | 'missing' | 'restarting' | 'dependency' | 'starting' | 'healthy' | 'inactive';
  services: ServiceObservation[];
};
export type CatalogHealthSample = { instanceId: string; observations: CatalogObservation[] };
export type CatalogRecoveryStatus = 'started' | 'healthy' | 'inactive' | 'busy' | 'unsafe' | 'stale' | 'refused' | 'attempted' | 'failed';
export type RecoveryAuthorization = (incident: Incident, dispatch: () => Promise<CatalogRecoveryStatus>) => Promise<CatalogRecoveryStatus>;
type RecoveryJournal = Pick<ReturnType<typeof incidentJournal>, 'get' | 'claimCatalogRecovery'>;

const listFormat = '{"container_id":{{json .ID}},"service":{{json (.Label "com.docker.compose.service")}}}';
// Never request the inspect environment, mounts, health log, or error text.
const inspectFormat = '{"container_id":{{json .Id}},"state":{{json .State.Status}},' +
  '"health":{{with index .State "Health"}}{{json .Status}}{{else}}null{{end}},' +
  '"exit_code":{{.State.ExitCode}},"oom_killed":{{.State.OOMKilled}},"restarts":{{.RestartCount}}}';
const serviceName = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
const containerId = /^[a-f0-9]{64}$/;

async function probe(ctx: Context, args: string[], signal: AbortSignal, cwd?: string) {
  try {
    const { code, output } = await runCatalogDocker(ctx, args, { cwd, signal, capture: 'stdout' });
    if (code === 0) return output;
  } catch { /* Docker output and exceptions are deliberately not forwarded. */ }
  signal.throwIfAborted();
  throw new Error('Could not probe catalog Docker health.');
}

function rows(text: string): Record<string, unknown>[] {
  try {
    return lines(text).map(line => {
      const row = JSON.parse(line);
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error();
      return row;
    });
  } catch { throw new Error('Invalid catalog Docker health response.'); }
}
const lines = (text: string) => text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
const invalidResponse = () => new Error('Invalid catalog Docker health response.');

async function observe(ctx: Context, app: InstalledApp & { deployment_id: string }, signal: AbortSignal): Promise<CatalogObservation> {
  const { id: appId, deployment_id: deploymentId } = app;
  const identity = { appId, deploymentId };
  if (app.desired_state === 'stopped') return { ...identity, state: 'inactive', reason: 'inactive', services: [] };
  const project = ctx.appProject(appId);
  // Compose resolves the same generated/override files and inactive profiles as startup.
  const names = new Set(lines(await probe(ctx, [...await catalogComposeArgs(ctx, appId), 'config', '--services'], signal, ctx.appDir(appId))));
  if (!names.has(app.manifest.main_service) || [...names].some(name => !serviceName.test(name))) throw invalidResponse();
  const listed = rows(await probe(ctx, ['ps', '--all', '--no-trunc', '--format', listFormat,
    ...[`com.docker.compose.project=${project}`, 'com.docker.compose.oneoff=False', 'oma.managed=true', `oma.app=${appId}`]
      .flatMap(label => ['--filter', `label=${label}`]),
  ], signal));
  const targets = new Map<string, string>();
  for (const row of listed) {
    if (typeof row.service !== 'string' || typeof row.container_id !== 'string' || !containerId.test(row.container_id)) throw invalidResponse();
    if (names.has(row.service)) targets.set(row.container_id, row.service);
  }
  const services: ServiceObservation[] = [];
  const seen = new Set<string>();
  if (targets.size) {
    const inspected = rows(await probe(ctx, ['inspect', '--type', 'container', '--format', inspectFormat, ...targets.keys()], signal));
    for (const { container_id, state, health, exit_code, oom_killed, restarts } of inspected) {
      const service = typeof container_id === 'string' ? targets.get(container_id) : undefined;
      if (!service || typeof container_id !== 'string' ||
        typeof state !== 'string' || !['running', 'exited', 'dead', 'restarting', 'created', 'paused', 'removing'].includes(state) ||
        (health != null && health !== 'none' && health !== 'starting' && health !== 'healthy' && health !== 'unhealthy') ||
        typeof exit_code !== 'number' || !Number.isSafeInteger(exit_code) ||
        typeof oom_killed !== 'boolean' || typeof restarts !== 'number' || !Number.isSafeInteger(restarts) || restarts < 0) throw invalidResponse();
      targets.delete(container_id);
      seen.add(service);
      services.push({ service, state, ...(health && health !== 'none' ? { health } : {}), container_id, exit_code, oom_killed, restarts });
    }
    if (targets.size) throw invalidResponse();
  }
  for (const service of names) if (!seen.has(service)) services.push({ service, state: 'missing' });
  const result = { ...identity, services };
  if (services.some(s => s.state === 'restarting')) return { ...result, state: 'bad', reason: 'restarting' };
  if (services.some(s => s.state === 'exited' || s.state === 'dead')) return { ...result, state: 'bad', reason: 'exited' };
  if (services.some(s => s.health === 'unhealthy')) return { ...result, state: 'bad', reason: 'unhealthy' };
  if (services.some(s => s.state === 'missing')) return { ...result, state: 'bad', reason: 'missing' };
  if (services.some(s => s.state !== 'running' || s.health === 'starting')) return { ...result, state: 'unknown', reason: 'starting' };
  return { ...result, state: 'healthy', reason: 'healthy' };
}

async function withCatalogHealth<T>(oma: string, docker: DockerOptions | undefined, signal: AbortSignal | undefined,
  use: (ctx: Context, sample: CatalogHealthSample, apps: Map<string, InstalledApp>) => Promise<T> | T): Promise<T | null> {
  signal?.throwIfAborted();
  if (!await catalogConfigured(oma)) return null;
  const ctx = new Context({ ...docker, home: join(oma, 'catalog-apps'), quiet: true });
  await checkCatalogLock(ctx);
  signal?.throwIfAborted();
  // Read a consistent view of desired state and containers. Never queue behind a mutation.
  const release = await acquireLock(ctx.home, {
    pid: process.pid, opId: randomUUID(), command: 'catalog-health', started_at: now(),
  }, 0).catch(error => {
    if (error instanceof OmaError && error.code === 'LOCK_HELD') return null;
    throw error;
  });
  if (!release) {
    signal?.throwIfAborted();
    return null;
  }
  try {
    const deadline = AbortSignal.timeout(8_000);
    const scan = signal ? AbortSignal.any([signal, deadline]) : deadline;
    const { instance_id: instanceId } = await ctx.config();
    const apps = await readCatalogApps(ctx);
    const ordered = catalogStartOrder(apps);
    const byId = new Map(apps.map(app => [app.id, app]));
    const observations = new Map<string, CatalogObservation>();
    for (const id of [...ordered, ...apps.filter(app => app.desired_state === 'stopped').map(app => app.id)]) {
      const app = byId.get(id)!;
      // A legacy slot is not a stable incident key until the manager backfills it.
      if (!app.deployment_id) continue;
      const observation = await observe(ctx, { ...app, deployment_id: app.deployment_id }, scan);
      if (observation.state !== 'inactive' && [...catalogDependencies(app)].some(provider => {
        const upstream = observations.get(provider);
        return upstream?.state === 'bad' || upstream?.reason === 'dependency';
      })) {
        observation.state = 'unknown';
        observation.reason = 'dependency';
      }
      observations.set(id, observation);
    }
    scan.throwIfAborted();
    return await release.run(() => use(ctx, { instanceId, observations: [...observations.values()] }, byId));
  } finally { await release(); }
}

export function readCatalogHealth(oma: string, docker?: DockerOptions, signal?: AbortSignal) {
  return withCatalogHealth(oma, docker, signal, (_ctx, sample) => sample);
}

/** Called only by the incident recovery bridge, never by a monitoring tick. */
export async function recoverCatalogContainers(oma: string, id: string, journal: RecoveryJournal,
  { docker, signal, blocked = () => false, authorize }: { docker?: DockerOptions; signal?: AbortSignal; blocked?: () => boolean;
    authorize: RecoveryAuthorization }): Promise<CatalogRecoveryStatus> {
  if (blocked()) return 'busy';
  const incident = journal.get(id);
  if (!incident?.app_id || incident.source !== 'catalog' || !incident.deployment_id) return 'stale';
  const appId = incident.app_id;
  // Revalidate the target under the lifecycle lock; the alert is not current state.
  return await withCatalogHealth<CatalogRecoveryStatus>(oma, docker, signal, async (ctx, sample, apps) => {
    const observed = new Map(sample.observations.map(app => [app.appId, app]));
    const app = observed.get(appId);
    if (!app || incident.instance_id !== sample.instanceId || app.deploymentId !== incident.deployment_id) return 'stale';
    const receipt = journal.get(id);
    if (!receipt?.task_id) return 'busy'; // The worker may start just before its receipt arrives.
    return authorize(receipt, async () => {
      if (blocked()) return 'busy';
      if (app.state === 'inactive') return 'inactive';
      if (app.state === 'healthy') return 'healthy';
      if (app.reason === 'starting') return 'busy';
      if (app.reason !== 'exited' || incident.evidence.reason === 'restart_loop' ||
          [...catalogDependencies(apps.get(app.appId)!)].some(dep => observed.get(dep)?.state !== 'healthy')) return 'unsafe';
      const exited = app.services.flatMap(service => service.state === 'exited' && service.container_id ? [service.container_id] : []);
      if (!exited.length) return 'unsafe';
      const deadline = AbortSignal.timeout(12_000);
      const recovery = signal ? AbortSignal.any([signal, deadline]) : deadline;
      recovery.throwIfAborted();
      const current = journal.get(id);
      if (current?.state !== 'open' || current.task_id !== receipt.task_id || current.evidence.reason === 'restart_loop') return 'stale';
      if (!journal.claimCatalogRecovery(id)) return 'attempted';
      // IDs came from the pinned project's managed, non-one-off containers. Do not cycle the project.
      const { code } = await runCatalogDocker(ctx, ['start', ...exited], { signal: recovery, capture: 'stderr' });
      return code === 0 ? 'started' : 'failed';
    });
  }) ?? 'busy';
}
