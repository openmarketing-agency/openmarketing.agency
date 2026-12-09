import { version } from '../package.json';
import { join } from 'node:path';
import { runApps } from './app-manager/cli';
import { cliVersions, compare, nativeVersions, versionArg, type Channel } from './release';
import { cliHostPlatform, installCli, managedCliForUpgrade, uninstallCli, upgradeCli } from './self-update';
import { applyQueuedHosting, applyStack, browserStatus, cleanDevStack, devStack, hasRuntime, installed, lifecycle, logs, reconfigureDev, setBrowser, stackStatus, startForeground, superviseInstalledAgent, uninstallStack } from './stack';
import { withGracefulInterrupt } from './graceful-interrupt';
import { installedCatalogDocker, nativeHostPlatform } from './native-stack';
import { isCheckout, checkoutVersion, validateCheckout } from './checkout-runtime';
import { runLocalDev, setupLocalDev } from './local-dev';
import { saveConsoleOrigin } from './console-domain';
import { nativeDeploymentSettings } from './native-compose';
import { incidentHistory } from './incidents';
import { ingressHelp, readIngressSetup, runDirectIngress } from './ingress-command';
import { parseTunnelCommand, tunnelHelp } from './managed-tunnel-command';
import { cliHostingSettings, configureAgentsHelp, hostingHelp, ownerHelp, passwordResetHelp, runAgentConfiguration, runCliHostingChange, runHostedConsoleProvision, runHostedTunnelStart, runHostingEnrollment, runOwnerPasswordReset, runOwnerRegistration } from './hosting-command';
import { stackProjectDirectory } from './installation-directory';
import { withProgressOutput } from './progress';
import { run } from './docker';
import { printStartupBanner } from './startup-banner';

const help = `OMA CLI

  oma install [--dev] [X.Y.Z | --bundle FILE]  Prepare stopped services in the current directory
  oma versions                          List stable stack releases
  oma updates                          Check for a newer stack release
  oma upgrade [X.Y.Z | --bundle FILE]   Upgrade the stack
  oma reconfigure [--dev]               Apply saved settings and stage app URL migrations without starting OMA
  oma start|stop|restart [target]       Control agent, console, or camofox
  oma start --foreground               Run a stopped stack; Ctrl+C waits for shutdown
  oma register --help                   Create the first Console owner privately
  oma reset-password [--password-stdin] Set a new Console owner password from the host
  oma configure-agents --settings-stdin Give both agents a model before first login (hosted installs)
  oma status|doctor                    Inspect the installed stack
  oma service enable|disable|status    Start this stack automatically at boot
  oma incidents list [CURSOR]          Read host incident history, even if Agent is down
  oma maintenance enable|disable|status Let the Maintenance agent work on incidents (default: disabled)
  oma logs <target> [--follow]         Service logs (agent, gateway, kanban, workspace, console, camofox)
  oma camofox enable|disable|status    Manage the optional browser
  oma dev CONSOLE_SOURCE [IMAGE]       Watch console source in a native dev install
  oma dev-clean                       Stop and remove dev containers; keep installation data
  oma uninstall                       Remove the installed stack's core containers; keep its data
  oma dev-setup                       Build and prepare a local dev stack from the checkout
  oma dev-start                       Start only a local checkout's dev stack in the background
  oma console domain show|set [URL]    Read or stage the Console origin
  oma console set KEY true|false       Set Console edit access (settings.hosting or apps.domains)
  oma console provision                Publish the enrolled installation's fixed Console URL
  oma hosting enroll --help            Enroll with a managed hosting controller (does not publish)
  oma hosting setup|status --help       Configure or inspect Console hosting
  oma tunnel start                      Start the enrolled connector (does not publish)
  oma tunnel --help                   Provision and run a named Cloudflare Tunnel
  oma apps --help                      Manage catalog apps from the host
  oma cli --help                       Manage the CLI binary independently
  oma --version                        Show the CLI version

Structured commands accept --output text|json (default: text).`;
const cliHelp = `Manage the OMA executable (independent from Docker and the stack):

  oma cli install            Install at /usr/local/bin/oma with sudo, or ~/.local/bin/oma without it
  oma cli status             Show the running CLI version and executable
  oma cli versions           List stable releases for this CLI host platform
  oma cli updates            Check for a newer CLI release
  oma cli upgrade [X.Y.Z]    Replace only the managed executable
  oma cli uninstall          Remove only the managed executable; leave the stack alone`;
