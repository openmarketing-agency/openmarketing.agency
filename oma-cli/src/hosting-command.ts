import { randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { tryStackOperation } from './stack-operation';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import type { DockerOptions } from './app-manager/core/context';
import { now } from './app-manager/core/fs';
import { acquireLock } from './app-manager/core/lock';
import { stageConsoleIngress } from './catalog-runtime';
import { checkoutArtifacts, isCheckout, validateCheckout } from './checkout-runtime';
import { provisionHostedConsole, type HostedConsoleDependencies } from './hosting-console';
import type { HostingChange, HostingSettingsControl, HostingStatus } from './hosting-settings';
import { inInstallationDirectory, stackProjectDirectory, validateStackProjectDirectory } from './installation-directory';
import { nativeDeploymentSettings } from './native-compose';
import { installedCatalogDocker, installedNative, installedTunnelSettings } from './native-stack';
import { progress, trackProgress } from './progress';
import { lifecycle, stackStatus, withHostingLifecycle, type HostingLifecycle } from './stack';

export const hostingHelp = 'Usage: oma hosting enroll --provisioning-url HTTPS_URL --installation-id ID --enrollment-token-stdin';
export const ownerHelp = 'Usage: oma register --email EMAIL [--password-stdin]';
export const passwordResetHelp = `Usage: oma reset-password [--password-stdin]

Set a new password for the Console owner from the host and sign out every existing
session. Use it when the owner password is lost; the Console must be running.`;
export const configureAgentsHelp = `Usage: oma configure-agents --settings-stdin

Give both built-in agents a model before the owner's first visit, so the Console
skips agent setup. Read one line of JSON from standard input:
  {"provider", "modelId", "baseUrl", "modelKey", "reasoningEffort"?,
   "composioUrl"?, "composioKey"?, "composioHeader"?: "x-api-key" | "x-consumer-api-key"}
Used by hosted installs. If the owner already set up the agents, their settings are kept.`;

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

async function hiddenPassword(prompt = 'Console owner password (hidden): ') {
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
    const password = await read(prompt);
    if (password !== await read('Confirm password (hidden): ')) throw new Error('Passwords do not match.');
    return password;
  } finally { rl.close(); }
}

export function requireHostingInstallation(dir = stackProjectDirectory()) {
  validateStackProjectDirectory(dir);
  const oma = join(dir, '.oma');
  if (isCheckout(dir)) {
    validateCheckout(dir);
    checkoutArtifacts(oma);
    return { dir, oma, kind: 'dev' as const };
  }
  if (!installedNative(oma)) throw new Error('OMA is not installed. Run oma install first.');
  return { dir, oma, kind: 'installed' as const };
}

export function hostingSettingsFor(directory: string) {
  requireHostingInstallation(directory);
  return installedTunnelSettings(directory);
}

export async function hostingTarget(directory = stackProjectDirectory()) {
  const local = requireHostingInstallation(directory);
  const { dir } = local;
  const docker: DockerOptions | undefined = installedCatalogDocker(dir);
  if (!docker) throw new Error('A local OMA Docker host is required.');
  return { ...local, docker, settings: () => hostingSettingsFor(dir),
    lifecycle: (verb: 'stop' | 'setup' | 'start') => lifecycle(verb, undefined, dir),
    withLifecycle: <T>(work: (run: HostingLifecycle) => Promise<T>) => withHostingLifecycle(dir, work),
    ready: () => inInstallationDirectory(dir, async () => (await stackStatus()).ready),
  };
}

export async function cliHostingSettings(directory: string) {
  const local = requireHostingInstallation(directory);
  const { createHostingSettingsControl } = await import('./hosting-settings');
  const pinned = local.kind !== 'dev' || Boolean(lstatSync(join(local.oma, 'native-install.json'), { throwIfNoEntry: false }));
  // A prepared checkout without a first start may preview, never activate.
  const ready = pinned && await inInstallationDirectory(directory, async () => (await stackStatus()).ready).catch(() => false);
  const running = pinned ? hostingSettingsFor(directory) : nativeDeploymentSettings(directory);
  const docker = pinned ? installedCatalogDocker(directory) : undefined;
  return createHostingSettingsControl(directory, {
    running, docker, ready: () => ready,
    hasOwner: async () => (await import('./owner-bootstrap')).hasInstallationOwner(directory),
    allowUnconfiguredController: true, allowPublicHttp: true,
    activate: async transition => (await import('./hosting-settings-apply')).queueHostingApply(directory, transition),
  });
}

