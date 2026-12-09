import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { enrolledTunnelEntry, readManagedConnectorState } from '../../managed-tunnel-peer';
import { readPublicAccessVerifier, type PublicAccessTarget } from '../../public-access-check';
import type { Context } from '../core/context';
import { backupBeforeChange } from '../backup';
import { asError, OmaError } from '../core/errors';
import { fs, hash, now, readEnv, saveEnv, write } from '../core/fs';
import { acquireLock } from '../core/lock';
import { mutate, planFor } from '../core/operation';
import { appPublicIdentity, publicHttpEntry, renderRoutes, syncRoutes, templateContext } from '../routing';
import { render } from '../catalog/templates';
import { up } from '../docker';
import { hasPublicUrlHook, updatePublicUrl } from '../tunnel/public-url';
import { linkedEnv, wordpressPublicCompose } from './render';
import type { AppManifest, InstalledApp, InstanceConfig, OperationPlan } from '../schemas';

type PublicAccess = { host: string; url: string; revision: string; confirmed_at?: string; verified_at?: string; verification_enabled?: boolean };
export type DomainRoute = { name: string; host: string; domains: string[]; public_access?: PublicAccess[] };
export type AppDomains = { routes: DomainRoute[] };
type DomainAliasChange = { action: 'add' | 'remove'; route: string; host: string };
type DomainConfirmation = { action: 'confirm-public-access'; route: string; host: string; revision: string };
export type DomainChange = DomainAliasChange | DomainConfirmation;

const canonicalHost = (value: string) => value.replace(/\.$/, '').toLowerCase();
export function hostname(value: string) {
  const name = canonicalHost(value);
  if (/[^a-zA-Z0-9.-]/.test(value) || !name || name.length > 253 || name.split('.').some(label =>
    !label || label.length > 63 || label.startsWith('-') || label.endsWith('-')))
    throw new OmaError('INVALID_DOMAIN', 'Expected a DNS hostname without a scheme, port or path', 2);
  return name;
}

async function domainApp(ctx: Context, id: string) {
  if (id === 'traefik') throw new OmaError('APP_NOT_FOUND', 'Not an installed catalog app', 9);
  return ctx.app(id);
}

async function publicRoutes(ctx: Context, manifest: AppManifest, domains: InstalledApp['domains']): Promise<DomainRoute[]> {
  const routes = manifest.routes.filter(route => !route.private);
  if (!routes.length) return [];
  const templates = await templateContext(ctx, manifest, {}, {}, false);
  return routes.map(({ name }) => ({
    name, host: hostname(templates.routes![name].host), domains: [...new Set((domains[name] ?? []).map(canonicalHost))],
  }));
}

function publicRouteName(manifest: AppManifest, name?: string) {
  const route = name === undefined ? manifest.routes[0] : manifest.routes.find(route => route.name === name);
  if (!route) throw new OmaError('ROUTE_NOT_FOUND', 'Route not found', 9);
  if (route.private) throw new OmaError('PRIVATE_ROUTE', `${manifest.id}/${route.name} is private and cannot have a public domain`, 2);
  return route.name;
}

type DomainSnapshot = AppDomains & { domains: Record<string, string[]> };

