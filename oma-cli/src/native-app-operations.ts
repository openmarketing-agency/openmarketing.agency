import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { Context } from './app-manager/core/context';
import { OmaError } from './app-manager/core/errors';
import { init } from './app-manager/core/init';
import type { ReportAppProgress } from './app-manager/core/progress';
import { catalogMetadata } from './app-manager/catalog';
import { perform, planInstall, type DeploymentTarget } from './app-manager/workspace-apps';
import { DeploymentId } from './app-manager/schemas';
import { AppBridgeError, type AppPreview, type AppRequest } from './host-app-manager';
import { changeDomains, confirmDomainAccess, listDomains, type DomainChange } from './app-manager/apps/domains';
import { changeConfig, readConfig, type ConfigChange } from './app-manager/apps/config';

const revision = (state: unknown) => createHash('sha256').update(JSON.stringify(state)).digest('hex');
function check(ok: unknown, kind: AppBridgeError['kind']): asserts ok {
  if (!ok) throw new AppBridgeError(kind);
}
const configOrNull = (ctx: Context) => ctx.config().catch(error => {
  if (error instanceof OmaError && error.code === 'NOT_INITIALIZED') return null;
  throw error;
});

type Prepared = AppPreview & { instance?: string };
export function checkManagerHome(ctx: Context) {
  const entry = lstatSync(ctx.home, { throwIfNoEntry: false });
  if (entry && (!entry.isDirectory() || entry.uid !== process.geteuid?.() || (entry.mode & 0o022))) {
    throw new AppBridgeError('unavailable');
  }
}
function safeError(error: unknown): unknown {
  if (error instanceof OmaError) {
    if (['INSTALL_PLAN_STALE', 'DEPLOYMENT_MISMATCH', 'INSTANCE_MISMATCH'].includes(error.code)) return new AppBridgeError('stale');
    if (['INVALID_INSTALL_SETTINGS', 'DEPENDENCY_SETUP_REQUIRED', 'CATALOG_APP_NOT_FOUND'].includes(error.code)) return new AppBridgeError('settings');
    if (error.code === 'PROVIDER_IN_USE') return new AppBridgeError('bound');
    if (error.code === 'LOCK_HELD') return new AppBridgeError('busy');
    if (error.code === 'ORPHANED_DATA') return new AppBridgeError('orphanedData');
  }
  return error;
}
function safeConfigError(error: unknown) {
  if (error instanceof OmaError) {
    if (['APP_NOT_FOUND', 'CONFIG_UNSUPPORTED', 'NOT_INITIALIZED'].includes(error.code)) return new AppBridgeError('missing');
    if (error.code === 'INVALID_CONFIG') return new AppBridgeError('configInvalid');
    if (['CONFIG_REJECTED', 'HOOK_SERVICE_NOT_RUNNING'].includes(error.code)) {
      const reason = (error.details as { reason?: unknown } | undefined)?.reason;
      return new AppBridgeError('configRejected', typeof reason === 'string' && /^[\w .,:;'()\/@<>=+-]{1,300}$/.test(reason)
        ? `The app did not accept these settings, so it keeps its previous ones. ${reason}` : undefined);
    }
  }
  return safeError(error);
}
function safeDomainError(error: unknown) {
  if (error instanceof OmaError) {
    if (['APP_NOT_FOUND', 'PRIVATE_ROUTE', 'ROUTE_NOT_FOUND', 'NOT_INITIALIZED'].includes(error.code)) return new AppBridgeError('missing');
    if (error.code === 'INVALID_DOMAIN') return new AppBridgeError('invalid');
    if (error.code === 'DOMAIN_IN_USE') return new AppBridgeError('domainClaimed');
    if (error.code === 'DOMAIN_CONFIRMATION_STALE') return new AppBridgeError('stale');
    if (['DOMAIN_APPLY_FAILED', 'DOMAIN_ROLLBACK_FAILED'].includes(error.code)) return new AppBridgeError('failed');
  }
  return safeError(error);
}
async function prepare(ctx: Context, input: AppRequest): Promise<Prepared> {
  checkManagerHome(ctx);
  const config = await configOrNull(ctx);
  if (input.action === 'init') {
    if (config) return { steps: ['App manager is already initialized'], revision: revision(config.instance_id) };
    const plan = await init(new Context({ ...ctx.opts, plan: true }), {});
    check('steps' in plan, 'stale');
    return { steps: plan.steps, revision: revision(plan) };
  }
  check(config, 'unavailable');
  const { instance_id } = config, { app_id } = input;
  check(app_id !== 'traefik', 'invalid');
  if (input.action === 'install') {
    await ctx.catalogLock();
    await catalogMetadata(ctx.p('catalog'));
    const plan = await planInstall(ctx, { instance_id, app_id, settings: input.settings });
    return { steps: plan.steps, revision: plan.revision, instance: instance_id };
  }
  check(DeploymentId.safeParse(input.deployment_id).success, 'invalid');
  const app = await ctx.appOrNull(app_id);
  check(app?.deployment_id === input.deployment_id, 'stale');
  if (input.action === 'remove') check(!(await ctx.apps()).some(other => Object.values(other.links).includes(app_id)), 'bound');
  const steps = input.action === 'remove' ? ['Verify no active campaign bindings', 'Remove app containers and routes', 'Keep app data volumes']
    : [`${input.action[0].toUpperCase()}${input.action.slice(1)} app services`];
  return { steps, instance: instance_id, revision: revision([instance_id, input]) };
}

export function createAppOperations(context: () => Context, guard: (target: DeploymentTarget) => Promise<void>) {
  return {
    async listDomains(id: string) {
      const ctx = context();
      checkManagerHome(ctx);
      try { const { routes } = await listDomains(ctx, id); return { routes }; }
      catch (error) { throw safeDomainError(error); }
    },
    async changeDomains(id: string, input: DomainChange) {
      const ctx = context();
      checkManagerHome(ctx);
      try {
        const result = input.action === 'confirm-public-access' ? await confirmDomainAccess(ctx, id, input)
          : await changeDomains(ctx, id, input.action, input.host, input.route);
        check('routes' in result, 'unavailable');
        return { routes: result.routes };
      } catch (error) { throw safeDomainError(error); }
    },
    async readConfig(id: string) {
      const ctx = context();
      checkManagerHome(ctx);
      try { return await readConfig(ctx, id); }
      catch (error) { throw safeConfigError(error); }
    },
    async changeConfig(id: string, input: ConfigChange) {
      const ctx = context();
      checkManagerHome(ctx);
      try {
        const result = await changeConfig(ctx, id, input);
        check('fields' in result, 'unavailable');
        return result;
      } catch (error) { throw safeConfigError(error); }
    },
    async preview(input: AppRequest): Promise<AppPreview> {
      try { const { steps, revision } = await prepare(context(), input); return { steps, revision }; }
      catch (error) { throw safeError(error); }
    },
    async execute(input: AppRequest, expected: AppPreview, report?: ReportAppProgress) {
      const ctx = context();
      try {
        const fresh = await prepare(ctx, input);
        check(fresh.revision === expected.revision, 'stale');
        if (input.action === 'init') { await init(ctx, {}, report); return; }
        const instance_id = fresh.instance!;
        await perform(ctx, input.action === 'install' ? { ...input, instance_id, revision: expected.revision }
          : { ...input, instance_id }, { beforeRemove: guard, report });
      } catch (error) { throw safeError(error); }
    },
  };
}
