import { randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { mkdir, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { z } from 'zod';
import { now, write } from './app-manager/core/fs';
import { acquireLock } from './app-manager/core/lock';
import { stageConsoleIngress, validateCatalogIngress } from './catalog-runtime';
import { parseTunnelCommand, tunnelHost, type TunnelCommand } from './managed-tunnel-command';
import { readManagedConnectorState } from './managed-tunnel-peer';
import { resolveNativeSettings } from './native-compose';
import { consoleOrigin } from './native-console-origin';
import { installedNative } from './native-stack';
import { operatorConfigName, parseOperatorConfig, readOperatorConfigSource, serializeOperatorConfig } from './operator-config';

export const ingressHelp = `Configure public ingress for an installed OMA stack:

  oma ingress setup [--plan|--apply]       Choose a mode in a terminal
  oma ingress setup direct --console HTTPS_URL --acme-email EMAIL [--close-registration] [--plan|--apply]
  oma ingress setup tunnel --console HTTPS_URL --account-id ID --zone-id ID [--publish HOST] [--close-registration] [--plan|--apply]

Setup previews by default. Add --output json for scripted output.
Use --mode direct or --mode tunnel instead of the positional mode if preferred.
Use --close-registration only after creating your first Console account privately.
Direct --apply stages settings and prints the stop/setup/start commands to activate them.
Tunnel API credentials: hidden prompt, --api-token-stdin, or --api-token-file PATH.`;

type DirectSetup = { mode: 'direct'; consoleUrl: string; acmeEmail: string; apply: boolean; json: boolean; closeRegistration: boolean };
type TunnelSetup = Extract<TunnelCommand, { action: 'setup' }>;
type IngressSetup = DirectSetup | { mode: 'tunnel'; command: TunnelSetup };
type Prompt = (label: string) => Promise<string>;

const commonValues = ['--console', '--output'];
const tunnelValues = ['--account-id', '--zone-id', '--api-token-file', '--publish'];
const tunnelFlag = '--api-token-stdin';

export async function parseIngressSetup(args: string[], prompt?: Prompt, registrationOpen = () => true): Promise<IngressSetup> {
  const positional = args[0] === 'direct' || args[0] === 'tunnel' ? args[0] : undefined;
  const values = new Map<string, string>();
  const flags = new Set<string>();
  const forwarded: string[] = [];
  for (let i = positional ? 1 : 0; i < args.length; i++) {
    const flag = args[i];
    if (['--mode', '--acme-email', ...commonValues, ...tunnelValues].includes(flag)) {
      const value = args[++i];
      if (!value || value.startsWith('--')) throw new Error('Missing ingress option value. Run oma ingress setup --help.');
      if (flag === '--mode' && (positional || values.has(flag))) throw new Error('Specify the ingress mode only once.');
      if (values.has(flag) && flag !== '--publish') throw new Error('Do not repeat a single-value ingress option.');
      values.set(flag, value);
      if (flag !== '--mode') forwarded.push(flag, value);
    } else if (['--plan', '--apply', '--close-registration', tunnelFlag].includes(flag)) {
      if (flags.has(flag)) throw new Error('Do not repeat an ingress flag.');
      flags.add(flag);
      forwarded.push(flag);
    } else throw new Error('Unknown ingress option. Run oma ingress setup --help.');
  }

  const apply = flags.has('--apply');
  if (apply && flags.has('--plan')) throw new Error('Choose either --plan or --apply.');
  const output = values.get('--output') ?? 'text';
  if (!['text', 'json'].includes(output)) throw new Error('Use --output text or --output json.');

  const hasDirectOptions = values.has('--acme-email');
  const hasTunnelOptions = flags.has(tunnelFlag) || tunnelValues.some(flag => values.has(flag));
  if (hasDirectOptions && hasTunnelOptions) throw new Error('Do not mix direct and tunnel ingress options.');
  if (values.has('--api-token-file') && flags.has(tunnelFlag)) throw new Error('Choose one Cloudflare API token source.');
  const mode = positional ?? values.get('--mode') ?? (hasDirectOptions ? 'direct' : hasTunnelOptions ? 'tunnel' :
    await prompt?.('Ingress mode (direct/tunnel): '));
  if (mode !== 'direct' && mode !== 'tunnel') throw new Error('Use --mode direct or --mode tunnel.');
  if (mode === 'direct' ? hasTunnelOptions : hasDirectOptions) throw new Error('Use options for the selected ingress mode.');

  const required = async (flag: string, label: string) => {
    const present = values.get(flag);
    if (present !== undefined) return present;
    if (!prompt) throw new Error(`Supply ${flag}. Run oma ingress setup --help.`);
    const value = (await prompt(label)).trim();
    if (!value) throw new Error(`Supply ${flag}. Run oma ingress setup --help.`);
    forwarded.push(flag, value);
    return value;
  };
  const url = await required('--console', 'Console HTTPS URL: ');
  const confirmClosure = async () => flags.has('--close-registration') || Boolean(apply && prompt && registrationOpen() &&
    /^(y|yes)$/i.test((await prompt('Have you already created the first Console account privately? Close registration now? [y/N]: ')).trim()));
  if (mode === 'tunnel') {
    await required('--account-id', 'Cloudflare account ID: ');
    await required('--zone-id', 'Cloudflare zone ID: ');
    let command = parseTunnelCommand(['setup', ...forwarded]);
    if (!flags.has('--close-registration') && await confirmClosure()) command = parseTunnelCommand(['setup', ...forwarded, '--close-registration']);
    if (command.action !== 'setup') throw new Error('Expected tunnel setup options.');
    return { mode, command };
  }

  const origin = consoleOrigin(url);
  if (origin.protocol !== 'https:') throw new Error('The direct Console URL must use HTTPS.');
  tunnelHost(origin.hostname);
  const acmeEmail = await required('--acme-email', 'ACME contact email: ');
  if (!z.email().safeParse(acmeEmail).success) throw new Error('Supply a valid ACME contact email address.');
  return { mode, consoleUrl: origin.origin, acmeEmail, apply, json: output === 'json', closeRegistration: await confirmClosure() };
}

export async function readIngressSetup(args: string[], dir = process.cwd()) {
  if (!process.stdin.isTTY || !process.stderr.isTTY || args.includes(tunnelFlag)) return parseIngressSetup(args);
  let terminal: ReturnType<typeof createInterface> | undefined;
  const cancelled = new AbortController();
  try {
    return await parseIngressSetup(args, async label => {
      if (!terminal) {
        terminal = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
        terminal.once('SIGINT', () => cancelled.abort());
        terminal.once('close', () => cancelled.abort());
      }
      try { return (await terminal.question(label, { signal: cancelled.signal })).trim(); }
      catch { throw new Error('Ingress setup cancelled.'); }
    }, () => parseOperatorConfig(readOperatorConfigSource(join(dir, '.oma'))).console?.registrationEnabled !== false);
  } finally { terminal?.close(); }
}

const operatorCli = process.geteuid?.() === 0 ? 'sudo oma' : 'oma';
const activation = `${operatorCli} stop && ${operatorCli} reconfigure && ${operatorCli} start`;
const registrationGuidance = 'Create the first Console account privately, then use --apply --close-registration to set console.registrationEnabled: false.';

function protectedDirectory(path: string) {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (entry && (!entry.isDirectory() || entry.uid !== process.geteuid?.() || (entry.mode & 0o022))) {
    throw new Error('OMA state must be a real directory writable only by its owner.');
  }
  return Boolean(entry);
}

// Follow the managed-tunnel lock order so a pending tunnel apply cannot race a direct handoff.
async function withIngressOperation<T>(oma: string, work: () => Promise<T>): Promise<T> {
  const tunnelLock = join(oma, 'managed-tunnel-operation');
  for (const path of [tunnelLock, join(tunnelLock, 'state'), join(tunnelLock, 'state', 'lock')]) protectedDirectory(path);
  const release = await acquireLock(tunnelLock, { pid: process.pid, opId: randomUUID(), command: 'direct-ingress', started_at: now() }, 0);
  const lock = join(oma, '.operation');
  try {
    await mkdir(lock, { mode: 0o700 }).catch(error => {
      if (error.code === 'EEXIST') throw new Error('Another OMA stack operation is in progress.');
      throw error;
    });
    try { return await work(); }
    finally { await rmdir(lock); }
  } finally { await release(); }
}

export async function runDirectIngress(directory: string, setup: DirectSetup, hasNativeStack = (oma: string) => Boolean(installedNative(oma))) {
  const oma = join(directory, '.oma');
  if (!protectedDirectory(oma) || !hasNativeStack(oma)) {
    throw new Error(`OMA is not installed. Run ${operatorCli} install first.`);
  }
  const run = async () => {
    if (setup.apply && !hasNativeStack(oma)) throw new Error('The native OMA installation changed; retry ingress setup.');
    const source = readOperatorConfigSource(oma);
    const current = parseOperatorConfig(source);
    if (current.console?.platformManaged || (await import('./hosting-enrollment')).readHostingEnrollment(oma)) {
      throw new Error('Direct HTTPS cannot replace a Console enrolled with a hosting controller.');
    }
    const connector = readManagedConnectorState(oma);
    // Remote ownership can survive disable; only operator intent and enabled local state can overlap.
    if (connector?.enabled || (!connector && current.ingress?.mode === 'tunnel')) {
      throw new Error('Direct HTTPS cannot overlap a managed tunnel. Disable the managed tunnel before retrying.');
    }
    if (current.ingress?.mode === 'external') throw new Error('Remove the manually managed proxy configuration before switching to direct HTTPS.');
    const registrationClosed = current.console?.registrationEnabled === false;
    if (setup.apply && !registrationClosed && !setup.closeRegistration) throw new Error(registrationGuidance);

    const candidate = {
      ...current,
      console: { ...current.console, url: setup.consoleUrl, cookieSecure: true, registrationEnabled: false },
      ingress: { ...current.ingress, mode: 'direct' as const, acmeEmail: setup.acmeEmail,
        ...(current.ingress?.bindAddress === '127.0.0.1' && current.ingress.mode !== 'direct' ? { bindAddress: '0.0.0.0' } : {}) },
    };
    const next = serializeOperatorConfig(candidate);
    const settings = resolveNativeSettings(candidate, Boolean(lstatSync(join(oma, 'camofox.key'), { throwIfNoEntry: false })));
    const plan = await validateCatalogIngress(oma, settings);
    if (setup.apply) await stageConsoleIngress(oma, settings, async () => {
      if (readOperatorConfigSource(oma) !== source) throw new Error('OMA operator settings changed; inspect them and retry ingress setup.');
      if (next !== source) await write(join(oma, operatorConfigName), next, 0o600);
    });
    return {
      mode: setup.mode, apply: setup.apply, staged: setup.apply, applied: false, consoleUrl: setup.consoleUrl,
      registrationClosed: registrationClosed || setup.apply, willCloseRegistration: !registrationClosed && setup.closeRegistration,
      listeners: { bindAddress: plan.config.bind_address, httpPort: plan.config.http_port,
        httpsPort: plan.config.https_port, privatePort: plan.config.private_port },
      activation,
    };
  };
  const result = setup.apply ? await withIngressOperation(oma, run) : await run();
  const { bindAddress, httpPort, httpsPort } = result.listeners;
  console.log(setup.json ? JSON.stringify(result, null, 2) : [
    setup.apply ? `Direct HTTPS settings staged for ${setup.consoleUrl}; not active yet.` : `Plan: serve ${setup.consoleUrl} through Traefik with ACME.`,
    `Public listener: ${bindAddress}, HTTP ${httpPort}, HTTPS ${httpsPort}. Point public DNS to this host and allow inbound HTTP/HTTPS for ACME.`,
    ...(result.willCloseRegistration ? [setup.apply ? 'Console registration is disabled in the staged settings.' : 'Applying this plan will close Console registration.'] : []),
    ...(!result.registrationClosed && !result.willCloseRegistration ? [registrationGuidance] : []),
    setup.apply ? `Activate from this installation directory: ${activation}` : 'No changes made. Use --apply to stage these settings.',
  ].join('\n'));
}