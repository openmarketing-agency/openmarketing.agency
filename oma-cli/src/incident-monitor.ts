import { setTimeout as delay } from 'node:timers/promises';
import type { CatalogHealthSample, CatalogObservation } from './catalog-health';
import type { Incident, IncidentInput, ServiceEvidence, incidentJournal } from './incidents';
import type { NativeAgentService } from './native-agent';
import type { TunnelSample } from './tunnel-health';

type Journal = ReturnType<typeof incidentJournal>;
type CoreHealthSample = Readonly<Record<NativeAgentService, boolean>>;
type Service = CatalogObservation['services'][number];
type Observed = { bad: number; good: number; services: Map<string, number>;
  restarts: { at: number; count: number }[]; };
const fresh = (): Observed => ({ bad: 0, good: 0, services: new Map(), restarts: [] });
export const dockerFailure = { source: 'infrastructure', target: 'docker', app_id: null, instance_id: null, deployment_id: null,
  evidence: { reason: 'docker_unavailable' } } as const satisfies IncidentInput;
export const tunnelFailure = { source: 'infrastructure', target: 'tunnel', app_id: null, instance_id: null, deployment_id: null,
  evidence: { reason: 'tunnel_unreachable' } } as const satisfies IncidentInput;
const inspectState = new Set<ServiceEvidence['state']>(['running', 'exited', 'dead', 'created', 'restarting', 'paused', 'removing', 'missing']);
const healthState = new Set<NonNullable<ServiceEvidence['health']>>(['healthy', 'unhealthy', 'starting', 'none']);
const member = <T extends string>(set: ReadonlySet<T>, item: string): item is T => (set as ReadonlySet<string>).has(item);

function safeService(service: Service): ServiceEvidence {
  const { state, health, exit_code, oom_killed, restarts } = service;
  return { service: service.service, state: member(inspectState, state) ? state : 'unknown',
    ...(health && member(healthState, health) ? { health } : {}),
    ...(typeof exit_code === 'number' && Number.isInteger(exit_code) && exit_code >= 0 && exit_code <= 255 ? { exit_code } : {}),
    ...(typeof oom_killed === 'boolean' ? { oom_killed } : {}),
    ...(typeof restarts === 'number' && Number.isInteger(restarts) && restarts >= 0 && restarts <= 0x7fffffff ? { restarts } : {}),
  };
}

export const catalogSubject = (instanceId: string, appId: string, deploymentId: string) => ({
  source: 'catalog', target: appId, app_id: appId, instance_id: instanceId, deployment_id: deploymentId,
} as const);
export const coreSubject = (worker: string) => ({ source: 'core', target: worker, app_id: null, instance_id: null, deployment_id: null } as const);

function trackRestarts(previous: Observed, services: Service[], at: number) {
  previous.restarts = previous.restarts.filter(event => at - event.at < 5 * 60_000);
  const current = new Map<string, number>();
  for (const service of services) {
    if (!service.container_id || service.restarts === undefined) continue;
    const before = previous.services.get(service.container_id);
    if (before !== undefined && service.restarts > before) previous.restarts.push({ at, count: service.restarts - before });
    current.set(service.container_id, service.restarts);
  }
  previous.services = current;
  return previous.restarts.reduce((sum, event) => sum + event.count, 0) >= 3;
}

