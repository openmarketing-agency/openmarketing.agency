import { randomUUID } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { tryStackOperation } from './stack-operation';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { Context, type DockerOptions } from './app-manager/core/context';
import { OmaError } from './app-manager/core/errors';
import { now, write } from './app-manager/core/fs';
import { acquireLock } from './app-manager/core/lock';
import type { InstalledApp } from './app-manager/schemas';
import { readCatalogApps, stageConsoleIngress, validateCatalogIngress } from './catalog-runtime';
import { AppBridgeError } from './host-app-manager';
import { readHostingEnrollment } from './hosting-enrollment';
import type { HostingApplyState } from './hosting-settings-apply';
import { validateStackProjectDirectory } from './installation-directory';
import { connectOwnConnector, ConnectorOwnershipConflict, managedConnectorStatus, stageConnectedOwnConnector } from './managed-tunnel-connector';
import { tunnelHost } from './managed-tunnel-command';
import { readManagedConnectorState } from './managed-tunnel-peer';
import { checkManagerHome } from './native-app-operations';
import { planConsoleIngress, resolveNativeSettings, type NativeSettings } from './native-compose';
import { consoleOrigin, publicHttpConsoleOrigin } from './native-console-origin';
import { operatorConfigName, operatorHostingMode, parseOperatorConfig, readOperatorConfigSource, serializeOperatorConfig, type OperatorConfig } from './operator-config';
import { readPublicAccessVerifier, type PublicAccessTarget } from './public-access-check';

export type HostingMode = NonNullable<NonNullable<OperatorConfig['ingress']>['mode']>;
export type HostingStatus = {
  mode: HostingMode | 'managed-tunnel';
  consoleUrl: string;
  managed: boolean;
  applied: boolean;
  acmeEmail?: string;
  bindAddress?: string;
  httpPort?: number;
  recoveryPort?: number;
  trustedProxyIps?: string[];
  transition?: HostingApplyState;
  provisioningUrl?: string;
  origin?: string;
  connectorState?: 'ready' | 'connected' | 'disabled' | 'missing' | 'starting' | 'degraded' | 'unavailable';
  canSwitchFromTunnel?: true;
  canResume?: boolean;
  publicAccess?: 'unconfirmed' | 'confirmed' | 'verified';
  publicVerifiedAt?: string;
  verificationEnabled?: boolean;
};

const changeSchema = z.strictObject({
  action: z.enum(['plan', 'apply', 'resume', 'connect', 'confirm-public-access']), mode: operatorHostingMode.or(z.literal('managed-tunnel')),
  consoleUrl: z.string().min(1).max(512).optional(), acmeEmail: z.string().max(254).trim().pipe(z.email()).optional(),
  bindAddress: z.string().max(15).refine(value => isIP(value) === 4).optional(),
  httpPort: z.number().int().min(1).max(65535).optional(), trustedProxyIps: z.array(z.string().min(1).max(64)).max(32).optional(),
  provisioningUrl: z.string().max(2048).optional(), installationId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).optional(),
  connectorToken: z.string().min(1).max(16384).regex(/^[A-Za-z0-9_+/=-]+$/).optional(),
  enrollmentToken: z.string().min(1).max(4096).regex(/^[A-Za-z0-9._~+/-]+=*$/).optional(),
});
export type HostingChange = z.infer<typeof changeSchema>;
// dnsRequired means a separate operator DNS step, not an edge-created record.
export type HostingChangeResult = HostingStatus & { appDomains: string[]; dnsRequired: boolean; stopsOwnConnector?: true };
export type HostingSettingsControl = { status(): Promise<HostingStatus>; change(input: unknown): Promise<HostingChangeResult> };
export type HostingTransition = { previous: string; next: string; mode: HostingMode; consoleUrl: string; previousExisted?: boolean; ownConnectorToDisable?: string };
export type HostingSettingsOptions = {
  running: NativeSettings;
  docker?: DockerOptions;
  browser?: () => boolean;
  ready?: () => boolean;
  isCurrent?: () => boolean;
  hasOwner?: () => boolean | Promise<boolean>;
  readTransition?: (directory: string) => HostingApplyState | undefined | Promise<HostingApplyState | undefined>;
  activate?: (transition: HostingTransition) => Promise<void>;
  allowUnconfiguredController?: boolean;
  allowPublicHttp?: boolean;
};

