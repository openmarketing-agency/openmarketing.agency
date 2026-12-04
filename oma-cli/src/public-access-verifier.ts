import { randomBytes, timingSafeEqual } from 'node:crypto';
import { Resolver } from 'node:dns/promises';
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { BlockList, createConnection, isIP } from 'node:net';
import { checkServerIdentity, connect as connectTls } from 'node:tls';

const MAX_REQUEST_BYTES = 2_048;
const MAX_RESPONSE_HEADER_BYTES = 16_384;
const TIMEOUT_MS = 5_000;
const MAX_CONCURRENT = 16;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const specialIPv4 = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.31.196.0', 24], ['192.52.193.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['192.175.48.0', 24], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const) specialIPv4.addSubnet(address, prefix, 'ipv4');
specialIPv4.addAddress('168.63.129.16', 'ipv4'); // Azure platform virtual IP

const globalIPv6 = new BlockList();
globalIPv6.addSubnet('2000::', 3, 'ipv6');
const specialIPv6 = new BlockList();
for (const [address, prefix] of [
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['2620:4f:8000::', 48],
  ['3ffe::', 16], ['3fff::', 20],
] as const) specialIPv6.addSubnet(address, prefix, 'ipv6');

function isPublicAddress(address: string): boolean {
  if (address.includes('%')) return false; // IPv6 scope identifiers are local to the verifier.
  const family = isIP(address);
  return family === 4 ? !specialIPv4.check(address, 'ipv4') :
    family === 6 && globalIPv6.check(address, 'ipv6') && !specialIPv6.check(address, 'ipv6');
}

function hostnameOf(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, '');
}

