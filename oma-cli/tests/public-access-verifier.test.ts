import { expect, test } from 'bun:test';
import { createServer } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import { createPublicAccessVerifier, probePinnedOrigin } from '../src/public-access-verifier';

const token = 'a'.repeat(64);
const nonce = 'b'.repeat(32);
const identity = 'c'.repeat(64);

function check(origin: string, kind = 'console', authorization = `Bearer ${token}`) {
  return new Request('http://127.0.0.1/v1/check', {
    method: 'POST',
    headers: { authorization, 'content-type': 'application/json', cookie: 'client=secret' },
    body: JSON.stringify({ origin, kind, nonce }),
  });
}

test('an authenticated console check uses a pinned connection and returns the observed identity', async () => {
  let seen: { url?: string; host?: string; cache?: string; cookie?: string; authorization?: string } = {};
  const fixture = createServer((request, response) => {
    seen = {
      url: request.url,
      host: request.headers.host,
      cache: request.headers['cache-control'],
      cookie: request.headers.cookie,
      authorization: request.headers.authorization,
    };
    response.writeHead(200, { 'X-OMA-Public-Identity': identity });
    response.end();
  });
  await new Promise<void>((resolve) => fixture.listen(0, '127.0.0.1', resolve));
  try {
    const listening = fixture.address();
    if (!listening || typeof listening === 'string') throw new Error('expected a TCP fixture');
    const origin = `http://public-fixture.example:${listening.port}`;
    const handler = createPublicAccessVerifier(token, {
      resolve: async (hostname) => {
        expect(hostname).toBe('public-fixture.example');
        return ['93.184.216.34'];
      },
      probe: (target, address, signal) => {
        expect(address).toBe('93.184.216.34');
        // Bridge the approved address to a real loopback socket; no public traffic is used.
        return probePinnedOrigin(target, '127.0.0.1', signal);
      },
    });
    const result = await handler(check(origin));
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ nonce, identity });
    expect(seen.host).toBe(`public-fixture.example:${listening.port}`);
    expect(seen.cache).toBe('no-cache, no-store');
    expect(seen.cookie).toBeUndefined();
    expect(seen.authorization).toBeUndefined();
    expect(seen.url).toMatch(/^\/health\/ready\?_oma_verify=[a-f0-9]{32}$/);
    expect(seen.url).not.toContain(nonce);
  } finally {
    await new Promise<void>((resolve, reject) => fixture.close((error) => error ? reject(error) : resolve()));
  }
});

function rawCheck(body: string, authorization = `Bearer ${token}`) {
  return new Request('http://127.0.0.1/v1/check', { method: 'POST', headers: { authorization }, body });
}

test('non-exact checks fail before DNS or transport, including duplicate JSON fields', async () => {
  const origins: string[] = ['http://host.test/', 'http://host.test:80', 'https://HOST.test',
    'https://user:password@host.test', 'https://host.test?query', 'https://host.test#hash',
    'https://host.test/path', 'https://host.test:0', 'ftp://host.test'];
  const handler = createPublicAccessVerifier(token, {
    resolve: async () => { throw new Error('should not resolve rejected input'); },
  });
  expect((await handler(check('https://host.test', 'app', `Bearer ${'f'.repeat(64)}`))).status).toBe(401);
  for (const origin of origins) expect((await handler(check(origin))).status).toBe(400);
  for (const invalidBody of [
    `{"origin":"https://host.test","kind":"console","nonce":"${nonce}","extra":false}`,
    `{"origin":"https://host.test","kind":"console","\\u006kind":"app","nonce":"${nonce}"}`,
    `{"origin":"https://host.test","kind":"console","\\u006bind":"app","nonce":"${nonce}"}`,
    JSON.stringify({ origin: 'https://host.test', kind: 'console', nonce: 'B'.repeat(32) }),
    JSON.stringify({ origin: 'https://host.test', kind: 'console', nonce: `${nonce}\n` }),
    `${' '.repeat(2_048)}{}`,
  ]) expect((await handler(rawCheck(invalidBody))).status).toBe(400);
});

