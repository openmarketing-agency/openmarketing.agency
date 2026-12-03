import { spawn, type ChildProcess } from 'node:child_process';
import { closeSync, constants, fstatSync, openSync } from 'node:fs';
import { signalOwnedGroup, waitForOwnedGroup } from './owned-process-group';

export type ForegroundCommand = {
  argv: readonly [string, ...string[]];
  cwd: string;
  env: Record<string, string>;
  log?: string;
  /** A verified regular file delivered as fd 0, never as argv or an env value. */
  privateInput?: { path: string; uid: number };
};
type State = 'inactive' | 'active' | 'activating' | 'failed';
export class WorkerFailure<Name extends string = string> extends Error {
  constructor(readonly worker: Name, readonly reason: 'startup' | 'restart_limit', readonly exitCode: number | null, cause?: unknown) {
    super(reason === 'restart_limit' ? `OMA ${worker} reached its restart limit; check its log.` : `OMA ${worker} failed; check its log.`, { cause });
  }
}
type Worker = {
  spec: ForegroundCommand;
  state: State;
  exits: number[];
  child?: ChildProcess;
  ended?: Promise<void>;
  cleanup?: Promise<void>;
  timer?: ReturnType<typeof setTimeout>;
  stopping: boolean;
};

export function createForegroundSupervisor<Name extends string>({ retries = 3, retryDelayMs = 500, stopWarningMs = 30_000 } = {}) {
  const workers = new Map<Name, Worker>();
  let reportFailure!: (failure: WorkerFailure<Name>) => void;
  const failure = new Promise<WorkerFailure<Name>>(resolve => { reportFailure = resolve; });
  let closing = false;
  let teardown: Promise<void> | undefined;

  async function terminate(name: Name, child: ChildProcess | undefined, ended: Promise<void> | undefined) {
    if (child && signalOwnedGroup(child, 'SIGTERM')) {
      const warning = setTimeout(() => console.error(`==> Still waiting for OMA ${name} to shut down gracefully.`), stopWarningMs);
      try { await waitForOwnedGroup(child); }
      finally { clearTimeout(warning); }
    }
    await ended;
  }

  function launch(name: Name, worker: Worker) {
    const { spec } = worker;
    let fd: number | undefined;
    let input: number | undefined;
    let child: ChildProcess;
    try {
      if (spec.log) {
        fd = openSync(spec.log, constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        const stat = fstatSync(fd);
        if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.geteuid?.() || (stat.mode & 0o777) !== 0o600) {
          throw new Error('Unsafe OMA worker log.');
        }
      }
      if (spec.privateInput) {
        input = openSync(spec.privateInput.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        const stat = fstatSync(input);
        if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== spec.privateInput.uid ||
            (stat.mode & 0o7777) !== 0o400 || stat.size !== 64) throw new Error('Unsafe OMA private worker input.');
      }
      child = spawn(spec.argv[0], spec.argv.slice(1), { cwd: spec.cwd, env: spec.env, detached: true,
        stdio: [input ?? 'ignore', fd ?? 'ignore', fd ?? 'ignore'] });
    } finally {
      if (input !== undefined) closeSync(input);
      if (fd !== undefined) closeSync(fd);
    }
    worker.child = child;
    worker.state = 'activating';
    worker.ended = new Promise(resolve => {
      child.once('spawn', () => { if (!worker.stopping) worker.state = 'active'; });
      child.once('error', resolve);
      child.once('exit', resolve);
    });
    void worker.ended.then(() => {
      if (worker.stopping) return;
      worker.state = 'activating';
      worker.cleanup = terminate(name, child, undefined);
      return worker.cleanup.then(() => {
        if (worker.stopping) return;
        worker.cleanup = undefined;
        worker.child = undefined;
        worker.ended = undefined;
        const now = performance.now();
        worker.exits = [...worker.exits.filter(exit => now - exit < 60_000), now];
        if (worker.exits.length > retries) throw new WorkerFailure(name, 'restart_limit', child.exitCode);
        worker.timer = setTimeout(() => {
          worker.timer = undefined;
          try { launch(name, worker); } catch (error) { fail(name, worker, error); }
        }, retryDelayMs * 2 ** (worker.exits.length - 1));
      });
    }).catch(error => { if (!worker.stopping) fail(name, worker, error); });
  }

  function fail(name: Name, worker: Worker, error: unknown) {
    worker.state = 'failed';
    reportFailure(error instanceof WorkerFailure && error.worker === name ? error as WorkerFailure<Name> :
      new WorkerFailure(name, 'startup', worker.child?.exitCode ?? null, error));
  }

  function start(name: Name, spec: ForegroundCommand) {
    if (closing || workers.has(name)) throw new Error(`Cannot start ${name}: supervisor closing or worker already registered.`);
    const worker: Worker = { spec, state: 'activating', exits: [], stopping: false };
    workers.set(name, worker);
    try { launch(name, worker); } catch (error) { workers.delete(name); throw error; }
  }

  async function stop(name: Name) {
    const worker = workers.get(name);
    if (!worker) return;
    worker.stopping = true;
    clearTimeout(worker.timer);
    worker.cleanup ??= terminate(name, worker.child, worker.ended);
    await worker.cleanup;
    workers.delete(name);
  }

  function shutdown() {
    closing = true;
    return teardown ??= (async () => {
      let error: unknown;
      for (const name of [...workers.keys()].reverse()) {
        try { await stop(name); } catch (failure) { error ??= failure; }
      }
      if (error) throw error;
    })();
  }

  return { start, stop, shutdown, failure, state: (name: Name): State => workers.get(name)?.state ?? 'inactive' };
}
