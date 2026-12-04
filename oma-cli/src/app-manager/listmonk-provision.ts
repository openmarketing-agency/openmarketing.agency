import { randomUUID } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { z } from 'zod';
import type { Context } from './core/context';
import { EXIT, OmaError } from './core/errors';
import { fs, now } from './core/fs';
import { acquireLock } from './core/lock';
import { composeArgs, containers, spawnDocker } from './docker';
import { DeploymentId } from './schemas';

const targetSchema = z.strictObject({
  instance_id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  app_id: z.literal('listmonk'),
  deployment_id: DeploymentId,
});
const id = z.number().int().positive().max(2_147_483_647);
const issuanceSchema = z.strictObject({
  version: z.literal(1), target: targetSchema,
  marker: z.uuidv4(), role_id: id.nullable(), user_id: id.nullable(),
  api_token: z.string().regex(/^[A-Za-z0-9]{48}$/).nullable(),
}).refine(issue => (issue.user_id === null) === (issue.api_token === null) && (issue.user_id === null || issue.role_id !== null));
export type ListmonkTarget = z.infer<typeof targetSchema>;
export type ListmonkCredentials = { username: string; api_token: string };

const login = (marker: string) => 'oma_connect_' + marker.replaceAll('-', '');
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';
const privateDirectory = (info: Stats) => info.isDirectory() && info.uid === process.geteuid?.() && (info.mode & 0o7777) === 0o700;
const unavailable = () => new OmaError('LISTMONK_PROVISION_UNAVAILABLE', 'Listmonk credential provisioning is unavailable', EXIT.PRECONDITION, 'Check that the pinned Listmonk installation is running and healthy, then retry Connect.');
const stale = () => new OmaError('LISTMONK_TARGET_CHANGED', 'The selected Listmonk deployment changed', EXIT.PRECONDITION);
const setup = () => new OmaError('LISTMONK_SETUP_REQUIRED', 'Listmonk needs owner setup before OMA can issue this credential', EXIT.NEEDS_HUMAN,
  'Open Listmonk Admin → Users and review the owner login and OMA Connect API user/role. If the bootstrap login was rotated or uses 2FA, keep those protections enabled and ask your OMA administrator about an owner-authorized setup path.');

async function privateDir(dir: string) {
  await fs.mkdir(dir, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
  if (!privateDirectory(await fs.lstat(dir))) throw unavailable();
}

async function readIssuance(file: string) {
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(error => {
    if (!missing(error)) throw error;
  });
  if (!handle) return undefined;
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.nlink !== 1 || info.uid !== process.geteuid?.() || (info.mode & 0o7777) !== 0o600 ||
        info.size < 1 || info.size > 1024) throw unavailable();
    return issuanceSchema.parse(JSON.parse(await handle.readFile('utf8')));
  } finally { await handle.close(); }
}

