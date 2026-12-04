import { AsyncLocalStorage } from 'node:async_hooks';

// Scope nested CLI work to a command, including installer rollback and child output.
const jsonOutput = new AsyncLocalStorage<boolean>();

export const withProgressOutput = <T>(json: boolean, work: () => T): T => jsonOutput.run(json, work);
export const progressEnabled = () => !jsonOutput.getStore();
export function progress(message: string) {
  if (progressEnabled()) console.log(`==> ${message}`);
}
export function warning(message: string) {
  console.warn(`Warning: ${message}`);
}

function byteSize(bytes: number) {
  const units = ['B', 'KiB', 'MiB', 'GiB'];
  let unit = 0;
  while (bytes >= 1024 && unit < units.length - 1) { bytes /= 1024; unit++; }
  return `${unit === 0 ? bytes : bytes.toFixed(1)} ${units[unit]}`;
}

/** Show elapsed activity, or a measured transfer when the caller reports bytes. */
export async function trackProgress<T>(work: (report: (received: number, total?: number) => void) => Promise<T>): Promise<T> {
  if (!progressEnabled()) return work(() => {});
  const terminal = process.stdout.isTTY && process.env.TERM !== 'dumb';
  const started = performance.now();
  let transfer: { received: number; total?: number } | undefined;
  let frame = 0;
  const clearLine = '\r\x1b[2K';
  const draw = () => {
    const elapsed = `${Math.floor((performance.now() - started) / 1000)}s elapsed`;
    let status = `Working (${elapsed})`;
    if (transfer) {
      const { received, total } = transfer;
      status = `Received ${byteSize(received)} (${elapsed})`;
      if (total && received <= total) {
        const ratio = received / total;
        const filled = Math.floor(ratio * 16);
        const bar = terminal ? `[${'#'.repeat(filled)}${'-'.repeat(16 - filled)}] ` : '';
        status = `${bar}${Math.floor(ratio * 100)}% · ${byteSize(received)} / ${byteSize(total)} (${elapsed})`;
      }
    }
    if (terminal) {
      const line = `  ${'|/-\\'[frame++ % 4]} ${status}`;
      process.stdout.write(clearLine + line.slice(0, (process.stdout.columns || 80) - 1));
    } else progress(status);
  };
  if (terminal) draw();
  const timer = setInterval(draw, terminal ? 200 : 5000);
  timer.unref();
  let result: T;
  try { result = await work((received, total) => { transfer = { received, total }; }); }
  finally {
    clearInterval(timer);
    if (terminal) process.stdout.write(clearLine);
  }
  if (transfer) progress(`Downloaded ${byteSize(transfer.received)}`);
  return result;
}
