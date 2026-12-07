import { randomInt, randomUUID } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { z } from 'zod';
import type { WordPressCredentials, WordPressTarget } from '../host-app-manager';
import type { Context } from './core/context';
import { OmaError } from './core/errors';
import { fs, now } from './core/fs';
import { acquireLock } from './core/lock';
import { composeArgs, containers, spawnDocker } from './docker';
import { DeploymentId } from './schemas';

const targetSchema = z.strictObject({
  instance_id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  app_id: z.literal('wordpress'),
  deployment_id: DeploymentId,
});
const recordSchema = z.strictObject({
  version: z.literal(1), target: targetSchema,
  owner: z.uuidv4(), issuance: z.uuidv4(), uuid: z.uuidv4().nullable(),
  password: z.string().regex(/^[A-Za-z0-9]{24}$/),
});
const resultSchema = z.union([
  z.strictObject({ status: z.literal('issued'), uuid: z.uuidv4() }),
  z.strictObject({ status: z.enum(['retired', 'revoked', 'conflict']) }),
]);
type Issuance = z.infer<typeof recordSchema>;
type Reconcile = 'ensure' | 'retire';
export interface WordPressProvisionRuntime {
  observe(ctx: Context, app: 'wordpress'): Promise<{ Service?: string; State?: string; Health?: string; Labels?: string }[]>;
  reconcile(ctx: Context, operation: Reconcile, issue: Issuance): Promise<z.infer<typeof resultSchema>>;
}

const unavailable = () => new OmaError('WORDPRESS_PROVISION_UNAVAILABLE', 'WordPress credential provisioning is unavailable');
const stale = () => new OmaError('WORDPRESS_TARGET_CHANGED', 'The selected WordPress deployment changed');
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const newPassword = () => Array.from({ length: 24 }, () => alphabet[randomInt(alphabet.length)]).join('');
const login = (owner: string) => `oma_publisher_${owner.replaceAll('-', '')}`;
const recordLimit = 1024;
const privateDirectory = (info: Stats) =>
  info.isDirectory() && info.uid === process.geteuid?.() && (info.mode & 0o7777) === 0o700;
const privateFile = (info: Stats) =>
  info.isFile() && info.nlink === 1 && info.uid === process.geteuid?.() && (info.mode & 0o7777) === 0o600;
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';

