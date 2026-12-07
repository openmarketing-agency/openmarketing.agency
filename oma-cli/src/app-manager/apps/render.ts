import { randomBytes, randomUUID } from 'node:crypto';
import { parse, stringify } from 'yaml';
import { Context } from '../core/context';
import { fs, path, readEnv, saveEnv, write, safePath, now, exists, walk } from '../core/fs';
import { appPath, fingerprint } from '../catalog';
import { render } from '../catalog/templates';
import { templateContext, renderRoutes, configureTraefik, PRIVATE_ENTRYPOINT_PORT, RECOVERY_ENTRYPOINT_PORT, PUBLIC_CONSOLE_ENTRYPOINT_PORT, consoleNetwork } from '../routing';
import { replaceSharedVolume, writeVolume } from '../docker/volumes';
import { containers, ensureVolume } from '../docker';
import type { AppManifest, InstalledApp, InstanceConfig } from '../schemas';
import { OmaError } from '../core/errors';

function localHttp(config: InstanceConfig) {
  return config.ingress.bind_address ? config.ingress.bind_address === '127.0.0.1' :
    config.base_domain === 'localhost' && config.ingress.tls === 'off';
}

function setIngressCompose(ctx: Context, config: InstanceConfig, spec: { services: Record<string, any>; networks: Record<string, any> }) {
  const ingress = config.ingress;
  const bind = ingress.bind_address ?? (localHttp(config) ? '127.0.0.1' : '');
  const prefix = bind ? `${bind}:` : '';
  spec.services.traefik.ports = [
    `${prefix}${ingress.http_port}:80`,
    ...(ingress.tls === 'acme' ? [`${prefix}${ingress.https_port}:443`] : []),
    `127.0.0.1:${ingress.private_port}:${PRIVATE_ENTRYPOINT_PORT}`,
    ...(ingress.console_port && ingress.console_port !== ingress.http_port ?
      [`127.0.0.1:${ingress.console_port}:${RECOVERY_ENTRYPOINT_PORT}`] : []),
    ...(ingress.public_console_port === undefined ? [] : [`0.0.0.0:${ingress.public_console_port}:${PUBLIC_CONSOLE_ENTRYPOINT_PORT}`]),
  ];
  if (ingress.console_port) {
    spec.services.traefik.networks.oma_console = {};
    spec.networks.oma_console = { external: true, name: consoleNetwork(ctx) };
  } else {
    delete spec.services.traefik.networks.oma_console;
    delete spec.networks.oma_console;
  }
}

export async function refreshTraefikCompose(ctx: Context) {
  const file = path.join(ctx.appDir('traefik'), 'compose.generated.yml');
  const spec = parse(await fs.readFile(file, 'utf8'));
  setIngressCompose(ctx, await ctx.config(), spec);
  await write(file, stringify(spec));
}

async function privateIngress(ctx: Context, config: InstanceConfig) {
  if (!localHttp(config) || !await ctx.appOrNull('traefik')) return false;
  // A legacy localhost instance may still publish on all interfaces. Trust the
  // actual Compose port bindings, not just the desired config on disk.
  const rows = await containers(ctx, 'traefik').catch(() => []);
  const ports = rows.filter((row) => row.Service === 'traefik' && row.State === 'running')
    .flatMap((row) => Array.isArray(row.Publishers) ? row.Publishers : [])
    .filter((port) => port.TargetPort === 80 && port.PublishedPort > 0);
  return ports.some((port) => port.PublishedPort === config.ingress.http_port && port.URL === '127.0.0.1') &&
    ports.every((port) => port.URL === '127.0.0.1' || port.URL === '::1');
}
export function wordpressPublicCompose(generated: Buffer | null) {
  if (!generated) return;
  const spec = parse(generated.toString('utf8'));
  let changed = false;
  for (const name of ['wordpress', 'wpcli']) {
    const env = spec.services?.[name]?.environment;
    if (!env || !Object.hasOwn(env, 'OMA_WORDPRESS_LOCAL_ONLY')) continue;
    delete env.OMA_WORDPRESS_LOCAL_ONLY;
    if (!Object.keys(env).length) delete spec.services[name].environment;
    changed = true;
  }
  if (changed) return stringify(spec);
}

