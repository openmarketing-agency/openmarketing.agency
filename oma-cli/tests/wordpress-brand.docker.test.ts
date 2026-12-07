import { expect, test } from 'bun:test';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { Context } from '../src/app-manager/core/context';
import { init } from '../src/app-manager/core/init';
import { install } from '../src/app-manager/apps';
import { hook } from '../src/app-manager/apps/hooks';
import { compose, docker } from '../src/app-manager/docker';
import { consoleNetwork } from '../src/app-manager/routing';
import { applyWordPressBrand } from '../src/app-manager/wordpress-brand';

/** A real PNG, so WordPress can read its size and make thumbnails. */
function png(size: number, rgb: [number, number, number]) {
  const crc = (bytes: Buffer) => {
    let c = ~0;
    for (const byte of bytes) { c ^= byte; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); }
    return ~c >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: size }, () => rgb).flat())]);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: size }, () => row)))), chunk('IEND', Buffer.alloc(0))]);
}

// Do not use any existing installation, host port, volumes, or credentials.
test.skipIf(process.env.OMA_TEST_DOCKER !== '1')('a new WordPress site gets the OMA landing page, then the brand design', async () => {
  const listeners = Array.from({ length: 2 }, () => Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() }));
  const [port, privatePort] = listeners.map(server => server.port!);
  for (const server of listeners) server.stop(true);
  const root = await realpath(await mkdtemp(join(tmpdir(), 'oma-wordpress-brand-')));
  const ctx = new Context({ home: join(root, '.oma', 'catalog-apps'), quiet: true, timeout: '90' });
  const get = async (path = '/') => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      headers: { Host: `wordpress.localhost:${port}` }, redirect: 'manual', signal: AbortSignal.timeout(10_000),
    });
    return { status: response.status, body: await response.text() };
  };
  const wp = async (...args: string[]) => (await compose(ctx, 'wordpress', ['run', '--rm', '-T', 'wpcli', 'wp', ...args])).stdout.trim();
  try {
    await init(ctx, { httpPort: port, privatePort });
    await install(ctx, ['wordpress'], {});

    // A fresh install shows the landing page at the root and keeps the blog on its own page.
    expect(await wp('option', 'get', 'stylesheet')).toBe('oma-site');
    expect(await wp('option', 'get', 'show_on_front')).toBe('page');
    expect(await wp('post', 'list', '--post_type=post', '--format=count')).toBe('0');
    const landing = await get();
    expect(landing.status).toBe(200);
    expect(landing.body).toContain('oma-hero');
    expect(landing.body).toContain('New stories are on the way.');
    expect(landing.body).not.toContain('Visit our website');

    const deployment_id = (await ctx.app('wordpress')).deployment_id;
    const font = Buffer.concat([Buffer.from('wOF2'), Buffer.alloc(64, 7)]);
    const request = {
      instance_id: (await ctx.config()).instance_id, app_id: 'wordpress', deployment_id,
      brand: {
        version: 1, name: 'Acme Rockets', tagline: 'Rockets for small launch teams',
        summary: 'Acme builds reusable rockets and the tools to fly them.', website_url: 'https://acme.example/',
        colors: { base: '#FFFBF5', contrast: '#1B1A2E', highlight: '#FFE3D8', primary_tint: '#E9E4FF',
          primary: '#5B3DF5', muted: '#55536B', surface: '#FBF7F1', border: '#E7E1D8' },
        fonts: { heading: { name: 'Acme Display', generic: 'sans-serif', faces: [{ file: 'heading-1.woff2', weight: '700', style: 'normal' }] } },
        logo: 'logo.png', icon: 'icon.png',
      },
      files: {
        'logo.png': png(64, [91, 61, 245]).toString('base64'),
        'icon.png': png(512, [91, 61, 245]).toString('base64'),
        'fonts/heading-1.woff2': font.toString('base64'),
      },
    };
    expect(await applyWordPressBrand(ctx, request)).toEqual({ status: 'applied' });
    const branded = await get();
    expect(branded.status).toBe(200);
    expect(branded.body).toContain('--wp--preset--color--accent-3: #5B3DF5');
    expect(branded.body).toContain('assets/fonts/brand/heading-1.woff2');
    expect(branded.body).toContain('Rockets for small launch teams');
    expect(branded.body).toContain('Acme builds reusable rockets');
    expect(branded.body).toContain('href="https://acme.example/"');
    expect(await wp('option', 'get', 'blogname')).toBe('Acme Rockets');
    const logo = await wp('option', 'get', 'site_logo');
    expect(Number(logo)).toBeGreaterThan(0);
    expect(Number(await wp('option', 'get', 'site_icon'))).toBeGreaterThan(0);

    // Applying the same brand again reuses its images.
    await applyWordPressBrand(ctx, request);
    expect(await wp('option', 'get', 'site_logo')).toBe(logo);
    expect(await wp('post', 'list', '--post_type=attachment', '--format=count')).toBe('2');

    // A later setup (an app update) keeps the brand, and never switches a site the owner moved to another theme.
    await wp('theme', 'activate', 'twentytwentyfive');
    await hook(ctx, 'wordpress', 'setup');
    expect(await wp('option', 'get', 'stylesheet')).toBe('twentytwentyfive');
    await wp('theme', 'activate', 'oma-site');
    expect((await get()).body).toContain('--wp--preset--color--accent-3: #5B3DF5');
    await hook(ctx, 'wordpress', 'verify');

    await expect(applyWordPressBrand(ctx, { ...request, deployment_id: '104db258-95a5-4fef-abc0-3c16cb83a380' }))
      .rejects.toMatchObject({ code: 'WORDPRESS_TARGET_CHANGED' });
  } finally {
    for (const app of ['wordpress', 'traefik']) {
      const installed = await ctx.appOrNull(app);
      if (installed) await compose(ctx, app, ['down', '--remove-orphans'], { allowFailure: true });
      for (const volume of installed?.manifest.volumes ?? []) await docker(ctx, ['volume', 'rm', ctx.volume(app, volume.key)], { allowFailure: true });
    }
    for (const network of [ctx.edgeNetwork, consoleNetwork(ctx)]) await docker(ctx, ['network', 'rm', network], { allowFailure: true });
    await docker(ctx, ['run', '--rm', '-v', `${root}:/target`, 'busybox:1.37.0@sha256:a7dbc319b1438115a207e11930dc4bb3e643dcb3ec0bdd694bb36cd8fad289ec',
      'sh', '-c', 'rm -rf /target/.oma'], { allowFailure: true });
    await rm(root, { recursive: true, force: true });
  }
}, 600_000);
