import { spawnSync, type StdioOptions } from 'node:child_process';
import { progressEnabled } from './progress';
import { operationLockDescriptors } from './file-lock';

export function run(command: string, args: string[], capture: boolean | 'progress' = false, env = process.env, timeout?: number): string {
  const streams: StdioOptions = capture === 'progress' ? ['ignore', progressEnabled() ? 'inherit' : 'ignore', 'inherit']
    : capture ? ['ignore', 'pipe', 'pipe'] : ['inherit', 'inherit', 'inherit'];
  const stdio: StdioOptions = [...streams, ...operationLockDescriptors()];
  const result = spawnSync(command, args, { env, timeout, killSignal: 'SIGKILL', encoding: 'utf8', stdio });
  if ((result.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT') {
    throw new Error(`Docker preflight timed out running ${command} ${args.join(' ')}. Check that the local Docker daemon is responding.`, { cause: result.error });
  }
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args[0] ?? ''} failed${capture === true && result.stderr.trim() ? `: ${result.stderr.trim()}` : ` (${result.signal ?? result.status})`}`);
  return result.stdout ?? '';
}

export const daemonPlatform = () => run('docker', ['version', '--format', '{{.Server.Os}}/{{.Server.Arch}}'], true).trim();
