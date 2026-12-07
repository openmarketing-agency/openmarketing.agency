import { test, expect } from 'bun:test';
import { loadManifest } from '../../src/app-manager/catalog';
import { parse } from 'yaml';
import { fs } from '../../src/app-manager/core/fs';
test('WordPress catalog pins images, isolates MariaDB, and declares complete backup/hook ownership', async () => {
  const m = await loadManifest('catalog', 'wordpress'),
    c = parse(await fs.readFile('catalog/apps/wordpress/compose.yml', 'utf8'));
  expect(m.main_service).toBe('wordpress');
  expect(m.requires).toContain('traefik');
  for (const [name, service] of Object.entries<any>(c.services)) {
    expect(service.image).toMatch(/:.+@sha256:[a-f0-9]{64}$/);
    expect(service.ports).toBeUndefined();
    expect(service.network_mode).toBeUndefined();
    if (name !== 'wpcli') expect(service.healthcheck).toBeDefined();
  }
  expect(c.services.wpcli.profiles).toContain('tools');
  expect(c.services.wpcli.user).toBe('33:33');
  expect(c.services.db.environment.MARIADB_PASSWORD).toBe('${WORDPRESS_DB_PASSWORD}');
  for (const v of m.volumes) expect(c.volumes[v.key].name).toBe(`oma_wordpress_${v.key}`);
  expect(m.volumes.find((v) => v.key === 'dbdata')?.backup).toBe('skip');
  expect(m.volumes.find((v) => v.key === 'html')?.backup).toBe('files');
  expect(m.volumes.find((v) => v.key === 'dump')?.backup).toBe('files');
  expect(m.hooks.pre_backup?.service).toBe('db');
  expect(m.hooks.post_restore?.service).toBe('db');
  expect(m.hooks.setup.service).toBe('wpcli');
  expect(m.hooks.migrate?.service).toBe('wordpress');
  for (const h of Object.values(m.hooks))
    if (h) expect(await Bun.file('catalog/apps/wordpress/' + h.script).exists()).toBe(true);
});

test('WordPress HTTPS exception requires the manager-selected loopback-only environment', async () => {
  const { services } = parse(await fs.readFile('catalog/apps/wordpress/compose.yml', 'utf8'));
  const { WORDPRESS_CONFIG_EXTRA: config } = services.wordpress.environment;
  expect(services.wpcli.environment.WORDPRESS_CONFIG_EXTRA).toBe(config);
  expect(config).toContain("if (getenv('OMA_WORDPRESS_LOCAL_ONLY') === '1')");
  expect(config).toContain("define('WP_ENVIRONMENT_TYPE', 'local');");
});

test('WordPress ships the OMA Site theme read-only to WP-CLI and applies brands through its own hook', async () => {
  const m = await loadManifest('catalog', 'wordpress'),
    c = parse(await fs.readFile('catalog/apps/wordpress/compose.yml', 'utf8'));
  expect(m.assets).toEqual([{ source: 'theme', volume: 'theme' }]);
  expect(m.volumes.find((v) => v.key === 'theme')?.backup).toBe('skip');
  // The applied brand is rebuilt from this volume on every setup, so it is backed up with the site.
  expect(m.volumes.find((v) => v.key === 'brand')?.backup).toBe('files');
  expect(m.hooks.apply_brand?.service).toBe('wpcli');
  expect(c.services.wpcli.volumes).toEqual(['html:/var/www/html', 'theme:/oma/theme:ro', 'brand:/oma/brand:ro']);
  expect(c.services.wordpress.volumes).toEqual(['html:/var/www/html']);
  const { assetFiles } = await import('../../src/app-manager/apps/render');
  const files = await assetFiles('catalog/apps/wordpress', 'theme');
  for (const name of ['oma-theme.php', 'oma-site/style.css', 'oma-site/theme.json', 'oma-site/templates/front-page.html'])
    expect(files[name]).toBeDefined();
  // The tar used to write volumes takes names of at most 100 bytes.
  expect(Object.keys(files).every((name) => Buffer.byteLength(name) <= 100)).toBe(true);
  const theme = JSON.parse(Buffer.from(files['oma-site/theme.json']).toString());
  expect(theme.settings.color.palette.map((entry: { slug: string }) => entry.slug))
    .toEqual(['base', 'contrast', 'accent-1', 'accent-2', 'accent-3', 'accent-4', 'accent-5', 'accent-6']);
  expect(theme.settings.typography.fontFamilies.map((entry: { slug: string }) => entry.slug)).toEqual(['body', 'heading']);
  expect(Buffer.from(files['oma-site/style.css']).toString()).toContain('Template: twentytwentyfive');
  const setup = await fs.readFile('catalog/apps/wordpress/hooks/setup.sh', 'utf8');
  expect(setup).toContain('wp eval-file /oma/theme/oma-theme.php setup $fresh');
});
