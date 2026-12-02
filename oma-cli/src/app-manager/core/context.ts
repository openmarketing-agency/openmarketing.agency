import { createHash } from 'node:crypto';
import { parse, stringify } from 'yaml';
import { fs, path, json, write, writeJson, readEnv, exists, now } from './fs';
import { Secrets } from './secrets';
import { Config, AppLock, AppId, type InstanceConfig, type InstalledApp } from '../schemas';
import { OmaError } from './errors';
import { omaHome } from '../platform';
export type DockerOptions = { dockerEnv?: NodeJS.ProcessEnv; dockerBinary?: string };
export type Options = DockerOptions & {
  json?: boolean;
  home?: string;
  plan?: boolean;
  yes?: boolean;
  confirm?: string;
  lockTimeout?: string;
  timeout?: string;
  imagePullTimeoutMs?: number;
  verbose?: boolean;
  quiet?: boolean;
};
export class Context {
  home: string;
  secrets = new Secrets();
  warnings: { code: string; message: string }[] = [];
  opId: string | null = null;
  constructor(public opts: Options) {
    this.home = omaHome(opts.home);
  }
  p(...parts: string[]) {
    return path.join(this.home, ...parts);
  }
  get namespace() {
    return path.basename(this.home) === 'catalog-apps' && path.basename(path.dirname(this.home)) === '.oma'
      ? createHash('sha256').update(this.home).digest('hex').slice(0, 16) : null;
  }
  get edgeNetwork() { return this.namespace ? `oma_${this.namespace}_edge` : 'oma_edge'; }
  get volumePrefix() { return this.namespace ? `oma_${this.namespace}_` : 'oma_'; }
  volume(app: string, key: string) { return `${this.volumePrefix}${app}_${key}`; }
  appProject(app: string) { return this.namespace ? `oma-${this.namespace}-${app}` : `oma-${app}`; }
  volumeDirectory(name: string) {
    if (!this.namespace || !name.startsWith(this.volumePrefix)) return null;
    const key = name.slice(this.volumePrefix.length);
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(key)) throw new Error(`Invalid catalog volume name: ${name}`);
    return this.p('volumes', key);
  }
  appDir(id: string) {
    AppId.parse(id);
    return this.p('apps', id);
  }
  get timeout() {
    return Number(this.opts.timeout ?? 300) * 1000;
  }
  warn(code: string, message: string) {
    this.warnings.push({ code, message });
  }
  async config(): Promise<InstanceConfig> {
    if (!(await exists(this.p('omactl.yml'))))
      throw new OmaError('NOT_INITIALIZED', 'Instance is not initialized', 3, 'Run: oma apps init');
    return Config.parse(parse(await fs.readFile(this.p('omactl.yml'), 'utf8')));
  }
  async saveConfig(config: InstanceConfig) {
    await write(this.p('omactl.yml'), stringify(Config.parse(config)));
  }
  async catalogLock() {
    return json<{ version: string; channel: string; sha256: string; signature: boolean }>(
      this.p('state', 'catalog.lock.json'),
    );
  }
  async app(id: string): Promise<InstalledApp> {
    const app = await this.appOrNull(id);
    if (!app) throw new OmaError('APP_NOT_FOUND', `App ${id} is not installed`, 9);
    return app;
  }
  async appOrNull(id: string): Promise<InstalledApp | null> {
    const file = path.join(this.appDir(id), 'app.lock.json');
    const text = await fs.readFile(file, 'utf8').catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (text === null) return null;
    const app = AppLock.parse(JSON.parse(text));
    if (app.id !== id || app.manifest.id !== id)
      throw new OmaError('APP_LOCK_MISMATCH', `Installed definition does not match app slot ${id}`, 3);
    return app;
  }
  async apps(): Promise<InstalledApp[]> {
    const entries = await fs.readdir(this.p('apps'), { withFileTypes: true }).catch((error) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const apps = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !AppId.safeParse(entry.name).success) continue;
      const app = await this.appOrNull(entry.name);
      if (app) apps.push(app);
    }
    return apps;
  }
  async saveApp(app: InstalledApp) {
    app.updated_at = now();
    await writeJson(path.join(this.appDir(app.id), 'app.lock.json'), AppLock.parse(app));
  }
  async loadSecrets() {
    for (const app of await this.apps()) {
      const values = await readEnv(path.join(this.appDir(app.id), '.env'));
      for (const [key, value] of Object.entries(values)) {
        if (
          app.outputs.includes(key) ||
          app.manifest.env.some((e) => e.name === key && e.secret) ||
          app.manifest.consumes.some((e) => key.startsWith(e.env_prefix)) ||
          (app.manifest.config ?? []).some((e) => key === 'OMA_CONFIG_' + e.name && e.type === 'password')
        )
          this.secrets.add(value.replace(/\$\$/g, '$'));
      }
    }
    for (const file of await fs.readdir(this.p('secrets')).catch(() => [])) {
      const content = await fs.readFile(this.p('secrets', file), 'utf8');
      for (const value of Object.values(await readEnv(this.p('secrets', file))))
        this.secrets.add(value);
      this.secrets.add(content.trim());
    }
  }
}
