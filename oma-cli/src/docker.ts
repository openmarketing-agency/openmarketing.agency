import { spawnSync } from 'node:child_process';

export function run(command: string, args: string[], capture = false, env = process.env): string {
  const result = spawnSync(command, args, { env, encoding: 'utf8', stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args[0] ?? ''} failed${capture && result.stderr.trim() ? `: ${result.stderr.trim()}` : ` (${result.signal ?? result.status})`}`);
  return result.stdout ?? '';
}

export const daemonPlatform = () => run('docker', ['version', '--format', '{{.Server.Os}}/{{.Server.Arch}}'], true).trim();
