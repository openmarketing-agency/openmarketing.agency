import { z } from 'zod';
import type { Context } from './core/context';
import { OmaError } from './core/errors';
import { mutate, planFor, type Operation } from './core/operation';
import { hook } from './apps/hooks';
import { containers } from './docker';
import { readSharedVolume, replaceSharedVolume } from './docker/volumes';
import { DeploymentId } from './schemas';
import { runningWordPress, type WordPressProvisionRuntime } from './wordpress-provision';

// Limits match the apply_brand hook's own checks (catalog wordpress/theme/oma-theme.php).
export const BRAND_FONT_LIMIT = 1536 * 1024;
export const BRAND_IMAGE_LIMIT = 2048 * 1024;
export const BRAND_BUNDLE_LIMIT = 3 * 1024 * 1024;
export const BRAND_COLOR_ROLES = ['base', 'contrast', 'highlight', 'primary_tint', 'primary', 'muted', 'surface', 'border'] as const;

const text = (max: number) => z.string().max(max).regex(/^[^\p{Cc}]*$/u).transform((value) => value.trim());
const webUrl = z.string().max(2048).refine((value) => {
  const url = URL.parse(value);
  return !!url && ['http:', 'https:'].includes(url.protocol) && !!url.hostname && !url.username && !url.password &&
    !/[\s"'<>\\]/.test(value);
});
const color = z.string().regex(/^#[0-9A-Fa-f]{6}$/).transform((value) => value.toUpperCase());
const font = z.strictObject({
  name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9 -]{0,63}$/),
  generic: z.enum(['sans-serif', 'serif', 'monospace']),
  faces: z.array(z.strictObject({
    file: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}\.(?:woff2|woff|ttf|otf)$/),
    weight: z.string().regex(/^[1-9]00(?: [1-9]00)?$/),
    style: z.enum(['normal', 'italic']),
  })).min(1).max(4),
});

/** What the WordPress theme takes from a brand. Workspace derives it from the brand record. */
export const wordpressBrand = z.strictObject({
  version: z.literal(1),
  name: text(80).refine((value) => value.length > 0),
  tagline: text(160).optional(),
  summary: text(400).optional(),
  website_url: webUrl.optional(),
  newsletter_url: webUrl.optional(),
  colors: z.strictObject(Object.fromEntries(BRAND_COLOR_ROLES.map((role) => [role, color])) as Record<typeof BRAND_COLOR_ROLES[number], typeof color>).optional(),
  fonts: z.strictObject({ body: font.optional(), heading: font.optional() }).optional(),
  logo: z.string().regex(/^logo\.(?:png|jpg|webp)$/).optional(),
  icon: z.string().regex(/^icon\.(?:png|jpg|webp)$/).optional(),
});
export type WordPressBrand = z.infer<typeof wordpressBrand>;

export const wordpressBrandRequest = z.strictObject({
  instance_id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  app_id: z.literal('wordpress'),
  deployment_id: DeploymentId,
  brand: wordpressBrand,
  // Every file the brand names, base64-encoded, keyed by its path in the bundle.
  files: z.record(z.string().max(80), z.string().max(Math.ceil(BRAND_IMAGE_LIMIT / 3) * 4)).refine((files) => Object.keys(files).length <= 10),
});
export type WordPressBrandRequest = z.input<typeof wordpressBrandRequest>;

const signatures: Record<string, (bytes: Uint8Array) => boolean> = {
  png: (b) => Buffer.from(b.subarray(0, 8)).equals(Buffer.from('89504e470d0a1a0a', 'hex')),
  jpg: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  webp: (b) => Buffer.from(b.subarray(0, 4)).toString('latin1') === 'RIFF' && Buffer.from(b.subarray(8, 12)).toString('latin1') === 'WEBP',
  woff2: (b) => Buffer.from(b.subarray(0, 4)).toString('latin1') === 'wOF2',
  woff: (b) => Buffer.from(b.subarray(0, 4)).toString('latin1') === 'wOFF',
  ttf: (b) => ['00010000', '74727565'].includes(Buffer.from(b.subarray(0, 4)).toString('hex')),
  otf: (b) => Buffer.from(b.subarray(0, 4)).toString('latin1') === 'OTTO',
};

