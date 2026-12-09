import { randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { AppProgress, ReportAppProgress } from './app-manager/core/progress';
import { DeploymentId } from './app-manager/schemas';
import type { AppDomains, DomainChange } from './app-manager/apps/domains';
import type { ConfigChange, ConfigSnapshot } from './app-manager/apps/config';
import { incidentId, InvalidIncidentQuery, type IncidentReader } from './incidents';
import type { ConsoleEditPolicy } from './console-edit-policy';
import type { CatalogRecoveryStatus } from './catalog-health';

export type AppAction = 'init' | 'install' | 'start' | 'stop' | 'restart' | 'remove';
export type AppRequest = { action: 'init' }
  | { action: 'install'; app_id: string; settings?: Record<string, string> }
  | { action: 'start' | 'stop' | 'restart' | 'remove'; app_id: string; deployment_id: string };
export type AppInventory = {
  instance_id: string | null; initialized: boolean; apps: {
    app_id: string; name: string; description: string; version: string; installable: boolean;
    settings: { name: string; required: boolean; description?: string; default?: string; secret?: boolean }[];
    configurable?: boolean;
    deployment: null | { deployment_id: string; version: string; state: string; url: string | null };
  }[];
};
export type AppPreview = { steps: string[]; revision: string };
export type CamofoxControl = {
  status(): Promise<{ enabled: boolean; running: boolean; healthy: boolean }>;
  set(enabled: boolean, expected: boolean, report: ReportAppProgress): Promise<void>;
};
export type ConsoleDomainStatus = { url: string; applied: boolean; managed?: boolean };
export type MaintenanceControl = {
  status(): Promise<{ enabled: boolean }>;
  set(enabled: boolean): Promise<{ enabled: boolean }>;
};
export type ConsoleDomainControl = {
  status(): Promise<ConsoleDomainStatus>;
  stage(url: string): Promise<ConsoleDomainStatus>;
};
type BridgeRequest = AppRequest | { action: 'camofox'; enabled: boolean };
export type AppCredentialApplication = 'wordpress' | 'ghost' | 'listmonk' | 'umami' | 'openscreen' | 'shlink';
export type AppCredentialTarget<App extends string = string> = { instance_id: string; app_id: App; deployment_id: string };
export type WordPressTarget = AppCredentialTarget<'wordpress'>;
export const wordpressCredentialSchema = z.strictObject({
  username: z.string().regex(/^[A-Za-z0-9_]{1,60}$/),
  application_password: z.string().regex(/^[A-Za-z0-9]{24}$/),
});
export type WordPressCredentials = z.infer<typeof wordpressCredentialSchema>;
type AppCredentialAdapter<App extends AppCredentialApplication> = {
  appId: App;
  issue(target: AppCredentialTarget): Promise<Record<string, string>>;
};
export type AppCredentialAdapters = { [App in AppCredentialApplication]?: AppCredentialAdapter<App> };

/** Registration is host-only. Each adapter defines its exact reply and rechecks its target under the manager lock. */
export function defineCredentialAdapter<App extends AppCredentialApplication, Credentials extends Record<string, string>>(
  appId: App, credentials: z.ZodType<Credentials>, provision: (target: AppCredentialTarget<App>) => Promise<Credentials>,
): AppCredentialAdapter<App> {
  return {
    appId,
    async issue(target) {
      if (target.app_id !== appId) throw new AppBridgeError('invalid');
      const result = credentials.safeParse(await provision({ ...target, app_id: appId }));
      if (!result.success) throw new AppBridgeError('unavailable');
      return result.data;
    },
  };
}
export interface AppManagerBackend {
  inventory(): Promise<AppInventory>;
  preview(request: AppRequest): Promise<AppPreview>;
  // The production backend also verifies the expected revision/deployment under the CLI mutation lock.
  execute(request: AppRequest, preview: AppPreview, report?: ReportAppProgress): Promise<void>;
  domains?: {
    list(appId: string): Promise<AppDomains>;
    change(appId: string, input: DomainChange): Promise<AppDomains>;
  };
  // Operator-edited app settings. Snapshots carry no password values, only whether each is set.
  config?: {
    read(appId: string): Promise<ConfigSnapshot>;
    change(appId: string, input: ConfigChange): Promise<ConfigSnapshot>;
  };
  credentialAdapters?: AppCredentialAdapters;
  // Workspace applies the saved brand to the installed WordPress site. The backend validates the bundle.
  wordpressBrand?: { apply(input: Record<string, unknown>): Promise<{ status: 'applied' }> };
}

const errors = {
  invalid: [400, 'Invalid app-manager request.'], unauthorized: [401, 'App-manager authentication required.'],
  forbidden: [403, 'This credential can only read app inventory.'], missing: [404, 'App-manager request not found or expired.'],
  provisionForbidden: [403, 'This credential cannot access that app-manager capability.'],
  appSetup: [422, 'Open the app and complete owner setup before connecting.'],
  stale: [409, 'The app plan is stale. Review a new plan.'], bound: [409, 'Disconnect this deployment from campaigns before removing it.'],
  settings: [422, 'Check the app and its required settings.'], tooLarge: [413, 'App-manager request is too large.'],
  busy: [429, 'App manager is busy. Try again shortly.'], unavailable: [503, 'App manager is unavailable.'],
  workspace: [503, 'Could not verify campaign bindings. The deployment was not removed.'],
  orphanedData: [409, 'Existing app data requires its saved configuration and credentials. Restore the matching app manager backup; do not delete the Docker volumes.'],
  domainClaimed: [409, 'This hostname is already assigned to a public route on this ingress.'],
  consoleDomainBusy: [409, 'Another OMA operation is in progress. Try again shortly.'],
  consoleDomainOverride: [409, 'The Console URL belongs to the managed tunnel. Use oma tunnel to manage its publication.'],
  consoleDomainManaged: [403, 'This Console URL is managed by the hosting provider and cannot be changed here.'],
  consoleHostingReadOnly: [403, 'The host operator has disabled Hosting changes in the Console.'],
  appDomainsReadOnly: [403, 'The host operator has disabled domain changes in the Console.'],
  consoleDomainInvalid: [422, 'Check the Console URL and host ingress settings.'],
  consoleDomainClaimed: [422, 'This hostname is already assigned to a public route on this ingress.'],
  failed: [500, 'The app operation failed. Check the host app-manager history.'],
  configInvalid: [422, 'Check the settings: a value is missing, too long, or not the expected type.'],
  configRejected: [422, 'The app did not accept these settings, so it keeps its previous ones. Check the values and try again.'],
  brandInvalid: [400, 'The brand design is invalid.'],
  brandUnsupported: [409, 'Update the WordPress app to apply a brand design.'],
  appNotRunning: [409, 'Start WordPress and wait until it is healthy, then try again.'],
  brandRejected: [422, 'WordPress did not accept the brand design, so the site keeps its previous design. Check the host app manager history.'],
} as const;
export class AppBridgeError extends Error {
  // A detail replaces the fixed message only where a caller passes a checked, operator-safe sentence.
  constructor(readonly kind: keyof typeof errors, detail?: string) { super(detail ?? errors[kind][1]); }
}
const errorReply = (error: AppBridgeError) => reply({ error: error.message }, errors[error.kind][0]);
const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
const tokenPattern = /^[a-f0-9]{64}$/;
const idPattern = /^[a-f0-9]{32}$/;
const appPattern = /^[a-z][a-z0-9-]{1,30}$/;
const deploymentPattern = /^[A-Za-z0-9_-]{1,128}$/;
const bodyLimit = 16 * 1024;
// A brand bundle carries its logo, icon and fonts: at most 3 MiB of files, base64-encoded.
const brandBodyLimit = 4608 * 1024;
const record = (data: unknown): data is Record<string, unknown> => !!data && typeof data === 'object' && !Array.isArray(data);
const matches = (data: unknown, pattern: RegExp): data is string => typeof data === 'string' && pattern.test(data);
const only = (data: Record<string, unknown>, names: string[]) => Object.keys(data).every(key => names.includes(key));
const configChange = z.strictObject({
  deployment_id: z.string().min(1).max(128),
  by: z.string().regex(/^agent:[a-z0-9][a-z0-9_-]{0,63}$/).optional(),
  values: z.record(z.string().regex(/^[A-Z][A-Z0-9_]{0,47}$/), z.string().max(512).nullable())
    .refine(values => Object.keys(values).length <= 32),
});
const domainFields = { route: z.string().regex(/^[a-z][a-z0-9-]*$/), host: z.string().min(1).max(254) };
const domainChange = z.discriminatedUnion('action', [
  z.strictObject({ action: z.enum(['add', 'remove']), ...domainFields }),
  z.strictObject({ action: z.literal('confirm-public-access'), ...domainFields, revision: z.string().regex(/^[a-f0-9]{64}$/) }),
]);

async function parseJson(request: Request, limit = bodyLimit) {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json' || !request.body) {
    throw new AppBridgeError('invalid');
  }
  if (Number(request.headers.get('content-length')) > limit) throw new AppBridgeError('tooLarge');
  const reader = request.body.getReader();
  const data = Buffer.alloc(limit);
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (size + value.length > limit) {
        void reader.cancel().catch(() => {});
        throw new AppBridgeError('tooLarge');
      }
      data.set(value, size);
      size += value.length;
    }
    const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(0, size)));
    if (!record(parsed)) throw new AppBridgeError('invalid');
    return parsed;
  } catch (error) { throw error instanceof AppBridgeError ? error : new AppBridgeError('invalid'); }
  finally { reader.releaseLock(); }
}

