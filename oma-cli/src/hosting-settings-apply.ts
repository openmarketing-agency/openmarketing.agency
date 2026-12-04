import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, fsyncSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, realpathSync, renameSync, rmSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { DockerOptions } from './app-manager/core/context';
import { validateCatalogIngress } from './catalog-runtime';
import { checkoutArtifactFile, localDevMarker } from './checkout-runtime';
import { readManagedConnectorState } from './managed-tunnel-peer';
import { nativeDeploymentSettings, type NativeSettings } from './native-compose';
import { consoleOrigin } from './native-console-origin';
import { installedBaseEnv } from './native-docker';
import { operatorConfigName, operatorHostingMode, parseOperatorConfig } from './operator-config';
import { assertStackOperation, stackOperationIdentity } from './stack-operation';

const checkpoint = 'hosting-apply.json';
const publicAccessReceipt = 'console-public-access';
const publicVerificationReceipt = 'console-public-verification.json';
const maxSource = 64 * 1024;
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const jobSchema = z.object({ id: z.uuid(), previous: z.string().max(maxSource), previousExisted: z.boolean(), next: digest,
  deployment: digest.nullable(), pin: digest.nullable(), mode: operatorHostingMode, consoleUrl: z.string().max(512),
  ownConnectorToDisable: z.uuid().optional() });
const resultSchema = z.object({ state: z.enum(['pending', 'live', 'failed']), message: z.string().max(512).optional() });
const journalSchema = z.union([
  z.object({ schema: z.literal(1), phase: z.enum(['queued', 'activating', 'retiring']), job: jobSchema }),
  z.object({ schema: z.literal(1), phase: z.literal('rollback'), job: jobSchema, restart: z.boolean(),
    result: z.object({ state: z.literal('failed'), message: z.string().max(512) }).optional() }),
  z.object({ schema: z.literal(1), phase: z.literal('complete'), config: digest.nullable().optional(), result: resultSchema }),
]);
type Journal = z.infer<typeof journalSchema>;
export type HostingApplyState = z.infer<typeof resultSchema> | { state: 'applying'; message?: string };
export type HostingApplyInput = { previous: string; next: string; mode: z.infer<typeof operatorHostingMode>; consoleUrl: string; previousExisted?: boolean; ownConnectorToDisable?: string };
export type HostingLifecycleVerb = 'stop' | 'setup' | 'start';
/** Shared readiness gate after the stack applies the isolated tunnel routes. */
export async function verifyHostingConnector(oma: string, docker: DockerOptions, mode: HostingApplyInput['mode']) {
  if (mode !== 'tunnel') return;
  const { managedConnectorStatus } = await import('./managed-tunnel-connector');
  const deadline = performance.now() + 25_000;
  do {
    const { state } = await managedConnectorStatus(oma, docker);
    if (state === 'ready') return;
    if (state !== 'starting') break;
    await Bun.sleep(500);
  } while (performance.now() < deadline);
  throw new Error('Cloudflare did not confirm the tunnel connector is ready.');
}

export type HostingApplyDependencies = {
  /** Run the fixed native lifecycle command body under the worker's .operation lock. Start must prove local readiness. */
  lifecycle(verb: HostingLifecycleVerb): Promise<void>;
  /** Optional host policy revalidation before stop; the native route commit must revalidate any catalog-dependent policy. */
  preflight?(settings: NativeSettings): void | Promise<void>;
  verify?(mode: HostingApplyInput['mode']): void | Promise<void>;
  docker?: () => DockerOptions;
  responseGraceMs?: number;
  lockTimeoutMs?: number;
};
const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');

function protectedOma(directory: string, required: boolean) {
  const oma = join(directory, '.oma');
  const info = lstatSync(oma, { throwIfNoEntry: false });
  if (!info && !required) return;
  if (!info?.isDirectory() || info.uid !== process.geteuid?.() || (info.mode & 0o022)) {
    throw new Error('Hosting apply requires a private installation state directory.');
  }
  return oma;
}