async function store(ctx: Context) {
  // Deliberately outside app definitions, snapshots, outputs, and operation history.
  const dir = ctx.p('state', 'wordpress-provision');
  await fs.mkdir(dir, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
  if (!privateDirectory(await fs.lstat(dir))) throw unavailable();
  const file = ctx.p('state', 'wordpress-provision', 'issuance.json');
  const staging = file + '.next';
  return {
    async read(): Promise<Issuance | undefined> {
      const fd = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(error => {
        if (!missing(error)) throw error;
      });
      if (!fd) return undefined;
      try {
        const info = await fd.stat();
        if (!privateFile(info) || info.size < 1 || info.size > recordLimit) throw unavailable();
        const data = Buffer.alloc(recordLimit + 1);
        const { bytesRead } = await fd.read(data, 0, data.length, 0);
        if (bytesRead !== info.size) throw unavailable();
        return recordSchema.parse(JSON.parse(data.subarray(0, bytesRead).toString('utf8')));
      } finally { await fd.close(); }
    },
    async save(value: Issuance) {
      // Clean up at most one interrupted staging file; never follow a link to it.
      await fs.unlink(staging).catch(error => { if (!missing(error)) throw error; });
      try {
        const fd = await fs.open(staging, 'wx', 0o600);
        try { await fd.writeFile(JSON.stringify(value)); await fd.sync(); }
        finally { await fd.close(); }
        await fs.rename(staging, file);
        const parent = await fs.open(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
        try { await parent.sync(); } finally { await parent.close(); }
      } finally { await fs.unlink(staging).catch(error => { if (!missing(error)) throw error; }); }
    },
  };
}

/**
 * The installed WordPress deployment the target names, with WordPress and its database running and
 * healthy. Call it under the manager lock. A different instance or deployment is WORDPRESS_TARGET_CHANGED.
 */
export async function runningWordPress(ctx: Context, target: WordPressTarget, observe: WordPressProvisionRuntime['observe']) {
  if ((await ctx.config()).instance_id !== target.instance_id) throw stale();
  const app = await ctx.appOrNull('wordpress');
  if (!app || app.deployment_id !== target.deployment_id) throw stale();
  if (app.id !== 'wordpress' || app.manifest.id !== 'wordpress' || app.manifest.main_service !== 'wordpress' ||
      app.desired_state !== 'running' || app.state !== 'running') throw unavailable();
  const rows = (await observe(ctx, 'wordpress')).filter(row => !row.Labels?.includes('com.docker.compose.oneoff=True'));
  for (const service of ['wordpress', 'db']) {
    const current = rows.filter(row => row.Service === service);
    if (current.length !== 1 || current[0].State !== 'running' || current[0].Health !== 'healthy') throw unavailable();
  }
  return app;
}

/** Keep the deployment recheck, durable intent, and WordPress mutation under the same manager lock as lifecycle operations. */
export async function provisionWordPress(ctx: Context, input: WordPressTarget, runtime: WordPressProvisionRuntime = wordpress): Promise<WordPressCredentials> {
  const target = targetSchema.parse(input);
  if (!await fs.lstat(ctx.home).then(info => info.isDirectory() && info.uid === process.geteuid?.() && !(info.mode & 0o022), error => {
    if (missing(error)) return false;
    throw error;
  })) throw unavailable();
  await fs.mkdir(ctx.p('state'), { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
  if (!privateDirectory(await fs.lstat(ctx.p('state')))) throw unavailable();
  const release = await acquireLock(ctx.home, {
    pid: process.pid, opId: randomUUID(), command: 'wordpress-provision', started_at: now(),
  }, Number(ctx.opts.lockTimeout ?? 5) * 1000);
  const provision = async () => {
    await runningWordPress(ctx, target, runtime.observe);
    const records = await store(ctx);
    let issue = await records.read();
    if (issue && (issue.target.instance_id !== target.instance_id || issue.target.deployment_id !== target.deployment_id)) {
      // A reinstall may deliberately reuse the old database volume. Don't hand out the old credential,
      // and retire only a proven match before replacing the single slot record.
      if ((await runtime.reconcile(ctx, 'retire', issue)).status !== 'retired') throw unavailable();
      issue = undefined;
    }
    const newIssue = (owner: string = randomUUID()): Issuance => ({
      version: 1, target, owner, issuance: randomUUID(), password: newPassword(), uuid: null,
    });
    if (!issue) {
      issue = newIssue();
      await records.save(issue);
    }
    let result = await runtime.reconcile(ctx, 'ensure', issue);
    if (result.status === 'revoked' && issue.uuid) {
      issue = newIssue(issue.owner);
      await records.save(issue);
      result = await runtime.reconcile(ctx, 'ensure', issue);
    }
    if (result.status !== 'issued' || (issue.uuid && issue.uuid !== result.uuid)) throw unavailable();
    if (!issue.uuid) await records.save({ ...issue, uuid: result.uuid });
    return { username: login(issue.owner), application_password: issue.password };
  };
  try { return await release.run(provision); }
  catch (error) {
    // Do not expose raw CLI/DB/JSON diagnostics (including parse errors containing input).
    if (error instanceof OmaError && error.code === 'WORDPRESS_TARGET_CHANGED') throw error;
    throw unavailable();
  } finally { await release(); }
}

const wordpress: WordPressProvisionRuntime = {
  observe: containers,
  async reconcile(ctx, operation, issue) {
    const args = await composeArgs(ctx, 'wordpress');
    // Only static code in the command; per-issuance data goes through a private stdin pipe.
    // Skip the ordinary image entrypoint, tools dependencies, pulling, and optional WP plugins/themes.
    const child = spawnDocker(ctx, [...args, 'run', '--rm', '--no-deps', '-T', '--pull', 'never',
      '--entrypoint', '/usr/bin/timeout', '-e', 'WORDPRESS_ADMIN_PASSWORD=', '-w', '/tmp',
      'wpcli', '-s', 'KILL', '15', '/usr/local/bin/wp', '--path=/var/www/html',
      '--quiet', '--skip-plugins', '--skip-themes', '--skip-packages', 'eval', wpRecipe], {
      cwd: ctx.appDir('wordpress'), stdin: 'pipe', stdout: 'pipe', stderr: 'ignore', timeout: 22_000,
    });
    const input = JSON.stringify({ operation, username: login(issue.owner), owner: issue.owner,
      issuance: issue.issuance, uuid: issue.uuid, password: issue.password }) + '\n';
    try {
      child.stdin.write(input);
      void Promise.resolve(child.stdin.end()).catch(() => {});
      const data = Buffer.alloc(recordLimit);
      let size = 0;
      for await (const chunk of child.stdout) {
        if (size + chunk.length > data.length) throw unavailable();
        data.set(chunk, size);
        size += chunk.length;
      }
      if (await child.exited !== 0) throw unavailable();
      return resultSchema.parse(JSON.parse(data.subarray(0, size).toString('utf8')));
    } finally {
      if (child.exitCode === null) child.kill('SIGKILL');
      await child.exited;
    }
  },
};

// WP-CLI supplies WordPress APIs and the installed database connection. The protocol emits only a fixed
// status and (when applicable) the WP-generated credential UUID, never either password or WP diagnostics.
const wpRecipe = String.raw`
ini_set('zend.exception_ignore_args', '1');
ini_set('display_errors', '0');
ini_set('log_errors', '0');
$reply = static function ($status, $uuid = null) {
    echo json_encode($uuid === null ? ['status' => $status] : ['status' => $status, 'uuid' => $uuid]);
};
$input = json_decode(fgets(STDIN, 1024), true, 8, JSON_THROW_ON_ERROR);
if (is_multisite() || !is_blog_installed() || !class_exists('WP_Application_Passwords') ||
    !method_exists('WP_Application_Passwords', 'check_password')) {
    throw new RuntimeException('Unsupported WordPress configuration');
}
global $wpdb;
$wpdb->suppress_errors(true);
// Also serialize a retry with an attached Docker command that survived a host disconnect.
$lock = 'oma-wp-provision-' . substr(hash('sha256', DB_NAME . ':' . $wpdb->prefix), 0, 32);
if ((int) $wpdb->get_var($wpdb->prepare('SELECT GET_LOCK(%s, 2)', $lock)) !== 1) {
    throw new RuntimeException('WordPress provisioning is busy');
}
$transaction = false;
try {
    $meta = '_oma_publisher_owner';
    // The connector reads its own published post in REST edit context to verify the raw content.
    $caps = ['read' => true, 'edit_posts' => true, 'publish_posts' => true, 'edit_published_posts' => true];
    $user = get_user_by('login', $input['username']);
    if ($wpdb->last_error) throw new RuntimeException('Cannot check publisher');
    if (!$user && $input['operation'] === 'retire') { $reply('retired'); return; }
    if (!$user && $input['uuid'] !== null) { $reply('revoked'); return; }
    if (!$user) {
        if ($wpdb->query('START TRANSACTION') === false) throw new RuntimeException('Cannot start provisioning');
        $transaction = true;
        $id = wp_insert_user([
            'user_login' => $input['username'], 'user_pass' => wp_generate_password(48),
            'display_name' => 'OMA Publisher', 'role' => '',
            'meta_input' => [$meta => $input['owner']],
        ]);
        if (is_wp_error($id) || !$id || $wpdb->last_error) throw new RuntimeException('Cannot create publisher');
        if (!update_user_meta($id, $wpdb->get_blog_prefix() . 'capabilities', $caps)) {
            throw new RuntimeException('Cannot assign publisher capabilities');
        }
        $user = get_user_by('id', $id);
        if (!$user) throw new RuntimeException('Cannot verify publisher');
    }
    if (get_user_meta($user->ID, $meta, true) !== $input['owner']) { $reply('conflict'); return; }
    if ($input['operation'] !== 'retire' && ($user->roles || $user->caps != $caps ||
        !user_can($user, 'edit_posts') || !user_can($user, 'publish_posts'))) {
        $reply('conflict'); return;
    }
    $matches = [];
    foreach (WP_Application_Passwords::get_user_application_passwords($user->ID) as $item) {
        if ($item['uuid'] === $input['uuid'] || $item['app_id'] === $input['issuance']) $matches[] = $item;
    }
    if ($wpdb->last_error) throw new RuntimeException('Cannot check application password');
    if ($matches) {
        $item = $matches[0];
        if (count($matches) !== 1 || $item['app_id'] !== $input['issuance'] ||
            ($input['uuid'] !== null && $item['uuid'] !== $input['uuid']) ||
            !WP_Application_Passwords::check_password($input['password'], $item['password'])) {
            $reply('conflict'); return;
        }
        if ($input['operation'] === 'retire') {
            if (WP_Application_Passwords::delete_application_password($user->ID, $item['uuid']) !== true) {
                throw new RuntimeException('Cannot retire application password');
            }
            $reply('retired'); return;
        }
        $reply('issued', $item['uuid']); return;
    }
    if ($input['operation'] === 'retire') { $reply('retired'); return; }
    if ($input['uuid'] !== null) { $reply('revoked'); return; }
    // Use the core API for UUID generation, hashing, and account integration. Supply the host's saved
    // intent only for this specific synchronous generation call so even a lost WP-CLI reply is recoverable.
    $password = static fn ($generated, $length, $special, $extra) =>
        $length === 24 && !$special && !$extra ? $input['password'] : $generated;
    add_filter('random_password', $password, PHP_INT_MAX, 4);
    try {
        $created = WP_Application_Passwords::create_new_application_password($user->ID, [
            'name' => 'OMA Publishing ' . substr($input['issuance'], 0, 8), 'app_id' => $input['issuance'],
        ]);
    } finally { remove_filter('random_password', $password, PHP_INT_MAX); }
    if (is_wp_error($created) || !hash_equals($input['password'], $created[0]) || $wpdb->last_error) {
        throw new RuntimeException('Cannot issue application password');
    }
    if ($transaction && $wpdb->query('COMMIT') === false) throw new RuntimeException('Cannot commit publisher');
    $transaction = false;
    $reply('issued', $created[1]['uuid']);
} finally {
    if ($transaction) $wpdb->query('ROLLBACK');
    $wpdb->get_var($wpdb->prepare('SELECT RELEASE_LOCK(%s)', $lock));
}
`;
