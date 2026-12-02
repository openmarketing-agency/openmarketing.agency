import { spawn, type ChildProcess } from 'node:child_process';
import { closeSync, constants, fstatSync, openSync } from 'node:fs';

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

function signalGroup(pid: number, signal: NodeJS.Signals | 0, child: ChildProcess) {
  try { process.kill(-pid, signal); return true; }
  catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ESRCH') return false;
    if (code === 'EPERM' && signal === 0) {
      // kill(0) may see a Darwin group during exit before the child exit event.
      // Give the owned child time to exit instead of failing teardown.
      return process.platform !== 'darwin' || (child.exitCode === null && child.signalCode === null);
    }
    throw new Error(`Could not signal OMA worker group ${pid} (${signal}, ${code ?? 'unknown'}, exit=${child.exitCode}, signal=${child.signalCode}): ${(error as Error).message}`);
  }
}

export function createForegroundSupervisor<Name extends string>({ retries = 3, retryDelayMs = 500, stopTimeoutMs = 5_000 } = {}) {
  const workers = new Map<Name, Worker>();
  let reportFailure!: (failure: WorkerFailure<Name>) => void;
  const failure = new Promise<WorkerFailure<Name>>(resolve => { reportFailure = resolve; });
  let closing = false;
  let teardown: Promise<void> | undefined;

  async function terminate(child: ChildProcess | undefined, ended: Promise<void> | undefined) {
    const pid = child?.pid;
    if (child && pid && signalGroup(pid, 'SIGTERM', child)) {
      const deadline = performance.now() + stopTimeoutMs;
      while (performance.now() < deadline && signalGroup(pid, 0, child)) await Bun.sleep(25);
      if (signalGroup(pid, 0, child)) signalGroup(pid, 'SIGKILL', child);
    }
    if (ended) await Promise.race([ended, Bun.sleep(1_000).then(() => {
      if (child?.exitCode === null && child.signalCode === null) throw new Error('Could not stop an owned OMA worker.');
    })]);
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
      worker.cleanup = terminate(child, undefined);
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
    worker.cleanup ??= terminate(worker.child, worker.ended);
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