const invalid = (message?: string) => new AppBridgeError('consoleDomainInvalid', message);
const busy = () => new AppBridgeError('consoleDomainBusy');
function tunnelConflict(error: unknown): never {
  if (error instanceof ConnectorOwnershipConflict) throw new AppBridgeError('consoleDomainOverride', error.message);
  throw error;
}
function hostingOrigin(value: string) {
  try { return consoleOrigin(value); }
  catch { throw invalid('Enter a Console origin with no path, credentials, query, or fragment.'); }
}
const isLocalOrigin = (url: URL) => url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);

export function parseHostingChange(input: unknown): HostingChange {
  const parsed = changeSchema.safeParse(input);
  if (!parsed.success) throw invalid('Invalid hosting settings request.');
  const { action, mode, acmeEmail, trustedProxyIps, consoleUrl, connectorToken, enrollmentToken, provisioningUrl, installationId, bindAddress, httpPort } = parsed.data;
  if (action === 'confirm-public-access') {
    if (mode === 'local' || !consoleUrl || Object.keys(parsed.data).length !== 3 ||
        hostingOrigin(consoleUrl).origin !== consoleUrl || !consoleUrl.startsWith(mode === 'public-http' ? 'http://' : 'https://')) {
      throw invalid('Confirm public access for the active public Console address.');
    }
    return parsed.data;
  }
  if (action === 'connect') {
    if (mode !== 'tunnel' || !connectorToken || Object.keys(parsed.data).length !== 3) throw invalid('Connecting requires only a Cloudflare connector token.');
    return parsed.data;
  }
  if (action === 'resume') {
    if (mode !== 'managed-tunnel' || Object.keys(parsed.data).length !== 2) throw invalid('Resume requires the existing managed enrollment.');
    return parsed.data;
  }
  if (mode !== 'direct' && acmeEmail !== undefined || mode !== 'external' && trustedProxyIps !== undefined ||
    mode !== 'managed-tunnel' && (provisioningUrl !== undefined || installationId !== undefined || enrollmentToken !== undefined) ||
    mode !== 'tunnel' && connectorToken !== undefined || action !== 'apply' && (connectorToken !== undefined || enrollmentToken !== undefined) ||
    mode === 'managed-tunnel' && consoleUrl !== undefined ||
    (mode === 'tunnel' || mode === 'managed-tunnel' || mode === 'public-http') && (bindAddress !== undefined || httpPort !== undefined)) {
    throw invalid('Use only the fields supported by the selected hosting mode.');
  }
  return consoleUrl === undefined ? parsed.data : { ...parsed.data, consoleUrl: hostingOrigin(consoleUrl).origin };
}

function protectedDirectory(path: string) {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (entry && (!entry.isDirectory() || entry.uid !== process.geteuid?.() || (entry.mode & 0o022))) {
    throw new Error('OMA state must be a real directory writable only by its owner.');
  }
  return !!entry;
}

// Enroll/provision and the legacy managed-tunnel command take this lock first.
async function withHostingOperation<T>(oma: string, work: () => Promise<T>) {
  const tunnel = join(oma, 'managed-tunnel-operation');
  for (const path of [tunnel, join(tunnel, 'state'), join(tunnel, 'state', 'lock')]) protectedDirectory(path);
  const release = await acquireLock(tunnel, { pid: process.pid, opId: randomUUID(), command: 'hosting-settings', started_at: now() }, 0).catch(error => {
    if (error instanceof OmaError && error.code === 'LOCK_HELD') throw busy();
    throw error;
  });
  try {
    const lock = tryStackOperation(oma);
    if (!lock) throw busy();
    try { return await release.run(() => lock.run(work)); }
    finally { lock.release(); }
  } finally { await release(); }
}

async function privateOwner(dir: string, docker?: DockerOptions) {
  const unavailable = () => new AppBridgeError('unavailable', 'Could not verify the private Console owner. Start the installed Console and retry.');
  try {
    validateStackProjectDirectory(dir);
    const { consoleOwnerBootstrap, hasInstallationOwner } = await import('./owner-bootstrap');
    // The native supervisor supplies its installation-pinned binary and env.
    if (docker?.dockerBinary && docker.dockerEnv) {
      return await consoleOwnerBootstrap(dir, { binary: docker.dockerBinary, env: docker.dockerEnv }).hasInstallationOwner();
    }
    if (!docker && dir === realpathSync(process.cwd())) return await hasInstallationOwner(dir);
  } catch { throw unavailable(); }
  throw unavailable();
}