/** Owner-only, private host adapter. Never expose its result as an app operation, status, or console payload. */
export async function provisionListmonk(ctx: Context, input: ListmonkTarget): Promise<ListmonkCredentials> {
  const parsed = targetSchema.safeParse(input);
  if (!parsed.success) throw stale();
  const target = parsed.data;
  let release: (() => Promise<void>) | undefined;
  try {
    const home = await fs.lstat(ctx.home);
    if (!home.isDirectory() || home.uid !== process.geteuid?.() || (home.mode & 0o022) || ctx.home.includes(':')) throw unavailable();
    await privateDir(ctx.p('state'));
    const operation = await acquireLock(ctx.home, { pid: process.pid, opId: randomUUID(), command: 'listmonk-provision', started_at: now() }, Number(ctx.opts.lockTimeout ?? 5) * 1000);
    release = operation;
    if ((await ctx.config()).instance_id !== target.instance_id) throw stale();
    const app = await ctx.appOrNull('listmonk');
    if (!app || app.deployment_id !== target.deployment_id) throw stale();
    if (app.id !== 'listmonk' || app.manifest.id !== 'listmonk' || app.manifest.main_service !== 'listmonk' ||
        app.version !== '6.2.0' || app.desired_state !== 'running' || app.state !== 'running') throw unavailable();
    const rows = (await containers(ctx, 'listmonk')).filter(row => !row.Labels?.includes('com.docker.compose.oneoff=True'));
    for (const service of ['listmonk', 'db']) {
      const current = rows.filter(row => row.Service === service);
      if (current.length !== 1 || current[0].State !== 'running' || current[0].Health !== 'healthy') throw unavailable();
    }
    const dir = ctx.p('state', 'listmonk-provision');
    await privateDir(dir);
    const file = ctx.p('state', 'listmonk-provision', 'issuance.json');
    await readIssuance(file); // Refuse an unreadable, unprotected, or incompatible journal before starting a writer.
    const args = await composeArgs(ctx, 'listmonk');
    // The runner sees only the canonical service on the Compose network. Its fixed name serializes a retry
    // even if an interrupted Docker client left a worker alive. Neither credential crosses a pipe or argv.
    const child = operation.run(() => spawnDocker(ctx, [...args, 'run', '--rm', '--no-deps', '-T', '--interactive=false', '--pull', 'never',
      '--name', `${ctx.appProject('listmonk')}-provision`, '--entrypoint', 'bun', '--user', `${process.geteuid?.()}:${process.getegid?.()}`,
      '--cap-drop', 'ALL', '-e', 'NO_PROXY=listmonk', '-e', 'no_proxy=listmonk',
      '--volume', `${dir}:/run/oma-listmonk`, 'verify', '-e', recipe, '--', JSON.stringify(target)], {
      cwd: ctx.appDir('listmonk'), stdin: 'ignore', stdout: 'ignore', stderr: 'ignore', timeout: 24_000,
    }));
    const code = await child.exited;
    if (code === 70) throw setup();
    if (code !== 0) throw unavailable();
    const issue = await readIssuance(file);
    if (!issue?.api_token || issue.target.instance_id !== target.instance_id || issue.target.deployment_id !== target.deployment_id) throw unavailable();
    return { username: login(issue.marker), api_token: issue.api_token };
  } catch (error) {
    if (error instanceof OmaError && ['LISTMONK_TARGET_CHANGED', 'LISTMONK_SETUP_REQUIRED'].includes(error.code)) throw error;
    if (error instanceof OmaError && error.code === 'LOCK_HELD') throw new OmaError('LOCK_HELD', 'Another operation holds the app manager lock', EXIT.LOCKED);
    throw unavailable(); // No raw Docker, HTTP, or validation diagnostics cross the owner boundary.
  } finally { await release?.(); }
}