async function appAliasTarget(ctx: Context) {
  if (!ctx.namespace) return;
  const { ingress, instance_id } = await ctx.config();
  const raw = await fs.readFile(ctx.p('system', 'traefik', 'console-host.json'), 'utf8').catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!raw) return;
  const { host, app_alias_entrypoint: entrypoint, external_https, trusted_peers, app_alias_hosting: hosting } = JSON.parse(raw);
  if (typeof host !== 'string') return;
  let mode: string, protocol = 'https', port = 443;
  if (entrypoint === publicHttpEntry && ingress.public_console_port !== undefined) {
    mode = 'public-http'; protocol = 'http'; port = ingress.public_console_port;
  } else if (ingress.tls === 'acme' && ingress.bind_address && !ingress.bind_address.startsWith('127.')) {
    mode = 'direct'; port = ingress.https_port;
  } else if (external_https === true && Array.isArray(trusted_peers) && trusted_peers.length) {
    mode = entrypoint === enrolledTunnelEntry ? 'tunnel' : 'external';
  } else return;

  const connector = mode === 'tunnel' || mode === 'external' ? readManagedConnectorState(ctx.p('..')) : undefined;
  const matchesPeer = !!connector && trusted_peers.length === 1 && connector.peer === trusted_peers[0];
  if (mode === 'tunnel' && (!matchesPeer || !connector.enabled || connector.mode !== 'cloud' && connector.mode !== 'own' ||
    connector.consoleUrl && URL.parse(connector.consoleUrl)?.hostname !== host)) return;
  if (mode === 'external' && hosting?.mode === 'legacy-tunnel' && (!matchesPeer || !connector.enabled)) return;
  const connectorTarget = matchesPeer && (mode === 'tunnel' || hosting?.mode === 'legacy-tunnel' || !hosting && (!connector.mode || connector.mode === 'legacy'))
    ? [connector.owner, connector.mode, connector.mode === 'cloud' && connector.installationId] : null;
  return { protocol, port, revision: hash(JSON.stringify([instance_id, mode, host, protocol, port,
    ingress.bind_address, ingress.http_port, trusted_peers, connectorTarget, hosting?.revision])) };
}

async function attachPublicAccess(ctx: Context, app: InstalledApp, routes: DomainRoute[]) {
  if (!routes.some(route => route.domains.length)) return;
  const target = await appAliasTarget(ctx);
  if (!target) return;
  const verificationEnabled = app.desired_state === 'running' && !!readPublicAccessVerifier(ctx.p('..'));
  for (const route of routes) {
    const definition = app.manifest.routes.find(item => item.name === route.name)!;
    const aliases = route.domains.flatMap(saved => {
      const host = saved;
      const parsed = URL.parse(`http://${host}`);
      if (!host.includes('.') || host.endsWith('.localhost') || !parsed || parsed.hostname !== host || isIP(host)) return [];
      const url = `${target.protocol}://${host}${target.port === (target.protocol === 'https' ? 443 : 80) ? '' : `:${target.port}`}`;
      const record = app.domain_access?.find(item => item.route === route.name && item.host === host);
      const revision = hash(JSON.stringify([target.revision, app.id, app.deployment_id, app.installed_at, route.name,
        definition.service, definition.port, host, record?.generation]));
      const confirmed = record?.confirmation?.revision === revision ? record.confirmation.at : undefined;
      const verified = record?.verification?.revision === revision ? record.verification.at : undefined;
      return [{ host, url, revision, ...(confirmed ? { confirmed_at: confirmed } : {}),
        ...(verified ? { verified_at: verified } : {}), ...(verificationEnabled ? { verification_enabled: true } : {}) }];
    });
    if (aliases.length) route.public_access = aliases;
  }
}

async function domainSnapshot(ctx: Context, app: InstalledApp, route?: string): Promise<DomainSnapshot> {
  if (route !== undefined) publicRouteName(app.manifest, route);
  const routes = await publicRoutes(ctx, app.manifest, app.domains);
  if (!routes.length) throw new OmaError('PRIVATE_ROUTE', 'This app has no public routes', 9);
  await attachPublicAccess(ctx, app, routes);
  return { routes, domains: Object.fromEntries(routes
    .filter(({ name }) => route === undefined ? Object.hasOwn(app.domains, name) : route === name)
    .map(({ name, domains }) => [name, domains])) };
}

export async function listDomains(ctx: Context, id: string, route?: string): Promise<DomainSnapshot> {
  return domainSnapshot(ctx, await domainApp(ctx, id), route);
}

