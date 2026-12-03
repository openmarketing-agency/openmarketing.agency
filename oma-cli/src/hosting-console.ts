import { lstatSync } from 'node:fs';
import { mkdir, rm, rmdir } from 'node:fs/promises';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { write } from './app-manager/core/fs';
import { planConsoleIngress, resolveNativeSettings, type NativeSettings } from './native-compose';
import { consoleOrigin } from './native-console-origin';
import { operatorConfigName, parseOperatorConfig, readOperatorConfigSource, serializeOperatorConfig, type OperatorConfig } from './operator-config';

const reservation = z.object({ consoleUrl: z.string().max(512) });
const publication = reservation.extend({ status: z.enum(['pending', 'live']) });
type Action = 'prepare-console' | 'activate-console';
export type HostedConsoleDependencies = {
  hasOwner(): Promise<boolean>;
  request(action: Action, body: object): Promise<unknown>;
  connector(): Promise<{ state: string; origin?: string; peer?: string }>;
  applied(): NativeSettings;
  validate(settings: NativeSettings, persist: () => Promise<void>): Promise<void>;
  /** Checkout supervisors need the caller's operation lock through the entire restart. */
  withOperation?<T>(work: () => Promise<T>): Promise<T>;
  stop(): Promise<void>;
  setup(): Promise<void>;
  start(): Promise<void>;
};

function reservedUrl(response: unknown) {
  const parsed = reservation.safeParse(response);
  if (!parsed.success) throw new Error('Invalid Console reservation from the hosting controller.');
  const url = consoleOrigin(parsed.data.consoleUrl);
  if (url.protocol !== 'https:' || url.port || !url.hostname.includes('.') || url.hostname.endsWith('.localhost') || isIP(url.hostname)) {
    throw new Error('The hosting controller must reserve a public DNS hostname using standard HTTPS.');
  }
  return url.origin;
}

function hostedSettings(config: OperatorConfig, url: string, existing: NativeSettings) {
  const old = consoleOrigin(config.console?.url ?? existing.console.OMA_APP_URL);
  if (config.console?.platformManaged && old.origin !== url) throw new Error('The controller returned a different Console hostname for this installation.');
  if (config.ingress?.mode === 'direct' || config.ingress?.mode === 'external' || config.ingress?.mode === 'tunnel' && !config.console?.platformManaged
    || !config.console?.platformManaged && (old.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(old.hostname))) {
    throw new Error('Provisioning requires a private installation; it will not replace an existing public Console.');
  }
  const reserved = new Set([...Object.values(existing.ports), existing.ingress?.backendPort ?? 13000, config.ingress?.privatePort ?? 8090]);
  const httpPort = config.ingress?.httpPort && config.ingress.httpPort !== existing.ports.console ? config.ingress.httpPort
    : [18080, 18081, 18082, 18083, 18084, 18085, 18086, 18087, 18088, 18089].find(port => !reserved.has(port));
  if (!httpPort) throw new Error('Choose a non-conflicting ingress.httpPort, separate from the private Console port.');
  return { ...config, console: { ...config.console, url, registrationEnabled: false, cookieSecure: true, platformManaged: true },
    ingress: { ...config.ingress, mode: 'tunnel' as const, bindAddress: '127.0.0.1', httpPort } } satisfies OperatorConfig;
}

function isApplied(settings: NativeSettings, expected: NativeSettings, peer: string) {
  const live = settings.ingress;
  return settings.platformManaged === true && settings.console.OMA_APP_URL === expected.console.OMA_APP_URL
    && settings.console.OMA_REGISTRATION_ENABLED === 'false' && settings.console.OMA_COOKIE_SECURE === 'true'
    && live?.listeners.tls === 'off' && live.listeners.bind_address === '127.0.0.1'
    && live.listeners.http_port === expected.ingress?.listeners.http_port && live.listeners.http_port !== settings.ports.console
    && live.trustedPeers.length === 1 && live.trustedPeers[0] === peer;
}

async function updateConfig(oma: string, expected: string, text: string, existed = true,
  validate: (persist: () => Promise<void>) => Promise<void> = persist => persist(), lockHeld = false) {
  const lock = join(oma, '.operation'), file = join(oma, operatorConfigName);
  if (!lockHeld) await mkdir(lock, { mode: 0o700 }).catch(error => {
    if (error.code === 'EEXIST') throw new Error('Another OMA stack operation is in progress. Retry provisioning.');
    throw error;
  });
  try {
    await validate(async () => {
      if (readOperatorConfigSource(oma) !== expected) throw new Error('OMA operator settings changed; inspect them and retry provisioning.');
      if (existed) { if (text !== expected) await write(file, text, 0o600); }
      else await rm(file, { force: true });
    });
  } finally { if (!lockHeld) await rmdir(lock); }
}

/** The caller serializes hosting operations. The controller only activates after applied local proof. */
export async function provisionHostedConsole(oma: string, deps: HostedConsoleDependencies) {
  if (!await deps.hasOwner()) throw new Error('Create the first Console owner privately before provisioning.');
  const before = await deps.connector();
  if (before.state !== 'ready' || !before.peer || !before.origin) throw new Error('Run oma tunnel start and verify the enrolled connector first.');
  const { peer, origin } = before;
  const source = readOperatorConfigSource(oma), config = parseOperatorConfig(source);
  const configExisted = !!lstatSync(join(oma, operatorConfigName), { throwIfNoEntry: false });
  const consoleUrl = reservedUrl(await deps.request('prepare-console', {}));
  const applyLocal = async (lockHeld: boolean) => {
    const previous = deps.applied(), candidate = hostedSettings(config, consoleUrl, previous);
    const next = isDeepStrictEqual(candidate, config) ? source : serializeOperatorConfig(candidate);
    const settings = resolveNativeSettings(candidate, false, peer);
    planConsoleIngress(settings);
    const restart = async () => {
      await deps.stop();
      await deps.setup();
      await deps.start();
    };
    let stopped = false, staged = false;
    try {
      if (!isApplied(previous, settings, peer) || next !== source) {
        await updateConfig(oma, source, next, true, persist => deps.validate(settings, persist), lockHeld);
        staged = next !== source;
        stopped = true;
        await restart();
      }
      const live = await deps.connector();
      if (live.state !== 'ready' || live.peer !== peer || live.origin !== origin || !isApplied(deps.applied(), settings, peer)
        || readOperatorConfigSource(oma) !== next) {
        throw new Error('Could not verify the applied Console origin and connector, or settings changed. Nothing was published.');
      }
    } catch (cause) {
      try {
        if (staged) await updateConfig(oma, next, source, configExisted, undefined, lockHeld);
        if (stopped) await restart();
      } catch { throw new Error('Console activation was not requested. Could not restore the previous local stack; use private recovery and oma doctor.'); }
      throw cause;
    }
  };
  // Installed lifecycle commands acquire their own locks. Dev instead keeps
  // the session owner alive and holds one operation lock across the transaction.
  if (deps.withOperation) await deps.withOperation(() => applyLocal(true));
  else await applyLocal(false);

  // A timeout at this point may be a successful remote write; keep local intent
  // intact on failure so the same installation can reconcile on retry.
  const result = publication.safeParse(await deps.request('activate-console', { consoleUrl, origin }));
  if (!result.success || result.data.consoleUrl !== consoleUrl) throw new Error('Invalid Console publication confirmation from the hosting controller.');
  return result.data;
}
