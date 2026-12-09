import { join } from 'node:path';
import { z } from 'zod';
import { Context, type DockerOptions } from './app-manager/core/context';
import { inventory, migrateDeployments, type DeploymentTarget } from './app-manager/workspace-apps';
import { AppBridgeError, defineCredentialAdapter, serveHostAppManager, wordpressCredentialSchema, type AppManagerBackend, type CamofoxControl, type ConsoleDomainControl, type MaintenanceControl } from './host-app-manager';
import { loopbackRequest } from './native-agent';
import { checkManagerHome, createAppOperations } from './native-app-operations';
import { catalogMetadata } from './app-manager/catalog';
import { DeploymentId } from './app-manager/schemas';
import { OmaError } from './app-manager/core/errors';
import { provisionWordPress } from './app-manager/wordpress-provision';
import { applyWordPressBrand } from './app-manager/wordpress-brand';
import { ghostCredentialSchema, provisionGhost } from './app-manager/ghost-provision';
import { provisionListmonk } from './app-manager/listmonk-provision';
import { openScreenEndpointSchema, provisionOpenScreen } from './app-manager/openscreen-provision';
import { provisionShlink, shlinkCredentialSchema } from './app-manager/shlink-provision';
import type { IncidentReader } from './incidents';
import { readConsoleEditPolicy } from './console-edit-policy';

const listmonkCredentials = z.strictObject({
  username: z.string().regex(/^oma_connect_[a-f0-9]{32}$/), api_token: z.string().regex(/^[A-Za-z0-9]{48}$/),
});

/** Private Workspace authority: all failures and older workers without the route deny removal. */
export function workspaceRemovalGuard(port: number, workspaceKey: string) {
  return async (target: DeploymentTarget) => {
    if (!DeploymentId.safeParse(target.deployment_id).success) throw new AppBridgeError('workspace');
    let campaigns: unknown[] | undefined;
    try {
      // Deployment UUIDs are unique across homes. The app manager rechecks the full
      // instance/app/deployment tuple under lock before asking Workspace about usage.
      const response = await loopbackRequest(`http://127.0.0.1:${port}/workspace/app-deployments/${target.deployment_id}/usage`, {
        headers: { Authorization: `Bearer ${workspaceKey}` }, signal: AbortSignal.timeout(3_000),
      });
      if (response.ok) {
        const data: unknown = await response.json();
        if (data && typeof data === 'object' && 'campaigns' in data && Array.isArray(data.campaigns)) campaigns = data.campaigns;
      }
    } catch { /* a missing/malformed/unavailable lookup may never clear the guard */ }
    if (!campaigns) throw new AppBridgeError('workspace');
    if (campaigns.length) throw new AppBridgeError('bound');
  };
}

/** Only fixed, operator-safe sentences reach the Console; the operation history keeps the details. */
function brandError(error: unknown) {
  if (error instanceof AppBridgeError) return error;
  if (error instanceof OmaError) {
    switch (error.code) {
      case 'WORDPRESS_BRAND_INVALID': return new AppBridgeError('brandInvalid', `The brand design is invalid. ${error.message}`);
      case 'WORDPRESS_BRAND_UNSUPPORTED': case 'APP_NOT_FOUND': return new AppBridgeError('brandUnsupported');
      case 'WORDPRESS_TARGET_CHANGED': return new AppBridgeError('stale');
      case 'WORDPRESS_PROVISION_UNAVAILABLE': case 'HOOK_SERVICE_NOT_RUNNING': return new AppBridgeError('appNotRunning');
      case 'HOOK_FAILED': return new AppBridgeError('brandRejected');
      case 'LOCK_HELD': return new AppBridgeError('busy');
    }
  }
  return new AppBridgeError('unavailable');
}