function appRequest(data: Record<string, unknown>): BridgeRequest {
  const { action, app_id, deployment_id } = data;
  if (action === 'init' && only(data, ['action'])) return { action };
  if (action === 'camofox' && typeof data.enabled === 'boolean' && only(data, ['action', 'enabled'])) return { action, enabled: data.enabled };
  if (matches(app_id, appPattern)) {
    if (action === 'install' && only(data, ['action', 'app_id', 'settings'])) {
      if (data.settings === undefined) return { action, app_id };
      if (record(data.settings)) {
        const entries = Object.entries(data.settings);
        if (entries.length <= 32 && entries.every(([key, value]) => /^[A-Z][A-Z0-9_]{0,63}$/.test(key) &&
          typeof value === 'string' && value.length <= 4096 && !/\p{Cc}/u.test(value))) {
          return { action, app_id, settings: Object.fromEntries(entries) as Record<string, string> };
        }
      }
    }
    if (matches(deployment_id, deploymentPattern) && (action === 'start' || action === 'stop' || action === 'restart' || action === 'remove') &&
        only(data, ['action', 'app_id', 'deployment_id'])) return { action, app_id, deployment_id };
  }
  throw new AppBridgeError('invalid');
}

type Operation = { operation_id: string; status: 'queued' | 'running' | 'succeeded' | 'failed'; error?: string; error_code?: 'ORPHANED_DATA'; progress?: AppProgress[] };
const MAX_PROGRESS = 64;
type Plan = { request?: BridgeRequest; preview?: AppPreview; expires: number; operation?: Operation };
const PLAN_TTL = 5 * 60_000, RECEIPT_TTL = 60 * 60_000, MAX_PLANS = 64, MAX_QUEUE = 8, MAX_READS = 8;
const opaqueId = () => randomBytes(16).toString('hex');

