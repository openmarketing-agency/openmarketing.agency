import { constants } from 'node:fs';
import { lstat, mkdir, open, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseEnv, write } from './app-manager/core/fs';
import { stageConsoleIngress } from './catalog-runtime';
import { AppBridgeError, type ConsoleDomainControl } from './host-app-manager';
import { resolveNativeSettings, type NativeSettings } from './native-compose';
import { consoleOrigin } from './native-console-origin';

const maxSize = 64 * 1024;
const busyMessage = 'An OMA operation or local dev stack is active; stop it or retry when it completes.';
class StackOperationBusy extends Error {}

async function protectedState(directory: string) {
  const oma = join(directory, '.oma');
  const owner = process.geteuid?.();
  const state = await lstat(oma).catch(error => {
    if (error.code === 'ENOENT') throw new Error('Prepare this installation with oma install or make dev-install first.');
    throw error;
  });
  if (!state.isDirectory() || state.uid !== owner || (state.mode & 0o022)) throw new Error('OMA state must be a real directory writable only by the installation owner.');
  return oma;
}

async function readOperatorFile(file: string) {
  const input = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw new Error('Cannot open the OMA operator configuration as a regular file.');
  });
  if (!input) return '';
  try {
    const info = await input.stat();
    if (!info.isFile() || info.uid !== process.geteuid?.() || info.nlink !== 1 || (info.mode & 0o022) || info.size > maxSize) throw new Error('Unsafe OMA operator configuration file.');
    const data = Buffer.alloc(info.size + 1);
    const { bytesRead } = await input.read(data, 0, data.length, 0);
    if (bytesRead !== info.size) throw new Error('OMA operator configuration changed while it was read.');
    return data.toString('utf8', 0, bytesRead);
  } finally { await input.close(); }
}

function replaceOrigin(source: string, url: string) {
  const next = `OMA_APP_URL=${url}`;
  const lines = source.split(/\r?\n/);
  const first = lines.findIndex(line => line.startsWith('OMA_APP_URL='));
  if (first === -1) {
    if (lines.at(-1) === '') lines.pop();
    lines.push(next, '');
  } else {
    lines[first] = next;
    if (lines.at(-1) !== '') lines.push('');
  }
  const text = lines.filter((line, index) => first === -1 || index === first || !line.startsWith('OMA_APP_URL=')).join('\n');
  if (Buffer.byteLength(text) > maxSize) throw new Error('OMA operator configuration exceeds the supported size.');
  return text;
}

type Stage = (url: string, validate?: (candidate: string, persist: () => Promise<void>) => Promise<void>) => Promise<void>;

// The callback receives only a URL writer, valid while this process owns .operation.
// For dev this is the lifetime lock; standalone CLI and installed bridge acquire it per write.
async function withConsoleOriginOperation<T>(directory: string, work: (stage: Stage) => Promise<T>, busy = busyMessage) {
  const oma = await protectedState(directory), lock = join(oma, '.operation');
  try { await mkdir(lock, { mode: 0o700 }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new StackOperationBusy(busy);
    throw error;
  }
  let held = true;
  try {
    return await work(async (url, validate) => {
      if (!held) throw new StackOperationBusy(busyMessage);
      const file = join(oma, '.env');
      const source = await readOperatorFile(file);
      const candidate = replaceOrigin(source, consoleOrigin(url).origin);
      const persist = async () => {
        if (!held || (validate && await readOperatorFile(file) !== source)) throw new StackOperationBusy(busyMessage);
        if (candidate !== source) await write(file, candidate, 0o600);
      };
      if (validate) await validate(candidate, persist);
      else await persist();
    });
  } finally {
    held = false;
    await rmdir(lock);
  }
}

export async function saveConsoleOrigin(directory: string, value: string) {
  const url = consoleOrigin(value).origin;
  await withConsoleOriginOperation(directory, stage => stage(url));
  return url;
}

type Options = {
  running: NativeSettings;
  env?: NodeJS.ProcessEnv;
  environmentOverride?: boolean;
  browser?: () => boolean;
  ready?: () => boolean;
  isCurrent?: () => boolean;
};

export function createConsoleDomainControl(directory: string, options: Options): ConsoleDomainControl {
  return consoleDomainControl(directory, options, work => withConsoleOriginOperation(directory, work));
}

/** Only the local supervisor that acquired the lifetime lock can create this writer. */
export function withLocalDevConsoleDomain<T>(directory: string, run: (control: (options: Options) => ConsoleDomainControl) => Promise<T>) {
  return withConsoleOriginOperation(directory, stage => run(options => consoleDomainControl(directory, options, work => work(stage))),
    'OMA dev already owns this checkout. Run oma status or oma stop.');
}

function consoleDomainControl(directory: string, { running, env: environment = {}, environmentOverride, browser, ready, isCurrent }: Options,
  withWriter: <T>(work: (stage: Stage) => Promise<T>) => Promise<T>): ConsoleDomainControl {
  const env = { ...environment };
  const overridden = Boolean(environmentOverride || env.OMA_APP_URL);
  const runningUrl = consoleOrigin(running.console.OMA_APP_URL).origin;
  const result = (url: string) => ({ url, applied: url === runningUrl });
  const canonical = (value: string) => {
    try { return consoleOrigin(value).origin; }
    catch { throw new AppBridgeError('consoleDomainInvalid'); }
  };
  return {
    async status() {
      if (overridden) return result(runningUrl);
      const oma = await protectedState(directory);
      const source = await readOperatorFile(join(oma, '.env'));
      let configured: string | undefined;
      try { configured = parseEnv(source).OMA_APP_URL; }
      catch { throw new AppBridgeError('consoleDomainInvalid'); }
      return result(configured ? canonical(configured) : runningUrl);
    },
    async stage(value) {
      const url = canonical(value);
      try {
        return await withWriter(async stage => {
          if (ready?.() === false || isCurrent?.() === false) throw new AppBridgeError('consoleDomainBusy');
          if (overridden) {
            if (url !== runningUrl) throw new AppBridgeError('consoleDomainOverride');
            return result(runningUrl);
          }
          await stage(url, async (candidate, persist) => {
            let settings: NativeSettings;
            try { settings = resolveNativeSettings(parseEnv(candidate), env, browser?.()); }
            catch { throw new AppBridgeError('consoleDomainInvalid'); }
            await stageConsoleIngress(join(directory, '.oma'), settings, persist);
          });
          return result(url);
        });
      } catch (error) {
        if (error instanceof StackOperationBusy) throw new AppBridgeError('consoleDomainBusy');
        throw error;
      }
    },
  };
}
