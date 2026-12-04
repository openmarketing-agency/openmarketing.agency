import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { z } from 'zod';
import { now } from './app-manager/core/fs';
import { acquireLock, alive, decodeLockOwner } from './app-manager/core/lock';
import { provisionHostedConsole, type HostedConsoleDependencies } from './hosting-console';
import { hostingSettingsFor, hostingTarget } from './hosting-command';
import { enrollHosting, readHostingEnrollment } from './hosting-enrollment';
import { readManagedConnectorState } from './managed-tunnel-peer';
import type { NativeSettings } from './native-compose';
import { consoleOrigin } from './native-console-origin';
import { installedBaseEnv } from './native-docker';
import { readOperatorConfig } from './operator-config';

const checkpoint = 'managed-setup.json';
const operationHome = (oma: string) => join(oma, 'managed-tunnel-operation');
const failureMessages = {
  launch: 'Enrollment is saved but managed Hosting could not start. Resume setup without the enrollment token.',
  owner: 'The private Console owner could not be verified. Start the local stack, verify the owner, and resume setup.',
  local: 'Managed Hosting could not prepare this installation. Inspect the saved Hosting settings and use private host recovery if needed.',
  connector: 'The managed connector could not start. Check oma doctor and resume setup without the enrollment token.',
  reservation: 'The controller did not return the reserved Console hostname. Managed Hosting did not publish a different hostname.',
  publication: 'Managed hostname provisioning did not complete. Check controller support and resume setup without the enrollment token.',
} as const;
const publicationState = z.enum(['unpublished', 'unverified', 'pending', 'live']);
const job = z.strictObject({ version: z.literal(1), installationId: z.string().max(128), provisioningUrl: z.string().max(2048),
  operation: z.enum(['queued', 'running', 'complete', 'failed']), publication: publicationState,
  workerId: z.uuid().optional(), consoleUrl: z.string().max(512).optional(),
  appPublication: z.enum(['pending', 'live']).optional(),
  failure: z.enum(['launch', 'owner', 'local', 'connector', 'reservation', 'publication']).optional(),
}).refine(record => (record.operation === 'running') === !!record.workerId
  && (record.operation === 'failed') === !!record.failure && (record.publication === 'unpublished' || !!record.consoleUrl));
type Job = z.infer<typeof job>;
type Enrollment = NonNullable<ReturnType<typeof readHostingEnrollment>>;
type ResumeOptions = { launch?: (directory: string) => Promise<void>; applied?: (directory: string) => NativeSettings };
type QueueOptions = ResumeOptions & { transport?: typeof fetch };
type EnrollmentOptions = Omit<QueueOptions, 'launch'>;
export type ManagedSetupInput = { provisioningUrl: string; installationId: string; enrollmentToken: string };
export type ManagedSetupState = { enrolled: boolean; operation: 'idle' | 'queued' | 'running' | 'interrupted' | 'failed' | 'complete';
  connector: 'missing' | 'disabled' | 'degraded' | 'starting' | 'ready' | 'unavailable';
  publication: z.infer<typeof publicationState>; canResume: boolean; consoleUrl?: string; message?: string };
export type ManagedSetupWorkerDependencies = HostedConsoleDependencies & { startConnector(): Promise<void>; responseGraceMs?: number };

function protectedDirectory(path: string, exact?: number) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) return false;
  if (!info.isDirectory() || info.uid !== process.geteuid?.() || (info.mode & 0o022)
    || exact !== undefined && (info.mode & 0o7777) !== exact) throw new Error('Unsafe managed Hosting directory.');
  return true;
}

function privateJson(path: string, limit: number): unknown {
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw new Error('Unsafe managed Hosting state.'); }
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.uid !== process.geteuid?.() || info.nlink !== 1 || (info.mode & 0o7777) !== 0o600 || info.size > limit) {
      throw new Error();
    }
    const bytes = Buffer.alloc(info.size + 1);
    if (readSync(fd, bytes, 0, bytes.length, 0) !== info.size) throw new Error();
    return JSON.parse(bytes.toString('utf8', 0, info.size));
  } catch { throw new Error('Invalid private managed Hosting state.'); }
  finally { closeSync(fd); }
}

