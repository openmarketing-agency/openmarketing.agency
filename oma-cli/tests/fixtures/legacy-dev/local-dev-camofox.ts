import { randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppBridgeError, type CamofoxControl } from '../../../src/host-app-manager';
import type { AppStage } from '../../../src/app-manager/core/progress';
import { parseDockerJson } from '../../../src/app-manager/docker';
import type { NativePorts } from '../../../src/native-compose';

export function createLocalCamofox({ oma, uid, ports, signal, compose, preparePort, verifyHost, configure, pause, resume }: {
  oma: string;
  uid: number;
  ports: NativePorts;
  signal: AbortSignal;
  compose(args: string[], key?: string, signal?: AbortSignal): Promise<string>;
  preparePort(): Promise<void>;
  verifyHost(): Promise<void>;
  configure(enabled: boolean): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
}) {
  const path = join(oma, 'camofox.key');
  let ownsStart = false;
  // The key is the persistent opt-in; don't advertise a transition until it finishes.
  let changingFrom: boolean | undefined;
  function readKey() {
    let fd: number;
    try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
    try {
      const stat = fstatSync(fd), bytes = Buffer.alloc(65);
      if (!stat.isFile() || stat.uid !== uid || stat.nlink !== 1 || (stat.mode & 0o7777) !== 0o600 || stat.size !== 64 ||
          readSync(fd, bytes, 0, bytes.length, 0) !== 64 || !/^[0-9a-f]{64}$/.test(bytes.toString('utf8', 0, 64))) {
        throw new Error('Invalid local Camofox credential.');
      }
      return bytes.toString('utf8', 0, 64);
    } finally { closeSync(fd); }
  }

  async function start(key: string) {
    if (new Set(Object.values(ports)).size !== Object.keys(ports).length) throw new Error('Set a distinct OMA_CAMOFOX_PORT before enabling Camofox.');
    await preparePort();
    signal.throwIfAborted();
    ownsStart = true;
    await compose(['up', '-d', '--pull', 'missing', '--wait', '--wait-timeout', '150', 'camofox'], key, signal);
    await verifyHost();
  }

  async function stop() {
    if (!ownsStart) return;
    await compose(['stop', 'camofox']);
    ownsStart = false;
  }

  async function restore() {
    const key = readKey();
    if (!key) return;
    await start(key);
    signal.throwIfAborted();
    await configure(true);
  }

  const status: CamofoxControl['status'] = async () => {
    const enabled = changingFrom ?? Boolean(readKey());
    if (!enabled) return { enabled, running: false, healthy: false };
    const [parsed] = parseDockerJson(await compose(['ps', '--all', '--format', 'json', 'camofox']));
    const running = parsed?.State === 'running';
    return { enabled, running, healthy: running && parsed.Health === 'healthy' };
  };

  const set: CamofoxControl['set'] = async (enable, expected, report) => {
    signal.throwIfAborted();
    const before = readKey(), wasEnabled = Boolean(before);
    if (wasEnabled !== expected) throw new AppBridgeError('stale');
    if (enable === wasEnabled) return;
    changingFrom = wasEnabled;
    const step = async (stage: AppStage, work: () => Promise<void>) => {
      report({ ...stage, status: 'running' });
      try { signal.throwIfAborted(); await work(); }
      catch (error) { report({ ...stage, status: 'failed' }); throw error; }
      report({ ...stage, status: 'succeeded' });
    };
    let paused = false, configured = false, keyCreated = false, stopAttempted = false;
    try {
      if (enable) {
        const key = randomBytes(32).toString('hex');
        writeFileSync(path, key, { flag: 'wx', mode: 0o600 });
        keyCreated = true;
        await step({ stage: 'starting_app', app_id: 'camofox' }, () => start(key));
      }
      await step({ stage: 'pausing_agents' }, async () => { paused = true; await pause(); });
      await step({ stage: 'syncing_agent_profiles' }, async () => { configured = true; await configure(enable); });
      if (!enable) await step({ stage: 'stopping_app', app_id: 'camofox' }, () => {
        stopAttempted = true;
        return stop();
      });
      await step({ stage: 'resuming_agents' }, resume);
      if (!enable) unlinkSync(path);
    } catch (error) {
      try {
        if (enable && keyCreated) {
          try { if (configured) await configure(false); }
          finally { await stop(); }
          unlinkSync(path);
        } else if (!enable && configured) {
          if (stopAttempted && !signal.aborted) {
            await stop();
            await start(before!);
          }
          await configure(true);
        }
        if (paused && !signal.aborted) await resume();
      } catch (rollback) {
        throw new AggregateError([error, rollback], 'Could not change local Camofox or restore its previous state.');
      }
      throw error;
    } finally { changingFrom = undefined; }
  };
  return { status, set, restore, stop };
}
