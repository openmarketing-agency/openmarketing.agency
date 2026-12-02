import { isIP } from 'node:net';
import { hostname, managedRouteIdentity } from './app-manager/apps/domains';
import type { InstalledApp } from './app-manager/schemas';
import { consoleOrigin } from './native-console-origin';
import type { OperatorConfig } from './operator-config';

type Credentials = { tokenFile?: string; tokenStdin: boolean };
type Change = Credentials & { apply: boolean; json: boolean; publish: string[]; unpublish: string[] };
export type TunnelCommand = { action: 'help' } | { action: 'status'; json: boolean } | { action: 'disable'; apply: boolean; json: boolean }
  | (Change & { action: 'setup'; accountId: string; zoneId: string; consoleUrl: string; closeRegistration: boolean }) | (Change & { action: 'sync' });

export const tunnelHelp = `Manage a named Cloudflare Tunnel for an installed OMA stack:

  oma tunnel setup --account-id ID --zone-id ID --console HTTPS_URL [--publish HOST] [--close-registration] [--plan|--apply]
  oma tunnel sync [--publish HOST] [--unpublish HOST] [--plan|--apply]
  oma tunnel status [--output text|json]
  oma tunnel disable [--plan|--apply]

Repeat --publish or --unpublish for multiple hostnames. Mutations preview by default.
Create the first Console account privately before using --close-registration to close public signups on apply.
Cloudflare API credentials: hidden prompt, --api-token-stdin, or --api-token-file PATH.`;

export function tunnelHost(value: string) {
  const host = hostname(value);
  if (!host.includes('.') || isIP(host) || host.endsWith('.localhost')) throw new Error('A public DNS hostname is required.');
  return host;
}

export function tunnelConsoleUrl(value: string) {
  const url = consoleOrigin(value);
  if (url.protocol !== 'https:' || url.port) throw new Error('The tunnel Console URL must use HTTPS on port 443.');
  tunnelHost(url.hostname);
  return url;
}

const apiId = (id: string | undefined): id is string => typeof id === 'string' && /^[0-9a-f]{32}$/.test(id);

export function parseTunnelCommand([action, ...args]: string[]): TunnelCommand {
  if (action === undefined || action === '--help' || action === '-h' || args.length === 1 && args[0] === '--help') return { action: 'help' };
  if (!['setup', 'sync', 'status', 'disable'].includes(action)) throw new Error('Unknown tunnel command. Run oma tunnel --help.');
  const values = new Map<string, string>();
  const flags = new Set<string>();
  const publish: string[] = [], unpublish: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    const takesValue = flag === '--output' || action === 'setup' && ['--account-id', '--zone-id', '--console'].includes(flag)
      || ['setup', 'sync'].includes(action) && ['--api-token-file', '--publish'].includes(flag) || action === 'sync' && flag === '--unpublish';
    if (takesValue) {
      const value = args[++i];
      if (!value || value.startsWith('--')) throw new Error('Missing tunnel option value. Run oma tunnel --help.');
      if (flag === '--publish') publish.push(tunnelHost(value));
      else if (flag === '--unpublish') unpublish.push(tunnelHost(value));
      else {
        if (values.has(flag)) throw new Error('Do not repeat a single-value tunnel option.');
        values.set(flag, value);
      }
    } else if (action !== 'status' && ['--apply', '--plan'].includes(flag) || ['setup', 'sync'].includes(action) && flag === '--api-token-stdin'
      || action === 'setup' && flag === '--close-registration') {
      if (flags.has(flag)) throw new Error('Do not repeat a tunnel flag.');
      flags.add(flag);
    } else throw new Error('Unknown tunnel option. Run oma tunnel --help.');
  }
  const output = values.get('--output') ?? 'text';
  if (!['text', 'json'].includes(output)) throw new Error('Use --output text or --output json.');
  const json = output === 'json';
  if (action === 'status') return { action, json };
  const apply = flags.has('--apply');
  if (apply && flags.has('--plan')) throw new Error('Choose either --plan or --apply.');
  if (action === 'disable') return { action, apply, json };
  const tokenFile = values.get('--api-token-file');
  const tokenStdin = flags.has('--api-token-stdin');
  if (tokenFile && tokenStdin) throw new Error('Choose one Cloudflare API token source.');
  const hosts = [...publish, ...unpublish];
  if (new Set(hosts).size !== hosts.length) throw new Error('List each tunnel hostname only once.');
  const change = { apply, json, publish, unpublish, tokenFile, tokenStdin };
  if (action === 'sync') return { action, ...change };
  const accountId = values.get('--account-id'), zoneId = values.get('--zone-id'), consoleUrl = values.get('--console');
  if (!apiId(accountId) || !apiId(zoneId) || !consoleUrl) throw new Error('Supply --account-id, --zone-id, and --console. IDs must be 32 lowercase hexadecimal characters.');
  return { action: 'setup', ...change, accountId, zoneId, consoleUrl: tunnelConsoleUrl(consoleUrl).origin, closeRegistration: flags.has('--close-registration') };
}

export function selectedTunnelRoutes(apps: InstalledApp[], hosts: string[]) {
  return Object.fromEntries(hosts.map(host => {
    const candidates = apps.flatMap(app => app.id === 'traefik' ? [] : app.manifest.routes.filter(route =>
      !route.private && app.domains[route.name]?.includes(host)).map(route => ({ app, route })));
    if (candidates.length !== 1) throw new Error(`${host} must be assigned to exactly one public app route before publication.`);
    const { app, route } = candidates[0];
    if (app.desired_state !== 'running') throw new Error(`Start ${app.id} before publishing its alias; the app must be running.`);
    if (app.tunnel) throw new Error(`${app.id} still has a Quick Tunnel; clear it before using a named tunnel.`);
    const first = app.domains[route.name][0];
    if (!hosts.includes(first)) throw new Error(`Also publish the first (canonical) alias ${first} for ${app.id}/${route.name}.`);
    return [host, managedRouteIdentity(app, route.name)];
  }));
}

export function stageTunnelConfig(config: OperatorConfig, url: string, closeRegistration = false): OperatorConfig {
  const console = config.console;
  if (console?.registrationEnabled !== false && !closeRegistration) {
    throw new Error('Close open registration: create the first Console account privately, then run tunnel setup with --close-registration or set console.registrationEnabled: false in .oma/config.yaml before publishing.');
  }
  if (console?.cookieSecure === false) throw new Error('Managed tunnel requires console.cookieSecure to be true or omitted.');
  const origin = tunnelConsoleUrl(url).origin;
  const existing = console?.url ? consoleOrigin(console.url) : undefined;
  if (existing) {
    const local = existing.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(existing.hostname);
    if (!local && existing.origin !== origin) throw new Error('Existing console.url conflicts with the requested managed tunnel Console URL.');
  }
  const ingress = config.ingress;
  if (ingress?.mode === 'direct' || ingress?.mode === 'external' || (ingress?.bindAddress && ingress.bindAddress !== '127.0.0.1')
    || ingress?.acmeEmail !== undefined || ingress?.trustedProxyIps?.length) {
    throw new Error('Existing ingress settings conflict with managed tunnel mode. Remove direct TLS or manually managed edge settings explicitly before enabling it.');
  }
  if (ingress?.mode === 'tunnel' && existing?.origin === origin && console?.registrationEnabled === false) return config;
  return { ...config, console: { ...console, url: origin, registrationEnabled: false }, ingress: { ...ingress, mode: 'tunnel' } };
}
