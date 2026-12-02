import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { Manifest } from '../../src/app-manager/schemas';

const listmonk = async () => Manifest.parse(parse(await readFile(join(import.meta.dir, '../../catalog/apps/listmonk/manifest.yml'), 'utf8')));

test('Listmonk declares operator SMTP settings with a configure hook', async () => {
  const manifest = await listmonk();
  expect(manifest.hooks.configure?.script).toBe('hooks/app.sh');
  expect(manifest.config.map(field => field.name)).toEqual(['FROM_EMAIL', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_TLS', 'SMTP_USERNAME', 'SMTP_AUTH', 'SMTP_PASSWORD']);
  expect(manifest.config.find(field => field.name === 'SMTP_PASSWORD')?.type).toBe('password');
});

test('config fields need a configure hook and select options only on selects', async () => {
  const manifest = await listmonk();
  const raw = { ...manifest, hooks: { ...manifest.hooks, configure: null } };
  expect(Manifest.safeParse(raw).success).toBe(false);
  const options = { ...manifest, config: [{ name: 'X', label: 'X', type: 'text', options: ['a'] }] };
  expect(Manifest.safeParse(options).success).toBe(false);
  const duplicate = { ...manifest, config: [...manifest.config, manifest.config[0]] };
  expect(Manifest.safeParse(duplicate).success).toBe(false);
});
