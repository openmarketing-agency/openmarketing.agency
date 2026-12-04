import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

export const peerPattern = /^10\.(?:0|[1-9]\d?|1\d{2}|2[0-4]\d|25[0-5])\.(?:0|[1-9]\d?|1\d{2}|2[0-4]\d|25[0-5])\.10$/;
export const enrolledTunnelEntry = 'oma-tunnel';
export const enrolledTunnelPort = 8093;
export const enrolledTunnelRouter = 'oma-enrolled-console';
export const tunnelOriginHost = 'oma-tunnel-origin';
export const isolatedTunnelOrigin = `http://${tunnelOriginHost}:${enrolledTunnelPort}`;
export const dockerId = z.string().regex(/^[a-f0-9]{64}$/);
export const instance = z.object({ id: dockerId, started: z.iso.datetime({ precision: null }) });
const httpsOrigin = z.string().max(2048).refine(value => URL.parse(value)?.origin === value && value.startsWith('https://'));
const proof = z.object({ connector: instance, traefik: instance, network: dockerId, consoleUrl: httpsOrigin.optional(),
  namespace: instance.optional(), originIp: z.ipv4().optional() });
const stateFields = { version: z.literal(1), owner: z.uuid(), enabled: z.boolean(),
  peer: z.string().regex(peerPattern).optional(), proof: proof.optional() };
const stateSchema = z.discriminatedUnion('mode', [
  z.object({ ...stateFields, mode: z.literal('legacy').optional() }),
  z.object({ ...stateFields, mode: z.literal('cloud'), installationId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
    provisioningUrl: httpsOrigin, consoleUrl: httpsOrigin.optional() }),
  z.object({ ...stateFields, mode: z.literal('own'), consoleUrl: httpsOrigin.optional(),
    activation: z.enum(['preparing', 'connected', 'staged', 'active', 'disabled']), connectFirst: z.literal(true).optional(),
    edgeProof: z.object({ connector: instance, namespace: instance, network: dockerId }).optional() }),
]).refine(state => (!state.enabled || !!state.peer) && (state.mode !== 'own' || (
  state.enabled === (state.activation === 'active') &&
  (!!state.consoleUrl || !!state.connectFirst && state.activation !== 'active' && state.activation !== 'staged') &&
  (state.activation !== 'connected' || !!state.connectFirst) &&
  (!state.edgeProof || state.activation === 'connected'))));
export type ManagedConnectorState = z.output<typeof stateSchema>;

export const managedConnectorHome = (oma: string) => join(oma, 'managed-tunnel');
export const managedConnectorStatePath = (oma: string) => join(managedConnectorHome(oma), 'connector.json');

function protectedDirectory(path: string, forbiddenMode: number) {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (!entry) return false;
  if (!entry.isDirectory() || entry.uid !== process.geteuid?.() || (entry.mode & forbiddenMode)) {
    throw new Error('Unsafe managed connector state.');
  }
  return true;
}

export function readManagedConnectorState(oma: string): ManagedConnectorState | undefined {
  if (!protectedDirectory(oma, 0o022) || !protectedDirectory(managedConnectorHome(oma), 0o077)) return undefined;
  let fd: number;
  try { fd = openSync(managedConnectorStatePath(oma), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new Error('Unsafe managed connector state.');
  }
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.uid !== process.geteuid?.() || info.nlink !== 1 || (info.mode & 0o077) || info.size > 64 * 1024) {
      throw new Error('Unsafe managed connector state.');
    }
    const bytes = Buffer.alloc(info.size + 1);
    const length = readSync(fd, bytes, 0, bytes.length, 0);
    if (length !== info.size) throw new Error('Managed connector state changed while reading it.');
    try { return stateSchema.parse(JSON.parse(bytes.toString('utf8', 0, length))); }
    catch { throw new Error('Invalid managed connector state.'); }
  } finally { closeSync(fd); }
}

/** The reservation survives disable so local setup/recovery can still render tunnel mode. */
export function readManagedTunnelPeer(oma: string): string | undefined {
  return readManagedConnectorState(oma)?.peer;
}