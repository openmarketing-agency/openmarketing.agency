import { join } from 'node:path';
import type { DockerOptions } from './app-manager/core/context';
import { tunnelConsoleUrl } from './managed-tunnel-command';
import { prepareOwnConnector } from './managed-tunnel-connector';
import { isolatedTunnelOrigin } from './managed-tunnel-peer';

export function planOwnTunnel(consoleUrl: string) {
  return { consoleUrl: tunnelConsoleUrl(consoleUrl).origin, origin: isolatedTunnelOrigin };
}

/** Caller holds the Hosting operation lock and has verified the private Console owner.
 * Staging cannot start Cloudflare. Apply separately through the durable Hosting worker. */
export async function stageOwnTunnel(directory: string, input: { consoleUrl: string; connectorToken: string },
  { docker }: { docker: DockerOptions }) {
  const plan = planOwnTunnel(input.consoleUrl);
  const peer = await prepareOwnConnector(join(directory, '.oma'), docker, plan.consoleUrl, input.connectorToken);
  return { ...plan, peer };
}