import { isAbsolute, join } from 'node:path';
import { isIP } from 'node:net';
import type { InstanceConfig } from './app-manager/schemas';
import { consoleOrigin, publicHttpConsoleOrigin } from './native-console-origin';
import { relayDirectory, relayEntrypoint, relayMount } from './console-relay';
import { readOperatorConfig, type OperatorConfig } from './operator-config';
import { readManagedTunnelPeer } from './managed-tunnel-peer';

export const defaultAppManagerPort = 8644;
const defaultPorts = {
  gateway: 18642, workspace: 18643, dashboard: 19119, console: 3000, camofox: 9377, appManager: defaultAppManagerPort,
} as const;
export type NativePorts = Record<keyof typeof defaultPorts, number>;
type IngressConfig = InstanceConfig['ingress'];
export type NativeSettings = { ports: NativePorts; console: Record<string, string>; platformManaged?: boolean; incidentMonitoring?: boolean; ingress?: {
  listeners: Partial<IngressConfig>; backendPort: number; trustedPeers: string[]; tunnel?: true;
} };
export type ConsoleBackend = { network: string };
export const consoleBackendName = 'oma-console-backend';

export function nativeDeploymentSettings(directory: string, browser = false): NativeSettings {
  const oma = join(directory, '.oma');
  const config = readOperatorConfig(oma);
  return resolveNativeSettings(config, browser, config.ingress?.mode === 'tunnel' ? readManagedTunnelPeer(oma) : undefined);
}