const invalid = (): never => { throw new Error('Unknown command or arguments. Run oma --help.'); };
const hostingSetupHelp = `Usage: oma hosting setup --mode local|direct|external|tunnel|managed-tunnel|public-http [--plan (default) | --apply] [--output text|json]

  direct           --console HTTPS_URL --acme-email EMAIL [--bind-address IP] [--http-port PORT]
  external         --console HTTPS_URL --trusted-proxy IP_OR_CIDR ... [--bind-address IP] [--http-port PORT]
  tunnel           --console HTTPS_URL [--connector-token-stdin (omit the token after connecting from Settings)]
  managed-tunnel   --provisioning-url HTTPS_URL --installation-id ID [--enrollment-token-stdin (required with --apply)]
  public-http      --console HTTP_IP_URL (required on first setup; unencrypted, CLI only)

  oma hosting setup --mode managed-tunnel --resume [--output text|json]
  oma hosting status [--output text|json]

Preview does not read a token or change the installation. Apply and resume wait for local activation, not external verification.
Managed mode and the Console URL lock at enrollment.`;
const hostingSettingsOptions = (args: string[]) => {
  const fields = new Map([['--mode', 'mode'], ['--console', 'consoleUrl'], ['--acme-email', 'acmeEmail'],
    ['--bind-address', 'bindAddress'], ['--http-port', 'httpPort'], ['--provisioning-url', 'provisioningUrl'], ['--installation-id', 'installationId']]);
  const input: Record<string, unknown> = { action: 'plan' };
  const peers: string[] = [];
  let secret: 'connectorToken' | 'enrollmentToken' | undefined;
  let actionSeen = false;
  for (let index = 0; index < args.length; index++) {
    const flag = args[index];
    if (flag === '--plan' || flag === '--apply' || flag === '--resume') {
      if (actionSeen) throw new Error(hostingSetupHelp);
      actionSeen = true;
      input.action = flag.slice(2);
      continue;
    }
    if (flag === '--connector-token-stdin' || flag === '--enrollment-token-stdin') {
      if (secret) throw new Error(hostingSetupHelp);
      secret = flag === '--connector-token-stdin' ? 'connectorToken' : 'enrollmentToken';
      continue;
    }
    const key = fields.get(flag), value = args[++index];
    if (!value || value.startsWith('--') || (!key && flag !== '--trusted-proxy') || (key && Object.hasOwn(input, key))) {
      throw new Error(hostingSetupHelp);
    }
    if (flag === '--trusted-proxy') peers.push(value);
    else if (key) input[key] = flag === '--http-port' && /^[1-9][0-9]{0,4}$/.test(value) ? Number(value) : value;
  }
  if (peers.length) input.trustedProxyIps = peers;
  const enrollment = input.action === 'apply' && input.mode === 'managed-tunnel';
  const connector = input.action === 'apply' && input.mode === 'tunnel';
  if (enrollment ? secret !== 'enrollmentToken' : secret && !(connector && secret === 'connectorToken')) throw new Error(hostingSetupHelp);
  return { input, secret };
};
async function readHostingSecret(limit: number) {
  if (process.stdin.isTTY) throw new Error('Supply the tunnel credential on redirected standard input.');
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    const bytes = Buffer.from(chunk);
    length += bytes.length;
    if (length > limit + 2) throw new Error('Tunnel credential is too long.');
    chunks.push(bytes);
  }
  return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
}
const targets = ['agent', 'console', 'camofox'] as const;
function outputOptions(args: string[]) {
  const positional: string[] = [];
  let output: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg !== '--output' && !arg.startsWith('--output=')) { positional.push(arg); continue; }
    if (output !== undefined) throw new Error('Specify --output only once.');
    output = arg === '--output' ? args[++i] ?? '' : arg.slice('--output='.length);
    if (!['text', 'json'].includes(output)) throw new Error('Use --output text or --output json.');
  }
  return { positional, output: (output || 'text') === 'json' };
}
const emit = (json: boolean, data: unknown, text: string) => console.log(json ? JSON.stringify(data, null, 2) : text);
const startDev = async () => {
  const { dir } = validateCheckout(process.cwd());
  printStartupBanner();
  await lifecycle('start', undefined, dir);
  console.log('Development stack ready.');
};

