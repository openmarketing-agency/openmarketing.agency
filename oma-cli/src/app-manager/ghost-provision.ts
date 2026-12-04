import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { AppCredentialTarget } from '../host-app-manager';
import type { Context } from './core/context';
import { OmaError } from './core/errors';
import { now } from './core/fs';
import { acquireLock } from './core/lock';
import { composeArgs, containers, spawnDocker } from './docker';

export const ghostCredentialSchema = z.strictObject({
  admin_api_key: z.string().regex(/^[a-f0-9]{24}:[a-f0-9]{64}$/),
});
type GhostCredentials = z.infer<typeof ghostCredentialSchema>;
const unavailable = () => new OmaError('GHOST_PROVISION_UNAVAILABLE', 'Ghost credential provisioning is unavailable');
const stale = () => new OmaError('GHOST_TARGET_CHANGED', 'The selected Ghost deployment changed');

export async function provisionGhost(ctx: Context, target: AppCredentialTarget<'ghost'>): Promise<GhostCredentials> {
  const release = await acquireLock(ctx.home, {
    pid: process.pid, opId: randomUUID(), command: 'ghost-provision', started_at: now(),
  }, Number(ctx.opts.lockTimeout ?? 5) * 1000);
  const provision = async () => {
    if ((await ctx.config()).instance_id !== target.instance_id) throw stale();
    const app = await ctx.appOrNull('ghost');
    if (!app || app.deployment_id !== target.deployment_id) throw stale();
    if (app.manifest.id !== 'ghost' || app.manifest.main_service !== 'ghost' ||
        app.desired_state !== 'running' || app.state !== 'running') throw unavailable();
    const rows = (await containers(ctx, 'ghost')).filter(row => !row.Labels?.includes('com.docker.compose.oneoff=True'));
    for (const service of ['ghost', 'db']) {
      const matches = rows.filter(row => row.Service === service);
      if (matches.length !== 1 || matches[0].State !== 'running' || matches[0].Health !== 'healthy') throw unavailable();
    }

    const args = await composeArgs(ctx, 'ghost');
    const slot = createHash('sha256').update(target.instance_id).digest('hex').slice(0, 32);
    const child = spawnDocker(ctx, [...args, 'exec', '-T', '--user', 'node', '--workdir', '/var/lib/ghost/current',
      'ghost', 'node', '-e', integrationRecipe, slot, target.deployment_id], {
      cwd: ctx.appDir('ghost'), stdin: 'ignore', stdout: 'pipe', stderr: 'ignore', timeout: 15_000,
    });
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for await (const chunk of child.stdout) {
        size += chunk.length;
        if (size > 512) throw unavailable();
        chunks.push(chunk);
      }
      if (await child.exited !== 0) throw unavailable();
      const result: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (result === 'setup') throw new OmaError('GHOST_SETUP_REQUIRED', 'Complete Ghost owner signup before connecting');
      const credentials = ghostCredentialSchema.safeParse(result);
      if (!credentials.success) throw unavailable();
      return credentials.data;
    } finally {
      if (child.exitCode === null) child.kill('SIGKILL');
      await child.exited;
    }
  };
  try { return await release.run(provision); }
  catch (error) {
    if (error instanceof OmaError && ['GHOST_TARGET_CHANGED', 'GHOST_SETUP_REQUIRED'].includes(error.code)) throw error;
    throw unavailable();
  } finally { await release(); }
}

// The host owns the managed container. Use the pinned Ghost model (including its own
// key generation, role and lifecycle hooks) after the owner has completed signup.
const integrationRecipe = String.raw`
const [slot, deployment] = process.argv.slice(1);
if (require('./package.json').version !== '6.78.0' ||
    !/^[a-f0-9]{32}$/.test(slot) || !/^[a-f0-9-]{36}$/.test(deployment)) process.exit(1);
const { Integration, User } = require('./core/server/models');
const db = require('./core/server/data/db/connection');
const slug = 'oma-publishing-' + slot;
const name = 'OMA Publishing (' + slot + ')';
const description = 'Managed by OMA for deployment ' + deployment;
const context = { internal: true };

async function issue() {
  if (!await User.isSetup({ context })) return 'setup';
  return Integration.transaction(async transacting => {
    const options = { context, transacting };
    let integration = await Integration.findOne({ slug }, { ...options, withRelated: ['api_keys', 'webhooks'] });
    if (integration) {
      if (integration.get('name') !== name || integration.get('type') !== 'custom' ||
          !/^Managed by OMA for deployment [a-f0-9-]{36}$/.test(integration.get('description')) ||
          integration.related('webhooks').length) throw new Error();
      if (integration.get('description') !== description) {
        // A replacement can reuse the same database. Revoke the previous deployment's key.
        await Integration.destroy({ ...options, id: integration.id, require: true });
        integration = null;
      }
    }
    if (!integration) {
      integration = await Integration.add({ name, slug, description, api_keys: [{ type: 'admin' }] }, options);
      if (integration.get('slug') !== slug) throw new Error();
    }
    const keys = integration.related('api_keys').models;
    if (keys.length !== 1 || keys[0].get('type') !== 'admin') throw new Error();
    const key = keys[0].id + ':' + keys[0].get('secret');
    if (!/^[a-f0-9]{24}:[a-f0-9]{64}$/.test(key)) throw new Error();
    return { admin_api_key: key };
  });
}
issue().then(result => process.stdout.write(JSON.stringify(result))).catch(() => { process.exitCode = 1; })
  .finally(() => db.destroy());
`;