export function resolveNativeSettings(config: OperatorConfig, browser = false, managedPeer?: string): NativeSettings {
  const { console: policy, ingress, maintenance, ports: overrides } = config;
  const ports: NativePorts = { ...defaultPorts };
  for (const key of Object.keys(ports) as (keyof NativePorts)[]) ports[key] = overrides?.[key] ?? ports[key];
  const backendPort = overrides?.consoleBackend ?? 13000;
  const privatePort = ingress?.privatePort ?? 8090;
  const publicOrigin = ingress?.mode === 'public-http' ? publicHttpConsoleOrigin(policy?.url ?? '') : undefined;
  const publicPort = publicOrigin ? Number(publicOrigin.port || 80) : undefined;
  if (publicPort === ports.console) {
    const occupied = new Set([...Object.values(ports), backendPort, privatePort]);
    let recoveryPort = defaultPorts.console + 1;
    while (occupied.has(recoveryPort)) recoveryPort++;
    ports.console = recoveryPort;
  }
  const active = Object.entries(ports).filter(([name]) => name !== 'camofox' || browser).map(([, port]) => port);
  if (new Set(active).size !== active.length) throw new Error('OMA native listeners require distinct ports.');
  const url = publicOrigin ?? consoleOrigin(policy?.url ?? `http://localhost:${ports.console}`);
  // Any non-local mode can expose /register. `oma hosting setup` already saves
  // registrationEnabled: false; enforce it for hand-edited configs too. The private
  // `oma register` bootstrap still creates the first owner. API docs default off
  // in public modes too, but an explicit docsEnabled: true is honored.
  const publicMode = (ingress?.mode ?? 'local') !== 'local';
  const console = { OMA_APP_URL: url.origin, OMA_CORS_ORIGINS: JSON.stringify(policy?.corsOrigins ?? []),
    OMA_COOKIE_SECURE: String(policy?.cookieSecure ?? (url.protocol === 'https:')),
    OMA_REGISTRATION_ENABLED: String(!publicMode && (policy?.registrationEnabled ?? true)), OMA_DOCS_ENABLED: String(policy?.docsEnabled ?? !publicMode) };
  const direct = ingress?.mode === 'direct';
  const bind_address = publicOrigin ? '127.0.0.1' : ingress?.bindAddress ?? (direct ? '0.0.0.0' : '127.0.0.1');
  const external = ingress?.mode === 'external' && url.protocol === 'https:';
  const listeners: Partial<IngressConfig> = { tls: direct ? 'acme' : 'off', bind_address,
    http_port: publicOrigin ? ports.console : ingress?.httpPort ?? (direct ? 80 : external || bind_address !== '127.0.0.1' ? 8080 : ports.console),
    https_port: ingress?.httpsPort ?? 443, private_port: privatePort,
    ...(publicPort === undefined ? {} : { public_console_port: publicPort }),
    acme_email: ingress?.acmeEmail ?? null };
  const trustedPeers = ingress?.mode === 'tunnel' ? managedPeer && isIP(managedPeer) ? [managedPeer] : [] : ingress?.trustedProxyIps ?? [];
  return { ports, console, ...(policy?.platformManaged ? { platformManaged: true } : {}), incidentMonitoring: maintenance?.incidentMonitoring ?? true,
    ingress: { listeners, backendPort, trustedPeers, ...(ingress?.mode === 'tunnel' ? { tunnel: true } : {}) } };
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
  const publicHttp = config.public_console_port !== undefined;
  const ports = [settings.ports.gateway, settings.ports.workspace, settings.ports.dashboard, settings.ports.appManager,
    settings.ports.camofox, settings.ingress?.backendPort ?? 13000, config.private_port, config.http_port,
    ...(publicHttp ? [config.public_console_port] : []),
    ...(tls === 'acme' ? [config.https_port] : []), ...(!sharedRecovery ? [config.console_port] : [])];
  if (new Set(ports).size !== ports.length) throw new Error('OMA native and ingress listeners require distinct ports (except shared loopback HTTP/Console).');
  if (tls === 'acme' && bind_address === '127.0.0.1') throw new Error('Direct ACME requires a publicly reachable ingress bind address and HTTP challenge.');
  if (tls === 'acme' && !config.acme_email) throw new Error('ingress.acmeEmail is required for direct ACME.');
  if (local && https) throw new Error('The localhost Console recovery URL must use HTTP.');
  if (tls === 'acme' && (local || !https)) throw new Error('console.url must use public HTTPS for direct ACME.');
  const trustedPeers = https && tls === 'off' ? settings.ingress?.trustedPeers ?? [] : [];
  if (https && tls === 'off' && !trustedPeers.length) throw new Error('Configure an ingress for HTTPS: use direct ACME, managed tunnel setup, or ingress.trustedProxyIps for an external proxy.');
  if (sharedRecovery && trustedPeers.length && !settings.ingress?.tunnel) {
    throw new Error('The external proxy origin must use a different port from the private Console and app port.');
  }
  const canonicalPort = Number(origin.port || (https ? 443 : 80));
  if (publicHttp) {
    publicHttpConsoleOrigin(origin.origin);
    if (!sharedRecovery || tls !== 'off' || canonicalPort !== config.public_console_port) {
      throw new Error('Public HTTP needs a separate listener and a loopback recovery route.');
    }
  } else if ((!https || tls === 'acme') && canonicalPort !== (local ? config.console_port : https ? config.https_port : config.http_port)) {
    throw new Error('console.url port must match the configured ingress listener.');
  }
  return { config, origin, trustedPeers, entrypoint: publicHttp ? 'public-console' : local ? sharedRecovery ? 'web' : 'recovery' : tls === 'acme' ? 'websecure' : 'web' };
}

const noChown = { create_host_path: false };
const serviceKey = (name: string) => ({ type: 'bind', source: `./.oma/keys/${name}.key`, target: `/run/oma-keys/${name}.key`, read_only: true, bind: noChown });
const literal = (value: string) => value.replaceAll('$', () => '$$'); // prevent Compose re-interpolation
// Watch can copy an entire changed directory without checking its descendants against ignores.
const consoleWatchPaths = ['app', 'components', 'lib', 'public', 'scripts', 'next.config.ts', 'proxy.ts', 'tsconfig.json'];