async function consoleHosts(ctx: Context, ingress: InstanceConfig['ingress']): Promise<string[]> {
  const saved = await fs.readFile(ctx.p('system', 'traefik', 'console-host.json'), 'utf8').catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (saved === null) return []; // Standalone and older catalog managers do not reserve a Console host.
  try {
    const { host, recovery_host } = JSON.parse(saved);
    const result = [];
    const loopback = host === '127.0.0.1' || host === 'localhost';
    // A local Console origin is on web (shared) or recovery (dedicated), never websecure.
    const sharedHttp = ingress.tls === 'off' && ingress.console_port === ingress.http_port;
    if (!loopback || (ingress.console_port === undefined ? ingress.tls === 'off' : sharedHttp)) {
      // IPv6 can be a Console origin, but an address literal is not a candidate catalog alias.
      if (!(typeof host === 'string' && /^\[.*\]$/.test(host) && isIP(host.slice(1, -1)) === 6)) result.push(hostname(host));
    }
    if (recovery_host !== undefined && sharedHttp) result.push(hostname(recovery_host));
    return result;
  } catch {
    throw new OmaError('CONSOLE_RESERVATION_INVALID', 'Could not read the reserved Console hostname', 3);
  }
}

function claimed(host: string, owner: string): never {
  throw new OmaError('DOMAIN_IN_USE', `${host} is already claimed by ${owner}`, 3);
}

export const managedRouteIdentity = (app: InstalledApp, route: string) =>
  `${app.id}/${route}${app.deployment_id ? `#${app.deployment_id}` : ''}`;

async function managedReservations(ctx: Context) {
  const claims = new Map<string, string>();
  if (!ctx.namespace) return claims;
  const raw = await fs.readFile(ctx.p('..', 'managed-tunnel.json'), 'utf8').catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (raw === null) return claims;
  try {
    const { version, consoleUrl, apps } = JSON.parse(raw);
    if (version !== 1 || !apps || typeof apps !== 'object' || Array.isArray(apps)) throw new Error();
    claims.set(hostname(new URL(consoleUrl).hostname), 'the managed tunnel Console');
    for (const [host, identity] of Object.entries(apps)) {
      if (typeof identity !== 'string' || claims.has(hostname(host))) throw new Error();
      claims.set(hostname(host), identity);
    }
    return claims;
  } catch { throw new OmaError('TUNNEL_RESERVATION_INVALID', 'Could not read managed tunnel hostname reservations', 3); }
}

async function currentClaims(ctx: Context, id: string, route?: string) {
  const { ingress } = await ctx.config();
  const hosts = new Map((await consoleHosts(ctx, ingress)).map(host => [host, 'the Console']));
  for (const app of await ctx.apps()) {
    // Reinstall replaces the previous router definition for this slot.
    if (app.id === id && route === undefined) continue;
    for (const current of await publicRoutes(ctx, app.manifest, app.domains)) {
      const owner = `${app.id}/${current.name}`;
      hosts.set(current.host, owner);
      if (app.id !== id || current.name !== route)
        for (const alias of current.domains) hosts.set(canonicalHost(alias), owner);
    }
    // Cloudflared's supplemental router only uses web, so it does not overlap websecure aliases.
    if (ingress.tls === 'off' && app.tunnel && app.manifest.routes[0] && !app.manifest.routes[0].private)
      hosts.set(new URL(app.tunnel.url).hostname, `${app.id}'s tunnel`);
  }
  return hosts;
}

// Installation can create generated routes or use --domain, so validate its claims under the same lock.
export async function assertInstallDomains(ctx: Context, manifest: AppManifest, explicit: string[], saved?: InstalledApp) {
  const route = explicit.length ? publicRouteName(manifest) : undefined;
  const routes = await publicRoutes(ctx, manifest, saved?.domains ?? {});
  if (!routes.length) return;
  const claimedHosts = await currentClaims(ctx, manifest.id);
  const tunnelHosts = await managedReservations(ctx);
  const reserve = (host: string, owner: string, ownAlias = false, identity?: string) => {
    if (tunnelHosts.has(host) && tunnelHosts.get(host) !== identity) claimed(host, 'an existing managed tunnel route');
    const other = claimedHosts.get(host);
    if (other && !(ownAlias && other === owner)) claimed(host, other);
    claimedHosts.set(host, owner);
  };
  for (const current of routes) reserve(current.host, `${manifest.id}/${current.name} default`);
  for (const current of routes) {
    for (const alias of current.name === route ? [...current.domains, ...explicit] : current.domains)
      reserve(hostname(alias), `${manifest.id}/${current.name}`, true, saved && managedRouteIdentity(saved, current.name));
  }
  if (saved?.tunnel && (await ctx.config()).ingress.tls === 'off')
    reserve(new URL(saved.tunnel.url).hostname, `${manifest.id}'s tunnel`);
}

