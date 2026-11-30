// Host-only adapter. The authenticated bridge selects the manager home and authorizes callers.
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Context } from './core/context';
import { acquireLock } from './core/lock';
import { now } from './core/fs';
import { assert, OmaError } from './core/errors';
import { catalogMetadata, fingerprint, listManifests, resolveOrder } from './catalog';
import { render } from './catalog/templates';
import { containers } from './docker';
import { deploymentIdentity, nameKey, saveDeployment } from './apps/deployments';
import { applyInstall, applyLifecycle, applyRemoval, hostname, installPlan, removalPlan } from './apps';
import { verifyApp } from './apps/hooks';
import { mutate, planFor } from './core/operation';
import { AppId, DeploymentId, DeploymentName, type AppManifest, type InstalledApp, type InstanceConfig } from './schemas';

export type DeploymentState = 'running' | 'stopped' | 'starting' | 'unhealthy' | 'failed' | 'unknown';
export type Setting = { name: string; required: boolean; description?: string; default?: string; secret?: boolean };
export type Deployment = { deployment_id: string; deployment_name: string; version: string; state: DeploymentState; url: string | null };
export type Inventory = {
  instance_id: string | null;
  initialized: boolean;
  apps: Array<{ app_id: string; name: string; description: string; version: string; installable: boolean; settings: Setting[]; deployment: Deployment | null }>;
};

async function configured(ctx: Context) {
  return ctx.config().catch((error) => {
    if (error instanceof OmaError && error.code === 'NOT_INITIALIZED') return null;
    throw error;
  });
}

export async function migrateDeployments(ctx: Context): Promise<void> {
  if (!await configured(ctx)) return;
  const release = await acquireLock(ctx.home, {
    pid: process.pid, opId: randomUUID(), command: 'migrate-deployments', started_at: now(),
  }, Number(ctx.opts.lockTimeout ?? 120) * 1000);
  try {
    if (!await configured(ctx)) return;
    const apps = await ctx.apps();
    for (const app of apps) {
      if (app.deployment_id && app.deployment_name) continue;
      const identity = deploymentIdentity(apps, app);
      await saveDeployment(ctx, app.id, identity);
      Object.assign(app, identity);
    }
  } finally {
    await release();
  }
}

// Generated secrets and routed/template wiring are manager-owned, not public install inputs.
function installSettings(manifest: AppManifest): Setting[] {
  return manifest.env.filter((entry) => !entry.generate && !entry.value?.includes('{')).map((entry) => ({
    name: entry.name,
    required: !entry.value,
    ...(entry.secret ? { secret: true } : entry.value !== undefined ? { default: entry.value } : {}),
  }));
}

function siteUrl(config: InstanceConfig, app: InstalledApp): string | null {
  const route = app.manifest.routes[0];
  if (!route) return null;
  if (app.tunnel?.configured && app.desired_state === 'running') return app.tunnel.url;
  try {
    // Only allow an origin from the configured route; never expand environment or credential templates.
    const host = hostname(render(route.host, { appId: app.id, base_domain: config.base_domain }));
    const secure = config.ingress.tls === 'acme';
    const port = secure ? config.ingress.https_port : config.ingress.http_port;
    return `${secure ? 'https' : 'http'}://${host}${port === (secure ? 443 : 80) ? '' : `:${port}`}`;
  } catch {
    return null;
  }
}

type ContainerState = { Service?: string; State?: string; Health?: string; ExitCode?: number; Labels?: string };
async function runtimeState(ctx: Context, app: InstalledApp, observe: (ctx: Context, app: string) => Promise<ContainerState[]>): Promise<DeploymentState> {
  try {
    const rows = (await observe(ctx, app.id)).filter((row) => !row.Labels?.includes('com.docker.compose.oneoff=True'));
    if (!rows.length) return app.desired_state === 'stopped' ? 'stopped' : app.state === 'failed' ? 'failed' : 'unknown';
    const exited = (row: ContainerState) => row.State === 'exited' || row.State === 'dead';
    if (app.desired_state === 'stopped' && rows.every(exited)) return 'stopped';
    if (rows.some((row) => row.Health === 'unhealthy')) return 'unhealthy';
    if (rows.some((row) => row.State === 'dead' || (exited(row) && row.ExitCode))) return 'failed';
    if (rows.some((row) => ['created', 'restarting'].includes(row.State ?? '') || row.Health === 'starting')) return 'starting';
    if (rows.every(exited)) return app.state === 'failed' ? 'failed' : 'stopped';
    if (!rows.some((row) => row.Service === app.manifest.main_service)) return 'unknown';
    if (!rows.every((row) => row.State === 'running')) return 'unhealthy';
    return app.state === 'failed' || app.state === 'needs_human' ? 'failed' : app.state === 'degraded' ? 'unhealthy' : 'running';
  } catch {
    return 'unknown';
  }
}

