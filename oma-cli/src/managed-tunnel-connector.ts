import { randomBytes, randomUUID } from 'node:crypto';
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
import { dockerId, enrolledTunnelEntry, enrolledTunnelPort, enrolledTunnelRouter, instance, managedConnectorHome, managedConnectorStatePath, peerPattern, readManagedConnectorState, type ManagedConnectorState as State } from './managed-tunnel-peer';
import type { NativeSettings } from './native-compose';
import { consoleOrigin } from './native-console-origin';

const originHost = 'oma-tunnel-origin';
const origin = `http://${originHost}:80`;
const enrolledOrigin = `http://${originHost}:${enrolledTunnelPort}`;
const tokenMount = '/run/oma-cloudflared-token';
const readiness = 'http://127.0.0.1:49312/ready';
const ownerLabel = 'oma.managed-tunnel.owner';
type Status = { state: 'ready' | 'disabled' | 'missing' | 'starting' | 'degraded'; peer?: string; origin?: string };

function installation(oma: string, docker?: DockerOptions) {
  const ctx = new Context({ ...docker, home: join(oma, 'catalog-apps') });
  const home = managedConnectorHome(oma);
  return { oma, ctx, home, token: join(home, 'connector-token'), state: managedConnectorStatePath(oma),
    network: `oma-${ctx.namespace}-tunnel-origin`, egress: `oma-${ctx.namespace}-tunnel-egress`, container: `oma-${ctx.namespace}-cloudflared` };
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
const saveState = (local: Installation, state: State) => writeJson(local.state, state, 0o600);

async function locked<T>(local: Installation, command: string, run: () => Promise<T>) {
  for (const suffix of ['state', 'state/lock']) await checkedEntry(join(local.home, suffix), 'directory', 0o077);
  const release = await acquireLock(local.home, { pid: process.pid, opId: randomUUID(), command, started_at: now() }, 5_000);
  try { return await run(); } finally { await release(); }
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
    throw new Error('Managed connector origin network ownership or IP reservation does not match.');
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

async function ensureImage(local: Installation, image: string) {
  if ((await command(local, ['image', 'inspect', image, '--format', '{{.Id}}'])).code !== 0) {
    await requireCommand(local, ['pull', image], 'Could not obtain a pinned managed connector image.', undefined, 120_000);
  }
}

async function ensureEgress(local: Installation, state: State, signal?: AbortSignal) {
  let network = await inspect(local, 'network', local.egress, signal);
  if (!network) {
    await requireCommand(local, ['network', 'create', '--driver', 'bridge', '--label', 'oma.managed=true',
      '--label', `${ownerLabel}=${state.owner}`, local.egress], 'Could not create the managed connector egress network.', signal);
    network = await inspect(local, 'network', local.egress, signal);
  }
  if (network?.Name !== local.egress || network.Driver !== 'bridge' || network.Internal !== false
    || network.Labels?.[ownerLabel] !== state.owner || network.Labels?.['oma.managed'] !== 'true') {
    throw new Error('Managed connector egress network ownership does not match.');
  }
}

async function initializeHome(local: Installation) {
  if (!local.ctx.namespace || !await checkedEntry(local.oma, 'directory', 0o022)) throw new Error('Managed connectors require an installed OMA instance.');
  await fs.mkdir(local.home, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
  await checkHome(local);
}
const privateToken = async (local: Installation) => await checkedEntry(local.token, 'file', 0o077) ? await fs.readFile(local.token, 'utf8') : undefined;
async function prepareLocked(local: Installation, state: State, token: string) {
  if (!/^[A-Za-z0-9_+/=-]{1,16384}$/.test(token)) throw new Error('Invalid managed connector token.');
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
  if (!/^[A-Za-z0-9_+/=-]{1,16384}$/.test(token)) throw new Error('Invalid managed connector token.');
  const local = installation(oma, docker);
  await initializeHome(local);
  return locked(local, 'prepare-managed-connector', async () => {
    let state = readState(local);
    if (state?.mode === 'cloud') throw new Error('This installation already uses an enrolled connector.');
    if (!state) {
      state = { version: 1, mode: 'legacy', owner: randomUUID(), enabled: false };
      // Journal ownership before any Docker side effect so preparation is replayable.
      await saveState(local, state);
    }
    const { peer } = await prepareLocked(local, state, token);
    return { peer, origin };
  });
}

async function inspectConnector(local: Installation, state: State, signal?: AbortSignal) {
  const container = await inspect(local, 'container', local.container, signal);
  if (!container) return undefined;
  if (container.Name !== `/${local.container}` || container.Config?.Labels?.[ownerLabel] !== state.owner ||
    container.Config.Labels['oma.managed'] !== 'true') throw new Error('Refusing an unowned managed connector container.');
  return container;
}
async function removeOwned(local: Installation, state: State) {
  const container = await inspectConnector(local, state);
  if (container) await requireCommand(local, ['rm', '-f', container.Id], 'Could not stop the owned managed connector.');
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
export async function disableManagedConnector(oma: string, docker: DockerOptions): Promise<void> {
  const local = installation(oma, docker);
  if (!readState(local)) return;
  await locked(local, 'disable-managed-connector', async () => {
    const state = readState(local);
    if (!state) return;
    await saveState(local, { ...state, enabled: false, proof: undefined });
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

async function networkProbe(local: Installation, containerId: string, url: string, signal?: AbortSignal, host?: string) {
  return command(local, ['run', '--rm', '--pull', 'never', '--network', `container:${containerId}`, HELPER_IMAGE,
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

function proofMatches(local: Installation, state: State, connector: any, traefik: any, networkId: string) {
  const a = identity(connector), b = identity(traefik), proof = state.proof;
  const traefikLink = attachment(traefik, local);
  return !!proof && !!a && !!b && proof.network === networkId
    && a.id === proof.connector.id && a.started === proof.connector.started
    && b.id === proof.traefik.id && b.started === proof.traefik.started
    && attachment(connector, local)?.IPAddress === state.peer && attachment(connector, local)?.NetworkID === networkId
    && traefikLink?.NetworkID === networkId && traefikLink.Aliases?.includes(originHost);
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

async function waitForLiveness(local: Installation, connector: string) {
  const deadline = Date.now() + 20_000;
  do {
    if ((await networkProbe(local, connector, readiness)).code === 0) return;
    await Bun.sleep(250);
  } while (Date.now() < deadline);
  throw new Error('The enrolled managed connector did not become ready.');
}

function assertPrivateEntrypoint(traefik: any) {
  const port = `${enrolledTunnelPort}/tcp`;
  if (traefik?.HostConfig?.NetworkMode === 'host' || traefik?.HostConfig?.PublishAllPorts ||
    traefik?.HostConfig?.PortBindings?.[port]?.length || traefik?.NetworkSettings?.Ports?.[port]?.length) {
    throw new Error('Refusing a published enrolled connector origin listener.');
  }
}

async function proveSocket(local: Installation, state: State, connector: Identity, edge: Identity, console: URL | undefined, signal?: AbortSignal) {
  const enrolled = state.mode === 'cloud';
  const previousHost = enrolled && state.consoleUrl ? new URL(state.consoleUrl).hostname : undefined;
  const extraHost = console?.hostname ?? previousHost;
  const wanted = enrolled ? [originHost, 'localhost', '127.0.0.1', ...(extraHost ? [extraHost] : [])] : [originHost];
  const end = Date.now() + 3_000;
  for (;;) {
    const probes = wanted.map(host => ({ host, routed: host === console?.hostname, path: `/.well-known/oma-tunnel-peer-${randomUUID()}` }));
    for (const { host, path } of probes) {
      await networkProbe(local, connector.id, `${enrolled ? enrolledOrigin : origin}${path}`, signal, enrolled ? host : undefined);
    }
    const logs = await command(local, ['logs', '--since', connector.started, '--tail', '250', edge.id], signal);
    if (logs.code === 0 && probes.every(probe => connectorPeerMatches(`${logs.stdout}\n${logs.stderr}`, probe.path, state.peer!, enrolled ? probe : undefined))) return;
    if (Date.now() >= end) throw new Error('Traefik did not confirm the managed connector socket peer and origin routing.');
    signal?.throwIfAborted();
    await Bun.sleep(100);
  }
}

/** Caller owns the connector lock and, for an enrolled connector, the catalog lock. */
async function startLocked(local: Installation, state: State, settings: NativeSettings, signal?: AbortSignal, wait = false) {
  if (!state.enabled) { await removeOwned(local, state); return; }
  try {
    let console: URL | undefined;
    const token = await privateToken(local);
    if (!token) throw new Error('The private managed connector token is missing.');
    if (state.mode === 'cloud') {
      if (!matchesEnrollment(local, state) || token !== readHostingConnectorToken(local.oma)) throw new Error('Managed connector enrollment does not match.');
      console = cloudConsoleOrigin(state, settings);
    } else if (!await permitsLegacyConnector(local, state, settings)) {
      throw new Error('Managed connector denied: effective origin, registration, or peer settings changed.');
    }
    const available = await inspectOrigin(local, state, signal);
    if (!available || !state.peer) throw new Error('Managed connector network is missing; rerun tunnel setup.');
    const { net } = available;
    let traefik = await findTraefik(local, signal);
    let current = await inspectConnector(local, state, signal);
    if (Object.keys(net.Containers ?? {}).some(id => id !== traefik.Id && id !== current?.Id)) {
      throw new Error('An unexpected container is connected to the managed tunnel origin network.');
    }
    if (state.mode === 'cloud') {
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
    if ((state.mode !== 'cloud' || state.proof?.consoleUrl === console?.origin) && proofMatches(local, state, current, traefik, net.Id)) {
      if (wait) await waitForLiveness(local, current.Id);
      return;
    }
    await removeOwned(local, state);
    await saveState(local, { ...state, proof: undefined });
    if (!attachment(traefik, local)) {
      await requireCommand(local, ['network', 'connect', '--alias', originHost, net.Id, traefik.Id], 'Could not attach Traefik to the private connector network.', signal);
      traefik = await findTraefik(local, signal);
    }
    const traefikLink = attachment(traefik, local);
    if (traefikLink?.NetworkID !== net.Id || !traefikLink.Aliases?.includes(originHost)) throw new Error('Could not verify the private Traefik network attachment.');
    if (/[,\r\n]/.test(local.token)) throw new Error('The installation path cannot be used as a managed connector bind mount.');
    await ensureEgress(local, state, signal);
    await requireCommand(local, ['run', '-d', '--pull', 'never', '--name', local.container, '--restart', 'no',
      '--network', `name=${local.egress},gw-priority=1`, '--network', `name=${local.network},ip=${state.peer}`,
      '--label', 'oma.managed=true', '--label', `${ownerLabel}=${state.owner}`, '--user', '0:0', '--cap-drop', 'ALL',
      '--security-opt', 'no-new-privileges', '--read-only', '--log-opt', 'max-size=5m', '--log-opt', 'max-file=2',
      '--mount', `type=bind,source=${local.token},target=${tokenMount},readonly`,
      CLOUDFLARED_IMAGE, 'tunnel', '--no-autoupdate', '--metrics', '127.0.0.1:49312', 'run', '--token-file', tokenMount],
    'Could not start the managed Cloudflare connector.', signal, 8_000);
    current = await inspectConnector(local, state, signal);
    const connector = identity(current), edge = identity(traefik), link = attachment(current, local);
    if (!connector || !edge || link?.IPAddress !== state.peer || link?.NetworkID !== net.Id) throw new Error('The running connector does not own the reserved Traefik peer address.');
    await proveSocket(local, state, connector, edge, console, signal);
    if (wait) await waitForLiveness(local, connector.id);
    const proof = { connector, traefik: edge, network: net.Id };
    await saveState(local, state.mode === 'cloud'
      ? { ...state, consoleUrl: state.consoleUrl ?? console?.origin, proof: { ...proof, consoleUrl: console?.origin } }
      : { ...state, proof });
  } catch (error) {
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
    const address = state.peer ? { peer: state.peer, origin: state.mode === 'cloud' ? enrolledOrigin : origin } : {};
    if (!state.enabled) return { state: 'disabled', ...address };
    if (state.mode === 'cloud' && (!matchesEnrollment(local, state) ||
      await privateToken(local) !== readHostingConnectorToken(oma))) return { state: 'degraded', ...address };
    const proof = state.proof;
    if (!proof) return { state: 'degraded', ...address };
    const network = await inspectOrigin(local, state);
    const connector = await inspectConnector(local, state);
    const traefik = await inspect(local, 'container', proof.traefik.id);
    if (state.mode === 'cloud') assertPrivateEntrypoint(traefik);
    if (!network || !proofMatches(local, state, connector, traefik, network.net.Id)
      || Object.keys(network.net.Containers ?? {}).some(id => id !== proof.traefik.id && id !== proof.connector.id)) {
      return { state: 'degraded', ...address };
    }
    return { state: (await networkProbe(local, proof.connector.id, readiness)).code === 0 ? 'ready' : 'starting', ...address };
  } catch { return { state: 'degraded' }; }
}