export function nativeComposeSpec({ consoleImage, camofox, uid, gid, settings, devSource, bridgeDev = false, ingressBackend }: {
  consoleImage: string; camofox?: string; uid: number; gid: number; settings: NativeSettings; devSource?: string; bridgeDev?: boolean; ingressBackend?: ConsoleBackend;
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
        OMA_ENVIRONMENT: 'production', OMA_CONSOLE_DB_ROLLBACK: '1',
        HOSTNAME: consoleHost, PORT: String(backendPort), OMA_CONSOLE_PORT: String(ports.console), OMA_DATA_DIR: '/app/data', OMA_STATIC_DIR: '/app/static',
        OMA_AGENT_URL: `http://${agentHost}:${ports.gateway}`, OMA_WORKSPACE_URL: `http://${agentHost}:${ports.workspace}`,
        ...(bridgeDev ? { OMA_WORKSPACE_DOCKER_BRIDGE: '1' } : {}),
        OMA_AGENT_API_KEY_FILE: '/run/oma-keys/gateway.key', OMA_WORKSPACE_API_KEY_FILE: '/run/oma-keys/workspace.key',
        OMA_APP_MANAGER_URL: `http://${agentHost}:${ports.appManager}`, OMA_APP_MANAGER_API_KEY_FILE: '/run/oma-keys/app-manager.key',
        OMA_INCIDENTS_API_KEY_FILE: '/run/oma-keys/incidents.key',
        OMA_EXTERNAL_MCP_ADMIN_KEY_FILE: '/run/oma-keys/external-mcp-admin.key',
      },
      volumes: [{ type: 'bind', source: './.oma/console', target: '/app/data', bind: noChown },
        // Public files the Agent publishes; the Console only serves them.
        { type: 'bind', source: './.oma/static', target: '/app/static', read_only: true, bind: noChown },
        serviceKey('gateway'), serviceKey('workspace'), serviceKey('app-manager'), serviceKey('incidents'), serviceKey('external-mcp-admin')],
      healthcheck: { test: ['CMD', 'node', '-e', "fetch('http://127.0.0.1:' + process.env.PORT + '/health/ready').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"], interval: '5s', timeout: '4s', retries: 12, start_period: '60s' },
      ...(devSource ? {
        command: ['node', '--require', './scripts/compose-startup.cjs', 'node_modules/next/dist/bin/next', 'dev', '--hostname', consoleHost],
        develop: { watch: consoleWatchPaths.map(path => ({ action: 'sync', path: literal(join(devSource, path)), target: `/app/${path}` })) },
      } : {}),
    },
    ...(useRelay ? { 'console-relay': {
      image: literal(consoleImage), init: true, restart: 'unless-stopped', read_only: true,
      cap_drop: ['ALL'], security_opt: ['no-new-privileges:true'], user: `${uid}:${gid}`,
      entrypoint: relayEntrypoint, command: [], environment: { PORT: String(backendPort) },
      networks: { oma_console: { aliases: [consoleBackendName] } },
      volumes: [{ type: 'bind', source: `./.oma/${relayDirectory}`, target: relayMount, read_only: true, bind: noChown }],
    } } : {}),
    ...(camofox ? { camofox: {
      image: literal(camofox), profiles: ['browser'], init: true, restart: 'unless-stopped', shm_size: '512m',
      networks: ['browser'],
      ports: [`127.0.0.1:${ports.camofox}:9377`],
      // A tab waiting on a person (a CAPTCHA in Approvals) sits idle: keep it 30 minutes, the session an hour.
      // Camofox restarts its whole browser, closing every campaign's tabs, once it passes this memory; its 1500 MB
      // default is reached by two publishers on CAPTCHA pages, so allow 3 GB.
      environment: { CAMOFOX_API_KEY: '${OMA_CAMOFOX_API_KEY:-}', CAMOFOX_ACCESS_KEY: '${OMA_CAMOFOX_API_KEY:-}',
        TAB_INACTIVITY_MS: '1800000', SESSION_TIMEOUT_MS: '3600000', BROWSER_RSS_RESTART_THRESHOLD_MB: '3072' },
      healthcheck: { test: ['CMD', 'node', '-e', "fetch('http://127.0.0.1:9377/health').then(async r=>{const b=await r.json();if(!r.ok||!b.ok||!b.browserConnected||!b.browserRunning)process.exit(1)}).catch(()=>process.exit(1))"], interval: '10s', timeout: '5s', retries: 15, start_period: '30s' },
    } } : {}),
  }, ...(camofox || ingressBackend ? { networks: {
    ...(camofox ? { browser: {} } : {}),
    ...(bridgeDev && ingressBackend ? { default: {} } : {}),
    ...(ingressBackend ? { oma_console: { external: true, name: ingressBackend.network } } : {}),
  } } : {}) }, null, 2) + '\n';
}
