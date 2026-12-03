import { randomUUID } from 'node:crypto';
import { closeSync, constants, fchmodSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readSync, renameSync, unlinkSync, writeFileSync, type Stats } from 'node:fs';
import { dirname, join } from 'node:path';

const tokenLimit = 16_384;
const responseLimit = 64 * 1024;
const requestTimeoutMs = 15_000;
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const installationIdPattern = /^[A-Za-z0-9_-]{1,128}$/;
const keyPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const bearerPattern = /^[A-Za-z0-9._~+/-]+=*$/;
const connectorPattern = /^[A-Za-z0-9_+/=-]+$/;
type Enrollment = { installationId: string; provisioningUrl: string };
type Credentials = { installationToken: string; connectorToken: string };
type Attempt = Enrollment & { key: string; credentials?: Credentials };

const unsafe = () => new Error('Unsafe or invalid OMA hosting enrollment state.');
const malformed = () => new Error('Invalid hosting provisioning response.');
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';
const exists = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'EEXIST';
const owner = (info: Stats) => info.uid === process.geteuid?.();
const validId = (value: unknown): value is string => typeof value === 'string' && installationIdPattern.test(value);
const validToken = (value: unknown, pattern: RegExp): value is string =>
  typeof value === 'string' && value.length <= tokenLimit && pattern.test(value);

// The trusted, operator-supplied origin is the sole destination for provisioning credentials.
function origin(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 2048 || !/^https:\/\/[a-z0-9.:[\]-]+\/?$/i.test(value)) return;
  const url = URL.parse(value);
  if (url?.protocol === 'https:' && url.hostname && url.pathname === '/') return url.origin;
}

function fields(value: unknown, keys: string[]): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function parseIdentity(value: Record<string, unknown>): Enrollment {
  if (!validId(value.installationId)
    || typeof value.provisioningUrl !== 'string' || origin(value.provisioningUrl) !== value.provisioningUrl) throw unsafe();
  return { installationId: value.installationId, provisioningUrl: value.provisioningUrl };
}

function parseCredentials(value: Record<string, unknown>): Credentials | undefined {
  if (validToken(value.installationToken, bearerPattern) && validToken(value.connectorToken, connectorPattern)) {
    return { installationToken: value.installationToken, connectorToken: value.connectorToken };
  }
}

function local<T>(operation: () => T): T {
  try { return operation(); } catch { throw unsafe(); }
}

function directory(path: string, privateMode: boolean, create = false) {
  if (create) {
    try { mkdirSync(path, { mode: 0o700 }); } catch (error) { if (!exists(error)) throw error; }
  }
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) return false;
  if (!info.isDirectory() || !owner(info) || (privateMode ? (info.mode & 0o7777) !== 0o700 : (info.mode & 0o022))) throw unsafe();
  if (create) syncDirectory(dirname(path));
  return true;
}

function readPrivate(path: string, limit: number): string | undefined {
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) { if (missing(error)) return; throw error; }
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || !owner(info) || info.nlink !== 1 || (info.mode & 0o7777) !== 0o600
      || info.size < 1 || info.size > limit) throw unsafe();
    const buffer = Buffer.alloc(info.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const bytes = readSync(fd, buffer, offset, buffer.length - offset, null);
      if (bytes === 0) break;
      offset += bytes;
    }
    if (offset !== info.size) throw unsafe();
    return decoder.decode(buffer.subarray(0, offset));
  } finally { closeSync(fd); }
}

