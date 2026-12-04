import { constants } from 'node:fs';
import { z } from 'zod';
import type { Context } from '../core/context';
import { OmaError } from '../core/errors';
import { fs, parseEnv, readEnv, saveEnv, write, writeJson } from '../core/fs';
import { Operation, planFor } from '../core/operation';
import { generatedRouteOrigin, templateContext } from '../routing';
import { AppId, DeploymentId, type InstalledApp, type InstanceConfig } from '../schemas';
import { compose } from '../docker';
import { backupBeforeChange } from '../backup';
import { hasPublicUrlHook, updatePublicUrl } from '../tunnel/public-url';
import { ensureDeploymentId } from './deployments';

const origin = z.string().max(512).refine(value => {
  const url = URL.parse(value);
  return url?.origin === value && (url.protocol === 'http:' || url.protocol === 'https:');
});
const entrySchema = z.strictObject({ id: AppId, deployment: DeploymentId, from: origin, to: origin, envBefore: origin,
  phase: z.enum(['pending', 'env', 'stored']) });
const journalSchema = z.strictObject({ schema: z.literal(1), instance: z.string(), apps: z.array(entrySchema) });
type Entry = z.infer<typeof entrySchema>;
type Journal = z.infer<typeof journalSchema>;
type Ingress = InstanceConfig['ingress'];
const journalPath = (ctx: Context) => ctx.p('state', 'url-migration.json');
const envPath = (ctx: Context, id: string) => ctx.p('apps', id, '.env');

async function readJournal(ctx: Context, instance: string): Promise<Journal> {
  const file = await fs.open(journalPath(ctx), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!file) return { schema: 1, instance, apps: [] };
  try {
    const info = await file.stat();
    if (!info.isFile() || info.uid !== process.geteuid?.() || info.nlink !== 1 || (info.mode & 0o777) !== 0o600 || info.size > 1024 * 1024)
      throw new Error('Unsafe catalog URL migration journal.');
    const journal = journalSchema.parse(JSON.parse(await file.readFile('utf8')));
    if (journal.instance !== instance || new Set(journal.apps.map(app => app.id)).size !== journal.apps.length)
      throw new Error('Catalog URL migration journal does not match this installation.');
    return journal;
  } finally { await file.close(); }
}

const saveJournal = (ctx: Context, journal: Journal) => journal.apps.length
  ? writeJson(journalPath(ctx), journal, 0o600) : fs.rm(journalPath(ctx), { force: true });

async function generatedHost(ctx: Context, app: InstalledApp) {
  // An explicit alias or Quick Tunnel owns its own canonical URL. Private path
  // routes are outside the generated, host-based URL policy.
  if (app.tunnel || Object.values(app.domains).some(hosts => hosts.length)) return;
  const match = /^\{url:([^}]+)\}$/.exec(app.manifest.env.find(env => env.name === 'PUBLIC_URL' && !env.secret)?.value ?? '');
  if (!match || !app.manifest.routes.some(route => route.name === match[1] && !route.private)) return;
  return (await templateContext(ctx, app.manifest, {}, {}, false)).routes?.[match[1]].host;
}

