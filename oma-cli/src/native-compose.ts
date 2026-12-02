import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { parseEnv } from './app-manager/core/fs';

export const defaultAppManagerPort = 8644;
const portKeys = {
  gateway: ['OMA_GATEWAY_PORT', 18642], workspace: ['OMA_WORKSPACE_PORT', 18643],
  dashboard: ['OMA_DASHBOARD_PORT', 19119], console: ['OMA_CONSOLE_PORT', 3000], camofox: ['OMA_CAMOFOX_PORT', 9377],
  appManager: ['OMA_APP_MANAGER_PORT', defaultAppManagerPort],
} as const;
export type NativePorts = Record<keyof typeof portKeys, number>;
export type NativeSettings = { ports: NativePorts; console: Record<string, string>; incidentMonitoring?: boolean };

function operatorEnv(directory: string): Record<string, string> {
  let fd: number;
  try { fd = openSync(join(directory, '.oma', '.env'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw new Error('Cannot open the OMA operator configuration as a regular file.');
  }
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > 64 * 1024) throw new Error('Invalid OMA operator configuration file.');
    const input = Buffer.alloc(info.size + 1);
    const length = readSync(fd, input, 0, input.length, 0);
    if (length !== info.size) throw new Error('OMA operator configuration changed while it was read.');
    return parseEnv(input.toString('utf8', 0, length));
  } finally { closeSync(fd); }
}

export function nativeDeploymentSettings(directory: string, env = process.env, browser = false): NativeSettings {
  const file = operatorEnv(directory);
  const setting = (name: string, fallback: string) => env[name] || file[name] || fallback;
  const ports = {} as NativePorts;
  for (const [role, [key, fallback]] of Object.entries(portKeys)) {
    const text = setting(key, String(fallback));
    if (!/^[1-9][0-9]{3,4}$/.test(text) || Number(text) < 1024 || Number(text) > 65535) {
      throw new Error(`${key} must be a decimal port from 1024 to 65535.`);
    }
    ports[role as keyof NativePorts] = Number(text);
  }
  const active = Object.entries(ports).filter(([name]) => name !== 'camofox' || browser).map(([, port]) => port);
  if (new Set(active).size !== active.length) throw new Error('OMA native listeners require distinct ports.');
  if (setting('OMA_BIND_ADDRESS', '127.0.0.1') !== '127.0.0.1') {
    throw new Error('Native OMA only supports OMA_BIND_ADDRESS=127.0.0.1. Use a local reverse proxy for public access.');
  }
  const appUrl = setting('OMA_APP_URL', `http://localhost:${ports.console}`);
  const url = URL.parse(appUrl);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('OMA_APP_URL must be an HTTP(S) URL without credentials.');
  const cors = setting('OMA_CORS_ORIGINS', '[]');
  try {
    const value = JSON.parse(cors);
    if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) throw new Error();
  } catch { throw new Error('OMA_CORS_ORIGINS must be a JSON array of strings.'); }
  const console = { OMA_APP_URL: appUrl, OMA_CORS_ORIGINS: cors } as Record<string, string>;
  const booleanSetting = (key: string, fallback: string) => {
    const value = setting(key, fallback).trim().toLowerCase();
    if (['1', 'true', 't', 'yes', 'y', 'on'].includes(value)) return true;
    if (['0', 'false', 'f', 'no', 'n', 'off'].includes(value)) return false;
    throw new Error(`${key} must be a boolean.`);
  };
  for (const [key, fallback] of Object.entries({ OMA_COOKIE_SECURE: 'false', OMA_REGISTRATION_ENABLED: 'true', OMA_DOCS_ENABLED: 'true' })) {
    console[key] = String(booleanSetting(key, fallback));
  }
  return { ports, console, incidentMonitoring: booleanSetting('OMA_INCIDENT_MONITORING', 'true') };
}

const noChown = { create_host_path: false };
const serviceKey = (name: string) => ({ type: 'bind', source: `./.oma/keys/${name}.key`, target: `/run/oma-keys/${name}.key`, read_only: true, bind: noChown });
const literal = (value: string) => value.replaceAll('$', () => '$$'); // prevent Compose re-interpolation
// Watch can copy an entire changed directory without checking its descendants against ignores.
const consoleWatchPaths = ['app', 'components', 'lib', 'public', 'scripts', 'next.config.ts', 'proxy.ts', 'tsconfig.json'];