export async function inventory(ctx: Context, observe = containers): Promise<Inventory> {
  const config = await configured(ctx);
  if (!config) return { instance_id: null, initialized: false, apps: [] };
  await ctx.catalogLock();
  await catalogMetadata(ctx.p('catalog'));
  const [catalog, installed] = await Promise.all([listManifests(ctx.p('catalog')), ctx.apps()]);
  assert(installed.every((app) => app.deployment_id && app.deployment_name),
    'DEPLOYMENT_MIGRATION_REQUIRED', 'Existing app deployments need host-side migration');
  const catalogById = new Map(catalog.map((manifest) => [manifest.id, manifest]));
  const installedById = new Map(installed.map((app) => [app.id, app]));
  const ids = [...new Set([...catalogById.keys(), ...installedById.keys()])].sort();
  const apps = await Promise.all(ids.map(async (id) => {
    const app = installedById.get(id);
    const manifest = catalogById.get(id) ?? app!.manifest;
    return {
      app_id: id, name: manifest.name, description: manifest.description, version: manifest.version,
      installable: id !== 'traefik' && catalogById.has(id),
      settings: id !== 'traefik' && catalogById.has(id) ? installSettings(manifest) : [],
      deployment: app ? {
        deployment_id: app.deployment_id!, deployment_name: app.deployment_name!, version: app.version,
        state: await runtimeState(ctx, app, observe), url: siteUrl(config, app),
      } : null,
    };
  }));
  return { instance_id: config.instance_id, initialized: true, apps };
}

const target = z.strictObject({
  instance_id: z.string().min(1).max(128), app_id: AppId, deployment_id: DeploymentId,
});
const renameRequest = target.extend({ deployment_name: DeploymentName });
export type DeploymentTarget = z.infer<typeof target>;
export type RenameRequest = z.input<typeof renameRequest>;

async function checkInstance(ctx: Context, instanceId: string) {
  const config = await ctx.config();
  assert(config.instance_id === instanceId, 'INSTANCE_MISMATCH', 'The selected app manager has changed');
  return config;
}

async function checkTarget(ctx: Context, request: DeploymentTarget) {
  await checkInstance(ctx, request.instance_id);
  const app = await ctx.appOrNull(request.app_id);
  assert(app?.deployment_id === request.deployment_id && app.deployment_name,
    'DEPLOYMENT_MISMATCH', 'The selected deployment was removed or replaced');
  return app as InstalledApp & { deployment_id: string; deployment_name: string };
}

export async function rename(ctx: Context, input: RenameRequest): Promise<DeploymentTarget & { deployment_name: string }> {
  const request = renameRequest.safeParse(input);
  assert(request.success, 'INVALID_RENAME', 'Provide a valid deployment and display name (1–80 characters, no control characters)', 2);
  const result = request.data;
  const release = await acquireLock(ctx.home, {
    pid: process.pid, opId: randomUUID(), command: 'rename', started_at: now(),
  }, Number(ctx.opts.lockTimeout ?? 120) * 1000);
  try {
    const app = await checkTarget(ctx, result);
    assert(!(await ctx.apps()).some((other) => other.id !== app.id && other.deployment_name &&
      nameKey(other.deployment_name) === nameKey(result.deployment_name)),
      'DEPLOYMENT_NAME_TAKEN', 'This deployment name is already in use');
    if (app.deployment_name !== result.deployment_name) await saveDeployment(ctx, app.id, {
      deployment_id: app.deployment_id, deployment_name: result.deployment_name,
    });
    return result;
  } finally {
    await release();
  }
}

const installTarget = target.omit({ deployment_id: true }).extend({
  settings: z.record(z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/),
    z.string().max(4096).refine((value) => !/\p{Cc}/u.test(value))).optional(),
});
const installAction = installTarget.extend({ action: z.literal('install'), revision: z.string().regex(/^[a-f0-9]{64}$/) });
const lifecycleAction = target.extend({ action: z.enum(['start', 'stop', 'restart', 'remove']) });
const actionSchema = z.discriminatedUnion('action', [installAction, lifecycleAction]);
export type InstallRequest = z.input<typeof installTarget>;
export type AppAction = z.input<typeof actionSchema>;
export type InstallPlan = { revision: string; steps: string[]; dependencies: string[]; settings: Setting[] };
export type ActionResult = DeploymentTarget & { deployment_name: string; already_installed?: boolean; removed?: boolean };

// Process-local plans; the digest cannot be used to guess a supplied secret.
const planKey = randomBytes(32);

