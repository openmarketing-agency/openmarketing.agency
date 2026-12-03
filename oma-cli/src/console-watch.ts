import { spawn } from 'node:child_process';

/** Stop Compose Watch and its CLI plugin together before the stack tears down. */
export async function watchLocalCompose(args: readonly [string, ...string[]], options: {
  cwd: string; env: NodeJS.ProcessEnv; signal: AbortSignal;
}) {
  const { cwd, env, signal } = options;
  signal.throwIfAborted();
  const child = spawn(args[0], args.slice(1), { cwd, env, detached: true, stdio: ['ignore', 'inherit', 'inherit'] });
  const exited = new Promise<{ code: number | null; exitSignal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, exitSignal) => resolve({ code, exitSignal }));
  });
  let onAbort!: () => void;
  const aborted = new Promise<void>(resolve => { onAbort = resolve; });
  signal.addEventListener('abort', onAbort, { once: true });
  function signalGroup(value: NodeJS.Signals | 0) {
    if (!child.pid) return false;
    try { return process.kill(-child.pid, value); }
    catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === 'ESRCH') return false;
      // macOS can report EPERM when checking a group whose leader has just exited.
      if (code === 'EPERM' && value === 0 && process.platform === 'darwin') {
        return child.exitCode === null && child.signalCode === null;
      }
      throw error;
    }
  }
  try {
    const result = await Promise.race([exited, aborted]);
    signal.throwIfAborted();
    if (result && result.code !== 0) throw new Error(`${args[0]} exited with ${result.code ?? result.exitSignal}.`);
  } finally {
    signal.removeEventListener('abort', onAbort);
    // The Docker CLI can exit before its Compose plugin. Drain the entire owned group.
    if (signalGroup('SIGINT')) {
      const deadline = performance.now() + 2_000;
      while (performance.now() < deadline && signalGroup(0)) await Bun.sleep(25);
      if (signalGroup(0)) signalGroup('SIGKILL');
      const stopped = await Promise.race([exited.then(() => true, () => true), Bun.sleep(1_000).then(() => false)]);
      if (!stopped) throw new Error('Could not stop Docker Compose Watch.');
    }
  }
}

/** Own the auxiliary child for the lifetime of the healthy development Console. */
export function consoleWatch(run: (signal: AbortSignal) => Promise<void>, warn: (text: string) => void) {
  let worker: { abort: AbortController; done: Promise<unknown> } | undefined;
  const start = () => {
    if (worker) return;
    const abort = new AbortController();
    const done = (async () => {
      try {
        while (!abort.signal.aborted) {
          try { await run(abort.signal); }
          catch (error) { if (abort.signal.aborted) throw error; }
          if (abort.signal.aborted) return;
          warn('Console Watch exited; retrying in 5 seconds. Check Docker Compose and the supervisor log.');
          await new Promise<void>(resolve => {
            const retry = () => { clearTimeout(timer); abort.signal.removeEventListener('abort', retry); resolve(); };
            const timer = setTimeout(retry, 5_000);
            abort.signal.addEventListener('abort', retry, { once: true });
          });
        }
      } catch (error) { if (error !== abort.signal.reason) return error; }
    })();
    worker = { abort, done };
  };
  const stop = async () => {
    const active = worker;
    if (!active) return;
    active.abort.abort();
    const error = await active.done;
    if (worker === active) worker = undefined;
    if (error) throw error;
  };
  return { start, stop };
}