async function catalog(channel: Channel, command: 'versions' | 'updates', json: boolean) {
  const stack = channel === 'stack' ? installed() : null;
  const current = channel === 'cli' ? version : stack?.version ?? null;
  const list = channel === 'stack' ? await nativeVersions(nativeHostPlatform()) : await cliVersions(cliHostPlatform());
  if (command === 'versions') return emit(json, { versions: list }, list.join('\n') || 'No compatible releases.');
  const latest = list[0] ?? null;
  const available = latest !== null && (current === null || compare(latest, current) > 0);
  emit(json, { installed: current, latest, available }, available ? `${latest} is available.` : latest ? `No update available (installed: ${current}).` : 'No compatible releases.');
}

async function cliCommand([command, ...args]: string[]) {
  if (!command || command === '--help' || command === '-h') { console.log(cliHelp); return; }
  const { positional, output } = outputOptions(args);
  if (command === 'upgrade') {
    if (positional.length > 1) return invalid();
    const requested = positional[0] && versionArg(positional[0]);
    if (requested && compare(requested, version) <= 0) throw new Error(`CLI upgrade must be newer than ${version}.`);
    managedCliForUpgrade();
    const platform = cliHostPlatform();
    const list = await cliVersions(platform);
    const target = requested || list[0];
    if (requested && !list.includes(requested)) throw new Error(`No CLI release ${requested} for ${platform}.`);
    const changed = Boolean(target && compare(target, version) > 0);
    if (changed) await withProgressOutput(output, () => upgradeCli(target));
    return emit(output, { version: changed ? target : version, changed }, changed ? `Upgraded oma-cli to ${target}.` : `oma-cli ${version} is unchanged.`);
  }
  if (positional.length) return invalid();
  if (command === 'install') {
    const { changed, executable } = await withProgressOutput(output, installCli);
    return emit(output, { version, changed }, changed ? `Installed oma-cli ${version} at ${executable}.` : `oma-cli ${version} is already installed at ${executable}.`);
  }
  if (command === 'uninstall') {
    const data = uninstallCli();
    return emit(output, data, data.changed ? `Removed ${data.executable}. Stack state was not changed.` : `No CLI installed at ${data.executable}.`);
  }
  if (command === 'status') return emit(output, { version, executable: process.execPath }, `oma-cli ${version} (${process.execPath})`);
  if (command === 'versions' || command === 'updates') return catalog('cli', command, output);
  return invalid();
}