/** Called only under the catalog lock. Ordinary start detects changes but may not authorize them. */
export async function planUrlMigration(ctx: Context, apps: InstalledApp[], target: Ingress, stage?: { legacyRoutes: boolean }) {
  const { ingress, instance_id } = await ctx.config();
  const journal = await readJournal(ctx, instance_id);
  const entries = new Map(journal.apps.map(entry => [entry.id, entry]));
  const selected: Entry[] = [], unapproved: string[] = [];
  for (const app of apps) {
    const prior = entries.get(app.id);
    const entry = prior?.deployment === app.deployment_id ? prior : undefined;
    if (entry && stage && entry.phase !== 'pending')
      throw new Error(`Resume the interrupted URL migration for ${app.id} with oma start before reconfiguring.`);
    const host = await generatedHost(ctx, app);
    const to = host && generatedRouteOrigin(target, host);
    if (entry && to === entry.to) {
      selected.push(entry);
      continue;
    }
    if (!stage && entry)
      throw new Error(`The staged URL target for ${app.id} changed. Stop OMA and run oma reconfigure.`);
    if (!host || !to) continue;
    const source = await fs.readFile(envPath(ctx, app.id), 'utf8').catch(error => {
      if (error.code === 'ENOENT') return '';
      throw error;
    });
    const { PUBLIC_URL: envBefore } = parseEnv(source);
    // Accept only the old generated origin. In particular, do not infer intent
    // from an arbitrary port on the same host or from a custom canonical URL.
    const previous = entry?.phase === 'pending' ? entry.from : undefined;
    const currentUrl = generatedRouteOrigin(ingress, host);
    const legacyUrl = generatedRouteOrigin({ ...ingress, console_port: undefined }, host);
    let from = envBefore;
    if (envBefore === to && stage && hasPublicUrlHook(app.manifest)) {
      // A previous partial repair may have updated the env but not the DB.
      from = (stage.legacyRoutes ? [legacyUrl, currentUrl] : [currentUrl]).find(url => url !== to) ?? to;
    }
    if (!from || from === to || ![previous, currentUrl, legacyUrl].includes(from)) continue;
    if (!stage) { unapproved.push(app.id); continue; }
    const deployment = await ensureDeploymentId(ctx, app);
    selected.push({ id: app.id, deployment, from, to, envBefore, phase: 'pending' });
  }
  if (unapproved.length) throw new Error(`Generated app URLs need migration (${unapproved.join(', ')}). Stop OMA and run oma reconfigure before starting.`);
  journal.apps = selected.sort((a, b) => a.id.localeCompare(b.id));
  if (stage) await saveJournal(ctx, journal);
  return journal;
}

async function storedUrls(ctx: Context, app: InstalledApp): Promise<string[]> {
  if (!hasPublicUrlHook(app.manifest)) return [];
  let args: string[], input: string, expected: number;
  if (app.id === 'wordpress') {
    args = ['run', '--rm', '-T', '--no-deps', 'wpcli', 'sh', '-s'];
    input = 'set -eu\ncd /var/www/html\nwp option get home\nwp option get siteurl\n';
    expected = 2;
  } else if (app.id === 'listmonk') {
    args = ['exec', '-T', 'db', 'sh', '-s'];
    input = `set -eu\npsql -XAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" <<'SQL'
SELECT value #>> '{}' FROM settings WHERE key = 'app.root_url';
SQL\n`;
    expected = 1;
  } else throw new Error(`OMA cannot verify ${app.id}'s stored canonical URL; refresh it explicitly.`);
  const result = await compose(ctx, app.id, args, { input, allowFailure: true });
  const values = result.stdout.trim().split('\n');
  if (result.exitCode !== 0 || values.length !== expected || values.some(value => !origin.safeParse(value).success))
    throw new Error(`Could not inspect the stored canonical URL for ${app.id}.`);
  return values;
}

async function verifyRoute(entry: Entry, signal?: AbortSignal) {
  const url = new URL(entry.to), probe = new URL(entry.to);
  probe.hostname = '127.0.0.1';
  const end = Date.now() + 5000;
  do {
    signal?.throwIfAborted();
    const response = await fetch(probe, { method: 'HEAD', redirect: 'manual', headers: { Host: url.host },
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(1000)]) : AbortSignal.timeout(1000) }).catch(() => null);
    if (response?.headers.get('X-OMA-App') === entry.id) {
      const location = response.headers.get('location');
      if (location && URL.parse(location, url)?.origin !== entry.to)
        throw new Error(`${entry.id} redirects away from its new URL.`);
      if (response.status < 500 && response.status >= 200) return;
    }
    await Bun.sleep(100);
  } while (Date.now() < end);
  throw new Error(`Could not verify the new private route for ${entry.id}.`);
}