function matchesRunning(running: NativeSettings, expected: NativeSettings) {
  return running.console.OMA_APP_URL === expected.console.OMA_APP_URL &&
    running.console.OMA_COOKIE_SECURE === expected.console.OMA_COOKIE_SECURE &&
    running.console.OMA_REGISTRATION_ENABLED === expected.console.OMA_REGISTRATION_ENABLED &&
    Boolean(running.platformManaged) === Boolean(expected.platformManaged) &&
    running.ports.console === expected.ports.console && isDeepStrictEqual(running.ingress, expected.ingress);
}

function makeCandidate(current: OperatorConfig, input: HostingChange & { mode: HostingMode }, browser: boolean, peer?: string) {
  const { mode } = input;
  const saved = (current.ingress?.mode ?? 'local') === mode;
  const publicMode = mode !== 'local';
  const before = resolveNativeSettings(current, browser);
  const consolePort = before.ports.console;
  const legacyOverlap = current.ingress?.mode === 'public-http' &&
    before.ingress?.listeners.public_console_port === resolveNativeSettings({ ports: current.ports }, browser).ports.console;
  const bindAddress = input.bindAddress ?? (saved ? current.ingress?.bindAddress : undefined) ?? (mode === 'direct' ? '0.0.0.0' : '127.0.0.1');
  const httpPort = input.httpPort ?? (saved ? current.ingress?.httpPort : undefined) ?? (mode === 'local' ? consolePort : mode === 'direct' ? 80 : 8080);
  const acmeEmail = input.acmeEmail ?? (saved ? current.ingress?.acmeEmail : undefined);
  const trustedProxyIps = input.trustedProxyIps ?? (saved ? current.ingress?.trustedProxyIps : undefined);
  const savedOrigin = saved && current.console?.url ? hostingOrigin(current.console.url) : undefined;
  const privateOrigin = savedOrigin && isLocalOrigin(savedOrigin) && Number(savedOrigin.port || 80) === consolePort ? savedOrigin.origin : undefined;
  const requestedOrigin = input.consoleUrl ?? (publicMode ? savedOrigin?.origin ?? '' : privateOrigin ?? `http://localhost:${consolePort}`);
  let origin: URL;
  if (mode === 'public-http') {
    if (!requestedOrigin) throw invalid('Provide --console with the public HTTP origin on first setup.');
    try { origin = publicHttpConsoleOrigin(requestedOrigin); }
    catch (error) { throw invalid((error as Error).message); }
    if (Number(origin.port || 80) === consolePort) throw invalid('Choose a public HTTP port different from the private Console and app port.');
  } else origin = hostingOrigin(requestedOrigin);
  if (!publicMode) {
    if (!isLocalOrigin(origin) || bindAddress !== '127.0.0.1') {
      throw invalid('Local hosting requires a private loopback HTTP Console.');
    }
  } else if (mode !== 'public-http') {
    try { tunnelHost(origin.hostname); }
    catch { throw invalid('Enter a public DNS hostname for the Console.'); }
    if (origin.protocol !== 'https:') throw invalid('Public Console hosting requires HTTPS.');
    if (mode === 'direct' && (!acmeEmail || bindAddress.startsWith('127.'))) throw invalid('Direct HTTPS requires an ACME email and a reachable ingress listener.');
    if (mode === 'external' && (!trustedProxyIps?.length || httpPort === consolePort)) {
      throw invalid('External HTTPS requires trusted proxy addresses and an HTTP origin port separate from private Console recovery.');
    }
  }
  // Older Public HTTP setups could claim the configured private port. Keep their
  // actual recovery address on the next transition out of that overlap.
  const keepLegacyOverlap = legacyOverlap && mode === 'public-http' && Number(origin.port || 80) === before.ingress!.listeners.public_console_port;
  const candidate: OperatorConfig = { ...current,
    ...(legacyOverlap && !keepLegacyOverlap ? { ports: { ...current.ports, console: consolePort } } : {}),
    console: { ...current.console, url: origin.origin, cookieSecure: origin.protocol === 'https:', ...(publicMode ? { registrationEnabled: false } : {}) },
    ingress: { mode, ...(mode !== 'public-http' ? { bindAddress, httpPort } : {}), httpsPort: current.ingress?.httpsPort, privatePort: current.ingress?.privatePort,
      ...(acmeEmail ? { acmeEmail } : {}), ...(trustedProxyIps ? { trustedProxyIps: [...new Set(trustedProxyIps)].sort() } : {}) },
  };
  try {
    const text = serializeOperatorConfig(candidate);
    const settings = resolveNativeSettings(candidate, browser, peer);
    planConsoleIngress(settings);
    return { text, settings, unchanged: saved && matchesRunning(before, settings) };
  } catch { throw invalid(); }
}

