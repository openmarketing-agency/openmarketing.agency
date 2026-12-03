import { randomUUID } from 'node:crypto';
import { Resolver } from 'node:dns/promises';
import { constants, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { z } from 'zod';
import { refreshDomainPublicUrl } from './app-manager/apps/domains';
import { Context, type DockerOptions } from './app-manager/core/context';
import { fs, now, write, writeJson } from './app-manager/core/fs';
import { acquireLock } from './app-manager/core/lock';
import { validateCatalogIngress } from './catalog-runtime';
import { hostingTarget } from './hosting-command';
import { CloudflareTunnel, type CloudflareOwnership } from './managed-tunnel-cloudflare';
import { disableManagedConnector, managedConnectorStatus, prepareManagedConnector } from './managed-tunnel-connector';
import { selectedTunnelRoutes, stageTunnelConfig, type TunnelCommand } from './managed-tunnel-command';
import { readManagedConnectorState, readManagedTunnelPeer } from './managed-tunnel-peer';
import { checkManagerHome } from './native-app-operations';
import { resolveNativeSettings, type NativeSettings } from './native-compose';
import { operatorConfigName, parseOperatorConfig, readOperatorConfigSource, serializeOperatorConfig, type OperatorConfig } from './operator-config';

const account = z.string().regex(/^[0-9a-f]{32}$/);
const remoteSchema = z.object({ accountId: account, zoneId: account, zoneName: z.string(), name: z.string(), owner: z.uuid(),
  tunnelId: z.uuid().optional(), dns: z.record(z.string(), account) }).passthrough();
const savedSchema = z.object({ version: z.literal(1), remote: remoteSchema, consoleUrl: z.url(),
  phase: z.enum(['pending', 'configured', 'disabled']), apps: z.record(z.string(), z.string()) });
type State = Omit<z.infer<typeof savedSchema>, 'remote'> & { remote: CloudflareOwnership };
type Action = Exclude<TunnelCommand, { action: 'help' }>;
type HostingTarget = Awaited<ReturnType<typeof hostingTarget>>;
const statePath = (oma: string) => join(oma, 'managed-tunnel.json');
const consoleHost = (url: string) => new URL(url).hostname;
const selectedHosts = (state: State) => [consoleHost(state.consoleUrl), ...Object.keys(state.apps)];

async function privateFile(file: string, options: { optional?: boolean; max?: number; caller?: boolean } = {}) {
  const fd = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(error => {
    if (options.optional && error.code === 'ENOENT') return null;
    throw new Error('Cannot open the required private tunnel or operator file.');
  });
  if (!fd) return null;
  try {
    const info = await fd.stat();
    const allowedOwner = info.uid === process.geteuid?.() || (options.caller && String(info.uid) === process.env.SUDO_UID);
    const max = options.max ?? 64 * 1024;
    if (!info.isFile() || !allowedOwner || info.nlink !== 1 || (info.mode & 0o077) || info.size > max) {
      throw new Error('Expected a private regular file (0600), owned by the OMA operator.');
    }
    const bytes = Buffer.alloc(info.size + 1);
    const { bytesRead } = await fd.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== info.size) throw new Error('The private file changed while reading it.');
    return bytes.toString('utf8', 0, bytesRead);
  } finally { await fd.close(); }
}

async function tunnelState(oma: string): Promise<State | null> {
  const raw = await privateFile(statePath(oma), { optional: true });
  if (raw === null) return null;
  try { return savedSchema.parse(JSON.parse(raw)) as State; }
  catch { throw new Error('Invalid saved OMA tunnel state; inspect it before retrying.'); }
}

