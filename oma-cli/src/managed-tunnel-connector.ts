import { randomBytes, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { z } from 'zod';
import { Context, type DockerOptions } from './app-manager/core/context';
import { fs, now, write, writeJson } from './app-manager/core/fs';
import { acquireLock } from './app-manager/core/lock';
import { spawnDocker } from './app-manager/docker';
import { HELPER_IMAGE } from './app-manager/docker/images';
import { CLOUDFLARED_IMAGE } from './app-manager/tunnel';
import { readHostingConnectorToken, readHostingEnrollment } from './hosting-enrollment';
import { dockerId, enrolledTunnelEntry, enrolledTunnelPort, enrolledTunnelRouter, instance, isolatedTunnelOrigin, managedConnectorHome, managedConnectorStatePath, peerPattern, readManagedConnectorState, tunnelOriginHost as originHost, type ManagedConnectorState as State } from './managed-tunnel-peer';
import { resolveNativeSettings, type NativeSettings } from './native-compose';
import { consoleOrigin } from './native-console-origin';
import { readOperatorConfig } from './operator-config';

const origin = `http://${originHost}:80`;
const enrolledOrigin = isolatedTunnelOrigin;
const tokenMount = '/run/oma-cloudflared-token';
const readiness = 'http://127.0.0.1:49312/ready';
const ownerLabel = 'oma.managed-tunnel.owner';
const FIREWALL_IMAGE = 'docker:29.5.2-dind@sha256:6b9cd914eb9c6b342c040a49a27a5eb3804453bae6ecc90f7ff96133595a95e8';
const tokenPattern = /^[A-Za-z0-9_+/=-]{1,16384}$/;
type Status = { state: 'ready' | 'connected' | 'disabled' | 'missing' | 'starting' | 'degraded'; peer?: string; origin?: string };

function installation(oma: string, docker?: DockerOptions) {
  const ctx = new Context({ ...docker, home: join(oma, 'catalog-apps') });
  const home = managedConnectorHome(oma);
  return { oma, ctx, home, token: join(home, 'connector-token'), state: managedConnectorStatePath(oma),
    network: `oma-${ctx.namespace}-tunnel-origin`, egress: `oma-${ctx.namespace}-tunnel-egress`,
    container: `oma-${ctx.namespace}-cloudflared`, namespace: `oma-${ctx.namespace}-cloudflared-net` };
}
type Installation = ReturnType<typeof installation>;

async function checkedEntry(path: string, type: 'directory' | 'file', forbiddenMode: number) {
  const entry = await fs.lstat(path).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  if (entry && (!(type === 'directory' ? entry.isDirectory() : entry.isFile()) ||
    entry.uid !== process.geteuid?.() || !!(entry.mode & forbiddenMode) || (type === 'file' && entry.nlink !== 1))) {
    throw new Error('Unsafe managed connector state.');
  }
  return !!entry;
}
async function checkHome(local: Installation) {
  if (!await checkedEntry(local.oma, 'directory', 0o022)) return false;
  return checkedEntry(local.home, 'directory', 0o077);
}
const readState = (local: Installation) => readManagedConnectorState(local.oma);
async function syncEntry(path: string, flags = 0) {
  const fd = await fs.open(path, constants.O_RDONLY | constants.O_NOFOLLOW | flags);
  try { await fd.sync(); } finally { await fd.close(); }
}
async function syncOwnFile(local: Installation, path: string) {
  await syncEntry(path);
  await syncEntry(local.home, constants.O_DIRECTORY);
}
async function saveState(local: Installation, state: State) {
  await writeJson(local.state, state, 0o600);
  if (state.mode === 'own') await syncOwnFile(local, local.state);
}

async function locked<T>(local: Installation, command: string, run: () => Promise<T>) {
  for (const suffix of ['state', 'state/lock']) await checkedEntry(join(local.home, suffix), 'directory', 0o077);
  const release = await acquireLock(local.home, { pid: process.pid, opId: randomUUID(), command, started_at: now() }, 5_000);
  try { return await release.run(run); } finally { await release(); }
}

// Never render Docker responses or cloudflared output in diagnostics. Capture both
// streams for Docker inspect/discovery and Traefik's structured access logs only.
async function command(local: Installation, args: string[], signal?: AbortSignal, timeout = 4_000) {
  signal?.throwIfAborted();
  try {
    const child = spawnDocker(local.ctx, args, { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout, signal, killSignal: 'SIGKILL' });
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    signal?.throwIfAborted();
    return { code, stdout, stderr };
  } catch {
    signal?.throwIfAborted();
    throw new Error('Could not run Docker for the managed connector.');
  }
}
async function requireCommand(local: Installation, args: string[], message: string, signal?: AbortSignal, timeout?: number) {
  const result = await command(local, args, signal, timeout);
  if (result.code !== 0) throw new Error(message);
  return result.stdout;
}
async function inspect(local: Installation, resource: 'network' | 'container', target: string, signal?: AbortSignal) {
  const result = await command(local, [resource, 'inspect', target], signal);
  if (result.code !== 0) {
    if (new RegExp(`No such ${resource}|${resource} [^\\n]+ not found`, 'i').test(result.stderr)) return undefined;
    throw new Error(`Could not inspect the managed connector ${resource}.`);
  }
  try {
    const [record, extra] = JSON.parse(result.stdout);
    if (!dockerId.safeParse(record?.Id).success || extra !== undefined) throw new Error();
    return record;
  } catch { throw new Error(`Invalid Docker ${resource} inspection result.`); }
}

function ipam(peer: string) {
  const prefix = peer.slice(0, -3);
  // Keep the exact connector address out of Docker's dynamic allocator even
  // while the container is stopped. Traefik receives a dynamic low address.
  return { subnet: `${prefix}.0/28`, range: `${prefix}.0/29` };
}
async function inspectOrigin(local: Installation, state: State, signal?: AbortSignal) {
  const net = await inspect(local, 'network', local.network, signal);
  if (!net) return undefined;
  const config = net.IPAM?.Config;
  const candidate = /^([0-9.]+)\.0\/28$/.exec(config?.[0]?.Subnet ?? '')?.[1];
  const peer = `${candidate}.10`;
  if (net.Name !== local.network || net.Driver !== 'bridge' || net.Internal !== true || net.EnableIPv6 === true ||
    net.Labels?.[ownerLabel] !== state.owner || net.Labels?.['oma.managed'] !== 'true' || !peerPattern.test(peer) ||
    net.IPAM?.Driver !== 'default' || config.length !== 1 || config[0].IPRange !== ipam(peer).range || (state.peer && state.peer !== peer)) {
    throw new ConnectorOwnershipConflict();
  }
  return { net, peer };
}
async function ensureOrigin(local: Installation, state: State) {
  const existing = await inspectOrigin(local, state);
  if (existing) return existing.peer;
  for (let attempt = 0; attempt < 12; attempt++) {
    const [a, b] = randomBytes(2);
    const peer = state.peer ?? `10.${a}.${b}.10`;
    const { subnet, range } = ipam(peer);
    const result = await command(local, ['network', 'create', '--driver', 'bridge', '--internal', '--subnet', subnet,
      '--ip-range', range, '--label', 'oma.managed=true', '--label', `${ownerLabel}=${state.owner}`, local.network]);
    if (result.code === 0) {
      const created = await inspectOrigin(local, state);
      if (created?.peer === peer) return peer;
      throw new Error('Could not verify the managed connector origin network.');
    }
    if (state.peer || !/pool overlaps/i.test(result.stderr)) break;
  }
  throw new Error('Could not reserve the managed connector origin network.');
}

async function ensureImage(local: Installation, image: string, signal?: AbortSignal) {
  if ((await command(local, ['image', 'inspect', image, '--format', '{{.Id}}'], signal)).code !== 0) {
    await requireCommand(local, ['pull', image], 'Could not obtain a pinned managed connector image.', signal, 120_000);
  }
}

export class ConnectorOwnershipConflict extends Error {
  constructor() { super('An existing Docker tunnel resource does not match this installation’s connector ownership. Nothing unowned was changed. Use private host recovery to review the old tunnel resources before retrying.'); }
}

async function inspectEgress(local: Installation, state: State, signal?: AbortSignal) {
  const network = await inspect(local, 'network', local.egress, signal);
  if (network && (network.Name !== local.egress || network.Driver !== 'bridge' || network.Internal !== false
    || network.Labels?.[ownerLabel] !== state.owner || network.Labels?.['oma.managed'] !== 'true')) throw new ConnectorOwnershipConflict();
  return network;
}
async function ensureEgress(local: Installation, state: State, signal?: AbortSignal) {
  let network = await inspectEgress(local, state, signal);
  if (!network) {
    await requireCommand(local, ['network', 'create', '--driver', 'bridge', '--label', 'oma.managed=true',
      '--label', `${ownerLabel}=${state.owner}`, local.egress], 'Could not create the managed connector egress network.', signal);
    network = await inspectEgress(local, state, signal);
  }
  if (!network) throw new Error('Could not verify the managed connector egress network.');
  return network;
}

async function initializeHome(local: Installation) {
  if (!local.ctx.namespace || !await checkedEntry(local.oma, 'directory', 0o022)) throw new Error('Managed connectors require an installed OMA instance.');
  await fs.mkdir(local.home, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
  await checkHome(local);
}
async function privateToken(local: Installation, own = false) {
  const fd = await fs.open(local.token, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(error => {
    if (error.code === 'ENOENT') return;
    throw new Error('Unsafe managed connector token file.');
  });
  if (!fd) return;
  try {
    const stat = await fd.stat();
    if (!stat.isFile() || stat.uid !== process.geteuid?.() || stat.nlink !== 1 || stat.size > 16_384 ||
      (own ? (stat.mode & 0o7777) !== 0o600 : !!(stat.mode & 0o077))) throw new Error('Unsafe managed connector token file.');
    const data = Buffer.alloc(stat.size + 1);
    if ((await fd.read(data, 0, data.length, 0)).bytesRead !== stat.size) throw new Error('Managed connector token changed while reading it.');
    return data.toString('utf8', 0, stat.size);
  } finally { await fd.close(); }
}
async function prepareLocked(local: Installation, state: Exclude<State, OwnState>, token: string) {
  if (!tokenPattern.test(token)) throw new Error('Invalid managed connector token.');
  const peer = await ensureOrigin(local, state);
  await Promise.all([ensureImage(local, CLOUDFLARED_IMAGE), ensureImage(local, HELPER_IMAGE)]);
  const before = await privateToken(local);
  if (before !== token) {
    if (state.mode === 'cloud') await removeOwned(local, state);
    await write(local.token, token, 0o600);
  }
  const prepared = { ...state, enabled: true, peer, proof: before === token ? state.proof : undefined };
  await saveState(local, prepared);
  return prepared;
}

/** Prepare private local state without requiring a running ingress stack. */
export async function prepareManagedConnector(oma: string, docker: DockerOptions, token: string): Promise<{ peer: string; origin: string }> {
  if (!tokenPattern.test(token)) throw new Error('Invalid managed connector token.');
  const local = installation(oma, docker);
  await initializeHome(local);
  return locked(local, 'prepare-managed-connector', async () => {
    let state = readState(local);
    if (state?.mode === 'cloud') throw new Error('This installation already uses an enrolled connector.');
    if (state?.mode === 'own') throw new Error('This installation already uses its own tunnel connector.');
    if (!state) {
      state = { version: 1, mode: 'legacy', owner: randomUUID(), enabled: false };
      // Journal ownership before any Docker side effect so preparation is replayable.
      await saveState(local, state);
    }
    const { peer } = await prepareLocked(local, state, token);
    return { peer, origin };
  });
}

async function assertUnclaimed(oma: string) {
  for (const path of [join(oma, 'managed-tunnel.json'), join(oma, 'cloud')]) {
    const entry = await fs.lstat(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (entry) throw new Error('This installation already has tunnel management or hosting enrollment state.');
  }
}

/** Protected local ownership journal; no Cloudflare management calls or container start. */
export async function prepareOwnConnector(oma: string, docker: DockerOptions, consoleUrl: string, token: string): Promise<string> {
  if (typeof token !== 'string' || !tokenPattern.test(token)) throw new Error('Enter a valid Cloudflare tunnel connector token.');
  const local = installation(oma, docker);
  await assertUnclaimed(oma);
  await initializeHome(local);
  await syncEntry(oma, constants.O_DIRECTORY);
  return locked(local, 'prepare-own-connector', async () => {
    await assertUnclaimed(oma);
    const current = readState(local);
    if (current && current.mode !== 'own') throw new Error('Refusing to replace an existing connector.');
    const saved = await privateToken(local, true);
    if (!current && saved !== undefined) throw new Error('Refusing to replace an unowned connector credential.');
    const changed = current && (current.consoleUrl !== consoleUrl || saved !== token);
    if (current?.activation === 'active') throw new Error('Refusing to change active tunnel ownership.');
    if (changed) {
      const config = readOperatorConfig(oma);
      const settings = resolveNativeSettings(config);
      if (config.ingress?.mode === 'tunnel' || !untunneledOwnSettings(settings) ||
        identity(await inspectConnector(local, current)) || identity(await inspectNamespace(local, current))) {
        throw new Error('Tunnel ownership can change only while no tunnel is applied and the own connector is stopped.');
      }
    }
    if (current?.activation === 'staged' && !changed && current.peer && await inspectOrigin(local, current)) return current.peer;
    const state: OwnState = { version: 1, mode: 'own', owner: current?.owner ?? randomUUID(),
      enabled: false, activation: 'preparing', peer: current?.peer, consoleUrl };
    await inspectOrigin(local, state);
    // A process loss mid-replacement must not launch with a mismatched credential.
    await saveState(local, state);
    const peer = await ensureOrigin(local, state);
    if (saved !== token) {
      await write(local.token, token, 0o600);
      await syncOwnFile(local, local.token);
    }
    await saveState(local, { ...state, activation: 'staged' as const, peer });
    return peer;
  });
}

/** An origin can be staged only after a fresh check of the persisted private edge connection. */
export async function stageConnectedOwnConnector(oma: string, docker: DockerOptions, consoleUrl: string) {
  const local = installation(oma, docker);
  if (!await checkHome(local)) return;
  return locked(local, 'stage-connected-own-connector', async () => {
    await assertUnclaimed(oma);
    const state = readState(local);
    if (state?.mode !== 'own' || state.activation !== 'connected' || await privateEdgeStatus(local, state) !== 'connected') return;
    const peer = await ensureOrigin(local, state);
    await saveState(local, { ...state, consoleUrl, peer });
    return peer;
  });
}

async function inspectOwnedContainer(local: Installation, state: State, name: string, signal?: AbortSignal) {
  const container = await inspect(local, 'container', name, signal);
  if (!container) return undefined;
  if (container.Name !== `/${name}` || container.Config?.Labels?.[ownerLabel] !== state.owner ||
    container.Config.Labels['oma.managed'] !== 'true') throw new ConnectorOwnershipConflict();
  return container;
}
const inspectConnector = (local: Installation, state: State, signal?: AbortSignal) => inspectOwnedContainer(local, state, local.container, signal);
const inspectNamespace = (local: Installation, state: State, signal?: AbortSignal) => inspectOwnedContainer(local, state, local.namespace, signal);
async function removeOwned(local: Installation, state: State) {
  const container = await inspectConnector(local, state);
  const namespace = state.mode === 'own' ? await inspectNamespace(local, state) : undefined;
  if (container) {
    if (container.State?.Running) await requireCommand(local, ['stop', '--time', '-1', container.Id], 'Could not stop the owned managed connector.', undefined, 0);
    await requireCommand(local, ['rm', container.Id], 'Could not remove the stopped connector.');
  }
  // This disposable PID 1 sleep holds only a network namespace and cannot drain.
  if (namespace) await requireCommand(local, ['rm', '-f', namespace.Id], 'Could not remove the owned connector network namespace.');
}

/** Temporary shutdown preserves the desired state across installed-stack starts. */
export async function stopManagedConnector(oma: string, docker?: DockerOptions) {
  const local = installation(oma, docker);
  if (!readState(local)) return;
  await locked(local, 'stop-managed-connector', async () => {
    const state = readState(local);
    if (state) await removeOwned(local, state);
  });
}

/** Persist disable before stopping so a failed removal cannot trigger a restart. */
export async function disableManagedConnector(oma: string, docker: DockerOptions, ownOwner?: string): Promise<void> {
  const local = installation(oma, docker);
  if (!ownOwner && !readState(local)) return;
  await locked(local, 'disable-managed-connector', async () => {
    const state = readState(local);
    if (ownOwner && (state?.mode !== 'own' || state.owner !== ownOwner)) throw new ConnectorOwnershipConflict();
    if (!state) return;
    await saveState(local, state.mode === 'own' ? { ...state, enabled: false, activation: 'disabled' as const, proof: undefined, edgeProof: undefined }
      : { ...state, enabled: false, proof: undefined });
    await removeOwned(local, state);
  });
}

type Identity = z.output<typeof instance>;
function identity(container: any): Identity | undefined {
  if (!container?.State?.Running) return undefined;
  const out = instance.safeParse({ id: container.Id, started: container.State.StartedAt });
  return out.success ? out.data : undefined;
}

async function findTraefik(local: Installation, signal?: AbortSignal) {
  const project = local.ctx.appProject('traefik');
  const ids = (await requireCommand(local, ['ps', '--no-trunc', '--filter', `label=com.docker.compose.project=${project}`,
    '--filter', 'label=com.docker.compose.service=traefik', '--format', '{{.ID}}'], 'Could not locate the managed Traefik container.', signal)).trim().split('\n');
  if (ids.length !== 1 || !dockerId.safeParse(ids[0]).success) throw new Error('Exactly one running Traefik container is required for the managed connector.');
  const service = await inspect(local, 'container', ids[0], signal);
  if (!service || !identity(service) || service.Config?.Labels?.['com.docker.compose.project'] !== project
    || service.Config.Labels['com.docker.compose.service'] !== 'traefik') throw new Error('Could not verify the owned Traefik container.');
  return service;
}

function attachment(container: any, local: Installation) { return container?.NetworkSettings?.Networks?.[local.network]; }

async function networkProbe(local: Installation, containerId: string, url: string, signal?: AbortSignal, host?: string, unprivileged = false) {
  return command(local, ['run', '--rm', '--pull', 'never', '--network', `container:${containerId}`,
    ...(unprivileged ? ['--user', '65534:65534', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--read-only'] : []), HELPER_IMAGE,
    'wget', '-q', '-T', '2', '-O', '/dev/null', ...(host ? [`--header=Host: ${host}`] : []), url], signal, 4_000);
}

export function connectorPeerMatches(logs: string, path: string, expected: string, enrolled?: { host: string; routed: boolean }) {
  let matches = 0;
  for (const line of logs.split('\n')) {
    let record;
    try { record = JSON.parse(line); } catch { continue; }
    if (record?.RequestPath !== path) continue;
    if (record.RequestHost !== (enrolled?.host ?? originHost) || record.ClientHost !== expected) return false;
    if (enrolled && (record.entryPointName !== enrolledTunnelEntry ||
      (enrolled.routed ? record.RouterName !== `${enrolledTunnelRouter}@file`
        : !!record.RouterName || record.DownstreamStatus !== 404))) return false;
    matches++;
  }
  return matches === 1;
}

function proofMatches(local: Installation, state: State, connector: any, traefik: any, networkId: string, namespace?: any) {
  const a = identity(connector), b = identity(traefik), proof = state.proof;
  const n = identity(namespace);
  const traefikLink = attachment(traefik, local);
  const peer = attachment(state.mode === 'own' ? namespace : connector, local);
  return !!proof && !!a && !!b && proof.network === networkId
    && a.id === proof.connector.id && a.started === proof.connector.started
    && b.id === proof.traefik.id && b.started === proof.traefik.started
    && peer?.IPAddress === state.peer && peer?.NetworkID === networkId
    && traefikLink?.NetworkID === networkId && traefikLink.Aliases?.includes(originHost)
    && (state.mode !== 'own' || (n && n.id === proof.namespace?.id && n.started === proof.namespace.started
      && connector.HostConfig?.NetworkMode === `container:${n.id}` && traefikLink.IPAddress === proof.originIp));
}

async function permitsLegacyConnector(local: Installation, state: State, settings: NativeSettings) {
  // The control-plane intent is distinct from the token and Docker state.
  const file = join(local.oma, 'managed-tunnel.json');
  if (!await checkedEntry(file, 'file', 0o077)) return false;
  const declared = JSON.parse(await fs.readFile(file, 'utf8'));
  const peers = settings.ingress?.trustedPeers ?? [];
  return declared?.version === 1 && declared.phase !== 'disabled' && declared.consoleUrl === settings.console.OMA_APP_URL
    && settings.console.OMA_APP_URL?.startsWith('https://') && settings.console.OMA_REGISTRATION_ENABLED === 'false'
    && settings.console.OMA_COOKIE_SECURE === 'true' && settings.ingress?.listeners.tls === 'off'
    && settings.ingress.listeners.bind_address === '127.0.0.1' && peers.length === 1 && peers[0] === state.peer;
}

type CloudState = Extract<State, { mode: 'cloud' }>;
type OwnState = Extract<State, { mode: 'own' }>;
const isolated = (state: State) => state.mode === 'cloud' || state.mode === 'own';
function matchesEnrollment(local: Installation, state: CloudState) {
  const record = readHostingEnrollment(local.oma);
  return record?.installationId === state.installationId && record?.provisioningUrl === state.provisioningUrl;
}

function cloudConsoleOrigin(state: CloudState, settings: NativeSettings): URL | undefined {
  const url = consoleOrigin(settings.console.OMA_APP_URL);
  const peers = settings.ingress?.trustedPeers ?? [];
  const listeners = settings.ingress?.listeners;
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  const exactPeer = peers.length === 1 && peers[0] === state.peer;
  if (listeners?.tls === 'off' && listeners.bind_address === '127.0.0.1' && url.origin === settings.console.OMA_APP_URL) {
    // Rolling back to an applied private installation removes publication but
    // retains the previously proven Console hostname for safe retries.
    if (!settings.platformManaged && local && url.protocol === 'http:' && (!peers.length || exactPeer)) return;
    if (settings.platformManaged === true && url.protocol === 'https:' && !url.port && exactPeer &&
      url.hostname.includes('.') && !isIP(url.hostname) && !url.hostname.endsWith('.localhost') &&
      settings.console.OMA_REGISTRATION_ENABLED === 'false' && settings.console.OMA_COOKIE_SECURE === 'true' &&
      (!state.consoleUrl || state.consoleUrl === url.origin)) return url;
  }
  throw new Error('Enrolled connector denied: applied Console origin, registration, platform lock, or peer settings changed.');
}

/** Applied settings without a tunnel origin: Private only, Direct, External, or Public HTTP.
 * The connect-first edge has no origin network, so it can run beside any of them. */
function untunneledOwnSettings(settings: NativeSettings) {
  return !settings.platformManaged && !!settings.ingress && !settings.ingress.tunnel;
}

function ownConsoleOrigin(state: OwnState, settings: NativeSettings): URL | undefined {
  // Without a tunnel origin nothing is published; a listener that trusts the connector peer is still refused.
  if (untunneledOwnSettings(settings) && !settings.ingress?.trustedPeers.includes(state.peer!)) return;
  const url = consoleOrigin(settings.console.OMA_APP_URL);
  const peers = settings.ingress?.trustedPeers ?? [];
  const listeners = settings.ingress?.listeners;
  if (!settings.platformManaged && listeners?.tls === 'off' && listeners.bind_address === '127.0.0.1') {
    if (settings.ingress?.tunnel && settings.console.OMA_APP_URL === state.consoleUrl && url.origin === state.consoleUrl && !url.port &&
      url.hostname.includes('.') && !isIP(url.hostname) && !url.hostname.endsWith('.localhost') &&
      listeners.http_port && listeners.http_port !== settings.ports.console && peers.length === 1 && peers[0] === state.peer &&
      settings.console.OMA_REGISTRATION_ENABLED === 'false' && settings.console.OMA_COOKIE_SECURE === 'true') return url;
  }
  throw new Error('Own tunnel denied: applied Console origin, recovery listener, registration, or peer settings changed.');
}

// The holder owns the exact peer IP; cloudflared has no network capabilities or
// other network. Install default-drop before giving any process the token.
// Allow only the selected Traefik socket, Docker's translated embedded DNS,
// loopback readiness, and the IPv4 Cloudflare Tunnel edges (port 7844).
const installOwnFirewall = `
ip6tables -P INPUT DROP
ip6tables -P FORWARD DROP
ip6tables -P OUTPUT DROP
ip6tables -F INPUT
ip6tables -F FORWARD
ip6tables -F OUTPUT
iptables -P INPUT DROP
iptables -P FORWARD DROP
iptables -P OUTPUT DROP
iptables -F INPUT
iptables -F FORWARD
iptables -F OUTPUT
iptables -A INPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
iptables -A INPUT -i lo -s 127.0.0.0/8 -d 127.0.0.0/8 -j ACCEPT
iptables -A OUTPUT -o lo -s 127.0.0.0/8 -d 127.0.0.0/8 -m conntrack --ctstate ESTABLISHED -j ACCEPT
iptables -A OUTPUT -o lo -d 127.0.0.1 -p tcp --dport 49312 -m owner --uid-owner 65534 -j ACCEPT
if [ "$#" -ne 0 ]; then
  iptables -A OUTPUT -d "$1" -p tcp --dport ${enrolledTunnelPort} -j ACCEPT
fi
for proto in tcp udp; do
  iptables -A OUTPUT -o lo -d 127.0.0.11 -p "$proto" -m conntrack --ctorigdstport 53 -j ACCEPT
  for edge in 198.41.192.0/24 198.41.200.0/24; do
    iptables -A OUTPUT -d "$edge" -p "$proto" --dport 7844 -j ACCEPT
  done
done`;

export function ownTunnelFirewallArgs(namespace: string, originIp?: string) {
  if (!dockerId.safeParse(namespace).success || (originIp !== undefined && isIP(originIp) !== 4)) throw new Error('Invalid connector namespace or origin address.');
  return ['run', '--rm', '--pull', 'never', '--network', `container:${namespace}`, '--user', '0:0',
    '--cap-drop', 'ALL', '--cap-add', 'NET_ADMIN', '--security-opt', 'no-new-privileges', '--read-only',
    '--entrypoint', '/bin/sh', FIREWALL_IMAGE, '-ec', installOwnFirewall, 'oma-connector-firewall', ...(originIp ? [originIp] : [])];
}

async function ownNamespace(local: Installation, state: OwnState, egressId: string,
  target?: { originIp: string; network: string; peer: string }, signal?: AbortSignal) {
  await requireCommand(local, ['run', '-d', '--pull', 'never', '--name', local.namespace, '--restart', 'no',
    '--network', `name=${local.egress},gw-priority=1`, ...(target ? ['--network', `name=${local.network},ip=${target.peer}`] : []),
    '--label', 'oma.managed=true', '--label', `${ownerLabel}=${state.owner}`, '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges', '--read-only', HELPER_IMAGE, 'sleep', '2147483647'],
  'Could not start the private connector network namespace.', signal, 8_000);
  const holder = await inspectNamespace(local, state, signal);
  const namespace = identity(holder), link = attachment(holder, local);
  const networks = holder?.NetworkSettings?.Networks;
  if (!namespace || networks?.[local.egress]?.NetworkID !== egressId || Object.keys(networks).length !== (target ? 2 : 1) ||
      target && (link?.IPAddress !== target.peer || link?.NetworkID !== target.network)) {
    throw new Error('Could not verify the connector network namespace attachments.');
  }
  await requireCommand(local, ownTunnelFirewallArgs(namespace.id, target?.originIp),
  'Could not restrict the connector to the private origin and Cloudflare edge.', signal, 8_000);
  return namespace;
}

async function waitForLiveness(local: Installation, connector: string, signal?: AbortSignal, own = false) {
  const deadline = Date.now() + 20_000;
  do {
    if ((await networkProbe(local, connector, readiness, signal, undefined, own)).code === 0) return;
    await Bun.sleep(250);
  } while (Date.now() < deadline);
  throw new Error('Cloudflare did not confirm the tunnel connector is ready. Check the connector token and outbound Cloudflare connectivity, then retry.');
}

// The token file is owner-only. Root without capabilities opens it only where it owns the file or Docker maps root to
// its owner (OMA running as root, rootless Docker, Docker Desktop). A rootful daemon with OMA under another user
// denies it, so cloudflared would exit at once. Only then run the connector as the token's owner.
async function connectorUser(local: Installation, signal?: AbortSignal) {
  const uid = process.geteuid?.(), gid = process.getegid?.();
  if (uid === undefined || gid === undefined || uid === 0) return '0:0';
  const probe = await command(local, ['run', '--rm', '--pull', 'never', '--network', 'none', '--user', '0:0', '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges', '--read-only', '--mount', `type=bind,source=${local.token},target=${tokenMount},readonly`,
    HELPER_IMAGE, 'head', '-c', '0', tokenMount], signal, 8_000);
  // head exits 1 when it cannot open the file; Docker's own failures (125-127) keep the default.
  return probe.code === 1 ? `${uid}:${gid}` : '0:0';
}

async function runConnector(local: Installation, state: State, networks: string[], signal?: AbortSignal) {
  if (/[,\r\n]/.test(local.token)) throw new Error('The installation path cannot be used as a managed connector bind mount.');
  const own = state.mode === 'own';
  const user = await connectorUser(local, signal);
  await requireCommand(local, ['run', '-d', '--pull', 'never', '--name', local.container, '--restart', 'no',
    ...networks,
    '--label', 'oma.managed=true', '--label', `${ownerLabel}=${state.owner}`, '--user', user, '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges', '--read-only',
    ...(own ? ['--log-driver', 'none'] : ['--log-opt', 'max-size=5m', '--log-opt', 'max-file=2']),
    '--mount', `type=bind,source=${local.token},target=${tokenMount},readonly`,
    CLOUDFLARED_IMAGE, 'tunnel', '--no-autoupdate', '--metrics', '127.0.0.1:49312', ...(own ? ['--edge-ip-version', '4'] : []),
    'run', '--token-file', tokenMount],
  'Could not start the managed Cloudflare connector.', signal, 8_000);
  return inspectConnector(local, state, signal);
}

async function privateEdgeStatus(local: Installation, state: OwnState): Promise<Status['state']> {
  const proof = state.edgeProof;
  if (!proof || !tokenPattern.test(await privateToken(local, true) ?? '')) return 'degraded';
  const [egress, container, holder] = await Promise.all([inspectEgress(local, state), inspectConnector(local, state), inspectNamespace(local, state)]);
  const connector = identity(container), namespace = identity(holder), networks = holder?.NetworkSettings?.Networks;
  if (!egress || egress.Id !== proof.network || !connector || connector.id !== proof.connector.id || connector.started !== proof.connector.started ||
      !namespace || namespace.id !== proof.namespace.id || namespace.started !== proof.namespace.started ||
      container.HostConfig?.NetworkMode !== `container:${namespace.id}` || Object.keys(networks ?? {}).length !== 1 ||
      networks[local.egress]?.NetworkID !== egress.Id) return 'degraded';
  return (await networkProbe(local, namespace.id, readiness, undefined, undefined, true)).code === 0 ? 'connected' : 'starting';
}

async function startPrivateEdge(local: Installation, state: OwnState, signal?: AbortSignal) {
  try {
    const token = await privateToken(local, true);
    if (!token || !tokenPattern.test(token)) throw new Error('The private managed connector token is missing or invalid.');
    await inspectEgress(local, state, signal);
    await removeOwned(local, state);
    await Promise.all([FIREWALL_IMAGE, CLOUDFLARED_IMAGE, HELPER_IMAGE].map(image => ensureImage(local, image, signal)));
    const egress = await ensureEgress(local, state, signal);
    const namespace = await ownNamespace(local, state, egress.Id, undefined, signal);
    const container = await runConnector(local, state, ['--network', `container:${namespace.id}`], signal);
    const connector = identity(container);
    if (!connector || container.HostConfig?.NetworkMode !== `container:${namespace.id}`) {
      throw new Error('The running connector is not inside its restricted network namespace.');
    }
    await waitForLiveness(local, namespace.id, signal, true);
    await saveState(local, { ...state, activation: 'connected' as const, edgeProof: { connector, namespace, network: egress.Id } });
  } catch (error) {
    if (error instanceof ConnectorOwnershipConflict) throw error;
    try { await removeOwned(local, state); }
    catch { throw new Error('Connector validation failed and the owned connector could not be stopped. Use private host recovery.'); }
    throw error;
  }
}

/** Start only the firewalled edge connection. No origin network, ingress, or operator settings are changed. */
export async function connectOwnConnector(oma: string, docker: DockerOptions, token: string) {
  if (!tokenPattern.test(token)) throw new Error('Enter a valid Cloudflare tunnel connector token.');
  const local = installation(oma, docker);
  await assertUnclaimed(oma);
  await initializeHome(local);
  await syncEntry(oma, constants.O_DIRECTORY);
  await locked(local, 'connect-own-connector', async () => {
    await assertUnclaimed(oma);
    const config = readOperatorConfig(oma);
    if (config.ingress?.mode === 'tunnel' || !untunneledOwnSettings(resolveNativeSettings(config))) {
      throw new Error('Switch away from the applied tunnel before connecting another.');
    }
    const current = readState(local);
    if (current && (current.mode !== 'own' || current.activation === 'active')) throw new Error('Refusing to replace an existing active connector.');
    const saved = await privateToken(local, true);
    if (!current && saved !== undefined) throw new Error('Refusing to replace an unowned connector credential.');
    if (current?.activation === 'connected' && saved === token && await privateEdgeStatus(local, current) === 'connected') return;
    const state: OwnState = { version: 1, mode: 'own', owner: current?.owner ?? randomUUID(), enabled: false,
      activation: 'preparing', connectFirst: true, peer: current?.peer };
    await inspectOrigin(local, state);
    await inspectEgress(local, state);
    await removeOwned(local, state);
    await saveState(local, state);
    if (saved !== token) {
      await write(local.token, token, 0o600);
      await syncOwnFile(local, local.token);
    }
    await startPrivateEdge(local, state);
  });
}

function assertPrivateEntrypoint(traefik: any) {
  const port = `${enrolledTunnelPort}/tcp`;
  if (traefik?.HostConfig?.NetworkMode === 'host' || traefik?.HostConfig?.PublishAllPorts ||
    traefik?.HostConfig?.PortBindings?.[port]?.length || traefik?.NetworkSettings?.Ports?.[port]?.length) {
    throw new Error('Refusing a published enrolled connector origin listener.');
  }
}

async function proveSocket(local: Installation, state: State, peerOwner: Identity, edge: Identity, console: URL | undefined, signal?: AbortSignal) {
  const enrolled = isolated(state);
  const previousHost = (state.mode === 'cloud' || state.mode === 'own') && state.consoleUrl ? new URL(state.consoleUrl).hostname : undefined;
  const extraHost = console?.hostname ?? previousHost;
  const wanted = enrolled ? [originHost, 'localhost', '127.0.0.1', ...(extraHost ? [extraHost] : [])] : [originHost];
  const end = Date.now() + 3_000;
  for (;;) {
    const probes = wanted.map(host => ({ host, routed: host === console?.hostname, path: `/.well-known/oma-tunnel-peer-${randomUUID()}` }));
    for (const { host, path } of probes) {
      await networkProbe(local, peerOwner.id, `${enrolled ? enrolledOrigin : origin}${path}`, signal, enrolled ? host : undefined, state.mode === 'own');
    }
    const logs = await command(local, ['logs', '--since', peerOwner.started, '--tail', '250', edge.id], signal);
    if (logs.code === 0 && probes.every(probe => connectorPeerMatches(`${logs.stdout}\n${logs.stderr}`, probe.path, state.peer!, enrolled ? probe : undefined))) return;
    if (Date.now() >= end) throw new Error('Traefik did not confirm the managed connector socket peer and origin routing.');
    signal?.throwIfAborted();
    await Bun.sleep(100);
  }
}

/** Caller owns the connector lock and, for isolated origins, the catalog lock. */
async function startLocked(local: Installation, state: State, settings: NativeSettings, signal?: AbortSignal, wait = false) {
  if (state.mode === 'own' && state.connectFirst && untunneledOwnSettings(settings) &&
      (state.activation === 'connected' || state.activation === 'active')) {
    if (state.consoleUrl) {
      await removeOwned(local, state);
      const { clearEnrolledTunnelOrigin } = await import('./catalog-runtime');
      await clearEnrolledTunnelOrigin(local.oma, local.ctx.opts);
    } else if (await privateEdgeStatus(local, state) === 'connected') return;
    const privateState = { ...state, enabled: false, activation: 'connected' as const, consoleUrl: undefined, proof: undefined, edgeProof: undefined };
    await saveState(local, privateState);
    await startPrivateEdge(local, privateState, signal);
    return;
  }
  if (!state.enabled && !(state.mode === 'own' && (state.activation === 'staged' || state.activation === 'connected' && state.consoleUrl))) {
    await removeOwned(local, state);
    return;
  }
  try {
    let console = state.mode === 'own' ? ownConsoleOrigin(state, settings) : undefined;
    if (state.mode === 'own' && !console) {
      await removeOwned(local, state);
      if (state.activation === 'active') await saveState(local, { ...state, enabled: false, activation: 'staged' as const, proof: undefined });
      return;
    }
    const token = await privateToken(local, state.mode === 'own');
    if (!token || !tokenPattern.test(token)) throw new Error('The private managed connector token is missing or invalid.');
    if (state.mode === 'cloud') {
      if (!matchesEnrollment(local, state) || token !== readHostingConnectorToken(local.oma)) throw new Error('Managed connector enrollment does not match.');
      console = cloudConsoleOrigin(state, settings);
    } else if (state.mode !== 'own' && !await permitsLegacyConnector(local, state, settings)) {
      throw new Error('Managed connector denied: effective origin, registration, or peer settings changed.');
    }
    const available = await inspectOrigin(local, state, signal);
    if (!available || !state.peer) throw new Error('Managed connector network is missing; rerun tunnel setup.');
    if (state.mode === 'own') {
      await Promise.all([FIREWALL_IMAGE, CLOUDFLARED_IMAGE, HELPER_IMAGE].map(image => ensureImage(local, image, signal)));
    }
    const { net } = available;
    let traefik = await findTraefik(local, signal);
    let current = await inspectConnector(local, state, signal);
    const attached = state.mode === 'own' ? await inspectNamespace(local, state, signal) : current;
    if (Object.keys(net.Containers ?? {}).some(id => id !== traefik.Id && id !== attached?.Id)) {
      throw new Error('An unexpected container is connected to the managed tunnel origin network.');
    }
    if (isolated(state)) {
      assertPrivateEntrypoint(traefik);
      const { configureEnrolledTunnelOrigin } = await import('./catalog-runtime');
      await configureEnrolledTunnelOrigin(local.oma, local.ctx.opts, state.peer, console, async () => {
        await removeOwned(local, state);
        current = undefined;
      }, async () => {
        await requireCommand(local, ['container', 'restart', '--time', '2', traefik.Id], 'Could not reload the private Traefik connector listener.', signal, 20_000);
        traefik = await findTraefik(local, signal);
        assertPrivateEntrypoint(traefik);
      });
    }
    if (state.mode !== 'own' && (!isolated(state) || state.proof?.consoleUrl === console?.origin) && proofMatches(local, state, current, traefik, net.Id)) {
      if (wait) await waitForLiveness(local, current.Id, signal);
      return;
    }
    await removeOwned(local, state);
    await saveState(local, { ...state, proof: undefined, ...(state.mode === 'own' ? { edgeProof: undefined } : {}) });
    if (!attachment(traefik, local)) {
      await requireCommand(local, ['network', 'connect', '--alias', originHost, net.Id, traefik.Id], 'Could not attach Traefik to the private connector network.', signal);
      traefik = await findTraefik(local, signal);
    }
    const traefikLink = attachment(traefik, local);
    if (traefikLink?.NetworkID !== net.Id || !traefikLink.Aliases?.includes(originHost)) throw new Error('Could not verify the private Traefik network attachment.');
    const egress = await ensureEgress(local, state, signal);
    let own;
    if (state.mode === 'own') {
      const originIp = traefikLink.IPAddress;
      if (isIP(originIp) !== 4 || !originIp.startsWith(state.peer.slice(0, -2)) || !/\.[2-7]$/.test(originIp)) {
        throw new Error('Could not verify the Traefik socket address in the connector network.');
      }
      own = { namespace: await ownNamespace(local, state, egress.Id, { originIp, network: net.Id, peer: state.peer }, signal), originIp };
    }
    const edge = identity(traefik);
    if (!edge) throw new Error('Could not confirm the running Traefik container.');
    if (own) await proveSocket(local, state, own.namespace, edge, console, signal);
    const networks = own ? ['--network', `container:${own.namespace.id}`] :
      ['--network', `name=${local.egress},gw-priority=1`, '--network', `name=${local.network},ip=${state.peer}`];
    current = await runConnector(local, state, networks, signal);
    const connector = identity(current), link = attachment(current, local);
    if (!connector || (own ? current.HostConfig?.NetworkMode !== `container:${own.namespace.id}` :
      link?.IPAddress !== state.peer || link?.NetworkID !== net.Id)) throw new Error('The running connector does not own the reserved Traefik peer address.');
    if (!own) await proveSocket(local, state, connector, edge, console, signal);
    if (wait) await waitForLiveness(local, connector.id, signal);
    const proof = { connector, traefik: edge, network: net.Id, consoleUrl: console?.origin, ...own };
    await saveState(local, state.mode === 'cloud'
      ? { ...state, consoleUrl: state.consoleUrl ?? console?.origin, proof }
      : state.mode === 'own' ? { ...state, enabled: true, activation: 'active' as const, proof, edgeProof: undefined } : { ...state, proof });
  } catch (error) {
    if (error instanceof ConnectorOwnershipConflict) throw error;
    try { await removeOwned(local, state); }
    catch { throw new Error('Managed connector validation failed and the owned connector could not be stopped.'); }
    throw error;
  }
}

/** Start an optional connector and record peer proof before its first publication. */
export async function startManagedConnector(oma: string, docker: DockerOptions | undefined, settings: NativeSettings, signal?: AbortSignal) {
  const local = installation(oma, docker);
  if (!readState(local)) return;
  await locked(local, 'start-managed-connector', async () => {
    const state = readState(local);
    if (state) await startLocked(local, state, settings, signal);
  });
}

/** Enable and prove an enrolled connector without authenticating to any management API. */
export async function startEnrolledConnector(oma: string, docker: DockerOptions, settings: NativeSettings): Promise<void> {
  if (!readHostingEnrollment(oma)) throw new Error('Enroll this OMA installation before starting its managed connector.');
  const { withCatalogConnectorLock } = await import('./catalog-runtime');
  await withCatalogConnectorLock(oma, docker, async () => {
    const local = installation(oma, docker);
    await initializeHome(local);
    await locked(local, 'start-enrolled-connector', async () => {
      const enrollment = readHostingEnrollment(oma);
      if (!enrollment) throw new Error('This OMA installation is not enrolled.');
      const current = readState(local);
      if (current && current.mode !== 'cloud') throw new Error('Refusing to replace a legacy managed connector.');
      if (current && !matchesEnrollment(local, current)) throw new Error('Refusing to replace another installation’s managed connector.');
      const token = readHostingConnectorToken(oma);
      const state = current ?? { version: 1, mode: 'cloud', owner: randomUUID(), enabled: false, ...enrollment };
      if (!current) await saveState(local, state);
      const prepared = await prepareLocked(local, state, token);
      await startLocked(local, prepared, settings, undefined, true);
    });
  });
}

export async function managedConnectorStatus(oma: string, docker?: DockerOptions): Promise<Status> {
  const local = installation(oma, docker);
  try {
    const state = readState(local);
    if (!state) return { state: 'missing' };
    if (state.mode === 'own' && state.activation === 'connected') {
      return { state: await privateEdgeStatus(local, state), ...(state.consoleUrl ? { origin: enrolledOrigin } : {}) };
    }
    if (state.mode === 'own' && state.connectFirst && state.activation === 'preparing') return { state: 'degraded' };
    const address = state.peer ? { peer: state.peer, origin: isolated(state) ? enrolledOrigin : origin } : {};
    if (!state.enabled) return { state: 'disabled', ...address };
    if (state.mode === 'cloud' && (!matchesEnrollment(local, state) ||
      await privateToken(local) !== readHostingConnectorToken(oma))) return { state: 'degraded', ...address };
    if (state.mode === 'own' && (state.proof?.consoleUrl !== state.consoleUrl || !tokenPattern.test(await privateToken(local, true) ?? ''))) {
      return { state: 'degraded', ...address };
    }
    const proof = state.proof;
    if (!proof) return { state: 'degraded', ...address };
    const network = await inspectOrigin(local, state);
    const connector = await inspectConnector(local, state);
    const namespace = state.mode === 'own' ? await inspectNamespace(local, state) : undefined;
    const traefik = await inspect(local, 'container', proof.traefik.id);
    if (isolated(state)) assertPrivateEntrypoint(traefik);
    if (!network || !proofMatches(local, state, connector, traefik, network.net.Id, namespace)
      || Object.keys(network.net.Containers ?? {}).some(id => id !== proof.traefik.id && id !== (namespace?.Id ?? proof.connector.id))) {
      return { state: 'degraded', ...address };
    }
    return { state: (await networkProbe(local, namespace?.Id ?? proof.connector.id, readiness, undefined, undefined, state.mode === 'own')).code === 0
      ? 'ready' : 'starting', ...address };
  } catch { return { state: 'degraded' }; }
}
