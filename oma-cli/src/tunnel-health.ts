// Liveness of a tunnel that OMA is supposed to run. Public reachability is
// checked first with ordinary HTTPS requests: a response carrying OMA's public
// identity proves the edge reaches this origin. A Cloudflare error page (530,
// 1033) never carries it. Only when nothing answers does the (container-backed)
// connector check run.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readManagedConnectorState } from './managed-tunnel-peer';
import { publicIdentityHeader } from './public-access-check';

export type TunnelSample =
  | { expected: false }
  /** reachable is undefined when no public address carries a provable identity. */
  | { expected: true; connector: 'ready' | 'not-ready'; reachable?: boolean };
export type PublicProbe = { origin: string; identity: string };
type FetchProbe = (url: string, options: RequestInit) => Promise<Response>;

async function answers({ origin, identity }: PublicProbe, signal: AbortSignal, fetchProbe: FetchProbe) {
  try {
    const response = await fetchProbe(`${origin}/`, { method: 'GET', redirect: 'manual', cache: 'no-store',
      signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]) });
    await response.body?.cancel().catch(() => {});
    return response.headers.get(publicIdentityHeader) === identity;
  } catch { return false; }
}

/** The installed Console public route identity, if its route is published with one. */
export async function consolePublicProbe(oma: string, consoleUrl: string): Promise<PublicProbe | undefined> {
  const url = URL.parse(consoleUrl);
  if (url?.protocol !== 'https:') return;
  try {
    const { host, public_identity: identity } = JSON.parse(await readFile(join(oma, 'catalog-apps', 'system', 'traefik', 'console-host.json'), 'utf8'));
    if (host === url.hostname && typeof identity === 'string' && /^[a-f0-9]{64}$/.test(identity)) return { origin: url.origin, identity };
  } catch { /* No published Console identity to prove. */ }
}

export async function readTunnelHealth({ oma, signal, probes, connectorReady, fetchProbe = fetch }: {
  oma: string; signal: AbortSignal; probes(): Promise<PublicProbe[]>; connectorReady(): Promise<boolean>; fetchProbe?: FetchProbe;
}): Promise<TunnelSample> {
  if (!readManagedConnectorState(oma)?.enabled) return { expected: false };
  const targets = await probes();
  for (const target of targets) {
    if (signal.aborted) break;
    if (await answers(target, signal, fetchProbe)) return { expected: true, connector: 'ready', reachable: true };
  }
  signal.throwIfAborted();
  const connector = await connectorReady() ? 'ready' : 'not-ready';
  return { expected: true, connector, ...(targets.length ? { reachable: false } : {}) };
}