export function createNativeAppBackend(home: string, guard: (target: DeploymentTarget) => Promise<void>, docker?: DockerOptions): AppManagerBackend {
  const context = () => new Context({
    ...docker, home, quiet: true, lockTimeout: '5', timeout: '45', imagePullTimeoutMs: 10 * 60_000,
  });
  // The supervisor migrates before serving inventory; a read never initiates a migration.
  const ready = Promise.resolve().then(async () => {
    const ctx = context();
    checkManagerHome(ctx);
    await migrateDeployments(ctx);
  }).then(() => true, () => false);
  const ensureReady = async () => { if (!(await ready)) throw new AppBridgeError('unavailable'); };
  const ops = createAppOperations(context, guard);
  return {
    async inventory() {
      await ensureReady();
      const ctx = context();
      checkManagerHome(ctx);
      const result = await inventory(ctx);
      if (result.initialized) await catalogMetadata(ctx.p('catalog'));
      return result;
    },
    async preview(request) { await ensureReady(); return ops.preview(request); },
    async execute(request, plan, report) { await ensureReady(); await ops.execute(request, plan, report); },
    config: {
      async read(id) { await ensureReady(); return ops.readConfig(id); },
      async change(id, input) { await ensureReady(); return ops.changeConfig(id, input); },
    },
    domains: {
      async list(id) { await ensureReady(); return ops.listDomains(id); },
      async change(id, input) { await ensureReady(); return ops.changeDomains(id, input); },
    },
    wordpressBrand: {
      async apply(input) {
        await ensureReady();
        const ctx = context();
        checkManagerHome(ctx);
        try { return await applyWordPressBrand(ctx, input); }
        catch (error) { throw brandError(error); }
      },
    },
    credentialAdapters: {
      ghost: defineCredentialAdapter('ghost', ghostCredentialSchema, async target => {
        await ensureReady();
        const ctx = context();
        checkManagerHome(ctx);
        try { return await provisionGhost(ctx, target); }
        catch (error) {
          if (error instanceof OmaError && error.code === 'GHOST_TARGET_CHANGED') throw new AppBridgeError('stale');
          if (error instanceof OmaError && error.code === 'GHOST_SETUP_REQUIRED') throw new AppBridgeError('appSetup');
          if (error instanceof OmaError && error.code === 'LOCK_HELD') throw new AppBridgeError('busy');
          throw new AppBridgeError('unavailable');
        }
      }),
      listmonk: defineCredentialAdapter('listmonk', listmonkCredentials, async target => {
        await ensureReady();
        const ctx = context();
        checkManagerHome(ctx);
        try { return await provisionListmonk(ctx, target); }
        catch (error) {
          if (error instanceof OmaError && error.code === 'LISTMONK_TARGET_CHANGED') throw new AppBridgeError('stale');
          if (error instanceof OmaError && error.code === 'LISTMONK_SETUP_REQUIRED') throw new AppBridgeError('appSetup');
          throw new AppBridgeError('unavailable');
        }
      }),
      // The private MCP endpoint and bearer of the installed OpenScreen deployment.
      openscreen: defineCredentialAdapter('openscreen', openScreenEndpointSchema, async target => {
        await ensureReady();
        const ctx = context();
        checkManagerHome(ctx);
        try { return await provisionOpenScreen(ctx, target); }
        catch (error) {
          if (error instanceof OmaError && error.code === 'OPENSCREEN_TARGET_CHANGED') throw new AppBridgeError('stale');
          throw new AppBridgeError('unavailable');
        }
      }),
      // The admin API key generated for the installed Shlink deployment.
      shlink: defineCredentialAdapter('shlink', shlinkCredentialSchema, async target => {
        await ensureReady();
        const ctx = context();
        checkManagerHome(ctx);
        try { return await provisionShlink(ctx, target); }
        catch (error) {
          if (error instanceof OmaError && error.code === 'SHLINK_TARGET_CHANGED') throw new AppBridgeError('stale');
          throw new AppBridgeError('unavailable');
        }
      }),
      wordpress: defineCredentialAdapter('wordpress', wordpressCredentialSchema, async target => {
        await ensureReady();
        const ctx = context();
        checkManagerHome(ctx);
        try { return await provisionWordPress(ctx, target); }
        catch (error) {
          if (error instanceof OmaError && error.code === 'WORDPRESS_TARGET_CHANGED') throw new AppBridgeError('stale');
          if (error instanceof OmaError && error.code === 'LOCK_HELD') throw new AppBridgeError('busy');
          throw new AppBridgeError('unavailable');
        }
      }),
    },
  };
}

export function startNativeAppManager({ oma, ports, credentials, camofox, consoleDomain, hosting, maintenance, docker, incidents, recoverIncident }: {
  oma: string; ports: { appManager: number; workspace: number };
  credentials: { operatorKey: string; inventoryKey: string; workspaceKey: string; provisionKey?: string; incidentKey?: string; recoveryKey?: string };
  camofox?: CamofoxControl;
  consoleDomain?: ConsoleDomainControl;
  hosting?: Parameters<typeof serveHostAppManager>[0]['hosting'];
  maintenance?: MaintenanceControl;
  docker?: DockerOptions;
  incidents?: IncidentReader;
  recoverIncident?: NonNullable<Parameters<typeof serveHostAppManager>[0]['incidentRecovery']>['recover'];
}) {
  const { operatorKey, inventoryKey, workspaceKey, provisionKey, incidentKey, recoveryKey } = credentials;
  if (provisionKey === workspaceKey || recoveryKey === workspaceKey) throw new Error('App-manager credential audiences must use different keys.');
  const adapter = createNativeAppBackend(join(oma, 'catalog-apps'), workspaceRemovalGuard(ports.workspace, workspaceKey), docker);
  try { return serveHostAppManager({ port: ports.appManager, operatorKey, inventoryKey, provisionKey, adapter, camofox, consoleDomain, hosting, maintenance,
    consolePolicy: () => readConsoleEditPolicy(oma),
    incidentReader: incidents && incidentKey ? { key: incidentKey, journal: incidents } : undefined,
    incidentRecovery: recoverIncident && recoveryKey ? { key: recoveryKey, recover: recoverIncident } : undefined }); }
  catch { throw new Error(`Could not start the host app manager on loopback port ${ports.appManager}.`); }
}