function operationOwner(oma: string) {
  const home = operationHome(oma), state = join(home, 'state'), lock = join(state, 'lock');
  if (protectedDirectory(oma) && protectedDirectory(home) && protectedDirectory(state) && protectedDirectory(lock, 0o700)) {
    return decodeLockOwner(privateJson(join(lock, 'owner.json'), 4096));
  }
}

function assertCallerLocks(oma: string) {
  if (operationOwner(oma)?.pid !== process.pid || !protectedDirectory(join(oma, '.operation'), 0o700)) {
    throw new Error('Managed Hosting setup must be queued under the Hosting operation locks.');
  }
}

function assertHostingConfig(oma: string, settings: () => NativeSettings, enrollment?: Enrollment) {
  const connector = readManagedConnectorState(oma);
  if (lstatSync(join(oma, 'managed-tunnel.json'), { throwIfNoEntry: false }) || connector && connector.mode !== 'cloud') {
    throw new Error('This installation already has a host-managed tunnel. Use a private installation for managed Hosting.');
  }
  if (connector && (!enrollment || connector.installationId !== enrollment.installationId || connector.provisioningUrl !== enrollment.provisioningUrl)) {
    throw new Error('The managed connector does not match this installation’s enrollment.');
  }
  const config = readOperatorConfig(oma);
  const mode = config.ingress?.mode ?? 'local';
  function privateUrl(value: string) {
    const url = consoleOrigin(value);
    return url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
  }
  const privateOnly = () => new Error('Managed Hosting requires a private installation; it will not replace a public Console.');
  if ((!enrollment || !config.console?.platformManaged) && (mode !== 'local' || config.console?.platformManaged ||
    config.console?.url && !privateUrl(config.console.url))) throw privateOnly();
  const applied = settings();
  const listener = applied.ingress?.listeners;
  if ((!enrollment || !applied.platformManaged) && (applied.platformManaged || !privateUrl(applied.console.OMA_APP_URL)
    || listener?.tls === 'acme' || listener?.bind_address && listener.bind_address !== '127.0.0.1' || applied.ingress?.trustedPeers.length)) {
    throw privateOnly();
  }
}

function readJob(oma: string, enrollment: Enrollment): Job | undefined {
  const raw = privateJson(join(oma, 'cloud', checkpoint), 8192);
  if (raw === undefined) return;
  const parsed = job.safeParse(raw);
  if (!parsed.success || parsed.data.installationId !== enrollment.installationId || parsed.data.provisioningUrl !== enrollment.provisioningUrl
    || parsed.data.consoleUrl !== undefined && reservationOrigin(parsed.data.consoleUrl) !== parsed.data.consoleUrl) {
    throw new Error('Managed Hosting recovery state does not match enrollment.');
  }
  return parsed.data;
}

function reservationOrigin(value: unknown) {
  if (typeof value !== 'string' || value.length > 512) return;
  try {
    const url = consoleOrigin(value);
    if (url.protocol === 'https:' && !url.port && url.hostname.includes('.') && !url.hostname.endsWith('.localhost') && !isIP(url.hostname)) {
      return url.origin;
    }
  } catch { /* Untrusted controller data. */ }
}

/** Both the detached worker and the provisioning CLI honor the same pinned reservation. */
export function confirmManagedSetupReservation(oma: string, response: unknown) {
  const enrollment = readHostingEnrollment(oma);
  if (!enrollment) throw new Error('Managed Hosting enrollment is required.');
  const pinned = readJob(oma, enrollment)?.consoleUrl;
  const config = readOperatorConfig(oma).console;
  const configured = config?.platformManaged ? reservationOrigin(config.url) : undefined;
  const proposed = reservationOrigin((response as { consoleUrl?: unknown } | undefined)?.consoleUrl);
  if (!proposed || pinned && pinned !== proposed || configured && configured !== proposed) throw new Error(failureMessages.reservation);
  return proposed;
}

