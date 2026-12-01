import { z } from 'zod';
import type { Context } from './core/context';
import { EXIT, OmaError } from './core/errors';
import { path, readEnv } from './core/fs';
import { containers } from './docker';
import { privateRouteUrl } from './routing';
import { DeploymentId } from './schemas';

const targetSchema = z.strictObject({
  instance_id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  app_id: z.literal('openscreen'),
  deployment_id: DeploymentId,
});
export type OpenScreenTarget = z.infer<typeof targetSchema>;
/** The private MCP endpoint and its bearer, for Workspace's managed-MCP record only. */
export const openScreenEndpointSchema = z.strictObject({
  url: z.string().regex(/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/openscreen\/mcp$/),
  authorization: z.string().regex(/^Bearer [A-Za-z0-9_-]{64}$/),
});
export type OpenScreenEndpoint = z.infer<typeof openScreenEndpointSchema>;

const stale = () => new OmaError('OPENSCREEN_TARGET_CHANGED', 'The selected OpenScreen deployment changed', EXIT.PRECONDITION);
const unavailable = () => new OmaError('OPENSCREEN_PROVISION_UNAVAILABLE', 'OpenScreen is not running and healthy', EXIT.PRECONDITION,
  'Start OpenScreen in Apps, wait until it is healthy, then retry Connect.');

/**
 * Owner-only host adapter: hand Workspace the loopback MCP endpoint of exactly this deployment and
 * the bearer generated for it at install. Issues nothing new. Never expose the result elsewhere.
 */
export async function provisionOpenScreen(ctx: Context, input: OpenScreenTarget): Promise<OpenScreenEndpoint> {
  const parsed = targetSchema.safeParse(input);
  if (!parsed.success) throw stale();
  const target = parsed.data;
  const config = await ctx.config();
  if (config.instance_id !== target.instance_id) throw stale();
  const app = await ctx.appOrNull('openscreen');
  if (!app || app.deployment_id !== target.deployment_id) throw stale();
  const route = app.manifest.routes[0];
  if (app.manifest.id !== 'openscreen' || !route?.private || app.desired_state !== 'running' || app.state !== 'running')
    throw unavailable();
  const rows = (await containers(ctx, 'openscreen')).filter((row) => !row.Labels?.includes('com.docker.compose.oneoff=True'));
  const main = rows.filter((row) => row.Service === 'openscreen');
  if (main.length !== 1 || main[0].State !== 'running' || main[0].Health !== 'healthy') throw unavailable();
  const env = await readEnv(path.join(ctx.appDir('openscreen'), '.env'));
  const result = openScreenEndpointSchema.safeParse({
    url: `${privateRouteUrl(config, 'openscreen')}/mcp`,
    authorization: `Bearer ${env.OPENSCREEN_API_KEY ?? ''}`,
  });
  if (!result.success) throw unavailable();
  return result.data;
}
