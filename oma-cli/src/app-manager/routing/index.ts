import { stringify } from 'yaml';
import { isIP } from 'node:net';
import { Context } from '../core/context';
import type { InstalledApp, AppManifest, InstanceConfig } from '../schemas';
import type { planConsoleIngress } from '../../native-compose';
import { render, type TemplateContext } from '../catalog/templates';
import { write, fs, path, hash } from '../core/fs';
import { OmaError } from '../core/errors';
import { docker, parseDockerJson } from '../docker';
import { writeVolume, syncRouteVolume } from '../docker/volumes';
import { enrolledTunnelEntry, enrolledTunnelPort, peerPattern } from '../../managed-tunnel-peer';
// Container port Traefik listens on for private routes; published only as 127.0.0.1:<private_port>.
export const PRIVATE_ENTRYPOINT_PORT = 8090;
export const RECOVERY_ENTRYPOINT_PORT = 8091;
export const PUBLIC_CONSOLE_ENTRYPOINT_PORT = 8092;
export const publicHttpEntry = 'public-console';
export const consoleRouteFile = '_oma-core-console.yml';
export const consoleNetwork = (ctx: Context) => `${ctx.volumePrefix}core_console`;
export const ingressProbeHost = (ingress: InstanceConfig['ingress']) =>
  !ingress.bind_address || ingress.bind_address === '0.0.0.0' ? '127.0.0.1' : ingress.bind_address;

export function consoleRoutes(plan: ReturnType<typeof planConsoleIngress>, backend: string) {
  const { config, origin, entrypoint, trustedPeers } = plan;
  const key = 'oma-core-console';
  const recoveryEntry = config.http_port === config.console_port ? 'web' : 'recovery';
  const routers: Record<string, unknown> = {
    [key]: { rule: `Host(\`${origin.hostname}\`)`, entryPoints: [entrypoint], service: key,
      middlewares: [...(trustedPeers.length ? [`${key}-peer`] : []), `${key}-origin`, `${key}-identity`],
      ...(entrypoint === 'websecure' ? { tls: { certResolver: 'letsencrypt' } } : {}) },
  };
  if (origin.hostname !== 'localhost') routers[`${key}-recovery`] = {
    rule: 'Host(`localhost`)', entryPoints: [recoveryEntry], service: key, middlewares: [`${key}-identity`],
  };
  const middlewares = {
    ...(trustedPeers.length ? { [`${key}-peer`]: { ipAllowList: { sourceRange: trustedPeers } } } : {}),
    [`${key}-origin`]: { headers: { customRequestHeaders: {
      Forwarded: '', 'X-Forwarded-Proto': origin.protocol.slice(0, -1), 'X-Forwarded-Host': origin.host,
      'X-Forwarded-Port': origin.port || (origin.protocol === 'https:' ? '443' : '80'),
    } } },
    [`${key}-identity`]: { headers: { customResponseHeaders: { 'X-OMA-Core': 'console' } } },
  };
  return { http: { routers, middlewares, services: { [key]: { loadBalancer: { servers: [{ url: backend }] } } } } };
}
/** Base URL of an app's private route: loopback only, routed by path, no TLS. */
export function privateRouteUrl(config: { ingress: { private_port: number } }, appId: string) {
  return `http://127.0.0.1:${config.ingress.private_port}/${appId}`;
}

async function readConsoleReservation(ctx: Context) {
  const saved = await fs.readFile(ctx.p('system', 'traefik', 'console-host.json'), 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '{}';
    throw error;
  });
  return JSON.parse(saved);
}

function hasIsolatedTunnel(reservation: { external_https?: boolean; trusted_peers?: unknown; app_alias_entrypoint?: string }) {
  if (reservation.app_alias_entrypoint !== enrolledTunnelEntry) return false;
  const { trusted_peers: peers } = reservation;
  if (reservation.external_https !== true || !Array.isArray(peers) || peers.length !== 1 ||
    typeof peers[0] !== 'string' || !peerPattern.test(peers[0])) {
    throw new OmaError('CONSOLE_RESERVATION_INVALID', 'Tunnel ingress needs the exact reserved connector peer', 3);
  }
  return true;
}

const publicAlias = (host: string) => host.includes('.') && !host.endsWith('.localhost') && !isIP(host);

