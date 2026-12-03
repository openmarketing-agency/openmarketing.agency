import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { devSocketEntry, listenForDevControl, type DevLifecycleVerb, type DevState } from './dev-control';
import { installedBaseEnv } from '../../../src/native-docker';
import type { NativeSettings } from '../../../src/native-compose';

export const devSessionDirectory = '.dev-session';
const sessionFile = (directory: string) => join(directory, '.oma', devSessionDirectory, 'ready.json');
const operationLock = (directory: string) => join(directory, '.oma', '.operation');
const safePath = z.string().max(4096).refine(value => isAbsolute(value) && !/[\p{Cc}]/u.test(value));
const dockerPin = z.strictObject({ binary: safePath, host: z.string().startsWith('unix://').max(4096), home: safePath });
export type DevDockerPin = z.infer<typeof dockerPin>;

export function devDockerOptions(value: unknown) {
  const { binary, host, home } = dockerPin.parse(value);
  const socket = host.slice('unix://'.length);
  if (!safePath.safeParse(socket).success || !statSync(socket, { throwIfNoEntry: false })?.isSocket()) {
    throw new Error('Local OMA development requires its pinned local Unix Docker socket.');
  }
  const entry = statSync(binary, { throwIfNoEntry: false });
  if (!entry?.isFile() || !(entry.mode & 0o111) || (entry.mode & 0o022) || ![0, process.geteuid?.()].includes(entry.uid)) {
    throw new Error('The pinned local dev Docker executable is unavailable or unsafe.');
  }
  return { dockerBinary: binary, dockerEnv: { ...installedBaseEnv, HOME: home, DOCKER_HOST: host } };
}