/** Run after the candidate route is loaded, inside its rollback boundary and under the catalog lock. */
export async function completeUrlMigration(ctx: Context, journal: Journal, apps: InstalledApp[],
  start: (app: InstalledApp, restoring?: boolean) => Promise<void>, signal?: AbortSignal) {
  const byId = new Map(apps.map(app => [app.id, app]));
  const selected = journal.apps.filter(entry => byId.has(entry.id));
  const undo: (() => Promise<void>)[] = [];
  try {
    for (const entry of selected) {
      signal?.throwIfAborted();
      const app = byId.get(entry.id)!;
      const file = envPath(ctx, entry.id);
      const source = await fs.readFile(file);
      const env = parseEnv(source.toString('utf8'));
      if (entry.deployment !== app.deployment_id || ![entry.from, entry.to].includes(env.PUBLIC_URL))
        throw new Error(`The staged URL for ${entry.id} is stale. Run oma reconfigure again.`);
      await start(app);
      const stored = await storedUrls(ctx, app);
      const changeStored = stored.some(value => value !== entry.to);
      if (stored.some(value => value !== entry.from && value !== entry.to) ||
        (entry.phase === 'pending' && changeStored && stored.some(value => value !== entry.from)))
        throw new Error(`${entry.id} has a custom or inconsistent canonical URL. Review it before migrating.`);
      if (entry.phase === 'pending' && (changeStored || env.PUBLIC_URL !== entry.to)) {
        if ((await ctx.config()).backup.repository) {
          await ctx.loadSecrets();
          await backupBeforeChange(ctx, entry.id, new Operation(ctx, planFor('URL migration', [entry.id], []), {}));
        }
        entry.phase = changeStored ? 'stored' : 'env';
        await saveJournal(ctx, journal);
      }
      if (entry.phase !== 'pending') undo.push(async () => {
        const restoreEnv = () => env.PUBLIC_URL === entry.envBefore ? write(file, source, 0o600)
          : saveEnv(file, { ...env, PUBLIC_URL: entry.envBefore });
        await restoreEnv();
        if (entry.phase === 'stored') {
          if (entry.envBefore !== entry.from) await saveEnv(file, { ...env, PUBLIC_URL: entry.from });
          try {
            await start(app, true);
            await updatePublicUrl(ctx, entry.id);
            if ((await storedUrls(ctx, app)).some(value => value !== entry.from)) throw new Error(`Could not restore the stored URL for ${entry.id}.`);
          } finally {
            if (entry.envBefore !== entry.from) { await restoreEnv(); await start(app, true); }
          }
        } else await start(app, true);
        entry.phase = 'pending';
      });
      signal?.throwIfAborted();
      if (env.PUBLIC_URL !== entry.to) {
        await saveEnv(file, { ...(await readEnv(file)), PUBLIC_URL: entry.to });
        await start(app);
      }
      if (changeStored) {
        await updatePublicUrl(ctx, entry.id);
        if ((await storedUrls(ctx, app)).some(value => value !== entry.to)) throw new Error(`Could not verify the stored URL for ${entry.id}.`);
      }
      await verifyRoute(entry, signal);
    }
    if (selected.length) await saveJournal(ctx, { ...journal, apps: journal.apps.filter(entry => !byId.has(entry.id)) });
  } catch (error) {
    const failures: unknown[] = [];
    for (const restore of undo.reverse()) await restore().catch(failure => failures.push(failure));
    if (undo.length) await saveJournal(ctx, journal).catch(failure => failures.push(failure));
    if (failures.length) throw new AggregateError([error, ...failures], 'Could not restore the catalog URLs. Check the migration journal before retrying.');
    throw error;
  }
}

/** Explicit app start can complete a deferred migration without enabling other apps. */
export async function completeDeferredUrlMigration(ctx: Context, app: InstalledApp, start: (app: InstalledApp) => Promise<void>) {
  if (!ctx.namespace) return false;
  const config = await ctx.config();
  const journal = await readJournal(ctx, config.instance_id);
  const entry = journal.apps.find(item => item.id === app.id && item.deployment === app.deployment_id);
  if (!entry) return false;
  const host = await generatedHost(ctx, app);
  if (!host) throw new OmaError('URL_MIGRATION_STALE', `The generated URL for ${app.id} changed. Stop OMA and run oma reconfigure.`, 3);
  if (generatedRouteOrigin(config.ingress, host) !== entry.to)
    throw new OmaError('URL_MIGRATION_PENDING', `Start the full stack to apply the staged routes before starting ${app.id}.`, 3);
  await completeUrlMigration(ctx, journal, [app], start);
  return true;
}