function statusOf(mode: HostingStatus['mode'], expected: NativeSettings, managed: boolean, applied: boolean): HostingStatus {
  const listeners = expected.ingress!.listeners;
  return { mode, consoleUrl: expected.console.OMA_APP_URL, managed, applied,
    ...(mode === 'public-http' ? { bindAddress: '0.0.0.0', httpPort: listeners.public_console_port, recoveryPort: expected.ports.console }
      : { bindAddress: listeners.bind_address, httpPort: listeners.http_port }),
    ...(listeners.acme_email ? { acmeEmail: listeners.acme_email } : {}),
    ...(mode === 'external' ? { trustedProxyIps: expected.ingress!.trustedPeers } : {}) };
}

function hostingOwnership(oma: string, current: OperatorConfig, running: NativeSettings) {
  const connector = readManagedConnectorState(oma);
  const platform = Boolean(current.console?.platformManaged || running.platformManaged || readHostingEnrollment(oma) || connector?.mode === 'cloud');
  return { connector, platform, tunnel: current.ingress?.mode === 'tunnel' || connector?.enabled === true };
}

function ownConnectorForExit(current: OperatorConfig, ownership: ReturnType<typeof hostingOwnership>) {
  const { connector } = ownership;
  return !ownership.platform && current.ingress?.mode === 'tunnel' && connector?.mode === 'own' &&
    connector.activation !== 'disabled' && current.console?.url && URL.parse(current.console.url)?.origin === connector.consoleUrl
    ? connector.owner : undefined;
}

function savedAliases(apps: InstalledApp[]) {
  return [...new Set(apps.flatMap(app => app.manifest.routes.filter(route => !route.private)
    .flatMap(route => app.domains[route.name] ?? []).map(host => host.toLowerCase().replace(/\.$/, ''))))].sort();
}

type AliasIngress = { config: ReturnType<typeof planConsoleIngress>['config']; trustedPeers: unknown };
function exposure({ config, trustedPeers }: AliasIngress) {
  const peers = Array.isArray(trustedPeers) ? [...new Set(trustedPeers)].sort() : [];
  if (config.public_console_port !== undefined) return { tls: 'off', bind: '0.0.0.0', port: config.public_console_port, peers: [] };
  const direct = config.tls === 'acme';
  if (!direct && !peers.length && config.bind_address === '127.0.0.1') return undefined;
  return { tls: config.tls, bind: config.bind_address, port: direct ? config.https_port : config.http_port, peers };
}

/** The caller holds the catalog mutation lock during staging or route activation. */
export function assertNoHostingAliasExposure(apps: InstalledApp[], previous: AliasIngress | undefined, next: AliasIngress) {
  const after = exposure(next), before = previous && exposure(previous);
  // A reverse proxy can still forward to an unchanged port after downgrading
  // to local. Dropping the peer gate on that listener would broaden access.
  const dropsProxyGate = !after && before?.tls === 'off' && before.peers.length > 0 && before.port === next.config.http_port;
  if ((dropsProxyGate || after && !isDeepStrictEqual(before, after)) && savedAliases(apps).length) {
    throw new AppBridgeError('consoleDomainOverride', 'Changing these listeners would expose saved app aliases. Review their publication before applying hosting.');
  }
}