export async function withDevOperation<T>(directory: string, work: () => T | Promise<T>) {
  const lock = operationLock(directory);
  try { mkdirSync(lock, { mode: 0o700 }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('An OMA operation already owns this checkout. Retry when it finishes.');
    throw error;
  }
  const owner = inode(lstatSync(lock));
  try { return await work(); }
  finally {
    const current = lstatSync(lock, { throwIfNoEntry: false });
    if (!current || inode(current) !== owner) throw new Error('OMA operation lost its .operation lock.');
    rmdirSync(lock);
  }
}

function privateDirectory(path: string) {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (entry && (!entry.isDirectory() || entry.uid !== process.geteuid?.() || (entry.mode & 0o7777) !== 0o700)) {
    throw new Error(`Unsafe local OMA operation directory: ${path}`);
  }
  return entry;
}

const inode = (entry: { dev: number; ino: number }) => `${entry.dev}:${entry.ino}`;
export function devOperationIdentity(directory: string) {
  const entry = privateDirectory(operationLock(directory));
  if (!entry) throw new Error('Dev Hosting lifecycle requires the caller to hold .operation.');
  return inode(entry);
}

function processStarted(pid: number) {
  // Reject dead/zombie owners and bind the ready record to this incarnation of the PID.
  const result = spawnSync('/bin/ps', ['-p', String(pid), '-o', 'state=', '-o', 'lstart='], {
    encoding: 'utf8', env: { LC_ALL: 'C', TZ: 'UTC' }, timeout: 2_000,
  });
  return result.status === 0 ? /^[^Z\s]\S*\s+(.+)$/.exec(result.stdout.trim())?.[1] : undefined;
}

const port = z.number().int().min(1).max(65_535);
const readySchema = z.strictObject({
  pid: z.number().int().min(1).max(0x7fffffff), started: z.string().max(80), socket: z.string().regex(/^[0-9]+:[0-9]+$/),
  settings: z.strictObject({
    ports: z.strictObject({ gateway: port, workspace: port, dashboard: port, console: port, camofox: port, appManager: port }),
    console: z.record(z.string(), z.string()), platformManaged: z.boolean().optional(), incidentMonitoring: z.boolean().optional(),
    ingress: z.strictObject({
      listeners: z.strictObject({ tls: z.enum(['off', 'acme']).optional(), bind_address: z.string().optional(), http_port: port.optional(),
        https_port: port.optional(), private_port: port.optional(), public_console_port: port.optional(), acme_email: z.string().nullable().optional(),
        console_port: port.optional() }),
      backendPort: port, trustedPeers: z.array(z.string()), tunnel: z.literal(true).optional(),
    }).optional(),
  }),
});

export function readDevReadySettings(directory: string): NativeSettings {
  const unavailable = () => new Error('OMA dev has no ready, applied Hosting settings. Start local development and wait for readiness.');
  const parent = join(directory, '.oma', devSessionDirectory);
  const owner = privateDirectory(parent), socket = devSocketEntry(directory);
  if (!owner || !socket) throw unavailable();
  let fd: number;
  try { fd = openSync(sessionFile(directory), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch { throw unavailable(); }
  try {
    const entry = fstatSync(fd);
    if (!entry.isFile() || entry.uid !== process.geteuid?.() || entry.nlink !== 1 || (entry.mode & 0o7777) !== 0o600 || entry.size > 64 * 1024) throw unavailable();
    const bytes = Buffer.alloc(entry.size + 1);
    if (readSync(fd, bytes, 0, bytes.length, 0) !== entry.size) throw unavailable();
    const ready = readySchema.parse(JSON.parse(bytes.subarray(0, entry.size).toString('utf8')));
    if (ready.started !== processStarted(ready.pid) || ready.socket !== inode(socket)) throw unavailable();
    // The owner may have withdrawn readiness while process identity was checked.
    const current = lstatSync(sessionFile(directory), { throwIfNoEntry: false }), liveSocket = devSocketEntry(directory);
    if (!current || inode(current) !== inode(entry) || !liveSocket || inode(liveSocket) !== ready.socket) throw unavailable();
    return ready.settings;
  } catch { throw unavailable(); }
  finally { closeSync(fd); }
}

type Session = {
  prepareDocker(signal: AbortSignal): Promise<DevDockerPin>;
  setup(signal: AbortSignal): Promise<void>;
  start(pin: DevDockerPin, control: { signal: AbortSignal; ready(): boolean; failed(error: unknown): void }): {
    applied: Promise<NativeSettings>; stop(): Promise<void>;
  };
};

/** Keep the owner and control socket alive while the Hosting worker cycles the stack. */
export async function runDevSession(directory: string, session: Session) {
  const path = join(directory, '.oma', devSessionDirectory), readyFile = sessionFile(directory);
  const lifetime = new AbortController();
  let state: DevState = 'starting', pin: DevDockerPin | undefined;
  let closeControl: (() => Promise<void>) | undefined;
  let runtime: { abort: AbortController; clean?: () => Promise<void> } | undefined;
  let pending = Promise.resolve();
  let owned = false;
  const withdraw = () => { if (owned) rmSync(readyFile, { force: true }); };
  const stop = () => {
    state = 'stopping';
    lifetime.abort();
    runtime?.abort.abort(lifetime.signal.reason);
    withdraw();
  };
  const stopRuntime = async () => {
    withdraw();
    if (state !== 'stopping') state = 'paused';
    runtime?.abort.abort();
    await runtime?.clean?.();
    runtime = undefined;
  };
  const checkOperation = (transaction: string) => {
    if (devOperationIdentity(directory) !== transaction) throw new Error('The dev Hosting transaction lost its operation lock.');
  };
  const startRuntime = async (transaction: string) => {
    lifetime.signal.throwIfAborted();
    if (!pin || runtime) throw new Error('Stop the current dev services before starting them.');
    state = 'starting';
    const worker = { abort: new AbortController(), clean: undefined as (() => Promise<void>) | undefined };
    runtime = worker;
    const ready = () => state === 'ready' && runtime === worker && !worker.abort.signal.aborted;
    const failed = (error: unknown) => {
      if (worker.abort.signal.aborted) return;
      if (ready()) lifetime.abort(error);
      worker.abort.abort(error);
    };
    try {
      const running = session.start(pin, { signal: worker.abort.signal, ready, failed });
      worker.clean = running.stop;
      const applied = await running.applied;
      worker.abort.signal.throwIfAborted();
      checkOperation(transaction);
      const socket = devSocketEntry(directory), started = processStarted(process.pid);
      if (!socket || !started) throw new Error('Could not prove applied local dev settings.');
      const tmp = join(path, `.ready-${randomUUID()}`);
      try {
        const record = readySchema.parse({ pid: process.pid, started, socket: inode(socket), settings: applied });
        writeFileSync(tmp, JSON.stringify(record), { mode: 0o600, flag: 'wx' });
        renameSync(tmp, readyFile);
      } finally { rmSync(tmp, { force: true }); }
      state = 'ready';
    } catch (cause) {
      try { await stopRuntime(); }
      catch (error) { throw new AggregateError([cause, error], 'Local dev start and cleanup failed.'); }
      throw cause;
    }
  };
  const lifecycle = (verb: DevLifecycleVerb, transaction: string) => {
    // A disconnect does not cancel the lifecycle. A recovered journal queues
    // behind any in-flight command, then revalidates its own lock before acting.
    const work = pending.then(async () => {
      lifetime.signal.throwIfAborted();
      checkOperation(transaction);
      if (!pin) throw new Error('The dev Docker backend is not ready.');
      if (verb === 'stop') await stopRuntime();
      else if (verb === 'start') await startRuntime(transaction);
      else {
        if (state !== 'paused' || runtime) throw new Error('Stop dev services before Hosting setup.');
        await session.setup(lifetime.signal);
      }
      lifetime.signal.throwIfAborted();
      checkOperation(transaction);
    });
    pending = work.catch(error => {
      if (!lifetime.signal.aborted) console.error(`Dev Hosting ${verb} failed: ${error instanceof Error ? error.message : 'unknown error'}`);
    });
    return work;
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    await withDevOperation(directory, async () => {
      const transaction = devOperationIdentity(directory);
      try { mkdirSync(path, { mode: 0o700 }); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('OMA dev already owns this checkout. Run oma status or oma stop.');
        throw error;
      }
      owned = true;
      closeControl = await listenForDevControl(() => state, stop, directory, {
        docker: () => pin && !lifetime.signal.aborted ? JSON.stringify(pin) : 'unavailable', lifecycle,
      });
      lifetime.signal.throwIfAborted();
      pin = await session.prepareDocker(lifetime.signal);
      await startRuntime(transaction);
    });
    if (!lifetime.signal.aborted) await new Promise<void>(resolve => lifetime.signal.addEventListener('abort', () => resolve(), { once: true }));
    lifetime.signal.throwIfAborted();
  } catch (error) {
    if (!(lifetime.signal.aborted && lifetime.signal.reason?.name === 'AbortError')) throw error;
  } finally {
    try {
      stop();
      await pending;
      await stopRuntime();
    } finally {
      try { await closeControl?.(); }
      finally {
        if (owned) rmdirSync(path);
        process.off('SIGINT', stop);
        process.off('SIGTERM', stop);
      }
    }
  }
}