test('private or special addresses, including mixed DNS answers, never reach the transport', async () => {
  let probes = 0;
  const handler = createPublicAccessVerifier(token, {
    resolve: async () => ['93.184.216.34', '127.0.0.1'],
    probe: async () => { probes++; return { status: 200, identity }; },
  });
  for (const host of ['0.0.0.0', '10.1.2.3', '100.100.100.200', '127.0.0.1', '168.63.129.16',
    '169.254.169.254', '172.31.0.1', '192.168.1.1', '192.0.2.1', '198.18.0.1', '224.0.0.1',
    '255.255.255.255', '[::]', '[::1]', '[::ffff:7f00:1]', '[64:ff9b::a00:1]', '[100::1]',
    '[fc00::1]', '[fe80::1]', '[ff02::1]', '[2001:db8::1]', '[2002:7f00:1::]', '[3fff::1]', 'mixed.test']) {
    expect((await handler(check(`http://${host}:8080`))).status).toBe(502);
  }
  expect(probes).toBe(0);
});

test('globally routable IPv6 literals are pinned without DNS', async () => {
  const handler = createPublicAccessVerifier(token, {
    resolve: async () => { throw new Error('should not look up a literal'); },
    probe: async (url, address) => {
      expect(address).toBe('2606:4700::1111');
      expect(url.host).toBe('[2606:4700::1111]:8443');
      return { status: 204, identity };
    },
  });
  expect((await handler(check('https://[2606:4700::1111]:8443', 'app'))).status).toBe(200);
});

test('app redirects are assessed from headers without following any destination', async () => {
  const requests: string[] = [];
  let location = '/must-not-visit';
  let status = 302;
  const fixture = createServer((request, response) => {
    requests.push(request.url ?? '');
    response.writeHead(status, { 'X-OMA-Public-Identity': identity, Location: location });
    response.end();
  });
  await new Promise<void>((resolve) => fixture.listen(0, '127.0.0.1', resolve));
  try {
    const listening = fixture.address();
    if (!listening || typeof listening === 'string') throw new Error('expected a TCP fixture');
    const origin = `http://app-fixture.example:${listening.port}`;
    const handler = createPublicAccessVerifier(token, {
      resolve: async () => ['93.184.216.34'],
      probe: (target, _address, signal) => probePinnedOrigin(target, '127.0.0.1', signal),
    });
    expect((await handler(check(origin, 'app'))).status).toBe(200);
    expect((await handler(check(origin, 'console'))).status).toBe(502);
    status = 300;
    expect((await handler(check(origin, 'app'))).status).toBe(502);
    status = 308;
    location = `http://127.0.0.1:${listening.port}/must-not-visit`;
    expect((await handler(check(origin, 'app'))).status).toBe(502);
    expect(requests.map((url) => url.split('?')[0])).toEqual(['/', '/health/ready', '/', '/']);
  } finally {
    await new Promise<void>((resolve, reject) => fixture.close((error) => error ? reject(error) : resolve()));
  }
});

test('a stalled upstream is timed out and closes before the verifier accepts more work', async () => {
  const { promise: received, resolve: receivedRequest } = Promise.withResolvers<void>();
  const { promise: closed, resolve: closedSocket } = Promise.withResolvers<void>();
  const fixture = createTcpServer((socket) => {
    socket.once('data', () => receivedRequest());
    socket.once('close', () => closedSocket());
  });
  await new Promise<void>((resolve) => fixture.listen(0, '127.0.0.1', resolve));
  try {
    const listening = fixture.address();
    if (!listening || typeof listening === 'string') throw new Error('expected a TCP fixture');
    const origin = `http://app-fixture.example:${listening.port}`;
    const handler = createPublicAccessVerifier(token, {
      maxConcurrent: 1,
      timeoutMs: 250,
      resolve: async () => ['93.184.216.34'],
      probe: (target, _address, signal) => probePinnedOrigin(target, '127.0.0.1', signal),
    });
    const first = handler(check(origin));
    await received;
    expect((await handler(check(origin))).status).toBe(429);
    expect((await first).status).toBe(504);
    await closed;
    expect((await handler(check('http://127.0.0.1'))).status).toBe(502);
  } finally {
    await new Promise<void>((resolve, reject) => fixture.close((error) => error ? reject(error) : resolve()));
  }
});
