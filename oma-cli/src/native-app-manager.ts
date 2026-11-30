import { join } from 'node:path';
import { Context } from './app-manager/core/context';
import { inventory, migrateDeployments, type DeploymentTarget } from './app-manager/workspace-apps';
import { AppBridgeError, serveHostAppManager, type AppManagerBackend, type CamofoxControl } from './host-app-manager';
import { loopbackRequest } from './native-agent';
import { checkManagerHome, createAppOperations } from './native-app-operations';
import { catalogMetadata } from './app-manager/catalog';
import { DeploymentId } from './app-manager/schemas';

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

export function createNativeAppBackend(home: string, guard: (target: DeploymentTarget) => Promise<void>): AppManagerBackend {
  const context = () => new Context({ home, quiet: true, lockTimeout: '5', timeout: '45' });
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
    async execute(request, plan) { await ensureReady(); await ops.execute(request, plan); },
  };
}

export function startNativeAppManager({ oma, ports, credentials, camofox }: {
  oma: string; ports: { appManager: number; workspace: number };
  credentials: { operatorKey: string; inventoryKey: string; workspaceKey: string };
  camofox?: CamofoxControl;
}) {
  const { operatorKey, inventoryKey, workspaceKey } = credentials;
  const adapter = createNativeAppBackend(join(oma, 'catalog-apps'), workspaceRemovalGuard(ports.workspace, workspaceKey));
  try { return serveHostAppManager({ port: ports.appManager, operatorKey, inventoryKey, adapter, camofox }); }
  catch { throw new Error(`Could not start the host app manager on loopback port ${ports.appManager}.`); }
}