export function changeDomains(ctx: Context, id: string, action: DomainAliasChange['action'], host: string, routeName?: string) {
  return applyDomains(ctx, id, action, host, routeName);
}

export async function publicAppAccessTargets(ctx: Context): Promise<PublicAccessTarget[]> {
  if (!await appAliasTarget(ctx)) return [];
  const { instance_id } = await ctx.config();
  const pending: PublicAccessTarget[] = [];
  for (const app of await ctx.apps()) {
    if (app.id === 'traefik' || app.desired_state !== 'running' || !app.manifest.routes.some(route => !route.private && app.domains[route.name]?.length)) continue;
    const snapshot = await domainSnapshot(ctx, app);
    for (const route of snapshot.routes) {
      const definition = app.manifest.routes.find(item => item.name === route.name)!;
      const identity = appPublicIdentity(instance_id, app, definition);
      for (const alias of route.public_access ?? []) {
        if (alias.verified_at || alias.confirmed_at) continue;
        pending.push({ kind: 'app', origin: alias.url, identity, async accept(signal) {
          await recordDomainAccess(ctx, app.id, { action: 'confirm-public-access', route: route.name, host: alias.host, revision: alias.revision },
            { identity, signal });
        } });
      }
    }
  }
  return pending;
}

/** Every published alias of a running app with the identity its public route returns, for liveness probes. */
export async function publicAppProbes(ctx: Context): Promise<{ origin: string; identity: string }[]> {
  if (!await appAliasTarget(ctx)) return [];
  const { instance_id } = await ctx.config();
  const probes: { origin: string; identity: string }[] = [];
  for (const app of await ctx.apps()) {
    if (app.id === 'traefik' || app.desired_state !== 'running' || !app.manifest.routes.some(route => !route.private && app.domains[route.name]?.length)) continue;
    const snapshot = await domainSnapshot(ctx, app);
    for (const route of snapshot.routes) {
      const definition = app.manifest.routes.find(item => item.name === route.name)!;
      const identity = appPublicIdentity(instance_id, app, definition);
      for (const alias of route.public_access ?? []) probes.push({ origin: alias.url, identity });
    }
  }
  return probes;
}

export async function confirmDomainAccess(ctx: Context, id: string, input: DomainConfirmation): Promise<DomainSnapshot> {
  return recordDomainAccess(ctx, id, input);
}

async function recordDomainAccess(ctx: Context, id: string, input: DomainConfirmation,
  automatic?: { identity: string; signal: AbortSignal }): Promise<DomainSnapshot> {
  const host = hostname(input.host);
  const release = await acquireLock(ctx.home, { pid: process.pid, opId: randomUUID(), command: 'domain confirm-public-access',
    started_at: now() }, Number(ctx.opts.lockTimeout ?? 5) * 1000);
  try {
    const app = await domainApp(ctx, id);
    const snapshot = await domainSnapshot(ctx, app, input.route);
    const alias = snapshot.routes.find(route => route.name === input.route)?.public_access?.find(item => item.host === host);
    if (alias?.revision !== input.revision) throw new OmaError('DOMAIN_CONFIRMATION_STALE', 'The public alias or hosting target changed. Refresh Domains and check the current URL.', 3);
    if (automatic) {
      const definition = app.manifest.routes.find(item => item.name === input.route)!;
      if (alias.verified_at || alias.confirmed_at || !alias.verification_enabled ||
        appPublicIdentity((await ctx.config()).instance_id, app, definition) !== automatic.identity || automatic.signal.aborted) return snapshot;
    }
    if (alias.confirmed_at) return snapshot;
    const previous = app.domain_access?.find(item => item.route === input.route && item.host === host);
    const at = now();
    app.domain_access = [...(app.domain_access ?? []).filter(item => item !== previous), {
      ...previous, route: input.route, host, [automatic ? 'verification' : 'confirmation']: { revision: alias.revision, at },
    }];
    await ctx.saveApp(app);
    alias[automatic ? 'verified_at' : 'confirmed_at'] = at;
    return snapshot;
  } finally { await release(); }
}