export function nativeComposeSpec({ consoleImage, camofox, uid, gid, settings, devSource, bridgeDev = false, localDev = false }: {
  consoleImage: string; camofox?: string; uid: number; gid: number; settings: NativeSettings; devSource?: string; bridgeDev?: boolean; localDev?: boolean;
}) {
  if (devSource && !isAbsolute(devSource)) throw new Error('Console watch source must be absolute.');
  if (!Number.isInteger(uid) || uid < 1 || !Number.isInteger(gid) || gid < 1) throw new Error('Console must run as non-root.');
  const ports = settings.ports;
  const agentHost = bridgeDev ? 'host.docker.internal' : '127.0.0.1';
  const consoleHost = bridgeDev ? '0.0.0.0' : '127.0.0.1';
  return JSON.stringify({ services: {
    console: {
      image: literal(consoleImage), init: true, restart: 'unless-stopped', cap_drop: ['ALL'],
      security_opt: ['no-new-privileges:true'], user: `${uid}:${gid}`,
      ...(bridgeDev ? { ports: [`127.0.0.1:${ports.console}:${ports.console}`] } : { network_mode: 'host' }),
      environment: {
        ...Object.fromEntries(Object.entries(settings.console).map(([key, value]) => [key, literal(value)])),
        OMA_ENVIRONMENT: devSource ? 'development' : 'production', OMA_CONSOLE_DB_ROLLBACK: '1',
        HOSTNAME: consoleHost, PORT: String(ports.console), OMA_CONSOLE_PORT: String(ports.console), OMA_DATA_DIR: '/app/data',
        OMA_AGENT_URL: `http://${agentHost}:${ports.gateway}`, OMA_WORKSPACE_URL: `http://${agentHost}:${ports.workspace}`,
        ...(bridgeDev ? { OMA_WORKSPACE_DOCKER_BRIDGE: '1' } : {}),
        OMA_AGENT_API_KEY_FILE: '/run/oma-keys/gateway.key', OMA_WORKSPACE_API_KEY_FILE: '/run/oma-keys/workspace.key',
        OMA_APP_MANAGER_URL: `http://${agentHost}:${ports.appManager}`, OMA_APP_MANAGER_API_KEY_FILE: '/run/oma-keys/app-manager.key',
        OMA_INCIDENTS_API_KEY_FILE: '/run/oma-keys/incidents.key',
        OMA_EXTERNAL_MCP_ADMIN_KEY_FILE: '/run/oma-keys/external-mcp-admin.key',
      },
      volumes: [{ type: 'bind', source: './.oma/console', target: '/app/data', bind: noChown },
        serviceKey('gateway'), serviceKey('workspace'), serviceKey('app-manager'), serviceKey('incidents'), serviceKey('external-mcp-admin')],
      healthcheck: { test: ['CMD', 'node', '-e', "fetch('http://127.0.0.1:' + process.env.PORT + '/health/ready').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"], interval: '5s', timeout: '4s', retries: 12, start_period: '60s' },
      ...(devSource ? {
        command: ['node', '--require', './scripts/compose-startup.cjs', 'node_modules/next/dist/bin/next', 'dev', '--hostname', consoleHost],
        develop: { watch: consoleWatchPaths.map(path => ({ action: 'sync', path: literal(join(devSource, path)), target: `/app/${path}` })) },
      } : {}),
    },
    ...(camofox ? { camofox: {
      image: literal(camofox), profiles: ['browser'], init: true, restart: localDev ? 'no' : 'unless-stopped', shm_size: '512m',
      ...(localDev ? { networks: ['browser'] } : {}),
      ports: [`127.0.0.1:${ports.camofox}:9377`],
      environment: { CAMOFOX_API_KEY: '${OMA_CAMOFOX_API_KEY:-}', CAMOFOX_ACCESS_KEY: '${OMA_CAMOFOX_API_KEY:-}' },
      healthcheck: { test: ['CMD', 'node', '-e', "fetch('http://127.0.0.1:9377/health').then(async r=>{const b=await r.json();if(!r.ok||!b.ok||!b.browserConnected||!b.browserRunning)process.exit(1)}).catch(()=>process.exit(1))"], interval: '10s', timeout: '5s', retries: 15, start_period: '30s' },
    } } : {}),
  }, ...(localDev && camofox ? { networks: { browser: {} } } : {}) }, null, 2) + '\n';
}
