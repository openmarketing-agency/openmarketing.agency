import { randomUUID } from 'node:crypto';
import type { Context } from '../core/context';
import { json, writeJson } from '../core/fs';
import type { InstalledApp } from '../schemas';

// Call under the manager lock. Backfill only the ID; preserve the old lock's other fields.
export async function ensureDeploymentId(ctx: Context, app: InstalledApp): Promise<string> {
  if (app.deployment_id) return app.deployment_id;
  const deployment_id = randomUUID();
  const file = ctx.p('apps', app.id, 'app.lock.json');
  await writeJson(file, { ...await json(file), deployment_id });
  return deployment_id;
}