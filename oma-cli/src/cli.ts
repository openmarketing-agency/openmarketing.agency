import { version } from '../package.json';
import { childLogs, run } from './docker';
import { nativeLogs, python } from './gateway';
import { appHome, browserStatus, progress, requireOuter, serve, setBrowser, setup, start, status, stop, type Target } from './stack';
import { runApps } from './app-manager/cli';

const help = `OMA CLI

  oma setup                          Prepare keys and create stopped children
  oma migrate-legacy                 Offline import from read-only legacy mounts
  oma start|stop|restart [target]    Control all, agent, console, or camofox
  oma status|doctor [--output text|json]
  oma logs <target> [--follow]       Logs for agent, gateway, kanban, workspace, console or camofox
  oma camofox enable|disable|status   Manage the optional private browser
  oma apps --help                    Manage catalog apps, backups and routing
  oma --version                      Show the CLI version

Run stack commands inside the outer container: docker compose exec oma oma …`;

function format(args: string[]) {
  if (!args.length || (args.length === 2 && args[0] === '--output' && args[1] === 'text') || (args.length === 1 && args[0] === '--output=text')) return 'text';
  if ((args.length === 2 && args[0] === '--output' && args[1] === 'json') || (args.length === 1 && args[0] === '--output=json')) return 'json';
  throw new Error('Use --output text or --output json.');
}
const invalid = (): never => { throw new Error('Unknown command or arguments. Run oma --help.'); };

async function main([command, ...args]: string[]) {
  if (!command || ['--help', '-h'].includes(command)) { console.log(help); return; }
  if (command === '--version' && !args.length) { console.log(version); return; }
  if (command === 'apps') return runApps(args, appHome());
  if (command === 'cli' && args[0] === 'status') {
    console.log(format(args.slice(1)) === 'json' ? JSON.stringify({ version, executable: process.execPath }) : `oma-cli ${version}`);
    return;
  }
  if (!['setup', 'migrate-legacy', 'serve', 'start', 'stop', 'restart', 'status', 'doctor', 'logs', 'camofox'].includes(command)) return invalid();
  requireOuter();
  switch (command) {
    case 'migrate-legacy':
      if (args.length) return invalid();
      run(python, ['/opt/oma/runtime/migrate_legacy.py']);
      return;
    case 'serve':
      if (args.length > 1 || (args[0] && args[0] !== '--setup-only')) return invalid();
      return serve(args[0] === '--setup-only');
    case 'setup':
      if (args.length) return invalid();
      return process.env.OMA_DOCKER_PID ? serve(true, true) : setup();
    case 'start': case 'stop': case 'restart': {
      const target = args[0] ?? 'all';
      if (args.length > 1 || !['all', 'agent', 'console', 'camofox'].includes(target)) return invalid();
      progress(`${command}: ${target}`);
      if (command !== 'start') await stop(target as Target);
      if (command !== 'stop') await start(target as Target);
      return;
    }
    case 'logs': {
      const [target, follow] = args;
      if (args.length > 2 || (follow && !['--follow', '-f'].includes(follow))) return invalid();
      if (target === 'console' || target === 'camofox') return childLogs(target, Boolean(follow));
      if (target === 'agent' || target === 'gateway' || target === 'kanban' || target === 'workspace') return nativeLogs(target, Boolean(follow));
      return invalid();
    }
    case 'camofox': {
      const [verb, ...opts] = args;
      if (verb === 'status') {
        const output = format(opts);
        const s = await browserStatus();
        console.log(output === 'json' ? JSON.stringify(s) : `Camofox: ${s.enabled ? 'enabled' : 'disabled'}; ${s.state}; ${s.healthy ? 'healthy' : 'not healthy'}; tool access not checked`);
        return;
      }
      if (!opts.length && (verb === 'enable' || verb === 'disable')) return setBrowser(verb === 'enable');
      return invalid();
    }
    default: {
      const output = format(args);
      const s = await status();
      const advice = !s.docker ? ['Check the outer container logs'] : !s.configured ? ['oma setup', 'oma start'] : s.ready ? [] : ['oma status', 'oma logs <target>', 'oma start'];
      if (output === 'json') console.log(JSON.stringify({ ...s, ...(command === 'doctor' ? { recommendedCommands: advice } : {}) }, null, 2));
      else {
        console.log(`OMA ${s.version} (${s.mode}): ${s.ready ? 'ready' : 'not ready'}; nested Docker ${s.docker ? 'ready' : 'unavailable'}`);
        for (const label of ['gateway', 'kanban', 'workspace', 'console', 'camofox'] as const) {
          const service = s[label];
          console.log(`${label}: ${label === 'camofox' && !s.camofox.enabled ? 'disabled; ' : ''}${service.running ? 'running' : 'not running'}${service.healthy ? ' (healthy)' : ''}`);
        }
        if (command === 'doctor' && advice.length) console.log(`Next: ${advice.join('; ')}`);
      }
      if (command === 'doctor' && !s.ready) process.exitCode = 1;
    }
  }
}

try { await main(process.argv.slice(2)); }
catch (error) { console.error(`oma: ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 1; }
