import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

export const containers = { camofox: 'oma-camofox', console: 'oma-console' } as const;
export type Container = keyof typeof containers;
const marker = 'agency.openmarketing.oma.child';
const digestLabel = `${marker}.config`;
export const dockerEnv = (env = process.env) => {
  const result: NodeJS.ProcessEnv = { ...env, DOCKER_HOST: 'unix:///run/docker.sock' };
  delete result.DOCKER_CONTEXT;
  return result;
};
export function run(command: string, args: string[], capture = false, env = process.env): string {
  const result = spawnSync(command, args, { env: command === 'docker' ? dockerEnv(env) : env, encoding: 'utf8',
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit' });
  if (result.error) throw new Error(`${command}: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`${command} ${args[0] ?? ''} failed${capture && result.stderr.trim() ? `: ${result.stderr.trim()}` : ` (${result.signal ?? result.status})`}`);
  return result.stdout ?? '';
}

export function dockerReady() {
  const result = spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], { env: dockerEnv(), stdio: 'ignore', timeout: 2000 });
  return result.status === 0;
}

export function imageId(image: string): string | undefined {
  try { return run('docker', ['image', 'inspect', '--format', '{{.Id}}', image], true).trim(); } catch { return; }
}

type Child = { state: string; config: string; image: string };
export function child(target: Container): Child | undefined {
  const name = containers[target];
  const list = run('docker', ['ps', '-a', '--filter', `name=^/${name}$`, '--format', '{{.Names}}'], true);
  if (!list.trim()) return;
  const [managed, state, config, image] = run('docker', ['inspect', '--format',
    `{{index .Config.Labels "${marker}"}}\t{{.State.Status}}\t{{index .Config.Labels "${digestLabel}"}}\t{{.Image}}`, name], true).trim().split('\t');
  if (managed !== target) throw new Error(`Container ${name} exists but is not owned by this OMA stack.`);
  return { state, config, image };
}

export function createChild(target: Container, image: string, options: string[], env: Record<string, string>, command: string[] = []) {
  const imageID = imageId(image);
  if (!imageID) throw new Error(`Missing local image for ${target}.`);
  const config = createHash('sha256').update(JSON.stringify([imageID, options, env, command])).digest('hex');
  const current = child(target);
  if (current && (current.config === config || isRunning(current.state))) return false;
  if (current) run('docker', ['rm', containers[target]], true);
  // Forward env values via the client environment, not subprocess arguments or logs.
  run('docker', ['create', '--pull=never', '--init', '--restart=no', '--name', containers[target],
    '--label', `${marker}=${target}`, '--label', `${digestLabel}=${config}`, ...options,
    ...Object.keys(env).flatMap(name => ['--env', name]), imageID, ...command], true, { ...process.env, ...env });
  return true;
}

export const isRunning = (state?: string) => ['running', 'restarting', 'paused'].includes(state ?? '');
export function changeChild(action: 'start' | 'stop', target: Container) {
  const state = child(target)?.state;
  if (action === 'start' && !state) throw new Error(`Run oma setup before starting ${target}.`);
  if (action === 'start' ? state !== 'running' : isRunning(state)) run('docker', [action, containers[target]], true);
}

export function childLogs(target: Container, follow: boolean) {
  if (!child(target)) throw new Error(`No ${target} container. Run oma setup first.`);
  run('docker', ['logs', '--tail', '100', ...(follow ? ['--follow'] : []), containers[target]]);
}