async function resolvePublicHostname(hostname: string, signal: AbortSignal): Promise<string[]> {
  signal.throwIfAborted();
  const resolver = new Resolver({ timeout: 1_500, tries: 1 });
  const cancel = () => resolver.cancel();
  signal.addEventListener('abort', cancel, { once: true });
  const fqdn = hostname.endsWith('.') ? hostname : `${hostname}.`;
  const emptyIfAbsent = (error: NodeJS.ErrnoException): string[] => {
    if (error.code === 'ENODATA' || error.code === 'ENOTFOUND') return [];
    throw error;
  };
  try {
    const answers = await Promise.allSettled([
      resolver.resolve4(fqdn).catch(emptyIfAbsent), resolver.resolve6(fqdn).catch(emptyIfAbsent),
    ]);
    return answers.flatMap((answer) => {
      if (answer.status === 'rejected') throw answer.reason;
      return answer.value;
    });
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

type ProbeResponse = { status: number; identity?: string; location?: string };

function parseResponseHead(header: string): ProbeResponse {
  const [statusLine, ...lines] = header.split('\r\n');
  const status = /^HTTP\/1\.[01] ([1-5][0-9]{2})(?: [\t\x20-\x7e\x80-\xff]*)?$/.exec(statusLine);
  if (!status) throw new Error('invalid upstream status line');
  const result: ProbeResponse = { status: Number(status[1]) };
  const seen = new Set<string>();
  for (const line of lines) {
    const field = /^([!#$%&'*+.^_`|~0-9A-Za-z-]+):([\t\x20-\x7e\x80-\xff]*)$/.exec(line);
    if (!field) throw new Error('invalid upstream header');
    const name = field[1].toLowerCase();
    if (name !== 'x-oma-public-identity' && name !== 'location') continue;
    const key = name === 'location' ? 'location' : 'identity';
    result[key] = seen.has(name) ? undefined : field[2].replace(/^[\t ]+|[\t ]+$/g, '');
    seen.add(name);
  }
  return result;
}

// Dial a literal IP, never the URL hostname. Host and certificate verification still
// use the original URL; the socket is single-use and stops reading at the final headers.
export function probePinnedOrigin(
  url: URL,
  address: string,
  signal: AbortSignal,
  trust?: { ca: string },
): Promise<ProbeResponse> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const family = isIP(address);
    if (!family) throw new Error('upstream address is not an IP literal');
    const hostname = hostnameOf(url);
    const https = url.protocol === 'https:';
    const port = url.port ? Number(url.port) : https ? 443 : 80;
    const options = { host: address, port, family };
    const tlsSocket = https ? connectTls({
      ...options,
      // SNI omits the DNS root dot; the HTTP Host still preserves the configured origin.
      servername: isIP(hostname) ? undefined : hostname.replace(/\.$/, ''),
      rejectUnauthorized: true,
      ca: trust?.ca,
    }) : undefined;
    const socket = tlsSocket ?? createConnection(options);

    const header = Buffer.alloc(MAX_RESPONSE_HEADER_BYTES);
    let length = 0;
    let start = 0;
    let scanFrom = 0;
    let finished = false;
    const finish = (result: Error | ProbeResponse) => {
      if (finished) return;
      finished = true;
      signal.removeEventListener('abort', abort);
      socket.destroy();
      if (result instanceof Error) reject(result);
      else resolve(result);
    };
    const abort = () => finish(new Error('upstream deadline exceeded'));
    signal.addEventListener('abort', abort, { once: true });
    socket.once('error', (error) => finish(error));
    socket.once('close', () => finish(new Error('upstream closed before completing headers')));
    socket.once(https ? 'secureConnect' : 'connect', () => {
      if (tlsSocket) {
        // Verify the URL hostname explicitly, including IP SANs (which do not use SNI).
        const peer = tlsSocket.getPeerCertificate();
        if (!tlsSocket.authorized || !peer?.raw) return finish(new Error('untrusted upstream TLS'));
        const error = checkServerIdentity(hostname, peer);
        if (error) return finish(error);
      }
      socket.write(`GET ${url.pathname}${url.search} HTTP/1.1\r\nHost: ${url.host}\r\n` +
        'Cache-Control: no-cache, no-store\r\nPragma: no-cache\r\nConnection: close\r\n\r\n');
    });
    socket.on('data', (chunk: Buffer) => {
      try {
        length += chunk.copy(header, length, 0, Math.min(chunk.length, header.length - length));
        const received = header.subarray(0, length);
        for (let end = received.indexOf('\r\n\r\n', scanFrom); end !== -1;
          end = received.indexOf('\r\n\r\n', start)) {
          const response = parseResponseHead(received.toString('latin1', start, end));
          if (response.status >= 200 || response.status === 101) return finish(response);
          start = end + 4;
        }
        scanFrom = Math.max(start, length - 3);
        if (length === header.length) finish(new Error('upstream headers too large'));
      } catch (error) {
        finish(error instanceof Error ? error : new Error('upstream response failed'));
      }
    });
  });
}

function isHex(value: unknown, length: number): value is string {
  return typeof value === 'string' && value.length === length && !/[^a-f0-9]/.test(value);
}

async function readCheck(request: Request, signal: AbortSignal) {
  const reader = request.body?.getReader();
  if (!reader) throw new Error('missing body');
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    signal.throwIfAborted();
    const buffer = new Uint8Array(MAX_REQUEST_BYTES);
    let length = 0;
    for (;;) {
      const part = await reader.read();
      signal.throwIfAborted();
      if (part.done) break;
      if (part.value.length > buffer.length - length) throw new Error('body too large');
      buffer.set(part.value, length);
      length += part.value.length;
    }
    const json = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length));
    const value: unknown = JSON.parse(json);
    if (typeof value !== 'object' || value === null || Array.isArray(value) || Object.keys(value).length !== 3 ||
      !('origin' in value) || typeof value.origin !== 'string' ||
      !('kind' in value) || (value.kind !== 'console' && value.kind !== 'app') ||
      !('nonce' in value) || !isHex(value.nonce, 32)) throw new Error('invalid check');
    // The three string keys and three string values account for every JSON string.
    // Any duplicate key ignored by JSON.parse would add at least one more token.
    if (json.match(/"(?:[^"\\]|\\[\s\S])*"/g)?.length !== 6) throw new Error('duplicate check field');
    const url = new URL(value.origin);
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.origin !== value.origin || url.port === '0') {
      throw new Error('invalid origin');
    }
    url.pathname = value.kind === 'console' ? '/health/ready' : '/';
    url.searchParams.set('_oma_verify', randomBytes(16).toString('hex'));
    return { target: url, kind: value.kind, nonce: value.nonce };
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}