export function incidentMonitor(journal: Journal, warn: (message: string) => void = () => {}) {
  let previous = new Map<string, Observed>(), instance = '';
  const core = new Map<string, { bad: number; good: number }>();
  let dockerMisses = 0, dockerHits = 0, publishing = false;
  const tunnel = { bad: 0, good: 0 };
  /** An incident needs an expected tunnel whose connector isn't ready and whose public addresses all fail. */
  function observeTunnel(sample: TunnelSample | null, at = Date.now()) {
    if (!sample) { tunnel.bad = tunnel.good = 0; return; }
    if (!sample.expected) { tunnel.bad = tunnel.good = 0; journal.recover(tunnelFailure, at); return; }
    if (sample.connector === 'ready' || sample.reachable) {
      tunnel.bad = 0;
      if (++tunnel.good >= 2) journal.recover(tunnelFailure, at);
    } else if (sample.reachable === false) {
      tunnel.good = 0;
      if (++tunnel.bad >= 2) journal.record(tunnelFailure, at);
    } else tunnel.bad = tunnel.good = 0; // Nothing public to prove; never open on the connector alone.
  }
  function observeCore(sample: CoreHealthSample | null, at = Date.now()) {
    if (!sample) { core.clear(); return; }
    for (const [service, healthy] of Object.entries(sample)) {
      const current = core.get(service) ?? { bad: 0, good: 0 };
      core.set(service, current);
      const subject = coreSubject(service);
      if (healthy) {
        current.bad = 0;
        if (++current.good >= 2) journal.recover(subject, at);
      } else {
        current.good = 0;
        if (++current.bad >= 2) journal.record({ ...subject, evidence: { reason: 'unhealthy' } }, at);
      }
    }
  }
  function unavailable(at = Date.now()) {
    previous.clear();
    dockerHits = 0;
    if (++dockerMisses >= 2) journal.record(dockerFailure, at);
  }
  function observe(sample: CatalogHealthSample | null, at = Date.now()) {
    if (!sample) { previous.clear(); dockerHits = dockerMisses = 0; return; }
    dockerMisses = 0;
    if (++dockerHits >= 2) journal.recover(dockerFailure, at);
    if (instance !== sample.instanceId) { previous.clear(); instance = sample.instanceId; }
    const next = new Map<string, Observed>();
    for (const app of sample.observations) {
      const subject = catalogSubject(sample.instanceId, app.appId, app.deploymentId);
      if (app.state === 'inactive') { journal.recover(subject, at); continue; }
      if (app.state === 'unknown' || app.reason === 'dependency') continue;
      const current = previous.get(app.deploymentId) ?? fresh();
      next.set(app.deploymentId, current);
      const loop = trackRestarts(current, app.services, at);
      if (app.state === 'healthy' && !loop) {
        current.bad = 0;
        if (++current.good >= 2) journal.recover(subject, at);
      } else {
        current.good = 0;
        if (++current.bad >= 2 || loop) {
          const reason = loop ? 'restart_loop' : app.reason;
          if (reason === 'healthy' || reason === 'inactive') continue;
          journal.record({ ...subject, evidence: { reason, services: app.services.slice(0, 32).map(safeService) } }, at);
        }
      }
    }
    previous = next;
  }
  async function deliver(publish: (incident: Incident) => Promise<string | null>, at = Date.now()) {
    if (publishing) return;
    const pending = journal.due(at);
    if (!pending) return;
    publishing = true;
    try { journal.delivered(pending, await publish(pending.incident), at); }
    catch {
      journal.retry(pending, at);
      warn('Maintenance board delivery is pending. Check the Maintenance profile and board, then run oma doctor.');
    } finally { publishing = false; }
  }
  async function run({ signal, blocked, delivering = () => true, probe, probeCore, probeTunnel, publish }: { signal: AbortSignal; blocked(): boolean;
    /** False while Maintenance is disabled: keep recording, but hand nothing to the Maintenance agent. */
    delivering?(): boolean;
    probe(): Promise<CatalogHealthSample | null>; probeCore(): Promise<CoreHealthSample>;
    probeTunnel?(): Promise<TunnelSample>;
    publish(incident: Incident): Promise<string | null> }) {
    let nextSample = 0, nextPrune = 0;
    while (!signal.aborted) {
      try {
        if (!blocked()) {
          const at = Date.now();
          if (at >= nextSample) {
            nextSample = at + 30_000;
            const [catalog, native, edge] = await Promise.allSettled([probe(), probeCore(), probeTunnel?.() ?? Promise.resolve(null)]);
            if (signal.aborted) break;
            if (!blocked()) {
              observeCore(native.status === 'fulfilled' ? native.value : null, at);
              if (native.status === 'rejected') warn('OMA could not check native Agent API health. Run oma doctor.');
              observeTunnel(edge.status === 'fulfilled' ? edge.value : null, at);
              if (catalog.status === 'fulfilled') observe(catalog.value, at);
              else unavailable(at);
            } else { observe(null); observeCore(null); observeTunnel(null); }
          }
          if (signal.aborted) break;
          if (!blocked() && delivering()) await deliver(publish);
          if (at >= nextPrune) { journal.prune(at); nextPrune = at + 60 * 60_000; }
        } else { observe(null); observeCore(null); observeTunnel(null); }
      } catch { warn('The OMA incident journal could not be updated. Check host storage and permissions.'); }
      await delay(5_000, undefined, { signal }).catch(() => {});
    }
  }
  return { observe, observeCore, observeTunnel, unavailable, deliver, run };
}
