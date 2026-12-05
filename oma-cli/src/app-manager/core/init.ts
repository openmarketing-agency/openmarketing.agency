import { randomBytes } from 'node:crypto';
import { Context } from './context';
import { fs, path, exists, writeJson, hash, walk } from './fs';
import { doctor } from '../platform/doctor';
import { planFor, mutate } from './operation';
import type { ReportAppProgress } from './progress';
import { initGit } from './history';
import { compose, docker } from '../docker';
import { catalogMetadata, listManifests, loadManifest, compareVersions } from '../catalog';
import { lintCatalog } from '../catalog/lint';
import { installOne } from '../apps';
import { fetchChannel } from '../update/channels';
import { stageCatalog, swapCatalog } from '../update';
import { assert } from './errors';
import { hostname } from '../apps';
import { VERSION } from './version';
import { bundledCatalogVersion, stageBundledCatalog } from '../catalog/bundled';
import type { InstanceConfig } from '../schemas';
import { ingressProbeHost } from '../routing';
import { savedReleaseUrl } from './release-base';
export async function init(ctx: Context, options: any, report?: ReportAppProgress, coreIngress?: InstanceConfig['ingress']) {
  if (await exists(ctx.p('omactl.yml'))) {
    const config = await ctx.config();
    return { initialized: true, instance_id: config.instance_id, home: ctx.home };
  }
  const ingress = coreIngress ?? {
    http_port: Number(options.httpPort ?? 80),
    https_port: Number(options.httpsPort ?? 443),
    private_port: Number(options.privatePort ?? 8090),
    tls: options.tls ?? 'off',
    acme_email: options.acmeEmail ?? null,
  };
  const useBundled = !options.catalog && !options.releaseUrl && (!options.channel || options.channel === 'pinned');
  const channel = options.channel ?? (useBundled ? 'pinned' : 'stable');
  assert(['off', 'acme'].includes(ingress.tls), 'INVALID_TLS', 'TLS must be off or acme', 2);
  assert(
    ingress.tls !== 'acme' || ingress.acme_email,
    'ACME_EMAIL_REQUIRED',
    '--acme-email is required with --tls acme',
    2,
  );
  assert(
    ['stable', 'canary', 'pinned'].includes(channel),
    'INVALID_CHANNEL',
    'Channel must be stable, canary or pinned',
    2,
  );
  const domain = hostname(options.baseDomain ?? 'localhost');
  return mutate(
    ctx,
    planFor(
      'init',
      ['instance'],
      [
        `Check Docker Engine, Docker Compose and HTTP port ${ingress.http_port}`,
        'Create local configuration and change history',
        'Create a Docker network for managed apps',
        useBundled ? `Use bundled catalog ${await bundledCatalogVersion()}` : 'Load and validate the app catalog',
        'Download and start Traefik, then verify app routing',
      ],
    ),
    options,
    async (op) => {
      // Recheck under the lock in case another init completed while we waited.
      if (await exists(ctx.p('omactl.yml'))) {
        const config = await ctx.config();
        return { initialized: true, instance_id: config.instance_id, home: ctx.home };
      }
      await op.step('Doctor preflight', async () => {
        const result = await doctor(ctx, ingress, false, options.releaseUrl);
        assert(!result.checks.some((c) => c.status === 'fail'), 'DOCTOR_FAILED', 'Doctor found blocking failures', 3);
      }, { stage: 'checking_host' });
      const id = 'inst_' + randomBytes(6).toString('hex');
      try {
        await op.step('Create runtime configuration', async () => {
          for (const dir of ['apps', 'system/traefik/dynamic', 'secrets', 'state/ops', 'logs'])
            await fs.mkdir(ctx.p(...dir.split('/')), { recursive: true, mode: 0o700 });
          await ctx.saveConfig({
            instance_id: id,
            base_domain: domain,
            ingress,
            channel,
            release_url: savedReleaseUrl(options.releaseUrl),
            updates: 'notify',
            backup: { repository: null, policy: 'self-managed', nightly_window: '01:00-05:00' },
            heartbeat: { url: null },
          });
          await initGit(ctx);
        }, { stage: 'preparing_runtime' });
        await op.step('Create app network', async () => {
          const network = await docker(ctx, ['network', 'inspect', ctx.edgeNetwork, '--format', 'json'], {
            allowFailure: true,
          });
          if (network.exitCode !== 0)
            await docker(ctx, ['network', 'create', '--label', 'oma.managed=true', ctx.edgeNetwork]);
        }, { stage: 'creating_network' });
        await op.step('Load app catalog', async () => {
          if (options.catalog || useBundled) {
            const source = options.catalog ? path.resolve(options.catalog) : ctx.p('state', `catalog-new-${ctx.opId}`);
            try {
              if (useBundled) await stageBundledCatalog(source);
              const lint = await lintCatalog(ctx, source, true);
              assert(lint.valid, 'INVALID_CATALOG', 'Local catalog failed lint');
              const meta = await catalogMetadata(source);
              assert(compareVersions(VERSION, meta.min_omactl) >= 0, 'NEW_BINARY_REQUIRED',
                `Catalog requires OMA CLI ${meta.min_omactl}`);
              await listManifests(source);
              const files = [];
              for (const file of (await walk(source)).sort())
                files.push([file, hash(await fs.readFile(path.join(source, file)))]);
              await fs.cp(source, ctx.p('catalog'), { recursive: true });
              await writeJson(ctx.p('state', 'catalog.lock.json'), {
                version: meta.version, channel, sha256: hash(JSON.stringify(files)), signature: false,
              });
              if (!useBundled) ctx.warn('LOCAL_CATALOG', 'Using a local catalog without a release signature');
            } finally {
              if (useBundled) await fs.rm(source, { recursive: true, force: true });
            }
          } else {
            const release = await fetchChannel(ctx);
            const dir = ctx.p('state', `catalog-new-${ctx.opId}`);
            await stageCatalog(ctx, release, dir);
            const lint = await lintCatalog(ctx, dir);
            assert(lint.valid, 'INVALID_CATALOG', 'Downloaded catalog failed lint', 3);
            await swapCatalog(ctx, dir, release);
          }
        }, { stage: 'loading_catalog' });
        await installOne(ctx, await loadManifest(ctx.p('catalog'), 'traefik'), op);
        await op.step('Check app routing', async () => {
          const response = await fetch(`http://${ingressProbeHost(ingress)}:${ingress.http_port}`, {
            signal: AbortSignal.timeout(10000),
          });
          assert(response.status > 0, 'INGRESS_FAILED', 'Traefik did not answer on the ingress port');
        }, { stage: 'checking_ingress' });
      } catch (e) {
        if (coreIngress && await ctx.appOrNull('traefik')) {
          try {
            await compose(ctx, 'traefik', ['down']);
            await fs.rm(ctx.p('apps', 'traefik', 'app.lock.json'), { force: true });
          } catch (cleanup) {
            throw new AggregateError([e, cleanup], 'Could not initialize or clean up core Traefik.');
          }
        }
        await fs.rm(ctx.p('omactl.yml'), { force: true });
        throw e;
      }
      return { initialized: true, instance_id: id, home: ctx.home };
    },
    report,
  );
}