export async function providerOutputs(ctx: Context, provider: string, capability: string) {
  const app = await ctx.app(provider),
    p = app.manifest.provides.find((p) => p.capability === capability);
  if (!p)
    throw new OmaError('CAPABILITY_NOT_FOUND', `${provider} does not provide ${capability}`, 9);
  const env = await readEnv(path.join(ctx.appDir(provider), '.env'));
  const t = await templateContext(ctx, app.manifest, env);
  return Object.fromEntries(
    Object.entries(p.outputs).map(([k, v]) => [k.toUpperCase(), render(v, t)]),
  );
}
export async function linkedEnv(ctx: Context, m: AppManifest, links: Record<string, string>) {
  const values: Record<string, string> = {},
    templates: Record<string, Record<string, string>> = {};
  for (const c of m.consumes)
    if (links[c.capability]) {
      const outputs = await providerOutputs(ctx, links[c.capability], c.capability);
      templates[c.capability] = Object.fromEntries(
        Object.entries(outputs).map(([k, v]) => [k.toLowerCase(), v]),
      );
      for (const [k, v] of Object.entries(outputs)) {
        values[c.env_prefix + k] = v;
        ctx.secrets.add(v);
      }
    }
  return { values, templates };
}
export async function renderApp(
  ctx: Context,
  m: AppManifest,
  options: {
    set?: Record<string, string>;
    links?: Record<string, string>;
    domains?: string[];
    root?: string;
    restoredConfig?: InstalledApp;
  } = {},
) {
  const dir = ctx.appDir(m.id),
    root = options.root ?? ctx.p('catalog'),
    source = await appPath(root, m.id);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const target = await ctx.appOrNull(m.id),
    previous = target ?? options.restoredConfig,
    version = (await ctx.catalogLock()).version;
  await fs.copyFile(path.join(source, 'compose.yml'), path.join(dir, 'compose.yml'));
  await fs.chmod(path.join(dir, 'compose.yml'), 0o644);
  await fs.rm(path.join(dir, 'hooks'), { recursive: true, force: true });
  await fs.cp(path.join(source, 'hooks'), path.join(dir, 'hooks'), { recursive: true });
  const app: InstalledApp = {
    id: m.id,
    // Only an existing slot, not restored data/config, can supply its identity.
    deployment_id: target?.deployment_id ?? randomUUID(),
    version: m.version,
    catalog: version,
    fingerprint: await fingerprint(root, m.id),
    manifest: m,
    desired_state: previous?.desired_state ?? 'running',
    state: previous?.state ?? 'running',
    links: options.links ?? previous?.links ?? {},
    domains: previous?.domains ?? {},
    tunnel: previous?.tunnel,
    outputs: previous?.outputs ?? [],
    installed_at: previous?.installed_at ?? now(),
    updated_at: now(),
    last_verify: previous?.last_verify ?? null,
    last_backup: previous?.last_backup ?? null,
  };
  for (const domain of options.domains ?? []) {
    const route = m.routes[0];
    if (!route) throw new OmaError('ROUTE_NOT_FOUND', `${m.id} has no routes`, 9);
    app.domains[route.name] = [...new Set([...(app.domains[route.name] ?? []), domain])];
  }
  // An in-place render can keep a receipt only for the same existing route and alias.
  const access = target?.domain_access?.filter(({ route, host }) =>
    (target.domains[route] ?? []).some(alias => alias.replace(/\.$/, '').toLowerCase() === host)
    && m.routes.some(next => next.name === route && !next.private && target.manifest.routes.some(prior =>
      prior.name === route && !prior.private && prior.service === next.service && prior.port === next.port)));
  if (access?.length) app.domain_access = access;
  const env = await readEnv(path.join(dir, '.env'));
  const link = await linkedEnv(ctx, m, app.links);
  Object.assign(env, link.values);
  for (const e of m.env)
    if (env[e.name] === undefined && e.generate) {
      const length = Number(e.generate.split(':')[1]);
      env[e.name] = randomBytes(Math.ceil((length * 3) / 4))
        .toString('base64url')
        .slice(0, length);
    }
  Object.assign(env, options.set ?? {});
  for (let iteration = 0; iteration <= m.env.length; iteration++)
    for (const e of m.env)
      if (env[e.name] === undefined && e.value !== undefined)
        try {
          env[e.name] = render(e.value, await templateContext(ctx, m, env, link.templates, true, app));
        } catch (error) {
          if (iteration === m.env.length) throw error;
        }
  for (const e of m.env) if (e.secret && env[e.name]) ctx.secrets.add(env[e.name]);
  await saveEnv(path.join(dir, '.env'), env);
  const compose: any = parse(await fs.readFile(path.join(dir, 'compose.yml'), 'utf8'));
  const services: Record<string, any> = {};
  for (const [name, service] of Object.entries<any>(compose.services)) {
    services[name] = {
      labels: { 'oma.managed': 'true', 'oma.app': m.id, 'oma.catalog': version },
      restart: 'unless-stopped',
      // A single-arch app always runs its declared platform (emulated where the host allows it).
      ...(m.platforms.length === 1 ? { platform: m.platforms[0] } : {}),
    };
    if (name === m.main_service) {
      const networks = Array.isArray(service.networks)
        ? Object.fromEntries(service.networks.map((n: string) => [n, {}]))
        : (service.networks ?? { default: {} });
      services[name].networks = { ...networks, oma_edge: {} };
    }
  }

  if (m.id === 'wordpress' && !app.tunnel && !Object.values(app.domains).some((hosts) => hosts.length) &&
      await privateIngress(ctx, await ctx.config())) {
    for (const name of ['wordpress', 'wpcli'])
      if (services[name]) services[name].environment = { OMA_WORDPRESS_LOCAL_ONLY: '1' };
  }
  const volumes: Record<string, { name: string; external: true }> = {};
  if (ctx.namespace) for (const volume of m.volumes) {
    const name = ctx.volume(m.id, volume.key);
    await ensureVolume(ctx, name);
    volumes[volume.key] = { name, external: true };
  }
  const spec = { services, networks: { oma_edge: { external: true, name: ctx.edgeNetwork } }, ...(ctx.namespace ? { volumes } : {}) };
  if (m.id === 'traefik') setIngressCompose(ctx, await ctx.config(), spec);
  await write(path.join(dir, 'compose.generated.yml'), stringify(spec));
  await ctx.saveApp(app);
  await renderRoutes(ctx, app);
  if (m.id === 'traefik') await configureTraefik(ctx);
  for (const file of m.config_files) {
    const content = render(
      await fs.readFile(safePath(source, file.template), 'utf8'),
      await templateContext(ctx, m, env, link.templates, true, app),
    );
    await writeVolume(ctx, ctx.volume(m.id, file.volume), { [file.path]: content });
  }
  return app;
}

/**
 * Replace each asset volume with the catalog's files. Install and update run it after rendering and
 * before the app's hooks, which read the files; the volumes are not backed up, so restore installs refill them.
 */
export async function syncAssets(ctx: Context, m: AppManifest) {
  const source = await appPath(ctx.p('catalog'), m.id);
  for (const asset of m.assets) await replaceSharedVolume(ctx, ctx.volume(m.id, asset.volume), await assetFiles(source, asset.source));
}

/** Every file under a catalog asset folder, byte for byte. walk refuses symlinks. */
export async function assetFiles(source: string, folder: string) {
  const root = safePath(source, folder);
  const names = await walk(root);
  if (!names.length) throw new OmaError('INVALID_CATALOG', `Asset folder ${folder} is missing or empty`, 3);
  const files: Record<string, Uint8Array> = {};
  for (const name of names.sort()) files[name.split(path.sep).join('/')] = await fs.readFile(path.join(root, name));
  return files;
}