export function refreshDomainPublicUrl(ctx: Context, id: string, host?: string, routeName?: string) {
  return applyDomains(ctx, id, 'refresh', host, routeName);
}

async function applyDomains(ctx: Context, id: string, action: DomainAliasChange['action'] | 'refresh', host: string | undefined, routeName?: string):
  Promise<DomainSnapshot | OperationPlan> {
  const name = host === undefined && action === 'refresh' ? undefined : hostname(host ?? '');
  const selected = await domainApp(ctx, id);
  const route = publicRouteName(selected.manifest, routeName);
  return mutate(ctx, planFor(`domain ${action}`, [id], [`Back up ${id}`,
    name === undefined ? 'Refresh saved app URLs from current routing' : `${action} ${name} on ${route}; sync routes`]),
    { app: id, host: name, route }, async op => {
      const app = await domainApp(ctx, id);
      if (app.deployment_id !== selected.deployment_id)
        throw new OmaError('DEPLOYMENT_MISMATCH', 'The selected deployment was removed or replaced', 3);
      publicRouteName(app.manifest, route);
      if (action === 'add' && name !== undefined) {
        const tunnel = (await managedReservations(ctx)).get(name);
        if (tunnel && tunnel !== managedRouteIdentity(app, route)) claimed(name, 'an existing managed tunnel route');
        const owner = (await currentClaims(ctx, id, route)).get(name);
        if (owner) claimed(name, owner);
      }
      const aliases = app.domains[route] ?? [];
      const remaining = aliases.filter(alias => canonicalHost(alias) !== name);
      if (action === 'refresh' && name !== undefined && remaining.length === aliases.length)
        throw new OmaError('DOMAIN_NOT_FOUND', 'The selected public hostname is no longer assigned to this route', 3);
      if (action !== 'refresh' && (action === 'add' ? remaining.length !== aliases.length : remaining.length === aliases.length)) return domainSnapshot(ctx, app);
      const candidate = { ...app };
      if (action !== 'refresh' && name !== undefined) {
        candidate.domains = { ...app.domains, [route]: action === 'add' ? [...aliases, name] : remaining };
        const records = (app.domain_access ?? []).filter(item => item.route !== route || item.host !== name);
        if (action === 'add') records.push({ route, host: name, generation: randomUUID() });
        if (records.length) candidate.domain_access = records;
        else delete candidate.domain_access;
      }
      const result = await domainSnapshot(ctx, candidate);
      await op.step('Apply public domains', async () => {
        const routePath = ctx.p('system', 'traefik', 'dynamic', `${id}.yml`);
        const envPath = ctx.p('apps', id, '.env');
        const lockPath = ctx.p('apps', id, 'app.lock.json');
        const generatedPath = ctx.p('apps', id, 'compose.generated.yml');
        const read = (file: string) => fs.readFile(file).catch(error => {
          if (error.code === 'ENOENT') return null;
          throw error;
        });
        const previousRoute = await read(routePath);
        const restore = (file: string, content: Buffer | null, mode?: number) =>
          content === null ? fs.rm(file, { force: true }) : write(file, content, mode);

        const env = await readEnv(envPath);
        const links = (await linkedEnv(ctx, app.manifest, app.links)).templates;
        const before = await templateContext(ctx, app.manifest, env, links, true, app);
        const after = await templateContext(ctx, app.manifest, env, links, true, candidate);
        const values: Record<string, string> = {};
        for (const entry of app.manifest.env) {
          if (!entry.value || !/\{(?:url|host):/.test(entry.value)) continue;
          const rendered = render(entry.value, after);
          if ((action === 'refresh' ? env[entry.name] : render(entry.value, before)) !== rendered) values[entry.name] = rendered;
        }
        const envChanged = Object.keys(values).length > 0;
        const runHook = hasPublicUrlHook(app.manifest) && (envChanged ||
          Object.values(before.routes ?? {})[0]?.url !== Object.values(after.routes ?? {})[0]?.url);
        const previousGenerated = id === 'wordpress' && action === 'add' ? await read(generatedPath) : null;
        const publicCompose = wordpressPublicCompose(previousGenerated);
        const needsRuntime = envChanged || runHook || !!publicCompose;
        if (action === 'refresh' && !needsRuntime) return;
        if (app.desired_state === 'stopped' && needsRuntime)
          throw new OmaError('APP_NOT_RUNNING', `Start ${id} before changing its canonical public URL`, 3);
        // A database backup hook can start services. A stopped app's route-only change leaves its data alone.
        if (app.desired_state === 'running' || !app.manifest.hooks.pre_backup)
          await backupBeforeChange(ctx, id, op);
        else ctx.warn('BACKUP_SKIPPED', `${id}: route-only change on a stopped app; backup hook was not run`);
        const previousLock = await fs.readFile(lockPath);
        const latest = await ctx.app(id);
        Object.assign(candidate, { last_backup: latest.last_backup, outputs: latest.outputs });
        const previousEnv = envChanged || runHook ? await read(envPath) : null;
        let routeAttempted = false, envAttempted = false, composeAttempted = false, lockAttempted = false;
        let runtimeAttempted = false, hookAttempted = false;
        try {
          if (envChanged) {
            envAttempted = true;
            await saveEnv(envPath, { ...(await readEnv(envPath)), ...values });
          }
          if (publicCompose) {
            composeAttempted = true;
            await write(generatedPath, publicCompose);
          }
          // Apply service settings before advertising the alias, especially WordPress's HTTP-only exception.
          if (needsRuntime) {
            runtimeAttempted = true;
            await up(ctx, id);
          }
          routeAttempted = true;
          await renderRoutes(ctx, candidate);
          await syncRoutes(ctx);
          // Hooks need the accepted URL (including OMA_BASE_URL) from the saved definition.
          lockAttempted = true;
          await ctx.saveApp(candidate);
          if (runHook) {
            hookAttempted = true;
            await updatePublicUrl(ctx, id, op);
          }
        } catch (error) {
          const failures: string[] = [];
          const attempt = async (restorePart: () => Promise<unknown>) => {
            try { await restorePart(); } catch (failure) { failures.push(asError(failure).message); }
          };
          if (lockAttempted) await attempt(() => restore(lockPath, previousLock));
          if (envAttempted || hookAttempted) await attempt(() => restore(envPath, previousEnv, 0o600));
          if (composeAttempted) await attempt(() => restore(generatedPath, previousGenerated));
          if (routeAttempted) await attempt(async () => {
            await restore(routePath, previousRoute);
            await syncRoutes(ctx, false);
          });
          if (!failures.length && runtimeAttempted) await attempt(async () => {
            await up(ctx, id);
            if (hookAttempted) await updatePublicUrl(ctx, id, op);
          });
          if (failures.length)
            throw new OmaError('DOMAIN_ROLLBACK_FAILED', 'Could not restore the previous public URL configuration', 1,
              'Check the host app-manager history before retrying',
              { apply: asError(error).message, rollback: failures.join('; ') });
          throw new OmaError('DOMAIN_APPLY_FAILED', 'Could not apply the domain change; restored the previous public URL configuration', 1,
            'Check the host app-manager history', { apply: asError(error).message });
        }
      });
      return result;
    });
}