async function appHttpsPolicy(ctx: Context, ingress: InstanceConfig['ingress']): Promise<{ peers: string[]; isolated: boolean }> {
  if (ingress.tls !== 'off') return { peers: [], isolated: false };
  const reservation = await readConsoleReservation(ctx);
  const isolated = hasIsolatedTunnel(reservation);
  const { external_https, trusted_peers } = reservation;
  if (external_https !== true) return { peers: [], isolated: false };
  const valid = (peer: unknown): peer is string => {
    if (typeof peer !== 'string') return false;
    const [ip, prefix, ...extra] = peer.split('/');
    const family = isIP(ip);
    return !!family && !extra.length && (prefix === undefined ||
      (/^[1-9][0-9]{0,2}$/.test(prefix) && Number(prefix) <= (family === 4 ? 32 : 128)));
  };
  if (!Array.isArray(trusted_peers) || !trusted_peers.length || !trusted_peers.every(valid))
    throw new OmaError('CONSOLE_RESERVATION_INVALID', 'External HTTPS needs saved trusted ingress peers; reapply the Console ingress configuration', 3);
  return { peers: trusted_peers as string[], isolated };
}

export async function templateContext(
  ctx: Context,
  m: AppManifest,
  env: Record<string, string> = {},
  links: Record<string, Record<string, string>> = {},
  publicUrls = true,
  app?: Pick<InstalledApp, 'domains' | 'tunnel'>,
): Promise<TemplateContext> {
  const config = await ctx.config();
  const base: TemplateContext = {
    appId: m.id,
    base_domain: config.base_domain,
    env,
    outputs: env,
    links,
    routes: {},
  };
  for (const r of m.routes) {
    if (r.private) {
      base.routes![r.name] = { host: '127.0.0.1', url: privateRouteUrl(config, m.id) };
      continue;
    }
    const host = render(r.host, base);
    const secure = config.ingress.tls === 'acme';
    const port = secure ? config.ingress.https_port : config.ingress.http_port;
    base.routes![r.name] = {
      host,
      url: `${secure ? 'https' : 'http'}://${host}${port === (secure ? 443 : 80) ? '' : `:${port}`}`,
    };
  }
  if (publicUrls) {
    const installed = app ?? await ctx.appOrNull(m.id);
    const hasAliases = m.routes.some(route => !route.private && installed?.domains[route.name]?.length);
    const policy = hasAliases ? await appHttpsPolicy(ctx, config.ingress) : undefined;
    for (const route of m.routes) {
      const host = installed?.domains[route.name]?.[0];
      if (!host || route.private) continue;
      const { protocol, port } = new URL(base.routes![route.name].url);
      const publicPort = config.ingress.public_console_port;
      const url = policy?.peers.length && (!policy.isolated || publicAlias(host)) ? `https://${host}` :
        publicPort !== undefined && publicAlias(host) ? `http://${host}${publicPort === 80 ? '' : `:${publicPort}`}` :
        `${protocol}//${host}${port ? `:${port}` : ''}`;
      base.routes![route.name] = { host, url };
    }
    // Quick Tunnel still supersedes the first route's configured public URL.
    const tunnel = installed?.tunnel;
    const route = m.routes[0];
    if (tunnel && route && !route.private)
      base.routes![route.name] = { host: new URL(tunnel.url).hostname, url: tunnel.url };
  }
  return base;
}
export async function renderRoutes(ctx: Context, app: InstalledApp) {
  const config = await ctx.config();
  const templates = await templateContext(ctx, app.manifest, {}, {}, false);
  const hasAliases = app.manifest.routes.some(route => !route.private && app.domains[route.name]?.length);
  const { peers, isolated } = hasAliases ? await appHttpsPolicy(ctx, config.ingress) : { peers: [], isolated: false };
  const peerRule = peers.map(peer => `ClientIP(\`${peer}\`)`).join(' || ');
  const publicHttp = config.ingress.public_console_port !== undefined;
  const routers: any = {},
    services: any = {};
  const routeMiddlewares: Record<string, any> = {};
  for (const route of app.manifest.routes) {
    const key = `${app.id}-${route.name}`;
    if (route.private) {
      // Loopback entrypoint only, matched by path; the app sees requests without the prefix.
      routers[key] = {
        rule: `PathPrefix(\`/${app.id}/\`) || Path(\`/${app.id}\`)`,
        entryPoints: ['private'],
        service: key,
        middlewares: [`${app.id}-identity`, `${app.id}-private-strip`],
      };
      routeMiddlewares[`${app.id}-private-strip`] = { stripPrefix: { prefixes: [`/${app.id}`] } };
      services[key] = { loadBalancer: { servers: [{ url: `http://${route.service}:${route.port}` }] } };
      continue;
    }
    const aliases = app.domains[route.name] ?? [];
    const hosts = [templates.routes![route.name].host, ...(peerRule ? [] : aliases)];
    routers[key] = {
      rule: hosts.map((h) => `Host(\`${h}\`)`).join(' || '),
      entryPoints: [config.ingress.tls === 'acme' ? 'websecure' : 'web'],
      service: key,
      middlewares: [`${app.id}-identity`],
      ...(config.ingress.tls === 'acme' ? { tls: { certResolver: 'letsencrypt' } } : {}),
    };
    services[key] = {
      loadBalancer: { servers: [{ url: `http://${route.service}:${route.port}` }] },
    };
    if (peerRule || publicHttp) for (const [index, alias] of aliases.entries()) {
      if ((isolated || publicHttp) && !publicAlias(alias)) continue;
      // A reserved separator prevents collisions with catalog-defined router names.
      const aliasKey = `${app.id}_alias_${route.name}_${index}`;
      // ClientIP uses the socket address, never a browser-supplied forwarding header.
      routers[aliasKey] = {
        rule: `Host(\`${alias}\`)${peerRule ? ` && (${peerRule})` : ''}`,
        entryPoints: [isolated ? enrolledTunnelEntry : publicHttp ? publicHttpEntry : 'web'], service: key,
        middlewares: [`${app.id}-identity`, ...(peerRule ? [aliasKey] : [])],
      };
      if (peerRule) routeMiddlewares[aliasKey] = { headers: { customRequestHeaders: {
        Forwarded: '', 'X-Forwarded-Proto': 'https', 'X-Forwarded-Port': '443', 'X-Forwarded-Host': alias,
      } } };
    }
  }
  if (app.tunnel && app.manifest.routes[0] && !app.manifest.routes[0].private) {
    const route = app.manifest.routes[0];
    routers[`${app.id}-tunnel`] = {
      rule: `Host(\`${new URL(app.tunnel.url).hostname}\`)`,
      entryPoints: ['web'],
      service: `${app.id}-${route.name}`,
      middlewares: [`${app.id}-identity`, `${app.id}-tunnel-https`],
    };
  }
  const file = ctx.p('system', 'traefik', 'dynamic', `${app.id}.yml`);
  if (app.manifest.routes.length)
    await write(
      file,
      stringify({
        http: {
          routers,
          services,
          middlewares: {
            ...routeMiddlewares,
            ...(app.tunnel
              ? {
                  [`${app.id}-tunnel-https`]: {
                    headers: {
                      customRequestHeaders: {
                        'X-Forwarded-Proto': 'https',
                        'X-Forwarded-Port': '443',
                        'X-Forwarded-Host': new URL(app.tunnel.url).hostname,
                      },
                    },
                  },
                }
              : {}),
            [`${app.id}-identity`]: {
              headers: {
                customResponseHeaders: {
                  'X-OMA-App': app.id,
                  'X-OMA-Route-Version': hash(JSON.stringify({ routers, services })),
                },
              },
            },
          },
        },
      }),
    );
  else await fs.rm(file, { force: true });
}
export async function syncRoutes(ctx: Context, verify = true) {
  const files: Record<string, string> = {};
  for (const file of await fs.readdir(ctx.p('system', 'traefik', 'dynamic')).catch(() => []))
    files[file] = await fs.readFile(ctx.p('system', 'traefik', 'dynamic', file), 'utf8');
  await syncRouteVolume(ctx, files);
  if (!verify) return;
  const running =
    parseDockerJson(
      (await docker(ctx, ['ps', '--filter', `label=com.docker.compose.project=${ctx.appProject('traefik')}`, '--format', 'json'])).stdout,
    ).length > 0;
  if (!running) return;
  const config = await ctx.config();
  for (const app of await ctx.apps())
    if (files[app.id + '.yml']) {
      const { parse } = await import('yaml');
      const expected = parse(files[app.id + '.yml']).http.middlewares[`${app.id}-identity`].headers
        .customResponseHeaders['X-OMA-Route-Version'];
      const t = await templateContext(ctx, app.manifest, {}, {}, false);
      const probes: { name: string; host: string; secure: boolean; path?: string }[] =
        app.manifest.routes.map((route) => ({
          name: route.name,
          host: t.routes![route.name].host,
          secure: !route.private && config.ingress.tls === 'acme',
          ...(route.private ? { path: `/${app.id}/` } : {}),
        }));
      if (app.tunnel && !app.manifest.routes[0]?.private)
        probes.push({ name: 'tunnel', host: new URL(app.tunnel.url).hostname, secure: false });
      for (const route of probes) {
        const secure = route.secure,
          port = route.path
            ? config.ingress.private_port
            : secure ? config.ingress.https_port : config.ingress.http_port;
        const end = Date.now() + Math.min(ctx.timeout, 15000);
        let ready = false;
        do {
          try {
            const response = await fetch(`${secure ? 'https' : 'http'}://${route.path ? '127.0.0.1' : ingressProbeHost(config.ingress)}:${port}${route.path ?? '/'}`, {
              method: 'HEAD',
              headers: { Host: route.host },
              redirect: 'manual',
              signal: AbortSignal.timeout(2000),
              ...(secure ? { tls: { rejectUnauthorized: false } } : {}),
            });
            ready =
              response.headers.get('X-OMA-App') === app.id &&
              response.headers.get('X-OMA-Route-Version') === expected;
            await response.body?.cancel();
          } catch {}
          if (!ready) await Bun.sleep(100);
        } while (!ready && Date.now() < end);
        if (!ready)
          throw new OmaError(
            'ROUTE_NOT_READY',
            `Traefik has not loaded route ${app.id}/${route.name}`,
            1,
          );
      }
    }
}
export async function configureTraefik(ctx: Context, verifyRoutes = true) {
  const config = await ctx.config();
  const staticConfig: any = {
    entryPoints: { web: { address: ':80' } },
    ping: { entryPoint: 'health' },
    providers: {
      providersThrottleDuration: '100ms',
      file: { directory: '/etc/traefik/dynamic', watch: true },
    },
    log: { format: 'json' },
    accessLog: { format: 'json' },
  };
  staticConfig.entryPoints.health = { address: ':8082' };
  // Private routes only; render.ts publishes this port on 127.0.0.1 alone.
  staticConfig.entryPoints.private = { address: `:${PRIVATE_ENTRYPOINT_PORT}` };
  if (config.ingress.console_port && config.ingress.console_port !== config.ingress.http_port) {
    staticConfig.entryPoints.recovery = { address: `:${RECOVERY_ENTRYPOINT_PORT}` };
  }
  if (config.ingress.public_console_port !== undefined) {
    staticConfig.entryPoints[publicHttpEntry] = { address: `:${PUBLIC_CONSOLE_ENTRYPOINT_PORT}` };
  }
  if (config.ingress.tls === 'acme') {
    staticConfig.entryPoints.websecure = { address: ':443' };
    staticConfig.certificatesResolvers = {
      letsencrypt: {
        acme: {
          email: config.ingress.acme_email,
          storage: '/acme/acme.json',
          httpChallenge: { entryPoint: 'web' },
        },
      },
    };
  }
  if (hasIsolatedTunnel(await readConsoleReservation(ctx))) {
    for (const point of Object.values(staticConfig.entryPoints) as { asDefault?: boolean }[]) point.asDefault = true;
    staticConfig.entryPoints[enrolledTunnelEntry] = { address: `:${enrolledTunnelPort}` };
  } else if (config.ingress.public_console_port !== undefined) {
    // A router without explicit entrypoints must never inherit a public transport.
    staticConfig.entryPoints.web.asDefault = true;
  }
  const text = stringify(staticConfig);
  await write(ctx.p('system', 'traefik', 'traefik.yml'), text);
  await writeVolume(ctx, ctx.volume('traefik', 'config'), { 'traefik.yml': text, 'dynamic/.keep': '' });
  await syncRoutes(ctx, verifyRoutes);
}