function privateFile(path: string, maxBytes: number, exactMode?: number) {
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw new Error('Cannot read the private Hosting apply transaction.');
  }
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.uid !== process.geteuid?.() || info.nlink !== 1 || info.size > maxBytes || (info.mode & 0o022) ||
      (exactMode !== undefined && (info.mode & 0o7777) !== exactMode)) throw new Error('Unsafe Hosting apply transaction file.');
    const bytes = Buffer.alloc(info.size + 1);
    if (readSync(fd, bytes, 0, bytes.length, 0) !== info.size) throw new Error('Hosting apply transaction changed during read.');
    return bytes.subarray(0, info.size);
  } finally { closeSync(fd); }
}

function readJournal(oma: string): Journal | undefined {
  const data = privateFile(join(oma, checkpoint), 6 * maxSource + 2048, 0o600);
  if (!data) return;
  try { return journalSchema.parse(JSON.parse(data.toString('utf8'))); }
  catch { throw new Error('Invalid private Hosting apply transaction.'); }
}

function syncDirectory(oma: string) {
  const fd = openSync(oma, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function writePrivate(oma: string, name: string, value: string) {
  const tmp = join(oma, `.${name}.${randomUUID()}`);
  const fd = openSync(tmp, 'wx', 0o600);
  try {
    try { writeFileSync(fd, value); fsyncSync(fd); }
    finally { closeSync(fd); }
    renameSync(tmp, join(oma, name));
    syncDirectory(oma);
  } finally { rmSync(tmp, { force: true }); }
}

const save = (oma: string, record: Journal) => writePrivate(oma, checkpoint, `${JSON.stringify(record)}\n`);
const fingerprint = (oma: string, name: 'oma-native-stack.json' | 'native-install.json' | typeof checkoutArtifactFile) => {
  const bytes = privateFile(join(oma, name), 128 * 1024);
  return bytes ? hash(bytes) : null;
};
const deploymentFingerprint = (oma: string) => fingerprint(oma,
  lstatSync(join(oma, localDevMarker), { throwIfNoEntry: false }) ? checkoutArtifactFile : 'oma-native-stack.json');
const operatorSource = (oma: string) => privateFile(join(oma, operatorConfigName), maxSource);

export function readHostingApplyState(directory: string): HostingApplyState | undefined {
  const oma = protectedOma(directory, false);
  const record = oma && readJournal(oma);
  if (!record) return;
  if (record.phase === 'complete' && record.config !== operatorDigest(oma!)) return;
  return 'result' in record && record.result ? record.result : { state: 'applying' };
}

function operatorDigest(oma: string) {
  const source = operatorSource(oma);
  return source ? hash(source) : null;
}

type PublicAccessTarget = { source: string; mode: string; consoleUrl: string; connectorOwner?: string };

function publicAccessFingerprint({ source, mode, consoleUrl, connectorOwner }: PublicAccessTarget) {
  return hash(JSON.stringify([source, mode, consoleUrl, connectorOwner]));
}

export function hasConsolePublicAccessReceipt(oma: string, target: PublicAccessTarget) {
  return privateFile(join(oma, publicAccessReceipt), 64, 0o600)?.toString('utf8') === publicAccessFingerprint(target);
}

const verification = z.object({ target: digest, identity: digest, at: z.iso.datetime() });

export function readConsolePublicVerification(oma: string, target: PublicAccessTarget, identity: string) {
  try {
    const data = privateFile(join(oma, publicVerificationReceipt), 512, 0o600);
    if (!data) return;
    const record = verification.parse(JSON.parse(data.toString('utf8')));
    if (record.target === publicAccessFingerprint(target) && record.identity === identity) return record.at;
  } catch { /* An unusable receipt cannot verify an address. */ }
}

/** Called only after off-host proof and a fresh target check under the hosting operation locks. */
export function recordConsolePublicVerification(oma: string, target: PublicAccessTarget, identity: string) {
  writePrivate(oma, publicVerificationReceipt, JSON.stringify({ target: publicAccessFingerprint(target), identity, at: new Date().toISOString() }));
}

/** The caller has checked the active origin and holds the hosting operation locks. */
export function recordConsolePublicAccess(oma: string, target: PublicAccessTarget) {
  writePrivate(oma, publicAccessReceipt, publicAccessFingerprint(target));
}

/** Called by the new supervisor while holding the catalog route mutation lock. */
export function isActivatingHostingRoutes(oma: string) {
  const record = readJournal(oma);
  return record?.phase === 'activating' && operatorDigest(oma) === record.job.next;
}

/** Keep the old connector process, not its routes, until the new mode is locally ready. */
export function isPreservingOwnHostingConnector(oma: string) {
  const record = readJournal(oma);
  if (record?.phase !== 'activating' || !record.job.ownConnectorToDisable || operatorDigest(oma) !== record.job.next) return false;
  const connector = readManagedConnectorState(oma);
  if (connector?.mode !== 'own' || connector.owner !== record.job.ownConnectorToDisable) throw new Error('Cloudflare connector ownership changed during Hosting apply.');
  return true;
}

async function launchWorker(directory: string) {
  const entry = process.argv[1];
  if (!entry) throw new Error('No native CLI entry point for Hosting apply.');
  const args = [...(entry.startsWith('/$bunfs/') ? [] : [entry]), '_hosting-apply'];
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: directory, detached: true, stdio: 'ignore', env: installedBaseEnv });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

/** Caller must hold .operation and have staged the exact next operator settings. */
export async function queueHostingApply(directory: string, input: HostingApplyInput,
  { launch = launchWorker }: { launch?: (directory: string) => Promise<void> } = {}) {
  directory = realpathSync(directory);
  const oma = protectedOma(directory, true)!;
  const lock = lstatSync(join(oma, '.operation'), { throwIfNoEntry: false });
  if (!lock?.isDirectory() || lock.uid !== process.geteuid?.() || (lock.mode & 0o7777) !== 0o700) {
    throw new Error('Hosting apply must be queued while the lifecycle operation lock is held.');
  }
  const prior = readJournal(oma);
  if (prior && prior.phase !== 'complete') throw new Error('A Hosting apply or recovery is already queued.');
  const { previous, next } = input;
  const previousExisted = input.previousExisted ?? previous !== '';
  if (!previousExisted && previous !== '') throw new Error('Cannot record prior contents for an absent operator settings file.');
  const staged = operatorSource(oma);
  if (Buffer.byteLength(previous) > maxSource || Buffer.byteLength(next) > maxSource || !staged?.equals(Buffer.from(next))) {
    throw new Error('Staged Hosting settings changed; retry from Settings.');
  }
  const config = parseOperatorConfig(next);
  const priorConfig = parseOperatorConfig(previous);
  const consoleUrl = consoleOrigin(input.consoleUrl).origin;
  if ((config.ingress?.mode ?? 'local') !== input.mode || (config.console?.url && consoleOrigin(config.console.url).origin !== consoleUrl)) {
    throw new Error('Hosting apply does not match the staged settings.');
  }
  const ownConnectorToDisable = input.ownConnectorToDisable;
  if (ownConnectorToDisable) {
    const connector = readManagedConnectorState(oma);
    if (priorConfig.ingress?.mode !== 'tunnel' || input.mode === 'tunnel' || connector?.mode !== 'own' || connector.owner !== ownConnectorToDisable ||
        !priorConfig.console?.url || consoleOrigin(priorConfig.console.url).origin !== connector.consoleUrl) {
      throw new Error('Cannot switch away from an unverified Cloudflare connector.');
    }
  }
  const job = jobSchema.parse({ id: randomUUID(), previous, previousExisted, next: hash(next), mode: input.mode, consoleUrl, ownConnectorToDisable,
    deployment: deploymentFingerprint(oma), pin: fingerprint(oma, 'native-install.json') });
  save(oma, { schema: 1, phase: 'queued', job });
  try { await launch(directory); }
  catch {
    if (prior) save(oma, prior);
    else { rmSync(join(oma, checkpoint)); syncDirectory(oma); }
    throw new Error('Could not launch the Hosting apply worker.');
  }
}

// Only reclaim locks this worker created. A unique marker means a racing retry
// cannot unlink the marker of a successor or remove someone else's lock directory.
function recoverWorkerLock(lock: string) {
  const info = lstatSync(lock, { throwIfNoEntry: false });
  if (!info?.isDirectory() || info.uid !== process.geteuid?.() || (info.mode & 0o7777) !== 0o700) return false;
  try {
    const entries = readdirSync(lock);
    const owner = entries.length === 1 && /^hosting-([1-9][0-9]{0,9})-[a-f0-9-]{36}$/.exec(entries[0]);
    if (!owner || !privateFile(join(lock, entries[0]), 0, 0o600)) return false;
    const pid = Number(owner[1]);
    if (pid > 0x7fffffff) return false;
    try { process.kill(pid, 0); return false; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') return false; }
    unlinkSync(join(lock, entries[0]));
    rmdirSync(lock);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

export async function runQueuedHostingApply(directory: string, dependencies?: HostingApplyDependencies) {
  const oma = protectedOma(directory, false);
  if (!oma) return;
  const lock = join(oma, '.operation');
  const initial = readJournal(oma);
  if (!initial) return;
  if (initial.phase === 'complete') { recoverWorkerLock(lock); return; }
  if (!dependencies) throw new Error('Missing native lifecycle adapter for Hosting apply.');
  const { lifecycle, preflight, verify, docker, responseGraceMs = 1_000, lockTimeoutMs = 120_000 } = dependencies;
  const marker = join(lock, `hosting-${process.pid}-${randomUUID()}`);
  const started = performance.now();
  for (;;) {
    try { mkdirSync(lock, { mode: 0o700 }); break; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (recoverWorkerLock(lock)) continue;
      if (performance.now() - started >= lockTimeoutMs) throw new Error('Hosting apply is still queued because another OMA operation holds the lock.');
      await Bun.sleep(100);
    }
  }
  const owner = stackOperationIdentity(oma);
  const ownsLock = () => assertStackOperation(oma, owner);
  try {
    writeFileSync(marker, '', { flag: 'wx', mode: 0o600 });
    const record = readJournal(oma);
    if (!record || record.phase === 'complete' || record.job.id !== initial.job.id) return;
    if (responseGraceMs > 0) await Bun.sleep(responseGraceMs);
    const { job } = record;
    const finish = (result: z.infer<typeof resultSchema>) => {
      ownsLock();
      save(oma, { schema: 1, phase: 'complete', config: operatorDigest(oma), result });
    };
    const matches = (expected: string | null) => {
      ownsLock();
      const source = operatorSource(oma);
      return (source ? hash(source) : null) === expected && deploymentFingerprint(oma) === job.deployment;
    };
    const restart = async (source: string | null) => {
      for (const verb of ['stop', 'setup', 'start'] as const) {
        if (!matches(source)) throw new Error('Hosting settings or the installed release changed.');
        await lifecycle(verb);
      }
      if (!matches(source)) throw new Error('Hosting settings or the installed release changed.');
    };
    const completeActivation = async () => {
      if (job.ownConnectorToDisable) {
        if (!matches(job.next)) {
          finish({ state: 'failed', message: 'Hosting settings changed before connector cleanup. Check the installation from private recovery.' });
          return;
        }
        // Once the replacement is ready, recovery must not rerun activation
        // or roll back after changing the old connector's desired state.
        save(oma, { schema: 1, phase: 'retiring', job });
        try {
          if (!docker) throw new Error('Missing Docker adapter for connector retirement.');
          const { disableManagedConnector } = await import('./managed-tunnel-connector');
          await disableManagedConnector(oma, docker(), job.ownConnectorToDisable);
        } catch {
          finish({ state: 'failed', message: 'The replacement hosting mode is locally ready, but the old Cloudflare connector cleanup failed. Ask the host operator to review the connector and retry cleanup with oma tunnel disable --apply.' });
          return;
        }
        if (!matches(job.next)) {
          finish({ state: 'failed', message: 'Hosting settings changed during connector cleanup. Check the installation from private recovery.' });
          return;
        }
      }
      // Native start verifies local ingress, not access from another network.
      finish(job.mode === 'local' && !job.consoleUrl.startsWith('https:') ? { state: 'live' } : { state: 'pending',
        message: job.mode === 'public-http' ? 'Local Console and HTTP listener are ready. Verify the HTTP URL from an allowed client; external reachability has not been checked.'
          : 'Local Console is ready. Verify HTTPS from an external network; public HTTPS has not been checked.' });
    };
    if (record.phase === 'retiring') return await completeActivation();
    let restoreServices = record.phase === 'rollback' ? record.restart : record.phase === 'activating';
    if (record.phase !== 'rollback') {
      if (!matches(job.next) || record.phase === 'queued' && fingerprint(oma, 'native-install.json') !== job.pin) {
        finish({ state: 'failed', message: record.phase === 'queued'
          ? 'Hosting settings, installed release, or applied deployment changed before activation. No service changes were made.'
          : 'Hosting settings or the installed release changed during activation. Use private host recovery and oma doctor.' });
        return;
      }
      let activated = false;
      try {
        if (job.ownConnectorToDisable && !docker) throw new Error('Missing Docker adapter for connector retirement.');
        const settings = nativeDeploymentSettings(directory, Boolean(lstatSync(join(oma, 'camofox.key'), { throwIfNoEntry: false })));
        if (settings.console.OMA_APP_URL !== job.consoleUrl) throw new Error('Hosting apply does not match the staged Console origin.');
        await validateCatalogIngress(oma, settings);
        await preflight?.(settings);
        ownsLock();
        save(oma, { schema: 1, phase: 'activating', job });
        if (job.ownConnectorToDisable && !isPreservingOwnHostingConnector(oma)) throw new Error('Cannot preserve the old Cloudflare connector.');
        restoreServices = true;
        await restart(job.next);
        await verify?.(job.mode);
        if (!matches(job.next)) throw new Error('Hosting settings or the installed release changed during verification.');
        activated = true;
      }
      catch { /* The rollback checkpoint must be on disk before modifying the operator file. */ }
      if (activated) return await completeActivation();
    }
    const rollback = { schema: 1, phase: 'rollback', job, restart: restoreServices } as const;
    ownsLock();
    save(oma, rollback);
    try {
      const previous = job.previousExisted ? hash(job.previous) : null;
      if (matches(job.next)) {
        if (job.previousExisted) writePrivate(oma, operatorConfigName, job.previous);
        else { rmSync(join(oma, operatorConfigName)); syncDirectory(oma); }
      } else if (record.phase !== 'rollback' || !matches(previous)) {
        throw new Error('Hosting settings changed before rollback.');
      }
      if (restoreServices) {
        await restart(previous);
        if (job.ownConnectorToDisable) await verify?.('tunnel');
      }
    } catch {
      ownsLock();
      save(oma, { ...rollback, result: { state: 'failed',
        message: 'Hosting apply failed and could not restore the previous local Console. Use private host recovery and oma doctor.' } });
      return;
    }
    finish({ state: 'failed', message: restoreServices
      ? 'Hosting apply failed. The previous settings and local Console were restored.'
      : 'Hosting preflight failed. The previous settings were restored without restarting services.' });
  } finally {
    ownsLock();
    rmSync(marker, { force: true });
    rmdirSync(lock);
  }
}