async function managementToken(command: Extract<Action, { action: 'setup' | 'sync' }>) {
  let token = '';
  if (command.tokenFile) token = (await privateFile(command.tokenFile, { max: 2048, caller: true })) ?? '';
  else if (command.tokenStdin) {
    if (process.stdin.isTTY) throw new Error('Use the hidden prompt for terminal input; --api-token-stdin requires a redirected stream.');
    for await (const bytes of process.stdin) {
      token += String(bytes);
      if (token.length > 2048) throw new Error('Invalid Cloudflare API token input.');
    }
  } else {
    if (!process.stdin.isTTY || !process.stderr.isTTY) throw new Error('Supply the Cloudflare API token with --api-token-stdin or --api-token-file.');
    const blind = new Writable({ write(_chunk, _encoding, done) { done(); } });
    const rl = createInterface({ input: process.stdin, output: blind, terminal: true });
    process.stderr.write('Cloudflare management API token (input hidden): ');
    const interrupted = new AbortController();
    rl.on('SIGINT', () => interrupted.abort());
    try { token = await rl.question('', { signal: interrupted.signal }); }
    catch { throw new Error('Cloudflare token entry cancelled.'); }
    finally { rl.close(); process.stderr.write('\n'); }
  }
  token = token.trim();
  if (!/^[A-Za-z0-9_-]{20,1024}$/.test(token)) throw new Error('Invalid Cloudflare API token input.');
  return token;
}

function operatorConfigSnapshot(oma: string) {
  const source = readOperatorConfigSource(oma);
  if (source || lstatSync(join(oma, operatorConfigName), { throwIfNoEntry: false })) return source;
  return undefined;
}

function requireUnchangedOperatorConfig(oma: string, expected: string | undefined) {
  if (operatorConfigSnapshot(oma) !== expected) throw new Error('OMA operator settings changed; inspect .oma/config.yaml and retry tunnel setup.');
}

async function withStackOperation<T>(oma: string, work: () => Promise<T>) {
  const lock = join(oma, '.operation');
  await fs.mkdir(lock, { mode: 0o700 }).catch(error => {
    if (error.code === 'EEXIST') throw new Error('Another OMA stack operation is in progress; retry tunnel setup.');
    throw error;
  });
  try { return await work(); }
  finally { await fs.rmdir(lock); }
}

async function updateOperatorConfig(oma: string, expected: string | undefined, candidate: string | undefined) {
  requireUnchangedOperatorConfig(oma, expected);
  const file = join(oma, operatorConfigName);
  if (candidate === undefined) await fs.unlink(file);
  // Keep the original YAML byte-for-byte on rollback, including CRLF.
  else await write(file, Buffer.from(candidate, 'utf8'), 0o600);
}

async function publicStatus(host: string, app: string | undefined) {
  const dns = new Resolver({ timeout: 1000, tries: 1 });
  const lookup = await Promise.allSettled([dns.resolve4(host), dns.resolve6(host)]);
  const resolved = lookup.some(result => result.status === 'fulfilled' && result.value.length > 0);
  if (!resolved) return { host, dns: 'pending', tls: 'pending', route: 'pending', redirect: 'pending' };
  const hostname = `https://${host}`, path = app ? '/' : '/health/ready';
  const request = (url: string) => fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(4000), headers: { 'Cache-Control': 'no-cache' } });
  const [https, http] = await Promise.all([request(`${hostname}${path}`).catch(() => null), request(`http://${host}/`).catch(() => null)]);
  const marker = app ? https?.headers.get('X-OMA-App') === app.split('/')[0] : https?.headers.get('X-OMA-Core') === 'console';
  const route = Boolean(marker && https?.status && https.status >= 200 && https.status < 400);
  const location = http?.headers.get('location');
  const redirect = Boolean(http && [301, 302, 307, 308].includes(http.status) && location && URL.parse(location)?.origin === hostname);
  await Promise.all([https?.body?.cancel(), http?.body?.cancel()]);
  return { host, dns: 'resolved', tls: https ? 'verified' : 'pending', route: route ? 'verified' : 'not verified', redirect: redirect ? 'verified' : 'not verified' };
}

async function status(oma: string, docker: DockerOptions, state: State | null) {
  const connector = await managedConnectorStatus(oma, docker);
  return { state: state?.phase ?? 'not configured', tunnelId: state?.remote.tunnelId, connector,
    hosts: state && state.phase !== 'disabled' ? await Promise.all(selectedHosts(state).map(host => publicStatus(host, state.apps[host]))) : [] };
}

