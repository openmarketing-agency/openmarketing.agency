import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { parseDocument, stringify } from 'yaml';
import { z } from 'zod';
import { consoleOrigin, publicHttpConsoleOrigin } from './native-console-origin';

export const operatorConfigName = 'config.yaml';
export const operatorHostingMode = z.enum(['local', 'direct', 'external', 'tunnel', 'public-http']);
const maxSize = 64 * 1024;
const port = z.number().int().min(1).max(65535);
const nativePort = port.min(1024).optional();
const isOrigin = (value: string) => {
  try { consoleOrigin(value); return true; } catch { return false; }
};
const isPeer = (value: string) => {
  const [address, mask, ...extra] = value.split('/'), family = isIP(address);
  return !!family && !extra.length && (mask === undefined || /^[1-9][0-9]{0,2}$/.test(mask) && Number(mask) <= (family === 4 ? 32 : 128));
};
const schema = z.strictObject({
  console: z.strictObject({ url: z.string().refine(isOrigin).optional(), cookieSecure: z.boolean().optional(),
    registrationEnabled: z.boolean().optional(), platformManaged: z.boolean().optional(),
    docsEnabled: z.boolean().optional(), corsOrigins: z.array(z.string().refine(isOrigin)).optional() }).optional(),
  ingress: z.strictObject({ mode: operatorHostingMode.optional(),
    bindAddress: z.string().refine(value => isIP(value) === 4).optional(), httpPort: port.optional(), httpsPort: port.optional(),
    privatePort: port.optional(), acmeEmail: z.string().trim().pipe(z.email()).optional(),
    trustedProxyIps: z.array(z.string().refine(isPeer)).optional() }).optional(),
  hosting: z.strictObject({ trustedProvisioningUrl: z.string().max(2048).refine(value =>
    /^https:\/\/[a-z0-9.:[\]-]+\/?$/i.test(value) && URL.parse(value)?.protocol === 'https:').optional() }).optional(),
  maintenance: z.strictObject({ incidentMonitoring: z.boolean().optional() }).optional(),
  ports: z.strictObject({ gateway: nativePort, workspace: nativePort, dashboard: nativePort, console: nativePort,
    consoleBackend: nativePort, camofox: nativePort, appManager: nativePort }).optional(),
}).superRefine(({ console, ingress }, ctx) => {
  const issue = (path: string[], message: string) => ctx.addIssue({ code: 'custom', path, message });
  const mode = ingress?.mode ?? 'local';
  const https = console?.url && URL.parse(console.url)?.protocol === 'https:';
  if (console?.platformManaged && (mode !== 'tunnel' || !https || console.registrationEnabled !== false)) {
    issue(['console', 'platformManaged'], 'A provisioned Console requires managed tunnel HTTPS with registration disabled.');
  }
  if ((mode === 'tunnel' || mode === 'direct') && !https) issue(['console', 'url'], 'Use a public HTTPS origin.');
  if (https && console?.cookieSecure === false) issue(['console', 'cookieSecure'], 'Secure cookies are required for HTTPS.');
  if (mode === 'direct' && !ingress?.acmeEmail) issue(['ingress', 'acmeEmail'], 'An ACME email is required for direct HTTPS.');
  if (ingress?.acmeEmail && mode !== 'direct') issue(['ingress', 'acmeEmail'], 'Only direct HTTPS uses an ACME email.');
  if (ingress?.trustedProxyIps?.length && mode !== 'external') issue(['ingress', 'trustedProxyIps'], 'Only external ingress accepts configured proxy addresses.');
  if (https && mode === 'external' && !ingress?.trustedProxyIps?.length) issue(['ingress', 'trustedProxyIps'], 'List exact proxy IPs or specific CIDRs for external HTTPS.');
  if (mode === 'public-http') {
    try { publicHttpConsoleOrigin(console?.url ?? ''); }
    catch { issue(['console', 'url'], 'Public HTTP requires a non-loopback IPv4 HTTP origin.'); }
    if (console?.registrationEnabled !== false || console.cookieSecure === true) {
      issue(['console'], 'Public HTTP requires closed registration and cannot use secure cookies.');
    }
    if (ingress?.bindAddress !== undefined || ingress?.httpPort !== undefined) {
      issue(['ingress'], 'Public HTTP derives its public listener from the Console URL and keeps the shared listener private.');
    }
  }
  if ((mode === 'local' || mode === 'tunnel') && ingress?.bindAddress && ingress.bindAddress !== '127.0.0.1') {
    issue(['ingress', 'bindAddress'], 'Local and managed tunnel modes require loopback.');
  }
});
export type OperatorConfig = z.infer<typeof schema>;

function validate(value: unknown): OperatorConfig {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const where = issue.path.length ? ` (${issue.path.join('.')})` : '';
  // Don't echo unknown keys or source values: invalid operator input could contain a secret.
  const reason = issue.code === 'custom' ? issue.message : issue.code === 'unrecognized_keys' ? 'Unknown setting.' : 'Invalid setting value.';
  throw new Error(`Invalid .oma/config.yaml${where}: ${reason}`);
}

export function parseOperatorConfig(source: string): OperatorConfig {
  let value: unknown;
  try {
    const doc = parseDocument(source, { uniqueKeys: true, stringKeys: true });
    if (doc.errors.length || doc.warnings.length) throw new Error();
    value = doc.contents == null ? {} : doc.toJS({ maxAliasCount: 0 });
  } catch { throw new Error('Invalid .oma/config.yaml: expected one YAML mapping without aliases or duplicate keys.'); }
  return validate(value);
}

export function serializeOperatorConfig(config: OperatorConfig): string {
  const source = stringify(validate(config));
  if (Buffer.byteLength(source) > maxSize) throw new Error('.oma/config.yaml exceeds the supported size.');
  return source;
}

export function readOperatorConfigSource(oma: string): string {
  const directory = lstatSync(oma, { throwIfNoEntry: false });
  if (!directory) return '';
  if (!directory.isDirectory() || directory.uid !== process.geteuid?.() || directory.mode & 0o022) {
    throw new Error('Unsafe parent directory for .oma/config.yaml.');
  }
  let fd: number;
  try { fd = openSync(join(oma, operatorConfigName), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw new Error('Cannot open .oma/config.yaml as a regular file.');
  }
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.uid !== process.geteuid?.() || info.nlink !== 1 || info.mode & 0o022 || info.size > maxSize) {
      throw new Error('Unsafe .oma/config.yaml: use an operator-owned regular file writable only by its owner.');
    }
    const input = Buffer.alloc(info.size + 1);
    const length = readSync(fd, input, 0, input.length, 0);
    if (length !== info.size) throw new Error('.oma/config.yaml changed while it was read.');
    return input.toString('utf8', 0, length);
  } finally { closeSync(fd); }
}

export const readOperatorConfig = (oma: string) => parseOperatorConfig(readOperatorConfigSource(oma));

/** Called under the installation operation lock. Never overwrite an operator's choices. */
export function initializeOperatorConfig(oma: string) {
  const file = join(oma, operatorConfigName);
  if (!lstatSync(file, { throwIfNoEntry: false })) writeFileSync(file, '# OMA operator settings\n{}\n', { flag: 'wx', mode: 0o600 });
}
