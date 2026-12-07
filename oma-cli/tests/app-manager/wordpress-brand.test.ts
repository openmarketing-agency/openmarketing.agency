import { expect, test } from 'bun:test';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '../../src/app-manager/core/context';
import { applyWordPressBrand, brandBundle, wordpressBrand, type WordPressBrandRuntime } from '../../src/app-manager/wordpress-brand';
import type { InstalledApp, InstanceConfig } from '../../src/app-manager/schemas';

const deployment = '0320f4fb-312a-4103-a736-1117e3c338e9';
const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(32, 1)]);
const woff2 = Buffer.concat([Buffer.from('wOF2'), Buffer.alloc(32, 2)]);
const colors = {
  base: '#ffffff', contrast: '#0f172a', highlight: '#e0f2fe', primary_tint: '#eef2ff',
  primary: '#4f46e5', muted: '#475569', surface: '#f8fafc', border: '#e2e8f0',
};
const brand = {
  version: 1, name: ' Acme Rockets ', tagline: 'Launch faster', summary: 'We build rockets.',
  website_url: 'https://acme.example/', colors,
  fonts: { body: { name: 'Inter', generic: 'sans-serif', faces: [{ file: 'body-1.woff2', weight: '100 900', style: 'normal' }] } },
  logo: 'logo.png',
};
const files = { 'logo.png': png.toString('base64'), 'fonts/body-1.woff2': woff2.toString('base64') };
const request = { instance_id: 'inst_fixture', app_id: 'wordpress', deployment_id: deployment, brand, files };

function bundle(overrides: Record<string, unknown> = {}, encoded: Record<string, string> = files) {
  return brandBundle(wordpressBrand.parse({ ...brand, ...overrides }), encoded);
}

test('a brand bundle holds brand.json and exactly the checked files it names', () => {
  const result = bundle();
  expect(Object.keys(result).sort()).toEqual(['brand.json', 'fonts/body-1.woff2', 'logo.png']);
  const saved = JSON.parse(Buffer.from(result['brand.json']).toString());
  expect(saved.name).toBe('Acme Rockets');
  expect(saved.colors.primary).toBe('#4F46E5');
  expect(Buffer.from(result['logo.png']).equals(png)).toBe(true);

  expect(() => bundle({}, { 'logo.png': files['logo.png'] })).toThrow('Send exactly the files the brand names.');
  expect(() => bundle({}, { ...files, 'icon.png': files['logo.png'] })).toThrow('Send exactly the files the brand names.');
  expect(() => bundle({}, { ...files, 'logo.png': woff2.toString('base64') })).toThrow('logo.png does not match its file type.');
  expect(() => bundle({}, { ...files, 'logo.png': files['logo.png'] + '\n' })).toThrow('logo.png is not base64.');
  expect(() => bundle({}, { ...files, 'logo.png': Buffer.from('89504e47', 'hex').toString('base64') })).toThrow('too large');
  expect(() => bundle({}, { ...files, 'logo.png': Buffer.concat([png, Buffer.alloc(2048 * 1024)]).toString('base64') })).toThrow('too large');
});

test('the brand contract refuses unsafe text, links, colors, fonts and file names', () => {
  const invalid = [
    { name: '' }, { name: 'Acme\u0007' }, { tagline: 'x'.repeat(161) },
    { website_url: 'javascript:alert(1)' }, { website_url: 'https://user:pass@acme.example/' }, { newsletter_url: 'https://acme.example/"onload' },
    { colors: { ...colors, primary: 'red' } }, { colors: { base: '#ffffff' } },
    { fonts: { body: { name: 'Inter"; }', generic: 'sans-serif', faces: [{ file: 'body-1.woff2', weight: '400', style: 'normal' }] } } },
    { fonts: { body: { name: 'Inter', generic: 'cursive', faces: [{ file: 'body-1.woff2', weight: '400', style: 'normal' }] } } },
    { fonts: { body: { name: 'Inter', generic: 'serif', faces: [{ file: '../x.woff2', weight: '400', style: 'normal' }] } } },
    { logo: 'logo.svg' }, { logo: '../logo.png' }, { extra: true },
  ];
  for (const change of invalid) expect(wordpressBrand.safeParse({ ...brand, ...change }).success).toBe(false);
});

async function fixture(manifest: Partial<InstalledApp['manifest']> = {}) {
  const home = await mkdtemp(join(tmpdir(), 'oma-wordpress-brand-'));
  const ctx = new Context({ home, lockTimeout: '2' });
  let current = deployment;
  const applied: Record<string, Uint8Array>[] = [];
  const runtime: WordPressBrandRuntime = {
    observe: async () => [{ Service: 'wordpress', State: 'running', Health: 'healthy' }, { Service: 'db', State: 'running', Health: 'healthy' }],
    async apply(_ctx, written) {
      expect((await stat(ctx.p('state', 'lock'))).isDirectory()).toBe(true);
      applied.push(written);
    },
  };
  ctx.config = async () => ({ instance_id: 'inst_fixture' }) as InstanceConfig;
  ctx.loadSecrets = async () => {};
  ctx.appOrNull = async (id) => id === 'wordpress' ? {
    id, deployment_id: current, desired_state: 'running', state: 'running',
    manifest: { id, main_service: 'wordpress', hooks: { apply_brand: { service: 'wpcli' } }, volumes: [{ key: 'brand', backup: 'files' }], ...manifest },
  } as unknown as InstalledApp : null;
  return { home, ctx, applied, runtime, replace: () => { current = '104db258-95a5-4fef-abc0-3c16cb83a380'; } };
}

test('applies a checked bundle under the manager lock to the deployment it names', async () => {
  const f = await fixture();
  try {
    expect(await applyWordPressBrand(f.ctx, request, f.runtime)).toEqual({ status: 'applied' });
    expect(Object.keys(f.applied[0]).sort()).toEqual(['brand.json', 'fonts/body-1.woff2', 'logo.png']);
    f.replace();
    await expect(applyWordPressBrand(f.ctx, request, f.runtime)).rejects.toMatchObject({ code: 'WORDPRESS_TARGET_CHANGED' });
    await expect(applyWordPressBrand(f.ctx, { ...request, brand: { ...brand, logo: 'logo.gif' } }, f.runtime))
      .rejects.toMatchObject({ code: 'WORDPRESS_BRAND_INVALID' });
    expect(f.applied).toHaveLength(1);
  } finally { await rm(f.home, { recursive: true, force: true }); }
});

test('refuses a deployment rendered from a catalog without the brand hook', async () => {
  const f = await fixture({ hooks: {} as InstalledApp['manifest']['hooks'] });
  try {
    await expect(applyWordPressBrand(f.ctx, request, f.runtime)).rejects.toMatchObject({ code: 'WORDPRESS_BRAND_UNSUPPORTED' });
    expect(f.applied).toHaveLength(0);
  } finally { await rm(f.home, { recursive: true, force: true }); }
});
