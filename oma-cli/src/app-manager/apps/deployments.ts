import { randomInt, randomUUID } from 'node:crypto';
import type { Context } from '../core/context';
import { json, writeJson } from '../core/fs';
import type { InstalledApp } from '../schemas';

const adjectives = ['bright', 'calm', 'clear', 'gentle', 'golden', 'quiet', 'silver', 'steady'];
const nouns = ['aspen', 'cedar', 'grove', 'harbor', 'juniper', 'meadow', 'willow', 'wren'];

export type DeploymentIdentity = { deployment_id: string; deployment_name: string };
export const nameKey = (name: string) => name.normalize('NFKC').toLowerCase();

// Call while holding the manager lock; this only allocates a label, not a route or resource name.
export function deploymentIdentity(apps: InstalledApp[], target?: InstalledApp): DeploymentIdentity {
  const used = new Set(apps.flatMap((app) => app.deployment_name ? [nameKey(app.deployment_name)] : []));
  const base = (index: number) => `${adjectives[Math.floor(index / nouns.length)]}-${nouns[index % nouns.length]}`;
  const count = adjectives.length * nouns.length;
  const first = randomInt(count);
  let name = target?.deployment_name;
  if (!name) {
    for (let offset = 0; offset < count; offset++) {
      const candidate = base((first + offset) % count);
      if (!used.has(candidate)) { name = candidate; break; }
    }
    if (!name) {
      const prefix = base(first);
      let suffix = 2;
      while (used.has(`${prefix}-${suffix}`)) suffix++;
      name = `${prefix}-${suffix}`;
    }
  }
  return { deployment_id: target?.deployment_id ?? randomUUID(), deployment_name: name };
}

// Change only deployment metadata, leaving timestamps, legacy fields and configuration intact.
export async function saveDeployment(ctx: Context, id: string, identity: DeploymentIdentity) {
  const file = ctx.p('apps', id, 'app.lock.json');
  await writeJson(file, { ...await json(file), ...identity });
}