async function selectedRoutes(ctx: Context, state: State, command: Extract<Action, { action: 'setup' | 'sync' }>) {
  const console = consoleHost(state.consoleUrl);
  if (command.publish.includes(console) || command.unpublish.includes(console)) throw new Error('The canonical Console hostname is not an app alias. Use oma tunnel disable to stop that publication.');
  const desired = new Set([...Object.keys(state.apps), ...command.publish]);
  for (const host of command.unpublish) desired.delete(host);
  const picked = selectedTunnelRoutes(desired.size ? await ctx.apps() : [], [...desired]);
  for (const [host, route] of Object.entries(picked)) {
    if (state.apps[host] && state.apps[host] !== route) throw new Error(`The saved route for ${host} changed. Explicitly unpublish it before publishing it for another app.`);
  }
  return picked;
}

function matchesManagedIngress(settings: NativeSettings, consoleUrl: string, peer: string) {
  return settings.console.OMA_APP_URL === consoleUrl && settings.console.OMA_REGISTRATION_ENABLED === 'false'
    && settings.console.OMA_COOKIE_SECURE === 'true' && settings.ingress?.listeners.tls === 'off'
    && settings.ingress.listeners.bind_address === '127.0.0.1'
    && settings.ingress.trustedPeers.length === 1 && settings.ingress.trustedPeers[0] === peer;
}

async function prepareLocal(target: HostingTarget, state: State, connectorToken: string,
  operator: string | undefined, candidate: string, staged: OperatorConfig) {
  const { oma, docker, lifecycle, settings, kind } = target;
  const update = (expected: string | undefined, next: string | undefined) => {
    const writeConfig = () => updateOperatorConfig(oma, expected, next);
    return kind === 'dev' ? writeConfig() : withStackOperation(oma, writeConfig);
  };
  const previous = await managedConnectorStatus(oma, docker);
  const prepared = await prepareManagedConnector(oma, docker, connectorToken);
  let stopped = false, updated = false;
  try {
    requireUnchangedOperatorConfig(oma, operator);
    const peer = readManagedTunnelPeer(oma);
    if (!peer || peer !== prepared.peer) throw new Error('The managed connector did not save its exact peer reservation.');
    if (previous.state === 'ready' && previous.peer === peer && candidate === operator
      && matchesManagedIngress(settings(), state.consoleUrl, peer)) return;
    await validateCatalogIngress(oma, resolveNativeSettings(staged, false, peer));
    await lifecycle('stop');
    stopped = true;
    if (candidate !== operator) {
      await update(operator, candidate);
      updated = true;
    }
    await lifecycle('setup');
    await lifecycle('start');
    const deadline = Date.now() + 20_000;
    for (;;) {
      const observed = await managedConnectorStatus(oma, docker);
      if (observed.state === 'ready' && observed.peer === peer) break;
      if (observed.state !== 'starting' || Date.now() >= deadline) throw new Error('The managed connector did not connect and prove its Traefik peer. DNS was not published.');
      await Bun.sleep(500);
    }
  } catch (error) {
    const failedRecovery: string[] = [];
    try { await disableManagedConnector(oma, docker); } catch { failedRecovery.push('disable the connector'); }
    if (stopped) {
      try {
        await lifecycle('stop');
        if (updated) await update(candidate, operator);
        await lifecycle('setup');
        await lifecycle('start');
      } catch { failedRecovery.push('restore the previous local stack configuration'); }
    }
    if (failedRecovery.length) throw new Error(`${(error as Error).message} Could not ${failedRecovery.join(' or ')}; use local OMA recovery before retrying.`);
    throw error;
  }
}

function emit(json: boolean, data: Awaited<ReturnType<typeof status>>) {
  if (json) console.log(JSON.stringify(data, null, 2));
  else console.log([`OMA tunnel: ${data.state} (connector: ${data.connector.state})`, ...data.hosts.map(host =>
    `${host.host}: DNS ${host.dns}, TLS ${host.tls}, route ${host.route}, HTTP redirect ${host.redirect}`)].join('\n'));
}