/** Capabilities are process-local and belong to this listener's single configured backend. */
export function serveHostAppManager({ port, operatorKey, inventoryKey, provisionKey, adapter, camofox, consoleDomain, hosting, maintenance,
  consolePolicy, incidentReader, incidentRecovery, now = () => performance.now() }: {
  port: number; operatorKey: string; inventoryKey: string; provisionKey?: string; adapter: AppManagerBackend; now?: () => number;
  camofox?: CamofoxControl;
  consoleDomain?: ConsoleDomainControl;
  hosting?: import('./hosting-settings').HostingSettingsControl;
  maintenance?: MaintenanceControl;
  consolePolicy?: () => ConsoleEditPolicy;
  incidentReader?: { key: string; journal: IncidentReader };
  incidentRecovery?: { key: string; recover(id: string, ticket: string): Promise<CatalogRecoveryStatus> };
}) {
  const keys = [operatorKey, inventoryKey, ...(provisionKey === undefined ? [] : [provisionKey]),
    ...(incidentReader ? [incidentReader.key] : []), ...(incidentRecovery ? [incidentRecovery.key] : [])];
  if (keys.some(key => !tokenPattern.test(key)) || new Set(keys).size !== keys.length) {
    throw new Error('Invalid app-manager bridge credentials.');
  }
  const operator = Buffer.from(operatorKey), inventory = Buffer.from(inventoryKey);
  const provisioner = provisionKey === undefined ? undefined : Buffer.from(provisionKey);
  const incidentKey = incidentReader ? Buffer.from(incidentReader.key) : undefined;
  const recoveryKey = incidentRecovery ? Buffer.from(incidentRecovery.key) : undefined;
  const plans = new Map<string, Plan>(), operations = new Map<string, Operation>();
  const queue: Plan[] = [];
  let active: Promise<void> | undefined, scheduled = false, closing = false, reads = 0;
  const provisioning = new Set<Promise<Response>>();
  const domainWrites = new Set<Promise<Response>>();
  const configWrites = new Set<Promise<Response>>();
  let recovering: Promise<CatalogRecoveryStatus> | undefined;
  let brandWrite: Promise<Response> | undefined;
  let consoleDomainWrite: Promise<Response> | undefined;
  const readOnly = (key: keyof ConsoleEditPolicy) => consolePolicy?.()[key] === false;
  const withEditPolicy = <T extends object>(status: T, key: keyof ConsoleEditPolicy) =>
    readOnly(key) ? { ...status, editable: false } : status;

  async function preview(request: BridgeRequest): Promise<AppPreview> {
    if (request.action !== 'camofox') return adapter.preview(request);
    if (!camofox) throw new AppBridgeError('missing');
    const current = await camofox.status();
    return { revision: String(current.enabled), steps: [request.enabled
      ? 'Start Camofox and enable browser access for eligible agents.'
      : 'Stop Camofox and remove its managed credentials and tool access from agents.',
    'Restart the agent services to apply the change.'] };
  }

  function prune() {
    for (const [id, plan] of plans) {
      if (plan.expires > now() || plan.operation?.status === 'queued' || plan.operation?.status === 'running') continue;
      plans.delete(id);
      if (plan.operation) operations.delete(plan.operation.operation_id);
    }
  }
  function schedule() {
    if (closing || active || scheduled || queue.length === 0) return;
    scheduled = true;
    setImmediate(() => {
      scheduled = false;
      if (closing || queue.length === 0) return;
      const plan = queue.shift()!;
      const op = plan.operation!;
      const request = plan.request!;
      op.status = 'running';
      active = (async () => {
        try {
          if (plan.expires <= now()) throw new AppBridgeError('stale');
          const current = await preview(request);
          if (plan.expires <= now() || current.revision !== plan.preview!.revision) throw new AppBridgeError('stale');
          const report: ReportAppProgress = (update) => {
            const progress = op.progress ??= [];
            if (update.status === 'running') {
              if (progress.length === MAX_PROGRESS) progress.shift();
              progress.push(update);
            } else {
              const last = progress.at(-1);
              if (last?.status === 'running') progress[progress.length - 1] = update;
            }
          };
          if (request.action === 'camofox') await camofox!.set(request.enabled, current.revision === 'true', report);
          else await adapter.execute(request, plan.preview!, report);
          op.status = 'succeeded';
        } catch (error) {
          op.status = 'failed';
          if (error instanceof AppBridgeError && error.kind === 'orphanedData') op.error_code = 'ORPHANED_DATA';
          op.error = error instanceof AppBridgeError ? error.message : request.action === 'camofox'
            ? 'Camofox could not be changed. Check the OMA supervisor log.' : errors.failed[1];
        } finally {
          // Don't retain settings (possibly secrets) in operation receipts.
          delete plan.request;
          delete plan.preview;
          plan.expires = now() + RECEIPT_TTL;
        }
      })().finally(() => { active = undefined; schedule(); });
    });
  }
  async function bounded<T>(fn: () => Promise<T>) {
    if (reads >= MAX_READS) throw new AppBridgeError('busy');
    reads++;
    try { return await fn(); } finally { reads--; }
  }
  function readIncidents(url: URL, journal: IncidentReader) {
    const { pathname, search, searchParams } = url;
    if (pathname !== '/incidents') {
      const id = incidentId.safeParse(pathname.slice('/incidents/'.length));
      if (search || !id.success) throw new AppBridgeError('missing');
      const incident = journal.get(id.data);
      if (!incident) throw new AppBridgeError('missing');
      return { incident };
    }
    const names = [...searchParams.keys()];
    if (new Set(names).size !== names.length || names.some(name => !['cursor', 'limit', 'state'].includes(name))) {
      throw new AppBridgeError('invalid');
    }
    const limit = searchParams.get('limit');
    const state = searchParams.get('state');
    if ((limit !== null && !/^\d{1,2}$/.test(limit)) || (state !== null && state !== 'open' && state !== 'recovered')) {
      throw new AppBridgeError('invalid');
    }
    try { return journal.list({ cursor: searchParams.get('cursor') ?? undefined,
      limit: limit === null ? undefined : Number(limit), state: state ?? undefined }); }
    catch (error) { if (error instanceof InvalidIncidentQuery) throw new AppBridgeError('invalid'); throw error; }
  }
  async function fetch(request: Request, server: Pick<Bun.Server<unknown>, 'timeout'>) {
    const match = /^Bearer ([a-f0-9]{64})$/i.exec(request.headers.get('authorization') ?? '');
    if (!match) return errorReply(new AppBridgeError('unauthorized'));
    const supplied = Buffer.from(match[1]);
    const canWrite = timingSafeEqual(supplied, operator);
    const canProvision = !!provisioner && timingSafeEqual(supplied, provisioner);
    const canReadIncidents = !!incidentKey && timingSafeEqual(supplied, incidentKey);
    const canRecover = !!recoveryKey && timingSafeEqual(supplied, recoveryKey);
    if (!canWrite && !canProvision && !canReadIncidents && !canRecover && !timingSafeEqual(supplied, inventory)) return errorReply(new AppBridgeError('unauthorized'));
    const url = new URL(request.url);
    const { pathname, search } = url;
    if (canRecover) {
      const id = /^\/incidents\/([^/]+)\/recover$/.exec(pathname)?.[1];
      const parsed = incidentId.safeParse(id);
      if (!parsed.success || search || request.method !== 'POST' || !request.body) return errorReply(new AppBridgeError('provisionForbidden'));
      const proof = await parseJson(request, 256).catch(() => null);
      const scope = z.strictObject({ ticket: z.string().regex(/^[a-f0-9]{64}$/) }).safeParse(proof);
      if (!scope.success) return errorReply(new AppBridgeError('provisionForbidden'));
      if (closing) return errorReply(new AppBridgeError('unavailable'));
      if (recovering) return reply({ status: 'busy' });
      server.timeout(request, 30);
      try {
        recovering = incidentRecovery!.recover(parsed.data, scope.data.ticket);
        return reply({ status: await recovering });
      } catch { return errorReply(new AppBridgeError('unavailable')); }
      finally { recovering = undefined; }
    }
    const incidentPath = pathname === '/incidents' || pathname.startsWith('/incidents/');
    if (canReadIncidents || incidentPath) {
      if (!canReadIncidents || !incidentPath || request.method !== 'GET') return errorReply(new AppBridgeError('provisionForbidden'));
      if (closing) return errorReply(new AppBridgeError('unavailable'));
      try { return reply(await bounded(async () => readIncidents(url, incidentReader!.journal))); }
      catch (error) { return errorReply(error instanceof AppBridgeError ? error : new AppBridgeError('unavailable')); }
    }
    const wordpressAlias = pathname === '/apps/wordpress/credentials';
    const brandPath = pathname === '/apps/wordpress/brand';
    const configApp = /^\/apps\/([a-z][a-z0-9-]{1,30})\/config$/.exec(pathname)?.[1];
    // Workspace may also read and change app settings for a campaign agent, through the same configurator.
    const provisioningPath = wordpressAlias || brandPath || pathname === '/apps/credentials' || (canProvision && !!configApp);
    if (provisioningPath !== canProvision) return errorReply(new AppBridgeError('provisionForbidden'));
    const isInventory = request.method === 'GET' && pathname === '/apps' && !search;
    if (!canWrite && !canProvision && !isInventory) return errorReply(new AppBridgeError('forbidden'));
    try {
      if (closing) throw new AppBridgeError('unavailable');
      if (search) throw new AppBridgeError('missing');
      const config = adapter.config;
      if (configApp && config && (canWrite || canProvision)) {
        if (request.method === 'GET') return reply(await bounded(() => config.read(configApp)));
        if (request.method === 'POST') {
          if (configWrites.size >= 2) throw new AppBridgeError('busy');
          const work = (async () => {
            const parsed = configChange.safeParse(await parseJson(request, 32 * 1024));
            // An agent change must name its agent; the Console's operator change must not claim to be one.
            if (!parsed.success || canProvision !== !!parsed.data.by) throw new AppBridgeError('invalid');
            if (closing) throw new AppBridgeError('unavailable');
            // The configure hook signs in to the app and reads its settings back; allow it two minutes.
            server.timeout(request, 150);
            return reply(await config.change(configApp, parsed.data));
          })();
          configWrites.add(work);
          try { return await work; } finally { configWrites.delete(work); }
        }
        throw new AppBridgeError('missing');
      }
      if (brandPath) {
        const brand = adapter.wordpressBrand;
        if (request.method !== 'POST' || !brand) throw new AppBridgeError('missing');
        if (brandWrite) throw new AppBridgeError('busy');
        brandWrite = (async () => {
          const input = await parseJson(request, brandBodyLimit);
          if (closing) throw new AppBridgeError('unavailable');
          // Building the theme and importing the logo runs WordPress's own tools; allow them to finish.
          server.timeout(request, 300);
          return reply(await brand.apply(input));
        })();
        try { return await brandWrite; } finally { brandWrite = undefined; }
      }
      if (canProvision) {
        if (request.method !== 'POST') throw new AppBridgeError('missing');
        if (provisioning.size >= 2) throw new AppBridgeError('busy');
        const work = (async () => {
          const data = await parseJson(request, 1024);
          const { instance_id, app_id, deployment_id } = data;
          if (!only(data, ['instance_id', 'app_id', 'deployment_id']) || !matches(app_id, appPattern) ||
            (wordpressAlias && app_id !== 'wordpress') ||
            !matches(instance_id, /^[A-Za-z0-9_-]{1,128}$/) || typeof deployment_id !== 'string' ||
            !DeploymentId.safeParse(deployment_id).success) throw new AppBridgeError('invalid');
          const adapters = adapter.credentialAdapters;
          const issuer = adapters && Object.hasOwn(adapters, app_id) ? adapters[app_id as AppCredentialApplication] : undefined;
          if (!issuer || issuer.appId !== app_id) throw new AppBridgeError('missing');
          // Keep the short body/idle timeout above; reserve a bounded reply window for the installed service only.
          server.timeout(request, app_id === 'listmonk' ? 65 : 30);
          const issued = await issuer.issue({ instance_id, app_id, deployment_id });
          const body = JSON.stringify(issued);
          if (Buffer.byteLength(body) > 4096) throw new AppBridgeError('unavailable');
          return new Response(body, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
        })();
        provisioning.add(work);
        try { return await work; } finally { provisioning.delete(work); }
      }
      if (isInventory) return reply(await bounded(() => adapter.inventory()));
      if (pathname === '/console/hosting' && hosting && canWrite) {
        if (request.method === 'GET') return reply(await bounded(async () => withEditPolicy(await hosting.status(), 'settings.hosting')));
        if (request.method === 'POST') {
          if (consoleDomainWrite) throw new AppBridgeError('consoleDomainBusy');
          consoleDomainWrite = (async () => {
            const body = await parseJson(request, 20 * 1024);
            const { parseHostingChange } = await import('./hosting-settings');
            const input = parseHostingChange(body);
            if (closing) throw new AppBridgeError('unavailable');
            if (readOnly('settings.hosting')) throw new AppBridgeError('consoleHostingReadOnly');
            // First connect may pull pinned images before the bounded edge probe.
            server.timeout(request, input.action === 'connect' ? 165 : 28);
            return reply(await hosting.change(input));
          })();
          try { return await consoleDomainWrite; } finally { consoleDomainWrite = undefined; }
        }
        throw new AppBridgeError('missing');
      }
      if (pathname === '/console/domain' && consoleDomain) {
        if (request.method === 'GET') return reply(await bounded(() => consoleDomain.status()));
        if (request.method === 'POST') {
          if (consoleDomainWrite) throw new AppBridgeError('consoleDomainBusy');
          consoleDomainWrite = (async () => {
            const input = await parseJson(request, 4096);
            if (!only(input, ['url']) || typeof input.url !== 'string' || input.url.length > 2048) {
              throw new AppBridgeError('consoleDomainInvalid');
            }
            if (closing) throw new AppBridgeError('unavailable');
            if (readOnly('settings.hosting')) throw new AppBridgeError('consoleHostingReadOnly');
            return reply(await consoleDomain.stage(input.url));
          })();
          try { return await consoleDomainWrite; } finally { consoleDomainWrite = undefined; }
        }
      }
      if (pathname === '/maintenance' && maintenance && canWrite) {
        if (request.method === 'GET') return reply(await bounded(() => maintenance.status()));
        if (request.method === 'POST') {
          const input = await parseJson(request, 256);
          if (!only(input, ['enabled']) || typeof input.enabled !== 'boolean') throw new AppBridgeError('invalid');
          if (closing) throw new AppBridgeError('unavailable');
          return reply(await maintenance.set(input.enabled));
        }
        throw new AppBridgeError('missing');
      }
      const domainApp = /^\/apps\/([a-z][a-z0-9-]{1,30})\/domains$/.exec(pathname)?.[1];
      const domains = adapter.domains;
      if (domainApp && domains) {
        if (request.method === 'GET') return reply(await bounded(async () => withEditPolicy(await domains.list(domainApp), 'apps.domains')));
        if (request.method === 'POST') {
          if (domainWrites.size >= 2) throw new AppBridgeError('busy');
          const work = (async () => {
            const parsed = domainChange.safeParse(await parseJson(request, 1024));
            if (!parsed.success) throw new AppBridgeError('invalid');
            if (closing) throw new AppBridgeError('unavailable');
            if (readOnly('apps.domains')) throw new AppBridgeError('appDomainsReadOnly');
            // Apply and, on failure, restore under the shared CLI mutex even if the client disconnects.
            server.timeout(request, 120);
            return reply(await domains.change(domainApp, parsed.data));
          })();
          domainWrites.add(work);
          try { return await work; } finally { domainWrites.delete(work); }
        }
      }
      if (request.method === 'GET' && pathname === '/apps/camofox') {
        if (!camofox) throw new AppBridgeError('missing');
        return reply(await bounded(async () => {
          const { enabled, running, healthy } = await camofox.status();
          return { enabled, running, healthy };
        }));
      }
      prune();
      if (request.method === 'POST' && pathname === '/apps/plan') {
        return await bounded(async () => {
          if (plans.size >= MAX_PLANS) throw new AppBridgeError('busy');
          const parsed = appRequest(await parseJson(request));
          const planned = await preview(parsed);
          if (plans.size >= MAX_PLANS) throw new AppBridgeError('busy');
          const plan_id = opaqueId();
          plans.set(plan_id, { request: parsed, preview: planned, expires: now() + PLAN_TTL });
          return reply({ plan_id, steps: planned.steps });
        });
      }
      if (request.method === 'POST' && pathname === '/apps/operations') {
        const { plan_id, ...extra } = await parseJson(request);
        if (!matches(plan_id, idPattern) || Object.keys(extra).length) throw new AppBridgeError('invalid');
        prune();
        const plan = plans.get(plan_id);
        if (!plan) throw new AppBridgeError('missing');
        if (!plan.operation) {
          if (closing) throw new AppBridgeError('unavailable');
          if (queue.length >= MAX_QUEUE) throw new AppBridgeError('busy');
          plan.operation = { operation_id: opaqueId(), status: 'queued' };
          operations.set(plan.operation.operation_id, plan.operation);
          queue.push(plan);
          schedule();
        }
        return reply(plan.operation, 202);
      }
      const id = /^\/apps\/operations\/([a-f0-9]{32})$/.exec(pathname)?.[1];
      const op = request.method === 'GET' && id ? operations.get(id) : undefined;
      if (op) return reply(op);
      throw new AppBridgeError('missing');
    } catch (error) { return errorReply(error instanceof AppBridgeError ? error : new AppBridgeError('unavailable')); }
  }

  const server = Bun.serve({ hostname: '127.0.0.1', port, development: false, reusePort: false, maxRequestBodySize: brandBodyLimit + 64 * 1024, idleTimeout: 10, fetch });
  return { hostname: server.hostname, port: server.port!, async close() {
    closing = true;
    queue.length = 0;
    await server.stop(true);
    await active;
    await recovering?.catch(() => {});
    await Promise.allSettled(provisioning);
    await Promise.allSettled(domainWrites);
    await consoleDomainWrite?.catch(() => {});
    await brandWrite?.catch(() => {});
    plans.clear();
    operations.clear();
  } };
}
