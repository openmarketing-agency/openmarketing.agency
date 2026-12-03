import { lstatSync } from 'node:fs';
import { mkdir, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { write } from './app-manager/core/fs';
import { stageConsoleIngress } from './catalog-runtime';
import { AppBridgeError, type ConsoleDomainControl } from './host-app-manager';
import { readHostingEnrollment } from './hosting-enrollment';
import { resolveNativeSettings, type NativeSettings } from './native-compose';
import { consoleOrigin } from './native-console-origin';
import { operatorConfigName, parseOperatorConfig, readOperatorConfig, readOperatorConfigSource, serializeOperatorConfig, type OperatorConfig } from './operator-config';
import { readManagedTunnelPeer } from './managed-tunnel-peer';

const busyMessage = 'An OMA operation or local dev stack is active; stop it or retry when it completes.';
class StackOperationBusy extends Error {}
class ManagedConsoleDomain extends Error {
  constructor() { super('The Console URL belongs to the managed tunnel. Use oma tunnel to manage its publication.'); }
}

function protectedState(directory: string) {
  const oma = join(directory, '.oma');
  const owner = process.geteuid?.();
  const state = lstatSync(oma, { throwIfNoEntry: false });
  if (!state) throw new Error('Prepare this installation with oma install or make dev-install first.');
  if (!state.isDirectory() || state.uid !== owner || (state.mode & 0o022)) throw new Error('OMA state must be a real directory writable only by the installation owner.');
  return oma;
}

type Stage = (url: string, validate?: (candidate: OperatorConfig, persist: () => Promise<void>) => Promise<void>) => Promise<void>;

// The callback receives only a URL writer, valid while this process owns .operation.
// For dev this is the lifetime lock; standalone CLI and installed bridge acquire it per write.
async function withConsoleOriginOperation<T>(directory: string, work: (stage: Stage) => Promise<T>, busy = busyMessage) {
  const oma = protectedState(directory), lock = join(oma, '.operation');
  try { await mkdir(lock, { mode: 0o700 }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new StackOperationBusy(busy);
    throw error;
  }
  let held = true;
  try {
    return await work(async (url, validate) => {
      if (!held) throw new StackOperationBusy(busyMessage);
      const file = join(oma, operatorConfigName), source = readOperatorConfigSource(oma);
      const current = parseOperatorConfig(source);
      if (current.console?.platformManaged || readHostingEnrollment(oma)) throw new AppBridgeError('consoleDomainManaged');
      if (current.ingress?.mode === 'tunnel' && current.console?.url && consoleOrigin(current.console.url).origin !== url) throw new ManagedConsoleDomain();
      if (current.ingress?.mode === 'public-http' && current.console?.url && consoleOrigin(current.console.url).origin !== url) {
        throw new AppBridgeError('consoleDomainOverride', 'Change the public HTTP URL with oma hosting setup --mode public-http.');
      }
      const candidate = { ...current, console: { ...current.console, url } };
      const text = current.console?.url === url ? source : serializeOperatorConfig(candidate);
      const persist = async () => {
        if (!held || readOperatorConfigSource(oma) !== source) throw new StackOperationBusy(busyMessage);
        if (text !== source) await write(file, text, 0o600);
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

function consoleDomainControl(directory: string, { running, browser, ready, isCurrent }: Options,
  withWriter: <T>(work: (stage: Stage) => Promise<T>) => Promise<T>): ConsoleDomainControl {
  const runningUrl = consoleOrigin(running.console.OMA_APP_URL).origin;
  const result = (url: string, managed = false) => ({ url, applied: url === runningUrl, ...(managed ? { managed: true } : {}) });
  const canonical = (value: string) => {
    try { return consoleOrigin(value).origin; }
    catch { throw new AppBridgeError('consoleDomainInvalid'); }
  };
  return {
    async status() {
      const oma = protectedState(directory);
      const configured = readOperatorConfig(oma).console;
      return result(configured?.url ? canonical(configured.url) : runningUrl,
        configured?.platformManaged || running.platformManaged || !!readHostingEnrollment(oma));
    },
    async stage(value) {
      const url = canonical(value);
      try {
        return await withWriter(async stage => {
          if (ready?.() === false || isCurrent?.() === false) throw new AppBridgeError('consoleDomainBusy');
          if (running.platformManaged) throw new AppBridgeError('consoleDomainManaged');
          await stage(url, async (candidate, persist) => {
            let settings: NativeSettings;
            const oma = join(directory, '.oma');
            try { settings = resolveNativeSettings(candidate, browser?.(), candidate.ingress?.mode === 'tunnel' ? readManagedTunnelPeer(oma) : undefined); }
            catch { throw new AppBridgeError('consoleDomainInvalid'); }
            await stageConsoleIngress(oma, settings, persist);
          });
          return result(url);
        });
      } catch (error) {
        if (error instanceof StackOperationBusy) throw new AppBridgeError('consoleDomainBusy');
        if (error instanceof ManagedConsoleDomain) throw new AppBridgeError('consoleDomainOverride');
        throw error;
      }
    },
  };
}