const invalid = (message: string) => new OmaError('WORDPRESS_BRAND_INVALID', message, 2);

/** The files to write to the brand volume: brand.json and exactly the files it names, each checked. */
export function brandBundle(brand: WordPressBrand, encoded: Record<string, string>) {
  const named = new Map<string, number>();
  if (brand.logo) named.set(brand.logo, BRAND_IMAGE_LIMIT);
  if (brand.icon) named.set(brand.icon, BRAND_IMAGE_LIMIT);
  for (const face of [...(brand.fonts?.body?.faces ?? []), ...(brand.fonts?.heading?.faces ?? [])])
    named.set(`fonts/${face.file}`, BRAND_FONT_LIMIT);
  const supplied = Object.keys(encoded);
  if (supplied.length !== named.size || supplied.some((name) => !named.has(name)))
    throw invalid('Send exactly the files the brand names.');
  const files: Record<string, Uint8Array> = { 'brand.json': Buffer.from(JSON.stringify(brand) + '\n') };
  let total = 0;
  for (const [name, limit] of named) {
    const value = encoded[name];
    const bytes = Buffer.from(value, 'base64');
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value) || bytes.toString('base64') !== value) throw invalid(`${name} is not base64.`);
    if (bytes.length < 16 || bytes.length > limit) throw invalid(`${name} is empty or too large.`);
    if (!signatures[name.split('.').pop()!](bytes)) throw invalid(`${name} does not match its file type.`);
    total += bytes.length;
    files[name] = bytes;
  }
  if (total > BRAND_BUNDLE_LIMIT) throw invalid('The brand files are too large together.');
  return files;
}

export interface WordPressBrandRuntime {
  observe: WordPressProvisionRuntime['observe'];
  /** Write the bundle and run the app's apply_brand hook, restoring the previous bundle if it fails. */
  apply(ctx: Context, files: Record<string, Uint8Array>, op: Operation): Promise<void>;
}

const runtime: WordPressBrandRuntime = {
  observe: containers,
  async apply(ctx, files, op) {
    const volume = ctx.volume('wordpress', 'brand');
    const previous = await readSharedVolume(ctx, volume);
    await op.step('Save the brand bundle for WordPress', () => replaceSharedVolume(ctx, volume, files));
    try {
      await op.step('Build the brand theme and apply it in WordPress', () => hook(ctx, 'wordpress', 'apply_brand', op));
    } catch (error) {
      // The next setup rebuilds the theme from this volume, so keep it matching the brand the site last accepted.
      await replaceSharedVolume(ctx, volume, previous).catch(() => {});
      throw error;
    }
  },
};

/**
 * Apply a brand to the installed WordPress deployment the request names: rebuild the OMA Site theme
 * with its colors and fonts, then set the site's name, tagline, logo and links. It runs as a
 * recorded app-manager operation under the manager lock.
 */
export async function applyWordPressBrand(ctx: Context, input: unknown, run: WordPressBrandRuntime = runtime) {
  const parsed = wordpressBrandRequest.safeParse(input);
  if (!parsed.success) throw invalid('Check the brand: a value is missing, too long, or not the expected type.');
  const { brand, files: encoded, ...target } = parsed.data;
  const files = brandBundle(brand, encoded);
  const summary = {
    app: 'wordpress', deployment_id: target.deployment_id, name: brand.name, colors: !!brand.colors,
    fonts: Object.values(brand.fonts ?? {}).map((font) => font?.name), logo: !!brand.logo, icon: !!brand.icon,
  };
  const result = await mutate(ctx, planFor('brand', ['wordpress'], ['Save the brand bundle', 'Build and apply the brand theme in WordPress']),
    summary, async (op) => {
      const app = await runningWordPress(ctx, target, run.observe);
      if (!app.manifest.hooks.apply_brand || !app.manifest.volumes.some((volume) => volume.key === 'brand'))
        throw new OmaError('WORDPRESS_BRAND_UNSUPPORTED', 'Update the WordPress app to apply a brand design.', 3);
      await run.apply(ctx, files, op);
      return { status: 'applied' as const };
    });
  if (!('status' in result)) throw new OmaError('WORDPRESS_BRAND_UNSUPPORTED', 'Brand changes cannot be planned.', 3);
  return result;
}
