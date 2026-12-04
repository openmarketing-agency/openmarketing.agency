import { spawn } from 'node:child_process';
import { closeSync, fstatSync, writeSync } from 'node:fs';
import { progress } from './progress';

/** The terminal owns the relay; Docker and the lifecycle runner are in a separate session. */
export async function withGracefulInterrupt(argv: string[], work: (signal: AbortSignal) => Promise<void>) {
  const abort = new AbortController();
  const interrupt = () => abort.abort();
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
  for (const signal of signals) process.on(signal, interrupt);
  try {
    if (process.env.OMA_STACK_RUNNER === '1' && process.connected && process.send) {
      delete process.env.OMA_STACK_RUNNER;
      process.once('disconnect', interrupt);
      process.send('oma-ready', error => { if (error) interrupt(); });
      try { return await work(abort.signal); }
      finally {
        process.off('disconnect', interrupt);
        if (process.connected) process.disconnect?.();
      }
    }

    const fdText = process.env.OMA_DEV_READY_FD;
    let fd: number | undefined;
    if (fdText !== undefined) {
      fd = Number(fdText);
      if (!Number.isSafeInteger(fd) || fd < 3 || !fstatSync(fd).isFIFO()) throw new Error('Invalid OMA foreground readiness pipe.');
      try { writeSync(fd, '1'); } finally { closeSync(fd); }
    }
    const entry = process.argv[1];
    const args = [...(entry.startsWith('/$bunfs/') ? [] : [entry]), ...argv];
    const env: NodeJS.ProcessEnv = { ...process.env, OMA_STACK_RUNNER: '1' };
    delete env.OMA_DEV_READY_FD;
    await new Promise<void>((resolve, reject) => {
      const child = spawn(process.execPath, args, { detached: true, env, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
      let ready = false;
      const stop = () => {
        if (fd === undefined) progress('Shutdown requested; waiting for OMA to finish.');
        if (ready) child.kill('SIGINT');
      };
      abort.signal.addEventListener('abort', stop, { once: true });
      child.on('message', (message: unknown) => {
        if (ready || message !== 'oma-ready') return;
        ready = true;
        if (abort.signal.aborted) child.kill('SIGINT');
      });
      child.once('error', reject);
      child.once('exit', (code, signal) => {
        abort.signal.removeEventListener('abort', stop);
        if (code !== null) { process.exitCode = code; resolve(); }
        else reject(new Error(`OMA lifecycle exited unexpectedly (${signal}).`));
      });
    });
  } finally {
    for (const signal of signals) process.off(signal, interrupt);
  }
}