export async function main([command, ...args]: string[], { hasNativeStack, projectDirectory = stackProjectDirectory }: {
  hasNativeStack?: (oma: string) => boolean; projectDirectory?: () => string;
} = {}) {
  const appProject = () => projectDirectory();
  if (!command || ['--help', '-h'].includes(command)) { console.log(help); return; }
  if (command === '--version' && !args.length) { console.log(version); return; }
  if (command === 'apps') {
    return runApps(args, () => join(appProject(), '.oma', 'catalog-apps'), () => installedCatalogDocker(appProject()));
  }
  if (command === 'hosting') {
    const [verb, ...options] = args;
    if (!verb || ['--help', '-h'].includes(verb)) return console.log(`${hostingSetupHelp}\n\nController automation (enroll only):\n  ${hostingHelp}`);
    if (verb === 'enroll' && options.length === 1 && ['--help', '-h'].includes(options[0])) return console.log(hostingHelp);
    if (verb === 'setup' || verb === 'status') {
      if (options.length === 1 && ['--help', '-h'].includes(options[0])) {
        return console.log(verb === 'setup' ? hostingSetupHelp : 'Usage: oma hosting status [--output text|json]');
      }
      const { positional, output } = outputOptions(options);
      const { parseHostingChange } = await import('./hosting-settings');
      if (verb === 'status' && positional.length) return invalid();
      const requested = verb === 'setup' ? hostingSettingsOptions(positional) : undefined;
      const input = requested && parseHostingChange(requested.input);
      const directory = projectDirectory();
      const control = await cliHostingSettings(directory);
      if (input && requested?.secret) {
        await control.change({ ...input, action: 'plan' });
        input[requested.secret] = await readHostingSecret(requested.secret === 'connectorToken' ? 16384 : 4096);
      }
      const result = input ? await withProgressOutput(output, () => runCliHostingChange(directory, input, control)) : await control.status();
      return emit(output, result, [`Hosting: ${result.mode} — ${result.consoleUrl}`,
        (input?.action === 'plan' ? 'Preview only; no settings changed.' : result.transition?.message ??
          (result.transition?.state === 'applying' ? 'Activation in progress.' : result.applied
            ? result.mode === 'managed-tunnel' && result.transition?.state === 'pending' ? 'Settings applied. Managed tunnel publication or readiness is still pending.' : 'Settings applied.'
            : 'Settings not yet applied.')),
        ...(result.publicAccess === 'verified' ? ['Public access verified automatically from another network.']
          : result.publicAccess === 'confirmed' ? ['Public access confirmed by an operator.'] : result.publicAccess === 'unconfirmed'
          ? [result.verificationEnabled ? 'Automatic public access verification is pending. You can still confirm manually in Settings → Hosting.'
            : 'After checking the public address from another network, use Settings → Hosting → Confirm public access.'] : []),
        ...(result.mode === 'public-http' ? [`Public HTTP is unencrypted. Restrict inbound TCP ${result.httpPort} to trusted clients.`,
          `Private recovery: http://localhost:${result.recoveryPort}`] : []),
        ...('stopsOwnConnector' in result && result.stopsOwnConnector ? [input?.action === 'plan'
          ? 'OMA will stop its Cloudflare connector after the replacement is locally ready. The Cloudflare tunnel and DNS are unchanged.'
          : 'The old OMA Cloudflare connector was stopped. The Cloudflare tunnel and DNS are unchanged.'] : []),
        ...(result.connectorState ? [`Connector: ${result.connectorState}`] : []),
        ...(result.origin ? [`Cloudflare private origin: ${result.origin} (leave the HTTP Host Header override unset).`] : []),
        ...('appDomains' in result && Array.isArray(result.appDomains) && result.appDomains.length ? [`Existing app hostnames: ${result.appDomains.join(', ')}`] : [])].join('\n'));
    }
    if (verb !== 'enroll') return invalid();
    const { positional, output } = outputOptions(options);
    const result = await runHostingEnrollment(positional);
    return emit(output, result, `Enrolled ${result.installationId}. Run oma tunnel start to enable the connector.`);
  }
  if (command === 'register') {
    if (args.length === 1 && ['--help', '-h'].includes(args[0])) return console.log(ownerHelp);
    const { positional, output } = outputOptions(args);
    await runOwnerRegistration(positional);
    return emit(output, { registered: true }, 'The Console owner is registered.');
  }
  if (command === 'reset-password') {
    if (args.length === 1 && ['--help', '-h'].includes(args[0])) return console.log(passwordResetHelp);
    const { positional, output } = outputOptions(args);
    await runOwnerPasswordReset(positional);
    return emit(output, { passwordReset: true }, 'The Console owner password was changed. Existing sessions were signed out.');
  }
  if (command === 'configure-agents') {
    if (args.length === 1 && ['--help', '-h'].includes(args[0])) return console.log(configureAgentsHelp);
    const { positional, output } = outputOptions(args);
    const outcome = await runAgentConfiguration(positional);
    return emit(output, { configured: outcome === 'configured', kept: outcome === 'kept' }, outcome === 'configured'
      ? 'Both agents are set up.' : 'The owner already set up the agents; their settings were kept.');
  }
  if (command === 'ingress') {
    const [action, ...options] = args;
    const helpArgs = ['--help', '-h'];
    const optionHelp = helpArgs.includes(options[0]) && options.length === 1 ||
      ['direct', 'tunnel'].includes(options[0]) && options.length === 2 && helpArgs.includes(options[1]);
    if (!action || helpArgs.includes(action) || action === 'setup' && optionHelp) {
      return console.log(ingressHelp);
    }
    if (action !== 'setup') return invalid();
    const dir = projectDirectory();
    const ingress = await readIngressSetup(options, dir);
    if (ingress.mode === 'tunnel') await (await import('./managed-tunnel')).runManagedTunnel(ingress.command, dir);
    else await runDirectIngress(dir, ingress, hasNativeStack ?? (() => hasRuntime(dir)));
    if (!options.length && process.stdin.isTTY && process.stdout.isTTY) {
      console.log(`To continue in guided mode, run ${process.geteuid?.() === 0 ? 'sudo ' : ''}oma ingress setup --apply.`);
    }
    return;
  }
  if (command === 'tunnel') {
    if (args[0] === 'start') {
      if (args.length === 2 && ['--help', '-h'].includes(args[1])) return console.log('Usage: oma tunnel start [--output text|json]');
      const { positional, output } = outputOptions(args.slice(1));
      if (positional.length) return invalid();
      return emit(output, await withProgressOutput(output, runHostedTunnelStart), 'Connector ready. No hostnames were published.');
    }
    const tunnel = parseTunnelCommand(args);
    if (tunnel.action === 'help') return console.log(tunnelHelp);
    return (await import('./managed-tunnel')).runManagedTunnel(tunnel, projectDirectory());
  }
  if (command === 'cli') return cliCommand(args);
  const { positional, output } = outputOptions(args);
  switch (command) {
    case 'console': {
      const [noun, verb, value] = positional;
      if (noun === 'set') {
        const usage = 'Usage: oma console set settings.hosting|apps.domains true|false [--output text|json]';
        if (positional.length === 2 && ['--help', '-h'].includes(verb)) return console.log(usage);
        const { consoleEditKey, setConsoleEditPolicy } = await import('./console-edit-policy');
        const parsed = consoleEditKey.safeParse(verb);
        if (positional.length !== 3 || !parsed.success || !['true', 'false'].includes(value)) throw new Error(usage);
        const { requireHostingInstallation } = await import('./hosting-command');
        const { oma } = requireHostingInstallation(appProject());
        const result = await setConsoleEditPolicy(oma, parsed.data, value === 'true');
        return emit(output, result, `Console editing (${result.key}): ${result.value ? 'enabled' : 'read-only'}. Live routes were not changed.`);
      }
      if (noun === 'provision') {
        if (positional.length === 2 && ['--help', '-h'].includes(verb)) return console.log('Usage: oma console provision [--output text|json]');
        if (positional.length !== 1) return invalid();
        const result = await withProgressOutput(output, runHostedConsoleProvision);
        const consoleStatus = result.status === 'live' ? `Console published at ${result.consoleUrl}.` : `Console publication pending for ${result.consoleUrl}.`;
        const apps = result.appPublication;
        const appStatus = apps ? `\nApp publication ${apps.status}: ${apps.hostnames.join(', ')}.` : '';
        return emit(output, result, consoleStatus + appStatus);
      }
      if (noun !== 'domain') return invalid();
      if (verb === 'show' && positional.length === 2) {
        const url = nativeDeploymentSettings(appProject()).console.OMA_APP_URL;
        return emit(output, { url }, url);
      }
      if (verb === 'set' && positional.length === 3) {
        const url = await saveConsoleOrigin(appProject(), value);
        return emit(output, { url, applied: false }, `Saved ${url}. Stop OMA, run oma reconfigure, and start it to apply.`);
      }
      return invalid();
    }
    case 'dev-setup':
      if (output || positional.length) return invalid();
      return withGracefulInterrupt(['dev-setup'], async signal => {
        try { await setupLocalDev(signal); }
        catch (error) {
          if (!signal.aborted || error !== signal.reason) throw error;
          process.exitCode = 130;
        }
      });
    case 'dev-start':
      if (output || positional.length) return invalid();
      return startDev();
    case '_agent-supervisor': {
      const lockCount = positional[3] ?? '0';
      if (output || positional.length < 3 || positional.length > 4 || !/^[0-9]+:[0-9]+$/.test(positional[1]) || !/^[0-8]$/.test(lockCount) ||
          (positional[2] !== 'stack' && positional[2] !== 'core')) return invalid();
      return superviseInstalledAgent(positional[0] === checkoutVersion ? checkoutVersion : versionArg(positional[0]), positional[1], positional[2], Number(lockCount));
    }
    case '_hosting-apply':
      if (output || positional.length) return invalid();
      return applyQueuedHosting();
    case '_hosting-managed-apply':
      if (output || positional.length) return invalid();
      return (await import('./hosting-managed-setup')).runManagedSetupWorker(process.cwd());
    case 'install': case 'upgrade': {
      const dev = command === 'install' && positional[0] === '--dev';
      if (dev) positional.shift();
      let requested: string | undefined, bundle: string | undefined;
      if (positional[0] === '--bundle') {
        if (positional.length !== 2 || !positional[1] || positional[1].startsWith('--')) return invalid();
        bundle = positional[1];
      } else {
        if (positional.length > 1 || positional[0]?.startsWith('--')) return invalid();
        if (positional.length) requested = versionArg(positional[0]);
      }
      const result = await withProgressOutput(output, () => applyStack(command, requested, bundle, dev));
      return emit(output, result, result.changed ? `OMA ${result.version} ${command === 'install' ? 'installed. Run oma start.' : 'upgraded.'}` : `OMA ${result.version} is unchanged.`);
    }
    case 'uninstall': {
      if (positional.length) return invalid();
      if (isCheckout(process.cwd())) throw new Error('This is a local development checkout. Use make dev-clean instead.');
      const data = await withProgressOutput(output, uninstallStack);
      return emit(output, data, data.changed ? `OMA stack uninstalled. Data and configuration retained at ${data.retained}.` : 'No OMA stack is installed.');
    }
    case 'versions': case 'updates':
      if (positional.length) return invalid();
      return catalog('stack', command, output);
    case 'dev': {
      if (output || positional.length < 1 || positional.length > 2 || positional.some(arg => arg.startsWith('--'))) return invalid();
      const checkout = isCheckout(process.cwd());
      if (checkout && positional.length !== 1) return invalid();
      return withGracefulInterrupt(['dev', ...positional], signal => {
        printStartupBanner();
        return checkout ? runLocalDev(positional[0], signal) : devStack(positional[0], positional[1] ?? 'oma-console:dev', signal);
      });
    }
    case 'dev-clean':
      if (output || positional.length) return invalid();
      return withGracefulInterrupt(['dev-clean'], async () => {
        console.log(await cleanDevStack() ? 'Development stack stopped; installation data and images kept.' : 'No native OMA development installation to clean.');
      });
    case 'reconfigure': case 'setup': {
      if (!output && positional.length === 1 && ['--help', '-h'].includes(positional[0])) {
        return console.log('Usage: oma reconfigure [--dev]\n\nApply saved settings and stage app URL migrations for the next start. With --dev, only the current prepared checkout is selected. oma setup remains an alias.');
      }
      if (!output && positional.length === 1 && positional[0] === '--dev') return reconfigureDev();
      if (output || positional.length) return invalid();
      return lifecycle('reconfigure', undefined, projectDirectory());
    }
    case 'start': case 'stop': case 'restart': {
      if (command === 'start' && !output && positional.length === 1 && positional[0] === '--foreground') {
        return withGracefulInterrupt(['start', '--foreground'], signal => {
          printStartupBanner();
          return startForeground(signal);
        });
      }
      const target = targets.find(name => name === positional[0]);
      if (output || positional.length > 1 || (positional[0] && positional[0] !== 'all' && !target)) return invalid();
      const run = () => {
        if (!target && command !== 'stop') printStartupBanner();
        return lifecycle(command, target);
      };
      return command === 'start' ? run() : withGracefulInterrupt([command, ...positional], run);
    }
    case 'service': {
      const [verb] = positional;
      const usage = 'Usage: oma service enable|disable|status [--output text|json]\n\nStart this installed stack at boot (systemd on Linux, launchd on macOS). Enabling does not start or stop OMA now.';
      if (positional.length === 1 && ['--help', '-h'].includes(verb)) return console.log(usage);
      if (positional.length !== 1 || !['enable', 'disable', 'status'].includes(verb)) throw new Error(usage);
      const dir = projectDirectory();
      if (isCheckout(dir)) throw new Error('Boot startup is for installed stacks. In a checkout, use make dev or make dev-background.');
      if (!hasRuntime(dir)) throw new Error('OMA is not installed. Run oma install.');
      const boot = await import('./boot-service');
      const result: ReturnType<typeof boot.bootServiceStatus> & { notes?: string[] } =
        verb === 'enable' ? boot.enableBootService(dir) : verb === 'disable' ? boot.disableBootService(dir) : boot.bootServiceStatus(dir);
      const lines = [`Boot startup: ${result.enabled ? 'enabled' : 'disabled'} (${result.kind}, ${result.file})`,
        ...(result.startsBeforeLogin === false && result.enabled ? ['Starts at your first login until lingering is enabled.'] : []),
        ...(result.notes ?? [])];
      return emit(output, result, lines.join('\n'));
    }
    case '_boot-start': {
      if (output || positional.length) return invalid();
      const dir = projectDirectory();
      const docker = installedCatalogDocker(dir);
      if (!docker) throw new Error('OMA is not installed. Run oma install.');
      const { waitForDocker } = await import('./boot-service');
      await waitForDocker(() => {
        try { run(docker.dockerBinary, ['version', '--format', '{{.Server.Version}}'], true, docker.dockerEnv, 10_000); return true; }
        catch { return false; }
      });
      return lifecycle('start', undefined, dir);
    }
    case 'status': case 'doctor': {
      if (positional.length) return invalid();
      const s = await stackStatus(command === 'doctor');
      emit(output, s, !s.version ? 'OMA is not installed. Run oma install.' : [
        `OMA ${s.version}: ${s.ready ? 'ready' : 'not ready'}`, ...s.services.map(x => `${x.name}: ${x.state}${x.health ? ` (${x.health})` : ''}`),
        ...Object.entries(s.credentials ?? {}).map(([name, state]) => `Credential ${name}: ${state}`),
        ...(s.incidents ? 'unavailable' in s.incidents ? ['Incidents: journal unavailable'] : [
          `Incidents: ${s.incidents.open} open, ${s.incidents.pending} pending delivery${s.incidents.enabled ? '' : ' (monitoring disabled)'}`,
          `Maintenance agent: ${s.incidents.maintenance ? 'enabled' : 'disabled (incidents are recorded but not assigned)'}`] : []),
      ].join('\n'));
      if (command === 'doctor' && !s.ready) process.exitCode = 1;
      return;
    }
    case 'incidents': {
      if (positional[0] !== 'list' || positional.length > 2) return invalid();
      const dir = projectDirectory();
      if (!hasRuntime(dir)) throw new Error('OMA is not installed. Run oma install.');
      const page = incidentHistory(join(dir, '.oma'), { cursor: positional[1] });
      return emit(output, page, [
        ...page.incidents.map(i => `${i.id}  ${i.state}  ${i.target}  ${i.evidence.reason}  ${i.task_id ?? i.delivery}`),
        ...(page.next_cursor ? [`Next page: oma incidents list ${page.next_cursor}`] : []),
      ].join('\n') || 'No OMA incidents recorded.');
    }
    case 'maintenance': {
      const [verb] = positional;
      const usage = 'Usage: oma maintenance enable|disable|status [--output text|json]\n\n' +
        'While disabled (the default), OMA still monitors and records incidents but does not assign them to the Maintenance agent.\n' +
        'Changes apply to a running stack within a few seconds; no restart is needed.';
      if (positional.length === 1 && ['--help', '-h'].includes(verb)) return console.log(usage);
      if (positional.length !== 1 || !['enable', 'disable', 'status'].includes(verb)) throw new Error(usage);
      const { requireHostingInstallation } = await import('./hosting-command');
      const { oma } = requireHostingInstallation(appProject());
      const { readMaintenanceSetting, setMaintenanceEnabled } = await import('./maintenance-setting');
      const result = verb === 'status' ? readMaintenanceSetting(oma) : await setMaintenanceEnabled(oma, verb === 'enable');
      return emit(output, result, result.enabled ? 'Maintenance: enabled. New incidents are assigned to the Maintenance agent.'
        : 'Maintenance: disabled. Incidents are still recorded but not assigned to the Maintenance agent.');
    }
    case 'logs': {
      const [target, follow] = positional;
      if (output || positional.length > 2 || ![...targets, 'gateway', 'kanban', 'workspace'].includes(target) || (follow && !['--follow', '-f'].includes(follow))) return invalid();
      return logs(target, Boolean(follow));
    }
    case 'camofox': {
      const [verb] = positional;
      if (positional.length !== 1) return invalid();
      if (verb === 'status') {
        const s = await browserStatus();
        return emit(output, s, `Camofox: ${s.enabled ? (s.healthy ? 'healthy' : 'enabled, not ready') : 'disabled'}`);
      }
      if (!output && (verb === 'enable' || verb === 'disable')) return setBrowser(verb === 'enable');
      return invalid();
    }
    default: return invalid();
  }
}

if (import.meta.main) {
  try { await main(process.argv.slice(2)); }
  catch (error) { console.error(`oma: ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 1; }
}
