import { randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { mkdir, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { now } from './app-manager/core/fs';
import { acquireLock } from './app-manager/core/lock';
import { stageConsoleIngress } from './catalog-runtime';
import { provisionHostedConsole, type HostedConsoleDependencies } from './hosting-console';
import { installedCatalogDocker, installedNative, installedTunnelSettings } from './native-stack';
import { lifecycle } from './stack';
import { stackProjectDirectory, validateInstallationDirectory } from './installation-directory';

export const hostingHelp = 'Usage: sudo oma hosting enroll --provisioning-url HTTPS_URL --installation-id ID --enrollment-token-stdin';
export const ownerHelp = 'Usage: sudo oma register --email EMAIL [--password-stdin]';

function parseOptions(args: string[], values: string[], switches: string[], help: string) {
  const flags = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flags.has(flag) || ![...values, ...switches].includes(flag)) throw new Error(help);
    const value = values.includes(flag) ? args[++i] : 'true';
    if (!value || value.startsWith('--')) throw new Error(help);
    flags.set(flag, value);
  }
  return flags;
}

async function secretFromStdin() {
  if (process.stdin.isTTY) throw new Error('This option requires redirected standard input.');
  const bytes: Buffer[] = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    const value = Buffer.from(chunk);
    length += value.length;
    if (length > 4096) throw new Error('Secret input is too long.');
    bytes.push(value);
  }
  // Remove the single terminator from a password manager/secret manager, not
  // significant spaces in a password.
  const value = Buffer.concat(bytes).toString('utf8').replace(/\r?\n$/, '');
  if (!value || /[\r\n\0]/.test(value)) throw new Error('Supply one non-empty secret on standard input.');
  return value;
}

async function hiddenPassword() {
  if (!process.stdin.isTTY || !process.stderr.isTTY) throw new Error('Use --password-stdin with redirected input.');
  const blind = new Writable({ write(_chunk, _encoding, done) { done(); } });
  const rl = createInterface({ input: process.stdin, output: blind, terminal: true });
  const cancelled = new AbortController();
  rl.on('SIGINT', () => cancelled.abort());
  async function read(prompt: string) {
    process.stderr.write(prompt);
    try { return await rl.question('', { signal: cancelled.signal }); }
    finally { process.stderr.write('\n'); }
  }
  try {
    const password = await read('Console owner password (hidden): ');
    if (password !== await read('Confirm password (hidden): ')) throw new Error('Passwords do not match.');
    return password;
  } finally { rl.close(); }
}

function nativeInstallation(dir = stackProjectDirectory()) {
  if (process.geteuid?.() !== 0) throw new Error('Run this command with sudo.');
  validateInstallationDirectory(dir);
  const oma = join(dir, '.oma');
  if (!installedNative(oma)) throw new Error('OMA is not installed. Run sudo oma install first.');
  const state = lstatSync(oma);
  if (!state.isDirectory() || state.uid !== 0 || state.mode & 0o022) throw new Error('Unsafe OMA installation directory.');
  return { dir, oma };
}

async function hostingOperation<T>(label: string, work: (local: ReturnType<typeof nativeInstallation>) => Promise<T>) {
  const local = nativeInstallation();
  // Share the prototype mutation lock until the old host-managed interface is retired.
  const release = await acquireLock(join(local.oma, 'managed-tunnel-operation'), {
    pid: process.pid, opId: randomUUID(), command: label, started_at: now(),
  }, 0);
  try { return await work(local); }
  finally { await release(); }
}

export function runHostingEnrollment(args: string[]) {
  const flags = parseOptions(args, ['--provisioning-url', '--installation-id'], ['--enrollment-token-stdin'], hostingHelp);
  const url = flags.get('--provisioning-url'), id = flags.get('--installation-id');
  if (!url || !id || !flags.has('--enrollment-token-stdin')) throw new Error(hostingHelp);
  return hostingOperation('hosting-enroll', async ({ dir, oma }) => {
    const enrollmentToken = await secretFromStdin();
    // Match Settings lock order and serialize against legacy Console-domain writes and stack changes.
    const lock = join(oma, '.operation');
    try { await mkdir(lock, { mode: 0o700 }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('Another OMA stack operation is in progress. Retry enrollment.');
      throw error;
    }
    try {
      const { enrollManagedInstallation } = await import('./hosting-managed-setup');
      return await enrollManagedInstallation(dir, { provisioningUrl: url, installationId: id, enrollmentToken });
    } finally { await rmdir(lock); }
  });
}

export async function runOwnerRegistration(args: string[]) {
  const flags = parseOptions(args, ['--email'], ['--password-stdin'], ownerHelp);
  const email = flags.get('--email');
  if (!email) throw new Error(ownerHelp);
  const { dir } = nativeInstallation();
  const { registerOwner } = await import('./owner-bootstrap');
  const password = flags.has('--password-stdin') ? await secretFromStdin() : await hiddenPassword();
  await registerOwner(email, password, dir);
}

export function runHostedTunnelStart() {
  return hostingOperation('hosting-tunnel-start', async ({ dir, oma }) => {
    const { readHostingEnrollment } = await import('./hosting-enrollment');
    if (!readHostingEnrollment(oma)) throw new Error('Run oma hosting enroll before starting the connector.');
    const docker = installedCatalogDocker(dir);
    if (!docker) throw new Error('An installed local OMA Docker host is required.');
    const { startEnrolledConnector } = await import('./managed-tunnel-connector');
    await startEnrolledConnector(oma, docker, installedTunnelSettings(dir));
    return { state: 'ready' as const };
  });
}

export function runHostedConsoleProvision() {
  return hostingOperation('hosting-console-provision', async ({ dir, oma }) => {
    const { readHostingEnrollment } = await import('./hosting-enrollment');
    if (!readHostingEnrollment(oma)) throw new Error('Run oma hosting enroll before provisioning the Console.');
    const { confirmManagedSetupReservation } = await import('./hosting-managed-setup');
    const deps = await installedHostingOperations(dir);
    return provisionHostedConsole(oma, { ...deps, request: async (action, body) => {
      const response = await deps.request(action, body);
      if (action === 'prepare-console') confirmManagedSetupReservation(oma, response);
      return response;
    } });
  });
}

/** Fixed local operations shared by the root CLI and the detached managed hosting worker. */
export async function installedHostingOperations(directory: string): Promise<HostedConsoleDependencies & { startConnector(): Promise<void> }> {
  const { dir, oma } = nativeInstallation(directory);
  const docker = installedCatalogDocker(dir);
  if (!docker) throw new Error('An installed local OMA Docker host is required.');
  const { hostingRequest } = await import('./hosting-enrollment');
  const { hasInstallationOwner } = await import('./owner-bootstrap');
  const { managedConnectorStatus, startEnrolledConnector } = await import('./managed-tunnel-connector');
  return {
    startConnector: () => startEnrolledConnector(oma, docker, installedTunnelSettings(dir)),
    hasOwner: () => hasInstallationOwner(dir),
    request: (action, body) => hostingRequest(oma, action, body),
    connector: async () => {
      const deadline = Date.now() + 20_000;
      for (;;) {
        const state = await managedConnectorStatus(oma, docker);
        if (state.state !== 'starting' || Date.now() >= deadline) return state;
        await Bun.sleep(500);
      }
    },
    applied: () => installedTunnelSettings(dir),
    validate: (settings, persist) => stageConsoleIngress(oma, settings, persist),
    stop: () => lifecycle('stop', undefined, dir), setup: () => lifecycle('setup', undefined, dir), start: () => lifecycle('start', undefined, dir),
  };
}
