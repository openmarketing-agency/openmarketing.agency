import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Context, type DockerOptions } from './app-manager/core/context';
import { exists, now } from './app-manager/core/fs';
import { acquireLock } from './app-manager/core/lock';
import { compose, up } from './app-manager/docker';
import type { InstalledApp } from './app-manager/schemas';
import { stopQuickTunnel } from './app-manager/tunnel';
import { checkManagerHome } from './native-app-operations';

export const catalogConfigured = (oma: string) => exists(join(oma, 'catalog-apps', 'omactl.yml'));

function startOrder(apps: InstalledApp[]) {
  const enabled = new Map(apps.filter(app => app.desired_state === 'running').map(app => [app.id, app]));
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
export async function syncCatalogRuntime(oma: string, action: 'start' | 'stop', docker?: DockerOptions, signal?: AbortSignal) {
  if (!(await catalogConfigured(oma))) return;
  const ctx = new Context({ ...docker, home: join(oma, 'catalog-apps'), quiet: true, timeout: '25' });
  checkManagerHome(ctx);
  const release = await acquireLock(ctx.home, {
    pid: process.pid, opId: randomUUID(), command: `stack-${action}`, started_at: now(),
  }, 5_000);
  try {
    const apps = await ctx.apps();
    if (action === 'start') {
      for (const id of startOrder(apps)) {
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