export function createHostingSettingsControl(directory: string, {
  running, browser, ready, isCurrent, docker, activate, hasOwner = () => privateOwner(directory, docker),
  readTransition = async directory => (await import('./hosting-settings-apply')).readHostingApplyState(directory),
  allowUnconfiguredController = false, allowPublicHttp = false,
}: HostingSettingsOptions): HostingSettingsControl & { publicAccessTarget(): Promise<PublicAccessTarget | undefined> } {
  directory = realpathSync(directory);
  const oma = join(directory, '.oma'), file = join(oma, operatorConfigName);
  const ctx = new Context({ home: join(oma, 'catalog-apps') });
  const installedApps = () => { checkManagerHome(ctx); return readCatalogApps(ctx); };
  const checkCurrent = () => { if (ready?.() === false || isCurrent?.() === false) throw busy(); };
  const applied = (expected: NativeSettings) => ready?.() !== false && isCurrent?.() !== false && matchesRunning(running, expected);
  const assertInstalled = () => {
    if (process.geteuid?.() !== 0) validateStackProjectDirectory(directory);
    if (!protectedDirectory(oma)) throw new Error('OMA is not installed. Run oma install first.');
  };
  const expectedController = (config: OperatorConfig) => URL.parse(config.hosting?.trustedProvisioningUrl ?? '')?.origin;
  const applyingTunnel = { state: 'applying' } as const;
  const publicAccessTarget = (status: HostingStatus, source: string, connectorOwner?: string) =>
    ({ source, mode: status.mode, consoleUrl: status.consoleUrl, connectorOwner });
  async function consoleIdentity(url: string): Promise<string | undefined> {
    try {
      checkManagerHome(ctx);
      const { host, public_identity: marker } = JSON.parse(await readFile(ctx.p('system', 'traefik', 'console-host.json'), 'utf8'));
      if (host === URL.parse(url)?.hostname && typeof marker === 'string' && /^[a-f0-9]{64}$/.test(marker)) return marker;
    } catch { /* No installed public route identity. */ }
  }
  async function withPublicAccess(status: HostingStatus, source: string, connectorOwner?: string): Promise<HostingStatus> {
    const { mode, consoleUrl, transition, connectorState } = status;
    if (!status.applied || mode === 'local' || transition?.state === 'applying' || (mode !== 'managed-tunnel' && transition?.state === 'failed') ||
        !consoleUrl.startsWith(mode === 'public-http' ? 'http://' : 'https://')) return status;
    const { hasConsolePublicAccessReceipt, readConsolePublicVerification } = await import('./hosting-settings-apply');
    const tunnel = mode === 'tunnel' || mode === 'managed-tunnel';
    const target = publicAccessTarget(status, source, tunnel ? connectorOwner : undefined);
    const confirmed = hasConsolePublicAccessReceipt(oma, target);
    const identity = await consoleIdentity(consoleUrl);
    const verifiedAt = identity && readConsolePublicVerification(oma, target, identity);
    if (!confirmed && !verifiedAt && tunnel && connectorState !== 'ready') return status;
    return { ...status, publicAccess: verifiedAt ? 'verified' : confirmed ? 'confirmed' : 'unconfirmed',
      ...(verifiedAt ? { publicVerifiedAt: verifiedAt } : {}),
      ...(identity && readPublicAccessVerifier(oma) ? { verificationEnabled: true } : {}),
      // The controller's publication and app work is independent of the public access check.
      ...((confirmed || verifiedAt) && mode !== 'managed-tunnel' && transition?.state === 'pending' ? { transition: { state: 'live' } } : {}) };
  }
  let connecting = false;
  const control = {
    async publicAccessTarget(): Promise<PublicAccessTarget | undefined> {
      const source = readOperatorConfigSource(oma), owner = readManagedConnectorState(oma)?.owner;
      const status = await control.status();
      if (status.publicAccess !== 'unconfirmed' || !status.verificationEnabled) return;
      const tunnel = status.mode === 'tunnel' || status.mode === 'managed-tunnel';
      const identity = await consoleIdentity(status.consoleUrl);
      if (!identity) return;
      return { kind: 'console', origin: status.consoleUrl, identity, async accept(signal) {
        await withHostingOperation(oma, async () => {
          checkCurrent();
          const latest = await control.status();
          if (latest.publicAccess !== 'unconfirmed' || !latest.verificationEnabled || latest.mode !== status.mode ||
              latest.consoleUrl !== status.consoleUrl || await consoleIdentity(latest.consoleUrl) !== identity ||
              readOperatorConfigSource(oma) !== source || (tunnel && readManagedConnectorState(oma)?.owner !== owner) || signal.aborted) return;
          checkCurrent();
          const { recordConsolePublicVerification } = await import('./hosting-settings-apply');
          if (!signal.aborted) recordConsolePublicVerification(oma, publicAccessTarget(latest, source, tunnel ? owner : undefined), identity);
        });
      } };
    },
    async status(): Promise<HostingStatus> {
      assertInstalled();
      const source = readOperatorConfigSource(oma);
      const config = parseOperatorConfig(source);
      const mode = config.ingress?.mode ?? 'local';
      const ownership = hostingOwnership(oma, config, running);
      const expected = resolveNativeSettings(config, browser?.(), mode === 'tunnel' ? ownership.connector?.peer : undefined);
      const transition = await readTransition(directory);
      const base = statusOf(ownership.platform ? 'managed-tunnel' : mode, expected,
        ownership.platform || ownership.tunnel && ownership.connector?.mode !== 'own', transition?.state !== 'applying' && applied(expected));
      if (ownership.platform) {
        const status = await (await import('./hosting-managed-setup')).readManagedSetupState(directory, docker && (async () => {
          const { state } = await managedConnectorStatus(oma, docker);
          return state === 'connected' ? 'unavailable' : state;
        }));
        return withPublicAccess({ ...base, ...(status.consoleUrl ? { consoleUrl: status.consoleUrl,
          applied: base.applied && !!expected.platformManaged && status.consoleUrl === expected.console.OMA_APP_URL } : {}), connectorState: status.connector,
          ...(status.operation === 'queued' || status.operation === 'running' ? { transition: applyingTunnel } :
            status.operation === 'failed' || status.operation === 'interrupted' ? { transition: { state: 'failed', message: status.message } } :
            status.publication === 'live' && status.connector === 'ready' ? { transition: { state: 'live', ...(status.message ? { message: status.message } : {}) } } :
            { transition: { state: 'pending', message: status.message } }), canResume: status.canResume }, source, ownership.connector?.owner);
      }
      const provisioningUrl = expectedController(config);
      const status = { ...base, ...(transition ? { transition } : {}), ...(provisioningUrl ? { provisioningUrl } : {}),
        ...(base.applied && docker && activate && ownConnectorForExit(config, ownership) ? { canSwitchFromTunnel: true as const } : {}) };
      // A connect-first edge may run beside any untunneled mode before the tunnel is applied.
      if (mode !== 'tunnel' && connecting) return withPublicAccess({ ...status, connectorState: 'starting' }, source);
      if (mode !== 'tunnel' && !(ownership.connector?.mode === 'own' && ownership.connector.connectFirst)) {
        return withPublicAccess(status, source);
      }
      if (!docker) return withPublicAccess(ownership.connector?.mode === 'own' ? { ...status, connectorState: 'unavailable' } : status,
        source, ownership.connector?.owner);
      const tunnel = await managedConnectorStatus(oma, docker);
      if (mode !== 'tunnel') return withPublicAccess({ ...status, connectorState: tunnel.state === 'ready' ? 'degraded' : tunnel.state }, source);
      return withPublicAccess({ ...status, ...(ownership.connector?.mode === 'own' && tunnel.origin ? { origin: tunnel.origin } : {}),
        connectorState: tunnel.state === 'connected' ? 'starting' : tunnel.state }, source, ownership.connector?.owner);
    },
    async change(value: unknown): Promise<HostingChangeResult> {
      const input = parseHostingChange(value);
      if (input.action === 'confirm-public-access') {
        assertInstalled();
        return withHostingOperation(oma, async () => {
          checkCurrent();
          const source = readOperatorConfigSource(oma);
          const tunnel = input.mode === 'tunnel' || input.mode === 'managed-tunnel';
          const owner = tunnel ? readManagedConnectorState(oma)?.owner : undefined;
          const status = await control.status();
          if (!status.publicAccess || status.mode !== input.mode || status.consoleUrl !== input.consoleUrl ||
              (tunnel && (status.connectorState !== 'ready' || readManagedConnectorState(oma)?.owner !== owner)) ||
              source !== readOperatorConfigSource(oma)) throw busy();
          checkCurrent();
          const { recordConsolePublicAccess } = await import('./hosting-settings-apply');
          if (status.publicAccess === 'verified') return { ...status, appDomains: [], dnsRequired: false };
          if (status.publicAccess !== 'confirmed') recordConsolePublicAccess(oma, publicAccessTarget(status, source, owner));
          return { ...status, publicAccess: 'confirmed', appDomains: [], dnsRequired: false,
            ...(status.mode !== 'managed-tunnel' && status.transition?.state === 'pending' ? { transition: { state: 'live' } } : {}) };
        });
      }
      if (input.mode === 'public-http' && !allowPublicHttp) throw invalid('Public HTTP can only be configured from the host CLI.');
      assertInstalled();
      const applying = input.action !== 'plan';
      const run = async (): Promise<HostingChangeResult> => {
        if (applying) {
          checkCurrent();
          if ((await readTransition(directory))?.state === 'applying') throw busy();
        }
        const source = readOperatorConfigSource(oma), existed = !!lstatSync(file, { throwIfNoEntry: false });
        const current = parseOperatorConfig(source);
        const ownership = hostingOwnership(oma, current, running);
        if (input.action === 'resume') {
          if (!readHostingEnrollment(oma)) throw invalid('Enroll this installation before resuming managed Hosting.');
          await (await import('./hosting-managed-setup')).resumeManagedSetup(directory);
          return { ...statusOf('managed-tunnel', running, true, false), appDomains: [], dnsRequired: false, transition: applyingTunnel };
        }
        if (ownership.platform) throw new AppBridgeError('consoleDomainManaged');
        const leavingTunnel = input.mode !== 'managed-tunnel' && input.mode !== 'tunnel';
        const ownConnectorToDisable = leavingTunnel ? ownConnectorForExit(current, ownership) : undefined;
        if (ownership.tunnel && ownership.connector?.mode !== 'own' || ownership.connector?.mode === 'own' &&
          (current.ingress?.mode === 'tunnel' && ownership.connector.activation !== 'disabled' && !ownConnectorToDisable || input.mode === 'managed-tunnel')) {
          throw new AppBridgeError('consoleDomainOverride');
        }
        if (ownConnectorToDisable && (!docker || !activate || !applied(resolveNativeSettings(current, browser?.(), ownership.connector?.peer)))) {
          throw invalid('Switching away from this tunnel requires an applied configuration on the local OMA host.');
        }
        if (input.mode === 'managed-tunnel') {
          if ((current.ingress?.mode ?? 'local') !== 'local' || running.ingress?.listeners.bind_address !== '127.0.0.1'
            || !isLocalOrigin(hostingOrigin(running.console.OMA_APP_URL))) throw invalid('Apply Private only hosting before setting up a managed tunnel.');
        }
        if (input.mode === 'tunnel') {
          // The connect-first edge has no origin, so any applied untunneled mode can switch directly.
          if (current.ingress?.mode === 'tunnel' || running.ingress?.tunnel || running.platformManaged) {
            throw invalid('Switch away from the current tunnel before setting up another.');
          }
        }
        if (input.action === 'connect') {
          if (!input.connectorToken || !docker || !applied(resolveNativeSettings(current, browser?.()))) {
            throw invalid('Connecting requires the installed local Docker host and applied hosting settings.');
          }
          if (!await hasOwner()) throw invalid('Create the first Console owner privately before connecting a tunnel.');
          connecting = true;
          try { await connectOwnConnector(oma, docker, input.connectorToken); }
          catch (error) {
            if (error instanceof ConnectorOwnershipConflict) throw new AppBridgeError('consoleDomainOverride', error.message);
            throw invalid('Could not verify the Cloudflare edge connection. Check the connector token and outbound connectivity, then retry.');
          } finally { connecting = false; }
          return { ...statusOf(current.ingress?.mode ?? 'local', running, false, true), connectorState: 'connected', appDomains: [], dnsRequired: false };
        }
        if (input.mode === 'managed-tunnel') {
          const { provisioningUrl, installationId, enrollmentToken } = input;
          const origin = provisioningUrl && /^https:\/\/[a-z0-9.:[\]-]+\/?$/i.test(provisioningUrl) && URL.parse(provisioningUrl)?.origin;
          if (!origin || !installationId || (!allowUnconfiguredController && expectedController(current) !== origin)) {
            throw invalid('Enter the installation ID and the HTTPS provisioning origin trusted by the host.');
          }
          const result: HostingChangeResult = { ...statusOf(input.mode, running, false, false), appDomains: [], dnsRequired: false, provisioningUrl: origin };
          if (!applying) return result;
          if (!enrollmentToken) throw invalid('Managed tunnel setup requires a one-time enrollment token.');
          if (!await hasOwner()) throw invalid('Create the first Console owner privately before enrollment.');
          await (await import('./hosting-managed-setup')).applyManagedSetup(directory, { provisioningUrl: origin, installationId, enrollmentToken });
          return { ...result, managed: true, transition: applyingTunnel };
        }
        let tunnel: { peer: string; origin: string } | undefined;
        if (input.mode === 'tunnel') {
          const { planOwnTunnel, stageOwnTunnel } = await import('./hosting-own-tunnel');
          if (!input.consoleUrl) throw invalid('Enter the public HTTPS Console origin.');
          let plan: ReturnType<typeof planOwnTunnel>;
          try { plan = planOwnTunnel(input.consoleUrl); } catch { throw invalid('Enter a public HTTPS Console origin using the standard port.'); }
          // The isolated connector listener must not implicitly publish saved aliases.
          if (savedAliases(await installedApps()).length) throw new AppBridgeError('consoleDomainOverride', 'Review saved app aliases in Apps → Domains before enabling the tunnel.');
          if (!applying) return { ...statusOf('tunnel', running, false, false), ...plan, appDomains: [], dnsRequired: false };
          if (!docker || !activate) throw invalid('Tunnel setup requires the installed local Docker host.');
          if (!await hasOwner()) throw invalid('Create the first Console owner privately before enabling a tunnel.');
          const alreadyConnecting = ownership.connector?.mode === 'own' && ownership.connector.connectFirst;
          if (alreadyConnecting && input.connectorToken) throw invalid('Connect with the new token separately, then apply only the Console URL.');
          const peer = await stageConnectedOwnConnector(oma, docker, plan.consoleUrl).catch(tunnelConflict);
          if (peer) tunnel = { peer, origin: plan.origin };
          else if (input.connectorToken) {
            tunnel = await stageOwnTunnel(directory, { consoleUrl: plan.consoleUrl, connectorToken: input.connectorToken }, { docker }).catch(tunnelConflict);
          } else throw invalid('Connect the Cloudflare connector first, then retry activation.');
        }
        const { mode } = input;
        const { text, settings, unchanged } = makeCandidate(current, { ...input, mode }, browser?.() ?? false, tunnel?.peer);
        const result: HostingChangeResult = { ...statusOf(mode, settings, false, applied(settings)), ...(tunnel ? { origin: tunnel.origin } : {}),
          ...(ownConnectorToDisable ? { stopsOwnConnector: true } : {}),
          appDomains: [], dnsRequired: mode === 'direct' || mode === 'external' };
        if (!applying) {
          await validateCatalogIngress(oma, settings).catch(error => {
            if (error instanceof Error && /^Console hostname .*already used by/.test(error.message)) throw new AppBridgeError('consoleDomainClaimed');
            throw error;
          });
          return { ...result, appDomains: savedAliases(await installedApps()) };
        }
        if (mode !== 'local' && !tunnel && !await hasOwner()) throw invalid('Create the first Console owner privately before applying public hosting.');
        const next = unchanged && existed ? source : text;
        await stageConsoleIngress(oma, settings, async () => {
          let before: AliasIngress | undefined;
          try { before = planConsoleIngress(running); } catch { /* Unproven prior exposure is not grandfathered. */ }
          const apps = await installedApps();
          if (mode === 'tunnel' && savedAliases(apps).length) throw new AppBridgeError('consoleDomainOverride');
          assertNoHostingAliasExposure(apps, before, planConsoleIngress(settings));
          result.appDomains = savedAliases(apps);
          checkCurrent();
          if (readOperatorConfigSource(oma) !== source || !!lstatSync(file, { throwIfNoEntry: false }) !== existed) throw busy();
          if (next !== source) await write(file, next, 0o600);
        });
        if (!activate) return { ...result, applied: false };
        if (result.applied && !ownConnectorToDisable) return result;
        // Queue only; waiting for the lifecycle here would deadlock .operation.
        try { await activate({ previous: source, previousExisted: existed, next, mode, consoleUrl: result.consoleUrl,
          ...(ownConnectorToDisable ? { ownConnectorToDisable } : {}) }); }
        catch (error) {
          if (next !== source) {
            if (readOperatorConfigSource(oma) !== next) throw new AppBridgeError('failed', 'Hosting activation was not queued, and the staged settings changed before rollback.');
            if (existed) await write(file, Buffer.from(source), 0o600);
            else await rm(file);
          }
          throw error;
        }
        return { ...result, applied: false, transition: applyingTunnel };
      };
      return applying ? withHostingOperation(oma, run) : run();
    },
  };
  return control;
}
