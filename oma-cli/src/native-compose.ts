import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { isIP } from 'node:net';
import { parseEnv } from './app-manager/core/fs';
import type { InstanceConfig } from './app-manager/schemas';
import { consoleOrigin } from './native-console-origin';
import { relayDirectory, relayEntrypoint, relayMount } from './console-relay';

export const defaultAppManagerPort = 8644;
const portKeys = {
  gateway: ['OMA_GATEWAY_PORT', 18642], workspace: ['OMA_WORKSPACE_PORT', 18643],
  dashboard: ['OMA_DASHBOARD_PORT', 19119], console: ['OMA_CONSOLE_PORT', 3000], camofox: ['OMA_CAMOFOX_PORT', 9377],
  appManager: ['OMA_APP_MANAGER_PORT', defaultAppManagerPort],
} as const;
export type NativePorts = Record<keyof typeof portKeys, number>;
type IngressConfig = InstanceConfig['ingress'];
export type NativeSettings = { ports: NativePorts; console: Record<string, string>; incidentMonitoring?: boolean; ingress?: {
  listeners: Partial<IngressConfig>; backendPort: number; trustedPeers: string[];
} };
export type ConsoleBackend = { network: string };
export const consoleBackendName = 'oma-console-backend';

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

export function nativeDeploymentSettings(directory: string, env = process.env, browser = false, previous?: NativeSettings): NativeSettings {
  return resolveNativeSettings(operatorEnv(directory), env, browser, previous);
}

export function resolveNativeSettings(file: Record<string, string>, env: NodeJS.ProcessEnv, browser = false, previous?: NativeSettings): NativeSettings {
  const setting = (name: string, fallback: string) => env[name] || file[name] || fallback;
  const ports = {} as NativePorts;
  for (const [role, [key, fallback]] of Object.entries(portKeys)) {
    const text = setting(key, String(previous?.ports[role as keyof NativePorts] ?? fallback));
    if (!/^[1-9][0-9]{3,4}$/.test(text) || Number(text) < 1024 || Number(text) > 65535) {
      throw new Error(`${key} must be a decimal port from 1024 to 65535.`);
    }
    ports[role as keyof NativePorts] = Number(text);
  }
  const active = Object.entries(ports).filter(([name]) => name !== 'camofox' || browser).map(([, port]) => port);
  if (new Set(active).size !== active.length) throw new Error('OMA native listeners require distinct ports.');
  if (setting('OMA_BIND_ADDRESS', '127.0.0.1') !== '127.0.0.1') {
    throw new Error('Native OMA only supports OMA_BIND_ADDRESS=127.0.0.1. Set OMA_INGRESS_BIND_ADDRESS to expose Traefik, not native services.');
  }
  const url = consoleOrigin(setting('OMA_APP_URL', previous?.console.OMA_APP_URL ?? `http://localhost:${ports.console}`));
  const cors = setting('OMA_CORS_ORIGINS', previous?.console.OMA_CORS_ORIGINS ?? '[]');
  try {
    const value = JSON.parse(cors);
    if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) throw new Error();
  } catch { throw new Error('OMA_CORS_ORIGINS must be a JSON array of strings.'); }
  const console = { OMA_APP_URL: url.origin, OMA_CORS_ORIGINS: cors } as Record<string, string>;
  const booleanSetting = (key: string, fallback: string) => {
    const value = setting(key, fallback).trim().toLowerCase();
    if (['1', 'true', 't', 'yes', 'y', 'on'].includes(value)) return true;
    if (['0', 'false', 'f', 'no', 'n', 'off'].includes(value)) return false;
    throw new Error(`${key} must be a boolean.`);
  };
  for (const [key, fallback] of Object.entries({ OMA_COOKIE_SECURE: url.protocol === 'https:' ? 'true' : 'false', OMA_REGISTRATION_ENABLED: 'true', OMA_DOCS_ENABLED: 'true' })) {
    console[key] = String(booleanSetting(key, key === 'OMA_COOKIE_SECURE' ? fallback : previous?.console[key] ?? fallback));
  }
  const port = (name: string, text: string) => {
    if (!/^[1-9][0-9]{0,4}$/.test(text) || Number(text) > 65535) throw new Error(`${name} must be a decimal port from 1 to 65535.`);
    return Number(text);
  };
  const listeners: Partial<IngressConfig> = { ...previous?.ingress?.listeners };
  for (const [field, suffix] of Object.entries({ http_port: 'HTTP_PORT', https_port: 'HTTPS_PORT', private_port: 'PRIVATE_PORT' }) as [
    'http_port' | 'https_port' | 'private_port', string][]) {
    const key = `OMA_INGRESS_${suffix}`, text = setting(key, '');
    if (text) listeners[field] = port(key, text);
  }
  const bind = setting('OMA_INGRESS_BIND_ADDRESS', listeners.bind_address ?? '');
  if (bind) {
    if (isIP(bind) !== 4) throw new Error('OMA_INGRESS_BIND_ADDRESS must be an IPv4 address.');
    listeners.bind_address = bind;
  }
  const tls = setting('OMA_INGRESS_TLS', listeners.tls ?? '');
  if (tls) {
    if (tls !== 'off' && tls !== 'acme') throw new Error('OMA_INGRESS_TLS must be off or acme.');
    listeners.tls = tls;
  }
  const email = setting('OMA_INGRESS_ACME_EMAIL', listeners.acme_email ?? '');
  if (email) listeners.acme_email = email;
  const trustedPeers = setting('OMA_INGRESS_TRUSTED_PROXY_IPS', previous?.ingress?.trustedPeers.join(',') ?? '')
    .split(',').map(s => s.trim()).filter(Boolean);
  for (const peer of trustedPeers) {
    const [address, mask, ...extra] = peer.split('/'), family = isIP(address);
    if (!family || extra.length || (mask !== undefined && (!/^[1-9][0-9]{0,2}$/.test(mask) || Number(mask) > (family === 4 ? 32 : 128)))) {
      throw new Error('OMA_INGRESS_TRUSTED_PROXY_IPS must contain specific IPs or CIDRs (no /0).');
    }
  }
  const backendPort = port('OMA_CONSOLE_BACKEND_PORT', setting('OMA_CONSOLE_BACKEND_PORT', String(previous?.ingress?.backendPort ?? 13000)));
  if (backendPort < 1024) throw new Error('OMA_CONSOLE_BACKEND_PORT must be at least 1024.');
  return { ports, console, incidentMonitoring: booleanSetting('OMA_INCIDENT_MONITORING', String(previous?.incidentMonitoring ?? true)),
    ingress: { listeners, backendPort, trustedPeers } };
}

