import { z } from 'zod';
import type { Context } from './core/context';
import { EXIT, OmaError } from './core/errors';
import { path, readEnv } from './core/fs';
import { containers } from './docker';
import { DeploymentId } from './schemas';

const targetSchema = z.strictObject({
  instance_id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  app_id: z.literal('shlink'),
  deployment_id: DeploymentId,
});
export type ShlinkTarget = z.infer<typeof targetSchema>;
/** The admin API key generated for this deployment at install, for Workspace's private credential store only. */
export const shlinkCredentialSchema = z.strictObject({ api_key: z.string().regex(/^[A-Za-z0-9_-]{64}$/) });
export type ShlinkCredentials = z.infer<typeof shlinkCredentialSchema>;

const stale = () => new OmaError('SHLINK_TARGET_CHANGED', 'The selected Shlink deployment changed', EXIT.PRECONDITION);
const unavailable = () => new OmaError('SHLINK_PROVISION_UNAVAILABLE', 'Shlink is not running and healthy', EXIT.PRECONDITION,
  'Start Shlink in Apps, wait until it is healthy, then retry Connect.');

/**
 * Owner-only host adapter: hand Workspace the API key generated for exactly this deployment.
 * Issues nothing new; Shlink created the key on first start. Never expose the result elsewhere.
 */
export async function provisionShlink(ctx: Context, input: ShlinkTarget): Promise<ShlinkCredentials> {
  const parsed = targetSchema.safeParse(input);
  if (!parsed.success) throw stale();
  const target = parsed.data;
  if ((await ctx.config()).instance_id !== target.instance_id) throw stale();
  const app = await ctx.appOrNull('shlink');
  if (!app || app.deployment_id !== target.deployment_id) throw stale();
  if (app.manifest.id !== 'shlink' || app.manifest.main_service !== 'shlink' || app.desired_state !== 'running' || app.state !== 'running')
    throw unavailable();
  const rows = (await containers(ctx, 'shlink')).filter((row) => !row.Labels?.includes('com.docker.compose.oneoff=True'));
  for (const service of ['shlink', 'db']) {
    const current = rows.filter((row) => row.Service === service);
    if (current.length !== 1 || current[0].State !== 'running' || current[0].Health !== 'healthy') throw unavailable();
  }
  const env = await readEnv(path.join(ctx.appDir('shlink'), '.env'));
  const result = shlinkCredentialSchema.safeParse({ api_key: env.SHLINK_API_KEY ?? '' });
  if (!result.success) throw unavailable();
  return result.data;
}