export async function runManagedTunnel(command: Action, directory = process.cwd()) {
  const target = await hostingTarget(await fs.realpath(directory));
  const { dir, oma, docker } = target;
  if (command.action === 'status') return emit(command.json, await status(oma, docker, await tunnelState(oma)));
  const run = async () => {
    if ((await import('./hosting-enrollment')).readHostingEnrollment(oma)) {
      throw new Error('This installation is enrolled with a hosting controller. Use oma console provision or the Console to publish hostnames.');
    }
    const current = await tunnelState(oma);
    if (readManagedConnectorState(oma)?.mode === 'own') {
      if (command.action !== 'disable') throw new Error('Configure this tunnel in your Cloudflare account. It does not use the OMA Cloudflare management workflow.');
      if (!command.apply) return console.log(command.json ? JSON.stringify({ apply: false, stopConnector: true, keepCloudflare: true }) :
        'Plan: stop the OMA connector; keep the Cloudflare tunnel and DNS. Use --apply.');
      const lock = join(oma, '.operation');
      await fs.mkdir(lock, { mode: 0o700 }).catch(error => {
        if (error.code === 'EEXIST') throw new Error('An OMA operation is running. Wait for it to finish and retry.');
        throw error;
      });
      try {
        if ((await (await import('./hosting-settings-apply')).readHostingApplyState(dir))?.state === 'applying') {
          throw new Error('Hosting apply is queued. Wait for it to finish and retry.');
        }
        await disableManagedConnector(oma, docker);
      } finally { await fs.rmdir(lock); }
      return emit(command.json, await status(oma, docker, current));
    }
    if (command.action === 'disable') {
      if (!command.apply) return console.log(command.json ? JSON.stringify({ apply: false, stopConnector: !!current, keepCloudflare: true }) : 'Plan: stop the OMA connector; keep the Cloudflare tunnel and DNS. Use --apply.');
      if (!current) throw new Error('No OMA-managed tunnel is configured.');
      await disableManagedConnector(oma, docker);
      await writeJson(statePath(oma), { ...current, phase: 'disabled' }, 0o600);
      return emit(command.json, await status(oma, docker, { ...current, phase: 'disabled' }));
    }
    if (command.action === 'sync' && (!current || current.phase === 'disabled')) throw new Error('Run oma tunnel setup before synchronizing domains.');
    if (command.action === 'setup' && current && (command.accountId !== current.remote.accountId || command.zoneId !== current.remote.zoneId || command.consoleUrl !== current.consoleUrl)) {
      throw new Error('This installation already owns a different tunnel target. Changing the Cloudflare account, zone or Console hostname in place is not supported.');
    }
    let state: State;
    if (current) state = current;
    else if (command.action === 'setup') {
      const owner = randomUUID();
      state = { version: 1, phase: 'pending', consoleUrl: command.consoleUrl, apps: {},
        remote: { owner, name: `oma-${owner}`, accountId: command.accountId, zoneId: command.zoneId, zoneName: '', dns: {} } };
    } else throw new Error('No OMA-managed tunnel is configured.');
    const ctx = new Context({ home: join(oma, 'catalog-apps'), ...docker, quiet: true });
    checkManagerHome(ctx);
    const operator = operatorConfigSnapshot(oma);
    const config = parseOperatorConfig(operator ?? '');
    const registrationOpen = config.console?.registrationEnabled !== false;
    const closeRegistration = command.action === 'setup' && command.closeRegistration && registrationOpen;
    const staged = stageTunnelConfig(config, state.consoleUrl, closeRegistration || command.action === 'setup' && !command.apply);
    if (command.action === 'sync' && staged !== config) throw new Error('Operator config does not match the managed tunnel. Reapply tunnel setup before synchronizing domains.');
    const candidate = staged === config && operator !== undefined ? operator : serializeOperatorConfig(staged);
    if (!current) {
      const catalog = await ctx.config();
      const running = target.settings();
      if (catalog.ingress.tls === 'acme' || running.ingress?.listeners.tls === 'acme' || running.ingress?.trustedPeers.length) {
        throw new Error('This installation uses direct TLS or a manually managed edge. Remove that ingress configuration explicitly before enabling a managed tunnel.');
      }
    }
    const apps = await selectedRoutes(ctx, state, command);
    const hosts = [consoleHost(state.consoleUrl), ...Object.keys(apps)];
    if (!command.apply) {
      const preview = { apply: false, accountId: state.remote.accountId, zoneId: state.remote.zoneId, publicHostnames: hosts,
        unpublish: command.unpublish, restartStackIfNeeded: command.action === 'setup', closeRegistration,
        registrationMustClose: registrationOpen && !closeRegistration,
        cloudflareChecked: false };
      return console.log(command.json ? JSON.stringify(preview, null, 2) : [
        `Plan: route ${hosts.join(', ')} through one OMA-managed Cloudflare Tunnel.`,
        ...(command.unpublish.length ? [`Unpublish: ${command.unpublish.join(', ')}`] : []),
        ...(preview.closeRegistration ? ['Apply will close Console registration. Create the first Console account privately before applying.'] : []),
        ...(preview.registrationMustClose ? ['Create the first Console account privately, then apply with --close-registration.'] : []),
        ...(preview.restartStackIfNeeded ? ['Setup can stop, configure and restart the local OMA stack.'] : []),
        'No changes made. Apply verifies Cloudflare ownership and DNS conflicts before writing. Use --apply to proceed.',
      ].join('\n'));
    }
    if (command.action === 'setup' && !(await target.ready())) {
      throw new Error('Start OMA and verify the private Console before applying a managed tunnel.');
    }
    const cloud = new CloudflareTunnel(await managementToken(command));
    state.remote.zoneName = await cloud.preflight(state.remote, hosts);
    const checkpoint = () => writeJson(statePath(oma), state, 0o600);
    state.phase = 'pending';
    // Save the unique ownership key before creating any provider resource.
    await checkpoint();
    if (command.action === 'setup') {
      const connectorToken = await cloud.ensure(state.remote, checkpoint);
      const prepare = () => prepareLocal(target, state, connectorToken, operator, candidate, staged);
      // Dev lifecycle commands share the caller's lock across stop, write, restart and rollback.
      // Installed lifecycle commands acquire that lock independently.
      if (target.kind === 'dev') await withStackOperation(oma, prepare);
      else await prepare();
    }
    const connector = await managedConnectorStatus(oma, docker);
    const applied = target.settings();
    if (connector.state !== 'ready' || !connector.peer || !connector.origin || !matchesManagedIngress(applied, state.consoleUrl, connector.peer)) {
      throw new Error('Local managed ingress is not ready; fix or reapply tunnel setup before publishing DNS.');
    }
    // Recheck local intent after the potentially slow provider/connector work.
    const rechecked = await selectedRoutes(ctx, state, command);
    if (JSON.stringify(apps) !== JSON.stringify(rechecked)) throw new Error('An app route changed during setup; nothing new was published. Retry the command.');
    const refresh = new Set<string>();
    for (const [host, identity] of Object.entries(rechecked)) {
      if (refresh.has(identity)) continue;
      refresh.add(identity);
      const [app, route] = identity.split('#')[0].split('/');
      await refreshDomainPublicUrl(ctx, app, host, route);
    }
    const releaseCatalog = await acquireLock(ctx.home, { pid: process.pid, opId: randomUUID(), command: 'tunnel-publish', started_at: now() }, 0);
    try {
      requireUnchangedOperatorConfig(oma, candidate);
      if (JSON.stringify(apps) !== JSON.stringify(await selectedRoutes(ctx, state, command))) {
        throw new Error('An app route changed during setup; nothing new was published. Retry the command.');
      }
      // Retain reservations for removals until Cloudflare confirms the old records are gone.
      state.apps = { ...state.apps, ...apps };
      await checkpoint();
      await cloud.sync(state.remote, hosts, connector.origin, checkpoint);
      state.apps = apps;
      state.phase = 'configured';
      await checkpoint();
    } finally { await releaseCatalog(); }
    return emit(command.json, await status(oma, docker, state));
  };
  if (!command.apply) return run();
  const release = await acquireLock(join(oma, 'managed-tunnel-operation'), { pid: process.pid, opId: randomUUID(), command: `tunnel-${command.action}`, started_at: now() }, 0);
  try { return await run(); }
  finally { await release(); }
}