export function planConsoleIngress(settings: NativeSettings, previous?: Pick<InstanceConfig, 'ingress' | 'base_domain'>) {
  const origin = consoleOrigin(settings.console.OMA_APP_URL);
  const tls = settings.ingress?.listeners.tls ?? previous?.ingress.tls ?? 'off';
  const bind_address = settings.ingress?.listeners.bind_address ?? previous?.ingress.bind_address ??
    (previous && (previous.base_domain !== 'localhost' || previous.ingress.tls === 'acme') ? '0.0.0.0' : '127.0.0.1');
  const config: IngressConfig = {
    http_port: previous?.ingress.http_port ?? (tls === 'acme' ? 80 : bind_address === '127.0.0.1' ? settings.ports.console : 8080),
    https_port: previous?.ingress.https_port ?? 443,
    private_port: previous?.ingress.private_port ?? 8090,
    acme_email: previous?.ingress.acme_email ?? null,
    ...settings.ingress?.listeners, tls, bind_address, console_port: settings.ports.console,
  };
  const local = origin.hostname === 'localhost' || origin.hostname === '127.0.0.1';
  const https = origin.protocol === 'https:';
  const sharedRecovery = config.console_port === config.http_port && bind_address === '127.0.0.1';
  const ports = [settings.ports.gateway, settings.ports.workspace, settings.ports.dashboard, settings.ports.appManager,
    settings.ports.camofox, settings.ingress?.backendPort ?? 13000, config.private_port, config.http_port,
    ...(tls === 'acme' ? [config.https_port] : []), ...(!sharedRecovery ? [config.console_port] : [])];
  if (new Set(ports).size !== ports.length) throw new Error('OMA native and ingress listeners require distinct ports (except shared loopback HTTP/Console).');
  if (tls === 'acme' && bind_address === '127.0.0.1') throw new Error('Direct ACME requires a publicly reachable ingress bind address and HTTP challenge.');
  if (tls === 'acme' && !config.acme_email) throw new Error('OMA_INGRESS_ACME_EMAIL is required for direct ACME.');
  if (local && https) throw new Error('The localhost Console recovery URL must use HTTP.');
  if (!local && tls === 'acme' && !https) throw new Error('OMA_APP_URL must use HTTPS for direct ACME.');
  const trustedPeers = https && tls === 'off' ? settings.ingress?.trustedPeers ?? [] : [];
  if (https && tls === 'off' && !trustedPeers.length) throw new Error('Configure OMA_INGRESS_TRUSTED_PROXY_IPS for external HTTPS termination, or enable direct ACME.');
  const canonicalPort = Number(origin.port || (https ? 443 : 80));
  if ((!https || tls === 'acme') && canonicalPort !== (local ? config.console_port : https ? config.https_port : config.http_port)) {
    throw new Error('OMA_APP_URL port must match the configured ingress listener.');
  }
  return { config, origin, trustedPeers, entrypoint: local ? sharedRecovery ? 'web' : 'recovery' : tls === 'acme' ? 'websecure' : 'web' };
}