async function prepareInstall(ctx: Context, request: InstallRequest) {
  const config = await checkInstance(ctx, request.instance_id);
  const id = request.app_id;
  assert(id !== 'traefik', 'SYSTEM_APP', 'Traefik is managed by app-manager setup');
  const order = await resolveOrder(ctx, [id]);
  const installed = new Map((await ctx.apps()).map((app) => [app.id, app]));
  const pending = order.filter((app) => app.id === id || !installed.has(app.id));
  const settings = installSettings(order.find((app) => app.id === id)!);
  const values = request.settings ?? {};
  for (const key of Object.keys(values))
    assert(settings.some((setting) => setting.name === key), 'INVALID_INSTALL_SETTINGS', 'One or more install settings are not supported', 2);
  for (const setting of settings)
    assert(!setting.required || (Object.hasOwn(values, setting.name) && values[setting.name].trim()),
      'INVALID_INSTALL_SETTINGS', `Provide ${setting.name} before confirming installation`, 2);
  for (const dependency of pending.filter((app) => app.id !== id))
    assert(!installSettings(dependency).some((setting) => setting.required),
      'DEPENDENCY_SETUP_REQUIRED', `Set up ${dependency.id} before installing ${id}`);

  const definitions = await Promise.all(order.map(async (m) => [m.id, await fingerprint(ctx.p('catalog'), m.id),
    m.id === id ? null : installed.get(m.id)?.deployment_id ?? (installed.has(m.id) ? 'legacy' : null)]));
  const revision = createHmac('sha256', planKey).update(JSON.stringify([
    ctx.home, config, id, definitions, Object.entries(values).sort(([a], [b]) => a.localeCompare(b)),
  ])).digest('hex');
  const plan: InstallPlan = { steps: installPlan(pending).steps, revision, settings,
    dependencies: order.filter((app) => app.id !== id).map((app) => app.id) };
  return { plan, pending };
}

export async function planInstall(ctx: Context, input: InstallRequest): Promise<InstallPlan> {
  const parsed = installTarget.safeParse(input);
  assert(parsed.success, 'INVALID_INSTALL_SETTINGS', 'Provide a valid app and catalog settings', 2);
  const { plan } = await prepareInstall(ctx, parsed.data);
  return plan;
}

function actionResult(instance_id: string, app: InstalledApp): ActionResult {
  assert(app.deployment_id && app.deployment_name, 'DEPLOYMENT_MIGRATION_REQUIRED', 'Existing app deployments need host-side migration');
  return { instance_id, app_id: app.id, deployment_id: app.deployment_id, deployment_name: app.deployment_name };
}

export async function perform(ctx: Context, input: AppAction, options: {
  beforeRemove?: (target: DeploymentTarget) => Promise<void>;
} = {}): Promise<ActionResult> {
  const parsed = actionSchema.safeParse(input);
  assert(parsed.success && !ctx.opts.plan, 'INVALID_APP_ACTION', 'Provide a valid app action and target', 2);
  const request = parsed.data;
  const { instance_id, app_id, action } = request;
  const plan = action === 'remove' ? removalPlan(app_id) : planFor(action, [app_id], [`${action} ${app_id}`]);
  if (action === 'install')
    for (const value of Object.values(request.settings ?? {})) ctx.secrets.add(value);

  let removalDenial: { error: unknown } | undefined;
  const result = await mutate(ctx, plan, { app_id, instance_id }, async (op) => {
    if (action === 'install') {
      await checkInstance(ctx, instance_id);
      assert(app_id !== 'traefik', 'SYSTEM_APP', 'Traefik is managed by app-manager setup');
      const existing = await ctx.appOrNull(app_id);
      if (existing) return { ...actionResult(instance_id, existing), already_installed: true };
      const { plan, pending } = await prepareInstall(ctx, request);
      assert(plan.revision === request.revision, 'INSTALL_PLAN_STALE', 'Review a new install plan before confirming');
      await applyInstall(ctx, op, pending, [app_id], request.settings ?? {});
      return actionResult(instance_id, await ctx.app(app_id));
    }
    const existing = await checkTarget(ctx, request);
    assert(app_id !== 'traefik', 'SYSTEM_APP', 'Traefik lifecycle is managed by the host CLI');
    const result = actionResult(instance_id, existing);
    if (action === 'remove') {
      try {
        await options.beforeRemove?.({ instance_id, app_id, deployment_id: request.deployment_id });
      } catch (error) {
        removalDenial = { error };
        throw error;
      }
      await applyRemoval(ctx, op, app_id, { purge: false, force: false, allowUnconfiguredBackup: true });
      return { ...result, removed: true };
    }
    await applyLifecycle(ctx, op, action, app_id);
    if (action !== 'stop') await op.step(`Verify ${app_id}`, () => verifyApp(ctx, app_id, op));
    return result;
  }).catch((error) => {
    // Preserve the bridge's own authorization error, not the manager's journal envelope.
    throw removalDenial ? removalDenial.error : error;
  });
  return result as ActionResult;
}
