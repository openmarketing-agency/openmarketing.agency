import { spawn } from 'node:child_process';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { run } from './docker';

export const agentHome = '/opt/data';
export const runtime = '/opt/oma/runtime';
export const agent = '/usr/local/bin/oma-agent';
export const python = '/opt/hermes/.venv/bin/python';
export const workspaceSocket = '/run/oma-console/workspace.sock';
export const asHermes = '/usr/bin/setpriv';
export const hermesArgs = ['--reuid=hermes', '--regid=hermes', '--init-groups'];
export const services = ['gateway', 'kanban', 'workspace'] as const;
export type Service = typeof services[number];
const pidPath = (service: Service) => `/run/oma-stack/${service}.pid`;
const logPath = (service: Service) => join(agentHome, `logs/oma-${service}.log`);
const ports = { gateway: 8642, kanban: 9119 };

export function agentEnv(extra: NodeJS.ProcessEnv = {}) {
  const env = { ...process.env, HOME: agentHome, HERMES_HOME: agentHome, ...extra };
  for (const key of ['OPENROUTER_API_KEY', 'OMA_LITELLM_URL', 'OMA_LITELLM_KEY', 'OMA_HERMES_GATEWAY_SEED', 'OMA_HERMES_MODEL', 'OMA_HERMES_CLARIFY_TIMEOUT', 'OMA_CUSTOM_MCP_URLS', 'CAMOFOX_URL', 'CAMOFOX_API_KEY', 'OMA_SECRET_KEY', 'OMA_INTEGRATION_ENCRYPTION_KEY', 'OMA_AGENT_API_KEY']) delete env[key as keyof typeof env];
  return env;
}

export function configureAgent() {
  for (const directory of [agentHome, '/run/oma-console', process.env.XDG_RUNTIME_DIR || '/tmp/hermes-runtime']) {
    if (existsSync(directory) && !lstatSync(directory).isDirectory()) throw new Error(`Expected a managed directory: ${directory}`);
  }
  run('install', ['-d', '-m', '0700', '-o', 'hermes', '-g', 'hermes', process.env.XDG_RUNTIME_DIR || '/tmp/hermes-runtime']);
  run('install', ['-d', '-m', '0750', '-o', 'hermes', '-g', 'hermes', '/run/oma-console']);
  run('chown', ['-h', 'hermes:hermes', agentHome]);
  run(asHermes, [...hermesArgs, python, join(runtime, 'bootstrap.py')], false, agentEnv());
  run(asHermes, [...hermesArgs, python, '-m', 'hermes_cli.oma_campaigns.standalone', 'seed', '--install-dir', '/opt/hermes', '--ensure-maintenance'], false, agentEnv());
}

export function readCamofoxSettings(): [string | null, string | null] {
  return JSON.parse(run(asHermes, [...hermesArgs, python, join(runtime, 'bootstrap.py'), '--camofox-settings'], true, agentEnv()));
}

export function configureCamofox(key: string) {
  run(asHermes, [...hermesArgs, python, join(runtime, 'bootstrap.py'), '--configure-camofox'], false,
    { ...agentEnv(), CAMOFOX_URL: 'http://127.0.0.1:9377', CAMOFOX_API_KEY: key });
}

export function processIdentity(pid: number): string | undefined {
  if (!Number.isSafeInteger(pid) || pid <= 1) return;
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return fields[0] === 'Z' ? undefined : fields[19];
  } catch { return; }
}

export function nativePid(service: Service): number | undefined {
  try {
    const { pid, start } = JSON.parse(readFileSync(pidPath(service), 'utf8'));
    if (start && processIdentity(pid) === start) return pid;
  } catch { /* not started */ }
}

export async function startNative(service: Service) {
  if (nativePid(service)) return;
  const command = service === 'gateway' ? [agent, 'gateway', 'run'] : service === 'kanban'
    ? [agent, 'serve', '--host', '0.0.0.0', '--port', String(ports.kanban)]
    : [python, join(runtime, 'workspace.py')];
  const env = agentEnv(service === 'kanban' ? { HERMES_DASHBOARD_SESSION_TOKEN: `file:${join(agentHome, '.oma-dashboard-token')}` } : {});
  mkdirSync(join(agentHome, 'logs'), { recursive: true, mode: 0o700 });
  const log = openSync(logPath(service), 'a', 0o600);
  try {
    const child = spawn(asHermes, [...hermesArgs, ...command], { cwd: agentHome, env, detached: true, stdio: ['ignore', log, log] });
    await new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
    child.unref();
    const start = processIdentity(child.pid!);
    if (start) writeFileSync(pidPath(service), JSON.stringify({ pid: child.pid, start }), { mode: 0o600 });
  } finally { closeSync(log); }
}

export async function stopNative(service: Service) {
  const pid = nativePid(service);
  if (!pid) return;
  try { process.kill(-pid, 'SIGTERM'); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
  }
  for (let i = 0; i < 250 && nativePid(service); i++) await Bun.sleep(100);
  if (nativePid(service)) throw new Error(`${service} did not stop; check oma logs ${service}.`);
}

export async function nativeHealth(service: Service): Promise<boolean> {
  if (!nativePid(service)) return false;
  try {
    if (service === 'workspace') return (await fetch('http://localhost/health', { unix: workspaceSocket, signal: AbortSignal.timeout(1800) })).ok;
    if (service === 'gateway') return (await fetch(`http://127.0.0.1:${ports.gateway}/health`, { signal: AbortSignal.timeout(1800) })).ok;
    const token = readFileSync(join(agentHome, '.oma-dashboard-token'), 'utf8').trim();
    const response = await fetch(`http://127.0.0.1:${ports.kanban}/api/plugins/kanban/boards`, {
      headers: { 'X-Hermes-Session-Token': token }, signal: AbortSignal.timeout(1800),
    });
    return response.ok && Array.isArray((await response.json()).boards);
  } catch { return false; }
}

export function nativeLogs(target: Service | 'agent', follow: boolean) {
  const files = (target === 'agent' ? services : [target]).map(logPath).filter(existsSync);
  if (!files.length) throw new Error('No native logs yet. Run oma start.');
  run('tail', ['-n', '100', ...(follow ? ['-f'] : []), ...files]);
}