const noChown = { create_host_path: false };
const serviceKey = (name: string) => ({ type: 'bind', source: `./.oma/keys/${name}.key`, target: `/run/oma-keys/${name}.key`, read_only: true, bind: noChown });
const literal = (value: string) => value.replaceAll('$', () => '$$'); // prevent Compose re-interpolation
// Watch can copy an entire changed directory without checking its descendants against ignores.
const consoleWatchPaths = ['app', 'components', 'lib', 'public', 'scripts', 'next.config.ts', 'proxy.ts', 'tsconfig.json'];

export function nativeComposeSpec({ consoleImage, camofox, uid, gid, settings, devSource, bridgeDev = false, localDev = false, ingressBackend }: {
  consoleImage: string; camofox?: string; uid: number; gid: number; settings: NativeSettings; devSource?: string; bridgeDev?: boolean; localDev?: boolean; ingressBackend?: ConsoleBackend;
}) {
  if (devSource && !isAbsolute(devSource)) throw new Error('Console watch source must be absolute.');
  if (!Number.isInteger(uid) || uid < 1 || !Number.isInteger(gid) || gid < 1) throw new Error('Console must run as non-root.');
  const ports = settings.ports;
  const agentHost = bridgeDev ? 'host.docker.internal' : '127.0.0.1';
  const consoleHost = bridgeDev ? '0.0.0.0' : '127.0.0.1';
  const backendPort = ingressBackend ? settings.ingress!.backendPort : ports.console;
  const useRelay = Boolean(ingressBackend && !bridgeDev);
  return JSON.stringify({ services: {
    console: {
      image: literal(consoleImage), init: true, restart: 'unless-stopped', cap_drop: ['ALL'],
      security_opt: ['no-new-privileges:true'], user: `${uid}:${gid}`,
      ...(bridgeDev ? ingressBackend ? { networks: { default: {}, oma_console: { aliases: [consoleBackendName] } } }
        : { ports: [`127.0.0.1:${ports.console}:${ports.console}`] } : { network_mode: 'host' }),
      ...(useRelay ? { depends_on: ['console-relay'] } : {}),
      environment: {
        ...Object.fromEntries(Object.entries(settings.console).map(([key, value]) => [key, literal(value)])),
        OMA_ENVIRONMENT: devSource ? 'development' : 'production', OMA_CONSOLE_DB_ROLLBACK: '1',
        HOSTNAME: consoleHost, PORT: String(backendPort), OMA_CONSOLE_PORT: String(ports.console), OMA_DATA_DIR: '/app/data',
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
    ...(useRelay ? { 'console-relay': {
      image: literal(consoleImage), init: true, restart: localDev ? 'no' : 'unless-stopped', read_only: true,
      cap_drop: ['ALL'], security_opt: ['no-new-privileges:true'], user: `${uid}:${gid}`,
      entrypoint: relayEntrypoint, command: [], environment: { PORT: String(backendPort) },
      networks: { oma_console: { aliases: [consoleBackendName] } },
      volumes: [{ type: 'bind', source: `./.oma/${relayDirectory}`, target: relayMount, read_only: true, bind: noChown }],
    } } : {}),
    ...(camofox ? { camofox: {
      image: literal(camofox), profiles: ['browser'], init: true, restart: localDev ? 'no' : 'unless-stopped', shm_size: '512m',
      ...(localDev ? { networks: ['browser'] } : {}),
      ports: [`127.0.0.1:${ports.camofox}:9377`],
      environment: { CAMOFOX_API_KEY: '${OMA_CAMOFOX_API_KEY:-}', CAMOFOX_ACCESS_KEY: '${OMA_CAMOFOX_API_KEY:-}' },
      healthcheck: { test: ['CMD', 'node', '-e', "fetch('http://127.0.0.1:9377/health').then(async r=>{const b=await r.json();if(!r.ok||!b.ok||!b.browserConnected||!b.browserRunning)process.exit(1)}).catch(()=>process.exit(1))"], interval: '10s', timeout: '5s', retries: 15, start_period: '30s' },
    } } : {}),
  }, ...((localDev && camofox) || ingressBackend ? { networks: {
    ...(localDev && camofox ? { browser: {} } : {}),
    ...(bridgeDev && ingressBackend ? { default: {} } : {}),
    ...(ingressBackend ? { oma_console: { external: true, name: ingressBackend.network } } : {}),
  } } : {}) }, null, 2) + '\n';
}
