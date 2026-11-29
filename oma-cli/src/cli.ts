import { version } from '../package.json';
import { resolve } from 'node:path';
import { runApps } from './app-manager/cli';
import { cliVersions, compare, nativeVersions, versionArg, type Channel } from './release';
import { cliArch, installCli, upgradeCli } from './self-update';
import { applyStack, browserStatus, devStack, installed, lifecycle, logs, setBrowser, stackStatus } from './stack';
import { nativeHostPlatform } from './native-stack';

const help = `OMA CLI

  oma install [--dev] [X.Y.Z | --bundle FILE]  Prepare stopped services
  oma versions                          List stable stack releases
  oma updates                          Check for a newer stack release
  oma upgrade [X.Y.Z | --bundle FILE]   Upgrade the stack
  oma setup                            Prepare stopped services
  oma start|stop|restart [target]       Control agent, console, or camofox
  oma status|doctor                    Inspect the installed stack
  oma logs <target> [--follow]         Service logs (agent, gateway, kanban, workspace, console, camofox)
  oma camofox enable|disable|status    Manage the optional browser
  oma dev CONSOLE_SOURCE [IMAGE]       Watch console source in a native dev install
  oma apps --help                      Manage catalog apps from the host
  oma cli --help                       Manage the CLI binary independently
  oma --version                        Show the CLI version

Structured commands accept --output text|json (default: text).`;
const cliHelp = `Manage the OMA executable (independent from Docker and the stack):

  oma cli install            Install the extracted Linux binary at /usr/local/bin/oma
  oma cli status             Show the running CLI version and executable
  oma cli versions           List stable releases for this CLI architecture
  oma cli updates            Check for a newer CLI release
  oma cli upgrade [X.Y.Z]    Replace only the managed executable`;
const invalid = (): never => { throw new Error('Unknown command or arguments. Run oma --help.'); };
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

async function catalog(channel: Channel, command: 'versions' | 'updates', json: boolean) {
  const stack = channel === 'stack' ? installed() : null;
  const current = channel === 'cli' ? version : stack?.version ?? null;
  const list = channel === 'stack' ? await nativeVersions(nativeHostPlatform()) : await cliVersions(cliArch);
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
    const list = await cliVersions(cliArch);
    const target = requested || list[0];
    if (requested && !list.includes(requested)) throw new Error(`No CLI release ${requested} for linux/${cliArch}.`);
    const changed = Boolean(target && compare(target, version) > 0);
    if (changed) await upgradeCli(target);
    return emit(output, { version: changed ? target : version, changed }, changed ? `Upgraded oma-cli to ${target}.` : `oma-cli ${version} is unchanged.`);
  }
  if (positional.length) return invalid();
  if (command === 'install') {
    const changed = await installCli();
    return emit(output, { version, changed }, changed ? `Installed oma-cli ${version}.` : `oma-cli ${version} is already installed.`);
  }
  if (command === 'status') return emit(output, { version, executable: process.execPath }, `oma-cli ${version} (${process.execPath})`);
  if (command === 'versions' || command === 'updates') return catalog('cli', command, output);
  return invalid();
}

async function main([command, ...args]: string[]) {
  if (!command || ['--help', '-h'].includes(command)) { console.log(help); return; }
  if (command === '--version' && !args.length) { console.log(version); return; }
  if (command === 'apps') return runApps(args, resolve('.oma', 'catalog-apps'));
  if (command === 'cli') return cliCommand(args);
  const { positional, output } = outputOptions(args);
  switch (command) {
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
      const result = await applyStack(command, requested, bundle, dev);
      return emit(output, result, result.changed ? `OMA ${result.version} ${command === 'install' ? 'installed. Run oma start.' : 'upgraded.'}` : `OMA ${result.version} is unchanged.`);
    }
    case 'versions': case 'updates':
      if (positional.length) return invalid();
      return catalog('stack', command, output);
    case 'dev':
      if (output || positional.length < 1 || positional.length > 2 || positional.some(arg => arg.startsWith('--'))) return invalid();
      return devStack(positional[0], positional[1] ?? 'oma-console:dev');
    case 'setup': case 'start': case 'stop': case 'restart': {
      const target = targets.find(name => name === positional[0]);
      if (output || positional.length > (command === 'setup' ? 0 : 1) || (positional[0] && positional[0] !== 'all' && !target)) return invalid();
      return lifecycle(command, target);
    }
    case 'status': case 'doctor': {
      if (positional.length) return invalid();
      const s = await stackStatus(command === 'doctor');
      emit(output, s, !s.version ? 'OMA is not installed. Run oma install.' : [
        `OMA ${s.version}: ${s.ready ? 'ready' : 'not ready'}`, ...s.services.map(x => `${x.name}: ${x.state}${x.health ? ` (${x.health})` : ''}`),
        ...Object.entries(s.credentials ?? {}).map(([name, state]) => `Credential ${name}: ${state}`),
      ].join('\n'));
      if (command === 'doctor' && !s.ready) process.exitCode = 1;
      return;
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

try { await main(process.argv.slice(2)); }
catch (error) { console.error(`oma: ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 1; }