/** Wait in the host CLI, not the settings handler that holds the worker's operation lock. */
export async function runCliHostingChange(directory: string, input: HostingChange, control: Pick<HostingSettingsControl, 'change'>,
  { readStatus = async () => (await cliHostingSettings(directory)).status(), timeoutMs = 300_000, pollMs = 500 }:
  { readStatus?: () => Promise<HostingStatus>; timeoutMs?: number; pollMs?: number } = {}) {
  if (input.action !== 'apply' && input.action !== 'resume') return control.change(input);
  progress(input.action === 'resume' ? 'Resuming managed hosting setup…' : 'Applying hosting settings; waiting for local readiness…');
  return trackProgress(async () => {
    const queued = await control.change(input);
    if (queued.transition?.state !== 'applying') return queued;

    const managed = queued.mode === 'managed-tunnel';
    const managedSetup = managed ? await import('./hosting-managed-setup') : undefined;
    const { readHostingApplyState } = await import('./hosting-settings-apply');
    const deadline = performance.now() + timeoutMs;
    for (;;) {
      // Avoid probing Docker and readiness on every poll. The worker owns those checks.
      const state = managedSetup ? await managedSetup.readManagedSetupState(directory, async () => 'unavailable') : readHostingApplyState(directory);
      if (!state || 'operation' in state && state.operation === 'idle') {
        throw new Error('Hosting activation is no longer tracked. Run oma hosting status to check the installation.');
      }
      const phase = 'operation' in state ? state.operation : state.state;
      if (phase === 'failed' || phase === 'interrupted') throw new Error(state.message ?? 'Hosting activation failed. Run oma hosting status for details.');
      if (phase !== 'queued' && phase !== 'running' && phase !== 'applying') break;
      const remaining = deadline - performance.now();
      if (remaining <= 0) throw new Error('Timed out waiting for hosting activation. The worker was not cancelled; run oma hosting status to check.');
      await Bun.sleep(Math.min(pollMs, remaining));
    }

    // The original control captured the old running deployment. Read a fresh snapshot after the worker finishes.
    const status = await readStatus();
    if (!status.applied || status.mode !== queued.mode || !managed && status.consoleUrl !== queued.consoleUrl ||
        status.transition?.state === 'applying' || status.transition?.state === 'failed') {
      throw new Error('Could not confirm the requested hosting settings are active. Run oma hosting status for details.');
    }
    return { ...status, appDomains: queued.appDomains, dnsRequired: queued.dnsRequired,
      ...(queued.stopsOwnConnector ? { stopsOwnConnector: true as const } : {}) };
  });
}

async function hostingOperation<T>(label: string, work: (local: ReturnType<typeof requireHostingInstallation>) => Promise<T>) {
  const local = requireHostingInstallation();
  // Share the prototype mutation lock until the old host-managed interface is retired.
  const release = await acquireLock(join(local.oma, 'managed-tunnel-operation'), {
    pid: process.pid, opId: randomUUID(), command: label, started_at: now(),
  }, 0);
  try { return await release.run(() => work(local)); }
  finally { await release(); }
}

export function runHostingEnrollment(args: string[]) {
  const flags = parseOptions(args, ['--provisioning-url', '--installation-id'], ['--enrollment-token-stdin'], hostingHelp);
  const url = flags.get('--provisioning-url'), id = flags.get('--installation-id');
  if (!url || !id || !flags.has('--enrollment-token-stdin')) throw new Error(hostingHelp);
  return hostingOperation('hosting-enroll', async ({ dir, oma }) => {
    const enrollmentToken = await secretFromStdin();
    // Match Settings lock order and serialize against legacy Console-domain writes and stack changes.
    const lock = tryStackOperation(oma);
    if (!lock) throw new Error('Another OMA stack operation is in progress. Retry enrollment.');
    try { return await lock.run(async () => {
      const { enrollManagedInstallation } = await import('./hosting-managed-setup');
      return await enrollManagedInstallation(dir, { provisioningUrl: url, installationId: id, enrollmentToken });
    }); } finally { lock.release(); }
  });
}

export async function runOwnerRegistration(args: string[]) {
  const flags = parseOptions(args, ['--email'], ['--password-stdin'], ownerHelp);
  const email = flags.get('--email');
  if (!email) throw new Error(ownerHelp);
  const { dir } = requireHostingInstallation();
  const { registerOwner } = await import('./owner-bootstrap');
  const password = flags.has('--password-stdin') ? await secretFromStdin() : await hiddenPassword();
  await registerOwner(email, password, dir);
}

export async function runOwnerPasswordReset(args: string[]) {
  const flags = parseOptions(args, [], ['--password-stdin'], passwordResetHelp);
  const { dir } = requireHostingInstallation();
  const { resetOwnerPassword } = await import('./owner-bootstrap');
  const password = flags.has('--password-stdin') ? await secretFromStdin() : await hiddenPassword('New Console owner password (hidden): ');
  await resetOwnerPassword(password, dir);
}

export async function runAgentConfiguration(args: string[]) {
  const flags = parseOptions(args, [], ['--settings-stdin'], configureAgentsHelp);
  if (!flags.has('--settings-stdin')) throw new Error(configureAgentsHelp);
  const { dir } = requireHostingInstallation();
  const { configureAgents } = await import('./owner-bootstrap');
  return configureAgents(await secretFromStdin(), dir);
}

export function runHostedTunnelStart() {
  return hostingOperation('hosting-tunnel-start', async ({ dir, oma }) => {
    const { readHostingEnrollment } = await import('./hosting-enrollment');
    if (!readHostingEnrollment(oma)) throw new Error('Run oma hosting enroll before starting the connector.');
    const target = await hostingTarget(dir);
    const { startEnrolledConnector } = await import('./managed-tunnel-connector');
    await startEnrolledConnector(oma, target.docker, target.settings());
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

/** Fixed local operations shared by the CLI and the detached managed hosting worker. */
export async function installedHostingOperations(directory: string): Promise<HostedConsoleDependencies & { startConnector(): Promise<void> }> {
  const { dir, oma, docker, settings, lifecycle: run, withLifecycle } = await hostingTarget(directory);
  const { hostingRequest } = await import('./hosting-enrollment');
  const { hasInstallationOwner } = await import('./owner-bootstrap');
  const { managedConnectorStatus, startEnrolledConnector } = await import('./managed-tunnel-connector');
  let locked: HostingLifecycle | undefined;
  return {
    startConnector: () => startEnrolledConnector(oma, docker, settings()),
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
    applied: settings,
    validate: (settings, persist) => stageConsoleIngress(oma, settings, persist),
    withOperation: <T>(work: () => Promise<T>) => withLifecycle(async execute => {
      locked = execute;
      try { return await work(); } finally { locked = undefined; }
    }),
    stop: () => (locked ?? run)('stop'), setup: () => (locked ?? run)('setup'), start: () => (locked ?? run)('start'),
  };
}