function syncDirectory(path: string) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function atomicWrite(path: string, data: string) {
  const stage = `${path}.next`;
  try { unlinkSync(stage); } catch (error) { if (!missing(error)) throw error; }
  const fd = openSync(stage, constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW | constants.O_WRONLY, 0o600);
  try {
    try { fchmodSync(fd, 0o600); writeFileSync(fd, data); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(stage, path);
    syncDirectory(dirname(path));
  } finally {
    try { unlinkSync(stage); } catch (error) { if (!missing(error)) throw error; }
  }
}

const statePaths = (oma: string) => {
  const cloud = join(oma, 'cloud');
  const tunnel = join(oma, 'managed-tunnel');
  return { cloud, tunnel, marker: join(cloud, 'enrollment.json'), attempt: join(cloud, 'enrollment-pending.json'),
    installation: join(cloud, 'installation-token'), connector: join(tunnel, 'connector-token') };
};
type Paths = ReturnType<typeof statePaths>;

function readMarker(paths: Paths): Enrollment | undefined {
  const raw = readPrivate(paths.marker, responseLimit);
  if (raw === undefined) return;
  const value: unknown = JSON.parse(raw);
  if (!fields(value, ['installationId', 'provisioningUrl'])) throw unsafe();
  return parseIdentity(value);
}

function readAttempt(paths: Paths): Attempt | undefined {
  const raw = readPrivate(paths.attempt, responseLimit);
  if (raw === undefined) return;
  const value: unknown = JSON.parse(raw);
  const ready = fields(value, ['installationId', 'provisioningUrl', 'key', 'credentials']);
  if (!ready && !fields(value, ['installationId', 'provisioningUrl', 'key'])) throw unsafe();
  if (typeof value.key !== 'string' || !keyPattern.test(value.key)) throw unsafe();
  const attempt = { ...parseIdentity(value), key: value.key };
  if (!ready) return attempt;
  const credentials = fields(value.credentials, ['installationToken', 'connectorToken']) && parseCredentials(value.credentials);
  if (!credentials) throw unsafe();
  return { ...attempt, credentials };
}

function requireIdentity(current: Enrollment, expected: Enrollment) {
  if (current.installationId !== expected.installationId || current.provisioningUrl !== expected.provisioningUrl) {
    throw new Error('This OMA host is pinned to a different hosting enrollment.');
  }
}

function completeCommit(paths: Paths, enrollment: Enrollment, credentials: Credentials) {
  const installation = readPrivate(paths.installation, tokenLimit);
  const connector = readPrivate(paths.connector, tokenLimit);
  if ((installation !== undefined && installation !== credentials.installationToken)
    || (connector !== undefined && connector !== credentials.connectorToken)) throw unsafe();
  if (installation === undefined) atomicWrite(paths.installation, credentials.installationToken);
  if (connector === undefined) atomicWrite(paths.connector, credentials.connectorToken);
  // Sync both directories even if replaying; the previous writer may have stopped after rename.
  syncDirectory(paths.cloud);
  syncDirectory(paths.tunnel);
  // Publish the marker last, so readers never use partially committed credentials.
  atomicWrite(paths.marker, JSON.stringify(enrollment));
  unlinkSync(paths.attempt);
  syncDirectory(paths.cloud);
}

export function readHostingEnrollment(oma: string): Enrollment | undefined {
  return local(() => {
    const paths = statePaths(oma);
    if (!directory(oma, false) || !directory(paths.cloud, true)) return;
    return readMarker(paths);
  });
}

export function readHostingConnectorToken(oma: string): string {
  if (!readHostingEnrollment(oma)) throw new Error('OMA hosting enrollment is required.');
  return local(() => {
    const { tunnel, connector } = statePaths(oma);
    const token = directory(tunnel, true) && readPrivate(connector, tokenLimit);
    if (!validToken(token, connectorPattern)) throw unsafe();
    return token;
  });
}

async function post(url: string, token: string, body: unknown, transport: typeof fetch, key?: string): Promise<unknown> {
  let json: string;
  try {
    json = JSON.stringify(body);
    if (json === undefined) throw new Error();
  } catch { throw new Error('Invalid hosting provisioning request body.'); }
  let response: Response;
  try {
    response = await transport(url, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(requestTimeoutMs),
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Content-Type': 'application/json',
        ...(key ? { 'Idempotency-Key': key } : {}) },
      body: json,
    });
  } catch { throw new Error('Hosting provisioning request failed or timed out; retry.'); }
  if (response.redirected || !response.ok) {
    void response.body?.cancel().catch(() => {});
    throw new Error('Hosting provisioning request was refused.');
  }
  const declaredSize = response.headers.get('content-length');
  if (declaredSize && /^\d+$/.test(declaredSize) && Number(declaredSize) > responseLimit) {
    void response.body?.cancel().catch(() => {});
    throw malformed();
  }
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    reader = response.body?.getReader();
    if (!reader) throw malformed();
    const buffer = Buffer.alloc(responseLimit);
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.byteLength > responseLimit) throw malformed();
      buffer.set(value, size);
      size += value.byteLength;
    }
    return JSON.parse(decoder.decode(buffer.subarray(0, size)));
  } catch {
    void reader?.cancel().catch(() => {});
    throw malformed();
  } finally { reader?.releaseLock(); }
}

