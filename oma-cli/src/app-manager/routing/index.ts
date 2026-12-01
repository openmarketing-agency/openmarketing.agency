import { stringify } from 'yaml';
import { Context } from '../core/context';
import type { InstalledApp, AppManifest } from '../schemas';
import { render, type TemplateContext } from '../catalog/templates';
import { write, fs, path, hash } from '../core/fs';
import { OmaError } from '../core/errors';
import { docker, parseDockerJson } from '../docker';
import { writeVolume, syncRouteVolume } from '../docker/volumes';
// Container port Traefik listens on for private routes; published only as 127.0.0.1:<private_port>.
export const PRIVATE_ENTRYPOINT_PORT = 8090;
/** Base URL of an app's private route: loopback only, routed by path, no TLS. */
export function privateRouteUrl(config: { ingress: { private_port: number } }, appId: string) {
  return `http://127.0.0.1:${config.ingress.private_port}/${appId}`;
}
export async function templateContext(
  ctx: Context,
  m: AppManifest,
  env: Record<string, string> = {},
  links: Record<string, Record<string, string>> = {},
  publicUrls = true,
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
    const tunnel = (await ctx.app(m.id).catch(() => null))?.tunnel;
    const route = m.routes[0];
    if (tunnel && route && !route.private)
      base.routes![route.name] = { host: new URL(tunnel.url).hostname, url: tunnel.url };
  }
  return base;
}
export async function renderRoutes(ctx: Context, app: InstalledApp) {
  const config = await ctx.config();
  const templates = await templateContext(ctx, app.manifest, {}, {}, false);
  const routers: any = {},
    services: any = {};
  const privateMiddlewares: Record<string, any> = {};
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
      privateMiddlewares[`${app.id}-private-strip`] = { stripPrefix: { prefixes: [`/${app.id}`] } };
      services[key] = { loadBalancer: { servers: [{ url: `http://${route.service}:${route.port}` }] } };
      continue;
    }
    const hosts = [templates.routes![route.name].host, ...(app.domains[route.name] ?? [])];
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
            ...privateMiddlewares,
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
export async function syncRoutes(ctx: Context) {
  const files: Record<string, string> = {};
  for (const file of await fs.readdir(ctx.p('system', 'traefik', 'dynamic')).catch(() => []))
    files[file] = await fs.readFile(ctx.p('system', 'traefik', 'dynamic', file), 'utf8');
  await syncRouteVolume(ctx, files);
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
            const response = await fetch(`${secure ? 'https' : 'http'}://127.0.0.1:${port}${route.path ?? '/'}`, {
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
export async function configureTraefik(ctx: Context) {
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
  const text = stringify(staticConfig);
  await write(ctx.p('system', 'traefik', 'traefik.yml'), text);
  await writeVolume(ctx, ctx.volume('traefik', 'config'), { 'traefik.yml': text, 'dynamic/.keep': '' });
  await syncRoutes(ctx);
}