function saveJob(oma: string, record: Job) {
  const directory = join(oma, 'cloud');
  const path = join(directory, checkpoint);
  const tmp = `${path}.${randomUUID()}`;
  const fd = openSync(tmp, 'wx', 0o600);
  try {
    try { writeFileSync(fd, JSON.stringify(record)); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(tmp, path);
    const parent = openSync(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try { fsyncSync(parent); } finally { closeSync(parent); }
  } finally { rmSync(tmp, { force: true }); }
}

async function launchWorker(directory: string) {
  const entry = process.argv[1];
  if (!entry) throw new Error('No native CLI entry point for managed Hosting setup.');
  const args = [...(entry.startsWith('/$bunfs/') ? [] : [entry]), '_hosting-managed-apply'];
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: directory, detached: true, stdio: 'ignore', env: installedBaseEnv });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

async function queue(directory: string, oma: string, enrollment: Enrollment, launch: (directory: string) => Promise<void>) {
  const prior = readJob(oma, enrollment);
  const record = { version: 1, ...enrollment, operation: 'queued', publication: prior?.publication ?? 'unpublished', consoleUrl: prior?.consoleUrl } as const;
  saveJob(oma, record);
  try { await launch(directory); }
  catch {
    saveJob(oma, { ...record, operation: 'failed', failure: 'launch' });
    throw new Error(failureMessages.launch);
  }
  return { state: 'applying' as const };
}

async function enrollUnderLocks(directory: string, input: ManagedSetupInput,
  { transport, applied = hostingSettingsFor }: EnrollmentOptions, allowReplay: boolean) {
  const oma = join(directory, '.oma');
  assertCallerLocks(oma);
  const prior = readHostingEnrollment(oma);
  if (prior && !allowReplay) throw new Error('This installation is already enrolled. Resume managed Hosting without the enrollment token.');
  assertHostingConfig(oma, () => applied(directory), prior);
  return enrollHosting(oma, input.provisioningUrl, input.installationId, input.enrollmentToken, transport);
}

/** CLI enrollment may replay the same identity idempotently without starting or publishing anything. */
export function enrollManagedInstallation(directory: string, input: ManagedSetupInput, options: EnrollmentOptions = {}) {
  return enrollUnderLocks(realpathSync(directory), input, options, true);
}

/** Authorized caller checks its trusted controller policy and holds the Hosting/settings locks. */
export async function applyManagedSetup(directory: string, input: ManagedSetupInput,
  { launch = launchWorker, ...options }: QueueOptions = {}) {
  directory = realpathSync(directory);
  const enrollment = await enrollUnderLocks(directory, input, options, false);
  return queue(directory, join(directory, '.oma'), enrollment, launch);
}

/** Retry the same committed enrollment, without accepting a controller, installation ID or token. */
export async function resumeManagedSetup(directory: string, { launch = launchWorker, applied = hostingSettingsFor }: ResumeOptions = {}) {
  directory = realpathSync(directory);
  const oma = join(directory, '.oma');
  assertCallerLocks(oma);
  const enrollment = readHostingEnrollment(oma);
  if (!enrollment) throw new Error('Managed Hosting enrollment is required before setup can be resumed.');
  assertHostingConfig(oma, () => applied(directory), enrollment);
  return queue(directory, oma, enrollment, launch);
}

async function probeConnector(directory: string): Promise<ManagedSetupState['connector']> {
  const oma = join(directory, '.oma');
  try {
    if (!readManagedConnectorState(oma)) return 'missing';
    const { docker } = await hostingTarget(directory);
    const { managedConnectorStatus } = await import('./managed-tunnel-connector');
    const connector = (await managedConnectorStatus(oma, docker)).state;
    return connector === 'connected' ? 'unavailable' : connector;
  } catch { return 'unavailable'; }
}

/** Publication is the last controller report, not a claim that DNS/TLS or the connector is still healthy. */
export async function readManagedSetupState(directory: string, probe = probeConnector): Promise<ManagedSetupState> {
  const oma = join(directory, '.oma');
  const enrollment = readHostingEnrollment(oma);
  if (!enrollment) return { enrolled: false, operation: 'idle', connector: 'missing', publication: 'unpublished', canResume: false };
  const record = readJob(oma, enrollment);
  let operation: ManagedSetupState['operation'] = record?.operation ?? 'idle';
  if (operation === 'running') {
    const held = operationOwner(oma);
    if (!held || held.opId !== record?.workerId || !Number.isSafeInteger(held.pid) || held.pid <= 0 || !alive(held.pid)) operation = 'interrupted';
  }
  const connector = await probe(directory);
  const legacy = !record ? readOperatorConfig(oma).console : undefined;
  const consoleUrl = record?.consoleUrl ?? (legacy?.platformManaged ? reservationOrigin(legacy.url) : undefined);
  const publication = record?.publication ?? (legacy?.platformManaged ? 'unverified' : 'unpublished');
  const recover = operation === 'failed' || operation === 'interrupted';
  const message = operation === 'interrupted' ? 'The managed Hosting worker stopped before completing. Resume setup without the enrollment token.'
    : record?.failure ? failureMessages[record.failure]
    : record?.appPublication === 'pending' ? 'The controller is still verifying the configured app hostnames.' : undefined;
  return { enrolled: true, operation, connector, publication,
    canResume: recover || operation !== 'running' && (publication !== 'live' || connector !== 'ready' || record?.appPublication === 'pending'),
    ...(consoleUrl ? { consoleUrl } : {}),
    ...(message ? { message } : {}),
  };
}

/** Fixed detached command; no configuration or credentials enter through argv, stdin or the environment. */
export async function runManagedSetupWorker(directory: string, injected?: ManagedSetupWorkerDependencies) {
  directory = realpathSync(directory);
  const oma = join(directory, '.oma');
  if (!injected) {
    if (directory !== realpathSync(process.cwd())) throw new Error('Run the managed Hosting worker from its own OMA installation.');
    const { requireHostingInstallation } = await import('./hosting-command');
    requireHostingInstallation(directory);
  }
  const enrollment = readHostingEnrollment(oma);
  if (!enrollment || readJob(oma, enrollment)?.operation !== 'queued') return;
  operationOwner(oma); // Refuse unsafe locks before using the shared lock implementation.
  const workerId = randomUUID();
  const release = await acquireLock(operationHome(oma), { pid: process.pid, opId: workerId, command: 'hosting-managed-apply', started_at: now() }, 120_000);
  const apply = async () => {
    const current = readHostingEnrollment(oma);
    if (!current || current.installationId !== enrollment.installationId || current.provisioningUrl !== enrollment.provisioningUrl) {
      throw new Error('Managed Hosting enrollment changed before the worker started.');
    }
    const queued = readJob(oma, enrollment);
    if (queued?.operation !== 'queued') return;
    let record: Job = { ...queued, operation: 'running', workerId };
    const update = (change: Partial<Job>) => { record = { ...record, ...change }; saveJob(oma, record); };
    update({});
    // Wait for the authorized settings handler to return its queued receipt before restarting it.
    const grace = injected?.responseGraceMs ?? 1000;
    if (grace > 0) await Bun.sleep(grace);
    let failure: NonNullable<Job['failure']> = 'local';
    try {
      const deps = injected ?? await (await import('./hosting-command')).installedHostingOperations(directory);
      assertHostingConfig(oma, deps.applied, enrollment);
      failure = 'owner';
      if (!await deps.hasOwner()) throw new Error(failureMessages.owner);
      failure = 'connector';
      await deps.startConnector();
      failure = 'publication';
      const result = await provisionHostedConsole(oma, { ...deps, request: async (action, body) => {
        if (action === 'activate-apps') return deps.request(action, body);
        if (action === 'activate-console') {
          // A timeout might mean the controller accepted the request. Never claim live from local readiness.
          update({ publication: 'unverified' });
          return deps.request(action, body);
        }
        const response = await deps.request(action, body);
        let consoleUrl: string;
        try { consoleUrl = confirmManagedSetupReservation(oma, response); }
        catch (error) { failure = 'reservation'; throw error; }
        // Pin the reservation before touching local config; a failed restart may restore the private config.
        update({ consoleUrl });
        return response;
      } });
      update({ operation: 'complete', workerId: undefined, publication: result.status, appPublication: result.appPublication?.status });
    } catch {
      update({ operation: 'failed', workerId: undefined, failure });
    }
  };
  try { await release.run(apply); }
  finally { await release(); }
}
