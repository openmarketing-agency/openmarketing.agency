// Operator-edited app settings: stored host-side, applied by the app's own configure hook.
//
// Values live in the installed app's private .env as OMA_CONFIG_<name>, next to the secrets the
// manager generated. They reach the configure hook only through its stdin script. Snapshots never
// return a password field's value, only whether it is set.
import { Context } from '../core/context';
import { now, path, readEnv, saveEnv } from '../core/fs';
import { OmaError } from '../core/errors';
import { mutate, planFor } from '../core/operation';
import type { AppManifest } from '../schemas';
import { hook } from './hooks';

export const CONFIG_PREFIX = 'OMA_CONFIG_';
type Field = AppManifest['config'][number];
export type ConfigField = Omit<Field, 'default'> & { default?: string; set: boolean; value?: string };
export type ConfigSnapshot = {
  deployment_id: string | null;
  fields: ConfigField[];
  last_config: { ok: boolean; at: string; by?: string } | null;
};
/** A string sets the field; null clears it. A password field left out keeps its saved value. */
export type ConfigChange = { deployment_id: string; values: Record<string, string | null>;
  /** Who asked: "operator" from the Console, or "agent:<profile>" from a campaign agent via Workspace. */
  by?: string };

const invalid = (message: string) => new OmaError('INVALID_CONFIG', message, 2);
const control = /[\u0000-\u001f\u007f]/;

function checkValue(field: Field, value: string) {
  if (value.length > 512 || control.test(value)) throw invalid(`${field.label} is too long or has control characters.`);
  if (field.type === 'number' && !/^\d{1,10}$/.test(value)) throw invalid(`${field.label} must be a whole number.`);
  if (field.type === 'boolean' && value !== 'true' && value !== 'false') throw invalid(`${field.label} must be true or false.`);
  if (field.type === 'select' && !field.options!.includes(value)) throw invalid(`Choose one of the listed options for ${field.label}.`);
  if (field.type === 'email' && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value))
    throw invalid(`${field.label} must be an email address.`);
}

async function configurable(ctx: Context, id: string) {
  const app = await ctx.app(id);
  if (!app.manifest.config.length || !app.manifest.hooks.configure)
    throw new OmaError('CONFIG_UNSUPPORTED', `${id} has no settings to configure`, 9);
  return app;
}

function snapshot(app: { deployment_id?: string | null; manifest: AppManifest; last_config?: ConfigSnapshot['last_config'] },
  env: Record<string, string>): ConfigSnapshot {
  return {
    deployment_id: app.deployment_id ?? null,
    fields: app.manifest.config.map(field => {
      const saved = env[CONFIG_PREFIX + field.name];
      const set = saved !== undefined && saved !== '';
      return { ...field, set, ...(field.type !== 'password' && set ? { value: saved } : {}) };
    }),
    last_config: app.last_config ?? null,
  };
}

export async function readConfig(ctx: Context, id: string): Promise<ConfigSnapshot> {
  const app = await configurable(ctx, id);
  return snapshot(app, await readEnv(path.join(ctx.appDir(id), '.env')));
}

export async function changeConfig(ctx: Context, id: string, change: ConfigChange, run: typeof hook = hook) {
  const selected = await configurable(ctx, id);
  const fields = new Map(selected.manifest.config.map(field => [field.name, field]));
  for (const [name, value] of Object.entries(change.values)) {
    const field = fields.get(name);
    if (!field) throw invalid(`${id} has no setting named ${name}.`);
    if (value !== null) checkValue(field, value);
  }
  return mutate(ctx, planFor('configure', [id], [`Save ${id} settings`, `Apply and verify them in ${id}`]),
    { app: id, fields: Object.keys(change.values), by: change.by ?? 'operator' }, async op => {
      const app = await configurable(ctx, id);
      if (app.deployment_id !== change.deployment_id || app.deployment_id !== selected.deployment_id)
        throw new OmaError('DEPLOYMENT_MISMATCH', 'The selected deployment was removed or replaced', 3);
      const file = path.join(ctx.appDir(id), '.env');
      const previous = await readEnv(file);
      const env = { ...previous };
      for (const [name, value] of Object.entries(change.values)) {
        if (value === null || value === '') delete env[CONFIG_PREFIX + name];
        else env[CONFIG_PREFIX + name] = value;
      }
      const values: Record<string, string> = {};
      for (const field of app.manifest.config) {
        const value = env[CONFIG_PREFIX + field.name] ?? field.default ?? '';
        if (field.required && value === '') throw invalid(`${field.label} is required.`);
        if (value !== '' && field.type === 'password') ctx.secrets.add(value);
        values[CONFIG_PREFIX + field.name] = value;
      }
      await saveEnv(file, env);
      let ok = false;
      try {
        await op.step(`Apply ${id} settings`, () => run(ctx, id, 'configure', op, values));
        ok = true;
      } catch (error) {
        // The app keeps its last working settings, so keep the matching saved values too.
        await saveEnv(file, previous);
        if (error instanceof OmaError && error.code === 'HOOK_FAILED') {
          // Only the hook's own one-line reason is shown to the operator; values are already redacted.
          const reason = /OMA_CONFIG_REASON: ([^\n]{1,300})/.exec(error.message)?.[1]?.trim();
          throw new OmaError('CONFIG_REJECTED', error.message, 1, undefined, reason ? { reason } : undefined);
        }
        throw error;
      } finally {
        await ctx.saveApp({ ...(await ctx.app(id)), last_config: { ok, at: now(), by: change.by ?? 'operator' } });
      }
      return snapshot(await ctx.app(id), env);
    });
}