/** Use the trusted installation path and hold the host tunnel operation lock across connector mutations. */
export async function enrollHosting(oma: string, provisioningUrl: string, installationId: string, token: string, transport: typeof fetch = fetch): Promise<Enrollment> {
  const selectedOrigin = origin(provisioningUrl);
  if (!selectedOrigin) throw new Error('Hosting provisioning requires an HTTPS origin.');
  if (!validId(installationId)) throw new Error('Invalid hosting installation ID.');
  const paths = statePaths(oma);
  const enrollment = { installationId, provisioningUrl: selectedOrigin };
  const { committed, attempt } = local(() => {
    if (!directory(oma, false)) throw unsafe();
    if (!directory(paths.cloud, true)) return {};
    return { committed: readMarker(paths), attempt: readAttempt(paths) };
  });
  if (committed) requireIdentity(committed, enrollment);
  if (attempt) requireIdentity(attempt, enrollment);
  if (committed) {
    local(() => {
      if (!directory(paths.tunnel, true)) throw unsafe();
      const installation = readPrivate(paths.installation, tokenLimit);
      const connector = readPrivate(paths.connector, tokenLimit);
      if (!validToken(installation, bearerPattern) || !validToken(connector, connectorPattern)) throw unsafe();
      if (attempt) {
        if (attempt.credentials?.installationToken !== installation || attempt.credentials?.connectorToken !== connector) throw unsafe();
        // The previous invocation may have stopped after publishing the marker but before cleanup.
        syncDirectory(paths.cloud);
        unlinkSync(paths.attempt);
        syncDirectory(paths.cloud);
      }
    });
    return committed;
  }
  if (attempt?.credentials) {
    const saved = attempt.credentials;
    local(() => {
      if (!directory(paths.tunnel, true)) throw unsafe();
      completeCommit(paths, enrollment, saved);
    });
    return enrollment;
  }
  if (!validToken(token, bearerPattern)) throw new Error('Invalid hosting bootstrap token.');
  const key = attempt?.key ?? randomUUID();
  local(() => {
    directory(paths.cloud, true, true);
    directory(paths.tunnel, true, true);
    // Never adopt or overwrite a token not tied to a validated local attempt.
    if (readPrivate(paths.installation, tokenLimit) !== undefined || readPrivate(paths.connector, tokenLimit) !== undefined) throw unsafe();
    if (!attempt) atomicWrite(paths.attempt, JSON.stringify({ ...enrollment, key }));
    else syncDirectory(paths.cloud);
  });
  const reply = await post(`${selectedOrigin}/v1/installations/${installationId}/enroll`, token, { installationId }, transport, key);
  const credentials = fields(reply, ['installationId', 'installationToken', 'connectorToken']) && reply.installationId === installationId && parseCredentials(reply);
  if (!credentials) throw malformed();
  local(() => {
    if (!directory(oma, false) || !directory(paths.cloud, true) || !directory(paths.tunnel, true)) throw unsafe();
    const pending = readAttempt(paths);
    if (!pending || pending.key !== key || pending.credentials || readMarker(paths)) throw unsafe();
    requireIdentity(pending, enrollment);
    // Journal the validated response so an interrupted local commit needs no second POST.
    atomicWrite(paths.attempt, JSON.stringify({ ...enrollment, key, credentials }));
    completeCommit(paths, enrollment, credentials);
  });
  return enrollment;
}

export type HostingProvisionAction = 'prepare-console' | 'activate-console' | 'activate-apps';
export async function hostingRequest(oma: string, action: HostingProvisionAction, body: unknown, transport: typeof fetch = fetch): Promise<unknown> {
  const path = action === 'prepare-console' ? 'console/prepare' : action === 'activate-console' ? 'console/activate'
    : action === 'activate-apps' ? 'apps/activate' : undefined;
  if (!path) throw new Error('Invalid hosting provisioning action.');
  const enrollment = readHostingEnrollment(oma);
  if (!enrollment) throw new Error('OMA hosting enrollment is required.');
  const token = local(() => {
    const saved = readPrivate(statePaths(oma).installation, tokenLimit);
    if (!validToken(saved, bearerPattern)) throw unsafe();
    return saved;
  });
  const { provisioningUrl, installationId } = enrollment;
  return post(`${provisioningUrl}/v1/installations/${installationId}/${path}`, token, body, transport);
}