type Dependencies = {
  resolve?: (hostname: string, signal: AbortSignal) => Promise<string[]>;
  probe?: (target: URL, address: string, signal: AbortSignal) => Promise<ProbeResponse>;
  maxConcurrent?: number;
  timeoutMs?: number;
};

function respond(status: number, headers: Record<string, string> = {}): Response {
  return new Response(null, { status, headers: { ...headers, 'Cache-Control': 'no-store' } });
}

export function createPublicAccessVerifier(token: string, dependencies: Dependencies = {}) {
  if (!isHex(token, 64)) throw new Error('invalid verifier token');
  const secret = Buffer.from(token, 'hex');
  const resolve = dependencies.resolve ?? resolvePublicHostname;
  const probe = dependencies.probe ?? probePinnedOrigin;
  let active = 0;

  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (url.pathname !== '/v1/check' || url.search) return respond(404);
    if (request.method !== 'POST') return respond(405, { Allow: 'POST' });
    const authorization = request.headers.get('authorization');
    const supplied = authorization?.match(/^Bearer ([a-f0-9]{64})$/i)?.[1];
    if (!isHex(supplied, 64) || !timingSafeEqual(secret, Buffer.from(supplied, 'hex'))) {
      return respond(401, { 'WWW-Authenticate': 'Bearer' });
    }
    if (active >= (dependencies.maxConcurrent ?? MAX_CONCURRENT)) return respond(429);

    active++;
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(dependencies.timeoutMs ?? TIMEOUT_MS)]);
    try {
      let check: Awaited<ReturnType<typeof readCheck>>;
      try {
        check = await readCheck(request, signal);
      } catch {
        return respond(signal.aborted ? 504 : 400);
      }
      const { target, kind, nonce } = check;
      const hostname = hostnameOf(target);
      const addresses = isIP(hostname) ? [hostname] : await resolve(hostname, signal);
      signal.throwIfAborted();
      if (!addresses.length || addresses.some((address) => !isPublicAddress(address))) return respond(502);
      // One approved address and one request; do not retry, follow redirects, or use a proxy.
      const { status, identity, location } = await probe(target, addresses[0], signal);
      signal.throwIfAborted();
      if (!isHex(identity, 64)) return respond(502);
      const suitable = kind === 'console' ? status === 200 :
        (status >= 200 && status < 300) ||
        (REDIRECT_STATUSES.has(status) && !!location && new URL(location, target).origin === target.origin);
      if (!suitable) return respond(502);
      return Response.json({ nonce, identity }, { headers: { 'Cache-Control': 'no-store' } });
    } catch {
      return respond(signal.aborted ? 504 : 502);
    } finally {
      active--;
    }
  };
}

function readTokenFile(path: string): string {
  const file = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(file);
    if (!stat.isFile() || stat.size < 64 || stat.size > 65) throw new Error('invalid verifier token file');
    const buffer = Buffer.alloc(66);
    let length = 0;
    while (length < buffer.length) {
      const read = readSync(file, buffer, length, buffer.length - length, null);
      if (!read) break;
      length += read;
    }
    const token = buffer.toString('latin1', 0, length).replace(/\n$/, '');
    if (!isHex(token, 64)) throw new Error('invalid verifier token file');
    return token;
  } finally {
    closeSync(file);
  }
}

if (import.meta.main) {
  const tokenFile = process.env.OMA_PUBLIC_VERIFIER_TOKEN_FILE;
  if (!tokenFile) throw new Error('OMA_PUBLIC_VERIFIER_TOKEN_FILE is required');
  const port = process.env.OMA_PUBLIC_VERIFIER_PORT ?? '8787';
  if (!/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65_535) {
    throw new Error('invalid OMA_PUBLIC_VERIFIER_PORT');
  }
  Bun.serve({
    hostname: '127.0.0.1',
    port: Number(port),
    idleTimeout: 5,
    maxRequestBodySize: MAX_REQUEST_BYTES,
    fetch: createPublicAccessVerifier(readTokenFile(tokenFile)),
  });
}