// Runs in the existing pinned Listmonk tools image. The token is disclosed once by POST /api/users;
// write it to the private journal before probing or returning. Never print response bodies or cookies.
const recipe = String.raw`
import { randomUUID } from 'node:crypto';
import { open, readFile, rename, unlink } from 'node:fs/promises';
const target = JSON.parse(process.argv.at(-1));
const dir = '/run/oma-listmonk';
const file = dir + '/issuance.json';
const base = 'http://listmonk:9000';
// Every permission in Listmonk 6.2.0's permissions.json, at the operator's request: equivalent to its Super Admin.
const scopes = [
  'lists:get_all', 'lists:manage_all',
  'subscribers:get', 'subscribers:get_all', 'subscribers:manage', 'subscribers:import', 'subscribers:sql_query', 'tx:send',
  'campaigns:get', 'campaigns:get_all', 'campaigns:get_analytics', 'campaigns:manage', 'campaigns:manage_all', 'campaigns:send',
  'bounces:get', 'bounces:manage', 'webhooks:post_bounce',
  'media:get', 'media:manage',
  'templates:get', 'templates:manage',
  'users:get', 'users:manage', 'roles:get', 'roles:manage',
  'settings:get', 'settings:manage', 'settings:maintain',
];
// Connect issued this read-only role before OMA sent newsletters. Upgrade only that exact role in place.
const legacyScopes = ['campaigns:get_all'];
const setup = Symbol();
const upgrade = Symbol();
const fault = Symbol();
const watchdog = setTimeout(() => process.exit(71), 20_000);
const userName = ({marker}) => 'oma_connect_' + marker.replaceAll('-', '');
const displayName = ({marker}) => 'OMA Connect ' + marker;
const exactly = (role, expected) => Array.isArray(role?.permissions) && role.permissions.length === expected.length &&
  [...role.permissions].sort().every((permission, index) => permission === [...expected].sort()[index]);
const scoped = role => exactly(role, scopes);
const legacy = role => exactly(role, legacyScopes);
const validId = id => Number.isInteger(id) && id > 0 && id <= 2147483647;
const ownedRole = (role, issue, allowLegacy = false) => validId(role?.id) && role.id !== 1 && (!issue.role_id || role.id === issue.role_id) &&
  role.name === displayName(issue) && role.type === 'user' && (scoped(role) || (allowLegacy && legacy(role)));
// v6.2.0 clears the top-level role ID and derives password_login from the presence of a stored
// hash (including an API token hash). Creation disables password login for this API identity.
const ownedUser = (user, issue, allowLegacy = false) => validId(user?.id) && (!issue.user_id || user.id === issue.user_id) &&
  user.username === userName(issue) && user.name === displayName(issue) && user.type === 'api' &&
  user.status === 'enabled' && user.twofa_type === 'none' && user.list_role_id == null && user.list_role === null &&
  user.user_role?.id === issue.role_id && user.user_role?.name === displayName(issue) &&
  (scoped(user.user_role) || (allowLegacy && legacy(user.user_role)));

async function save(issue) {
  const next = file + '.next';
  await unlink(next).catch(err => { if (err.code !== 'ENOENT') throw err; });
  const handle = await open(next, 'wx', 0o600);
  try { await handle.writeFile(JSON.stringify(issue)); await handle.sync(); }
  finally { await handle.close(); }
  await rename(next, file);
  const parent = await open(dir, 'r');
  try { await parent.sync(); } finally { await parent.close(); }
}

async function request(path, options = {}) {
  return fetch(base + path, { ...options, redirect: 'manual', signal: AbortSignal.timeout(5000) });
}
// Bound login pages and native JSON. Never log API content, even on a malformed response.
async function text(response, limit = 8 * 1024 * 1024) {
  const reader = response.body?.getReader();
  if (!reader) throw fault;
  const decoder = new TextDecoder();
  let size = 0, result = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return result + decoder.decode();
      size += value.byteLength;
      if (size > limit) throw fault;
      result += decoder.decode(value, {stream: true});
    }
  } finally { await reader.cancel().catch(() => {}); }
}
const data = async res => {
  if (res.status !== 200 || !res.headers.get('content-type')?.startsWith('application/json')) {
    await res.body?.cancel();
    throw fault;
  }
  return JSON.parse(await text(res)).data;
};

async function verify(issue) {
  const headers = { Authorization: 'Basic ' + btoa(userName(issue) + ':' + issue.api_token) };
  const profile = await request('/api/profile', { headers });
  if (profile.status === 403) {
    if (JSON.parse(await text(profile, 1024)).message === 'invalid API credentials') return false;
    throw fault;
  }
  const user = await data(profile);
  if (ownedUser(user, issue, true) && legacy(user.user_role)) return upgrade;
  if (!ownedUser(user, issue)) throw setup;
  const campaigns = await data(await request('/api/campaigns?per_page=1&no_body=true', { headers }));
  if (!Array.isArray(campaigns?.results) || campaigns.results.length > 1 ||
      campaigns.results.some(row => !validId(row?.id) || row.body)) throw fault;
  return true;
}

const cookies = new Map();
async function ownerRequest(path, options = {}) {
  const headers = new Headers(options.headers);
  headers.set('Cookie', [...cookies].map(([key, value]) => key + '=' + value).join('; '));
  if (cookies.has('_csrf')) headers.set('X-CSRF-Token', cookies.get('_csrf'));
  const res = await request(path, { ...options, headers });
  for (const cookie of res.headers.getSetCookie()) {
    const pair = cookie.split(';', 1)[0];
    const eq = pair.indexOf('=');
    if (eq > 0) cookies.set(pair.slice(0, eq), pair.slice(eq + 1));
  }
  return res;
}
const ownerApi = async (path, method = 'GET', body) => data(await ownerRequest('/api' + path, {
  method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
}));

async function authenticateOwner() {
  const username = process.env.LISTMONK_ADMIN_USER, password = process.env.LISTMONK_ADMIN_PASSWORD;
  if (!username || !password) throw setup;
  const page = await ownerRequest('/admin/login');
  if (page.status !== 200) { await page.body?.cancel(); throw fault; }
  const html = await text(page, 128 * 1024);
  // Match the regular login form, not the first-user setup form or an SSO-only page.
  if (!html.includes('id="username"') || !html.includes('id="password"') || html.includes('name="password2"')) throw setup;
  const res = await ownerRequest('/admin/login', { method: 'POST', body: new URLSearchParams({ username, password, next: '/admin' }) });
  await res.body?.cancel();
  if (res.status >= 500 || res.status === 429) throw fault;
  // A 2FA challenge is also a 302. Do not follow it, nor attempt another auth mechanism.
  if (res.status !== 302 || res.headers.get('location') !== '/admin' || !cookies.get('session')) throw setup;
  const owner = await ownerApi('/profile');
  if (owner?.username !== username || owner?.type !== 'user' || owner?.user_role?.id !== 1 || owner?.twofa_type !== 'none') throw setup;
}

async function find(issue, allowLegacy = false) {
  const roles = await ownerApi('/roles/users');
  const users = await ownerApi('/users');
  if (!Array.isArray(roles) || !Array.isArray(users)) throw fault;
  const role = roles.find(role => role.name === displayName(issue));
  const user = users.find(user => user.username === userName(issue));
  if ((role && (!ownedRole(role, issue, allowLegacy) || users.some(other => other.id !== user?.id && other.user_role?.id === role.id))) ||
      (user && (!role || !issue.role_id || !ownedUser(user, issue, allowLegacy)))) throw setup;
  return { role, user };
}

// Keep the issued token: change only the permissions of this journal's exact read-only role.
async function upgradeRole(issue) {
  const { role, user } = await find(issue, true);
  if (!role || !user || role.id !== issue.role_id || user.id !== issue.user_id || !legacy(role)) throw setup;
  const updated = await ownerApi('/roles/users/' + role.id, 'PUT', { name: displayName(issue), permissions: scopes });
  if (!ownedRole(updated, issue)) throw fault;
}

async function ensure() {
  let issue = await readFile(file, 'utf8').then(JSON.parse, err => { if (err.code !== 'ENOENT') throw err; });
  const same = issue?.target.instance_id === target.instance_id && issue.target.deployment_id === target.deployment_id;
  const current = same && issue.api_token ? await verify(issue) : false;
  if (current === true) return;

  try {
    await authenticateOwner();
    if (current === upgrade) {
      await upgradeRole(issue);
      if (await verify(issue) !== true) throw fault;
      return;
    }
    if (!same && issue) {
      // Reused volumes may still contain the prior identity, including a read-only one. Retire only its exact native match.
      const { user, role } = await find(issue, true);
      if (user && issue.api_token && await verify(issue) === false) throw setup;
      if (user && await ownerApi('/users/' + user.id, 'DELETE') !== true) throw fault;
      if (role && await ownerApi('/roles/' + role.id, 'DELETE') !== true) throw fault;
    }
    if (!same) {
      issue = { version: 1, target, marker: randomUUID(), role_id: null, user_id: null, api_token: null };
      await save(issue);
    }
    let { role, user } = await find(issue);
    if (user) {
      // A previously issued token may have been revoked or changed by the operator. Do not take over
      // that account. Only an exact pending identity can be retired after loss of its one-time reply.
      if (issue.user_id) throw setup;
      if (await ownerApi('/users/' + user.id, 'DELETE') !== true) throw fault;
    }
    if (!role) {
      if (issue.role_id) throw setup;
      role = await ownerApi('/roles/users', 'POST', { name: displayName(issue), type: 'user', permissions: scopes });
      if (!ownedRole(role, issue)) throw setup;
    }
    issue = { ...issue, role_id: role.id, user_id: null, api_token: null };
    await save(issue);
    const created = await ownerApi('/users', 'POST', {
      username: userName(issue), name: displayName(issue), type: 'api', status: 'enabled',
      user_role_id: role.id, list_role_id: null, password_login: false,
    });
    if (!ownedUser(created, issue) || typeof created.password !== 'string' || !/^[A-Za-z0-9]{48}$/.test(created.password)) throw fault;
    issue = { ...issue, user_id: created.id, api_token: created.password };
    await save(issue);
    if (await verify(issue) !== true) throw fault;
  } finally {
    if (cookies.get('session')) await ownerRequest('/api/logout', { method: 'POST' })
      .then(res => res.body?.cancel()).catch(() => {});
  }
}

try { await ensure(); }
catch (error) { process.exitCode = error === setup ? 70 : 71; }
finally { clearTimeout(watchdog); }
`;
