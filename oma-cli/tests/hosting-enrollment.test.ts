import { expect, test } from 'bun:test';
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { enrollHosting, hostingRequest, readHostingConnectorToken, readHostingEnrollment } from '../src/hosting-enrollment';

const provisioningUrl = 'https://provision.example.test:8443';
const installationId = 'inst_opaque-42';
const bootstrapToken = 'fixture-bootstrap';
const installationToken = 'fixture-installation';
const connectorToken = 'fixture-connector+/=';
const enrollment = { installationId, provisioningUrl };
const credentials = { installationId, installationToken, connectorToken };

async function withOma(run: (oma: string) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'oma-hosting-test-'));
  const oma = join(root, '.oma');
  mkdirSync(oma, { mode: 0o700 });
  try { await run(oma); } finally { rmSync(root, { recursive: true, force: true }); }
}

function fixture(respond: (request: Request) => Response | Promise<Response>) {
  const calls: Request[] = [];
  const transport = (async (url: string, options: RequestInit) => {
    const request = new Request(url, options);
    calls.push(request);
    return respond(request);
  }) as typeof fetch;
  return { calls, transport };
}

test('enrollment sends bootstrap credentials only in authorization and commits private local state', async () => {
  await withOma(async oma => {
    const { calls, transport } = fixture(() => Response.json(credentials));
    expect(readHostingEnrollment(oma)).toBeUndefined();
    expect(await enrollHosting(oma, `${provisioningUrl}/`, installationId, bootstrapToken, transport)).toEqual(enrollment);
    expect(calls).toHaveLength(1);
    const [request] = calls;
    expect(request.url).toBe(`${provisioningUrl}/v1/installations/${installationId}/enroll`);
    expect(request.method).toBe('POST');
    expect(request.redirect).toBe('error');
    expect(request.headers.get('authorization')).toBe(`Bearer ${bootstrapToken}`);
    expect(request.headers.get('content-type')).toBe('application/json');
    expect(request.headers.get('idempotency-key')).toMatch(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
    expect(await request.json()).toEqual({ installationId });
    expect(readHostingEnrollment(oma)).toEqual(enrollment);
    expect(readHostingConnectorToken(oma)).toBe(connectorToken);
    for (const path of ['cloud', 'managed-tunnel']) expect(statSync(join(oma, path)).mode & 0o777).toBe(0o700);
    for (const [file, content] of [['cloud/installation-token', installationToken], ['managed-tunnel/connector-token', connectorToken]]) {
      const path = join(oma, file);
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(readFileSync(path, 'utf8')).toBe(content);
    }
    const marker = join(oma, 'cloud/enrollment.json');
    expect(statSync(marker).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(marker, 'utf8'))).toEqual(enrollment);
  });
});

test('retry after an uncertain POST reuses the durable key and local retry after commit makes no call', async () => {
  await withOma(async oma => {
    const checkpoint = join(oma, 'cloud/enrollment-pending.json');
    const { calls, transport } = fixture(request => {
      expect(statSync(checkpoint).mode & 0o777).toBe(0o600);
      const pending = readFileSync(checkpoint, 'utf8');
      expect(pending).not.toContain(bootstrapToken);
      expect(JSON.parse(pending).key).toBe(request.headers.get('idempotency-key'));
      if (request === calls[0]) throw new Error(`fixture transport leaked ${bootstrapToken}`);
      return Response.json(credentials);
    });
    await expect(enrollHosting(oma, provisioningUrl, installationId, bootstrapToken, transport)).rejects.toThrow(/^Hosting provisioning request failed/);
    expect(readHostingEnrollment(oma)).toBeUndefined();
    expect(await enrollHosting(oma, provisioningUrl, installationId, bootstrapToken, transport)).toEqual(enrollment);
    expect(calls).toHaveLength(2);
    expect(calls[1].headers.get('idempotency-key')).toBe(calls[0].headers.get('idempotency-key'));
    expect(await enrollHosting(oma, provisioningUrl, installationId, '', transport)).toEqual(enrollment);
    expect(calls).toHaveLength(2);
    expect(() => statSync(checkpoint)).toThrow();
  });
});

test('recovers a locally interrupted commit without calling the controller again', async () => {
  await withOma(async oma => {
    const blocker = join(oma, 'managed-tunnel/connector-token.next');
    const { calls, transport } = fixture(() => {
      mkdirSync(blocker);
      return Response.json(credentials);
    });
    await expect(enrollHosting(oma, provisioningUrl, installationId, bootstrapToken, transport)).rejects.toThrow(/enrollment state/);
    expect(readHostingEnrollment(oma)).toBeUndefined();
    expect(() => readHostingConnectorToken(oma)).toThrow(/enrollment is required/);
    expect(readFileSync(join(oma, 'cloud/installation-token'), 'utf8')).toBe(installationToken);
    rmSync(blocker, { recursive: true });
    expect(await enrollHosting(oma, provisioningUrl, installationId, '', transport)).toEqual(enrollment);
    expect(calls).toHaveLength(1);
    expect(readHostingConnectorToken(oma)).toBe(connectorToken);
  });
});

test('console actions send only the installation bearer to the pinned HTTPS origin', async () => {
  await withOma(async oma => {
    await enrollHosting(oma, provisioningUrl, installationId, bootstrapToken, fixture(() => Response.json(credentials)).transport);
    const hostname = 'console.example.test';
    const consoleUrl = `https://${hostname}`;
    const body = { consoleUrl, origin: 'http://oma-tunnel-origin:80' };
    const { calls, transport } = fixture(request => request.url.endsWith('/console/prepare')
      ? Response.json({ consoleUrl }) : Response.json({ consoleUrl, status: 'pending' }));
    expect(await hostingRequest(oma, 'prepare-console', {}, transport)).toEqual({ consoleUrl });
    expect(await hostingRequest(oma, 'activate-console', body, transport)).toEqual({ consoleUrl, status: 'pending' });
    expect(calls.map(r => r.url)).toEqual(['prepare', 'activate'].map(action => `${provisioningUrl}/v1/installations/${installationId}/console/${action}`));
    for (const request of calls) {
      expect(request.method).toBe('POST');
      expect(request.redirect).toBe('error');
      expect(request.headers.get('authorization')).toBe(`Bearer ${installationToken}`);
      expect(request.headers.has('idempotency-key')).toBe(false);
    }
    expect(await calls[0].json()).toEqual({});
    expect(await calls[1].json()).toEqual(body);
    expect(readHostingEnrollment(oma)).toEqual(enrollment);
  });
});

test('console actions reject redirects without forwarding credentials or rendering response details', async () => {
  await withOma(async oma => {
    await enrollHosting(oma, provisioningUrl, installationId, bootstrapToken, fixture(() => Response.json(credentials)).transport);
    const { calls, transport } = fixture(() => new Response(installationToken, {
      status: 307, headers: { location: `https://other.example.test/${installationToken}` },
    }));
    await expect(hostingRequest(oma, 'prepare-console', {}, transport)).rejects.toThrow(/^Hosting provisioning request was refused\.$/);
    expect(calls).toHaveLength(1);
    expect(calls[0].redirect).toBe('error');
  });
});

test('console actions reject malformed or oversized streamed responses without rendering raw bytes', async () => {
  await withOma(async oma => {
    await enrollHosting(oma, provisioningUrl, installationId, bootstrapToken, fixture(() => Response.json(credentials)).transport);
    let cancelled = false;
    const chunk = new Uint8Array(50_000).fill(0x20);
    const responses = [new Response(`bad JSON ${installationToken}`), Response.json({}, { headers: { 'content-length': '65537' } }), new Response(new ReadableStream({
      pull: stream => stream.enqueue(chunk),
      cancel: () => { cancelled = true; },
    }))];
    const { calls, transport } = fixture(() => responses.shift()!);
    for (let i = 0; i < 3; i++) {
      await expect(hostingRequest(oma, 'activate-console', {}, transport)).rejects.toThrow(/^Invalid hosting provisioning response\.$/);
    }
    expect(calls).toHaveLength(3);
    expect(cancelled).toBe(true);
  });
});

test('invalid origin, installation ID, or bearer is refused before sending a request', async () => {
  await withOma(async oma => {
    const { calls, transport } = fixture(() => Response.json(credentials));
    for (const url of ['http://example.test', `https://${bootstrapToken}@example.test`, 'https://@example.test',
      `${provisioningUrl}?`, `${provisioningUrl}#`, `${provisioningUrl}/.`, `${provisioningUrl}/api`, `${provisioningUrl}\\`,
      `${provisioningUrl}\n`, 'https://%65xample.test', '//example.test', 'https://']) {
      await expect(enrollHosting(oma, url, installationId, bootstrapToken, transport)).rejects.toThrow(/^Hosting provisioning requires an HTTPS origin\.$/);
    }
    for (const id of ['..', '//other.example.test', 'a/b', 'a%2Fb', 'a?b', 'a#b', '', 'a'.repeat(129), 'a\n']) {
      await expect(enrollHosting(oma, provisioningUrl, id, bootstrapToken, transport)).rejects.toThrow(/^Invalid hosting installation ID\.$/);
    }
    await expect(enrollHosting(oma, provisioningUrl, installationId, `${bootstrapToken}\r\nHeader: value`, transport)).rejects.toThrow(/^Invalid hosting bootstrap token\.$/);
    expect(calls).toHaveLength(0);
  });
});

test('both in-progress and committed enrollment pin the installation identity and controller', async () => {
  await withOma(async oma => {
    const { calls, transport } = fixture(() => calls.length === 1 ? new Response('', { status: 401 }) : Response.json(credentials));
    await expect(enrollHosting(oma, provisioningUrl, installationId, bootstrapToken, transport)).rejects.toThrow(/request was refused/);
    for (const committed of [false, true]) {
      if (committed) await enrollHosting(oma, provisioningUrl, installationId, bootstrapToken, transport);
      await expect(enrollHosting(oma, 'https://other.example.test', installationId, bootstrapToken, transport)).rejects.toThrow(/pinned to a different hosting enrollment/);
      await expect(enrollHosting(oma, provisioningUrl, 'other-installation', bootstrapToken, transport)).rejects.toThrow(/pinned to a different hosting enrollment/);
      expect(calls).toHaveLength(committed ? 2 : 1);
    }
  });
});

test('invalid enrollment responses do not publish identity or credentials', async () => {
  await withOma(async oma => {
    const replies = [{ ...credentials, installationId: 'other' }, { ...credentials, connectorToken: '' },
      { ...credentials, installationToken: `${installationToken}\n` }, { ...credentials, installationToken: 'a'.repeat(16_385) },
      { ...credentials, hostname: 'console.example.test' }];
    const { calls, transport } = fixture(() => Response.json(replies.shift()));
    for (let i = 0; i < 5; i++) {
      await expect(enrollHosting(oma, provisioningUrl, installationId, bootstrapToken, transport)).rejects.toThrow(/^Invalid hosting provisioning response\.$/);
      expect(readHostingEnrollment(oma)).toBeUndefined();
      expect(() => statSync(join(oma, 'cloud/installation-token'))).toThrow();
      expect(() => statSync(join(oma, 'managed-tunnel/connector-token'))).toThrow();
    }
    expect(new Set(calls.map(call => call.headers.get('idempotency-key'))).size).toBe(1);
  });
});

test('unsafe directories and an unjournaled connector token fail closed before POST', async () => {
  await withOma(async oma => {
    const { calls, transport } = fixture(() => Response.json(credentials));
    const cloud = join(oma, 'cloud');
    const target = join(oma, 'other');
    mkdirSync(target, { mode: 0o700 });
    symlinkSync(target, cloud);
    expect(() => readHostingEnrollment(oma)).toThrow(/unsafe or invalid/i);
    await expect(enrollHosting(oma, provisioningUrl, installationId, bootstrapToken, transport)).rejects.toThrow(/unsafe or invalid/i);
    rmSync(cloud);
    mkdirSync(cloud, { mode: 0o755 });
    expect(() => readHostingEnrollment(oma)).toThrow(/unsafe or invalid/i);
    chmodSync(cloud, 0o700);
    mkdirSync(join(oma, 'managed-tunnel'), { mode: 0o700 });
    const path = join(oma, 'managed-tunnel/connector-token');
    writeFileSync(path, connectorToken, { mode: 0o600 });
    await expect(enrollHosting(oma, provisioningUrl, installationId, bootstrapToken, transport)).rejects.toThrow(/unsafe or invalid/i);
    expect(readFileSync(path, 'utf8')).toBe(connectorToken);
    expect(calls).toHaveLength(0);
  });
});

test('credential reads refuse loose permissions, symlinks, hard links, and invalid values', async () => {
  await withOma(async oma => {
    const { calls, transport } = fixture(() => Response.json(credentials));
    await expect(hostingRequest(oma, 'prepare-console', {}, transport)).rejects.toThrow(/enrollment is required/);
    await enrollHosting(oma, provisioningUrl, installationId, bootstrapToken, transport);
    const installation = join(oma, 'cloud/installation-token');
    chmodSync(installation, 0o640);
    await expect(hostingRequest(oma, 'prepare-console', {}, transport)).rejects.toThrow(/^Unsafe or invalid OMA hosting enrollment state\.$/);
    chmodSync(installation, 0o600);
    const connector = join(oma, 'managed-tunnel/connector-token');
    const copy = join(oma, 'copy');
    linkSync(connector, copy);
    expect(() => readHostingConnectorToken(oma)).toThrow(/unsafe or invalid/i);
    rmSync(connector);
    symlinkSync(copy, connector);
    expect(() => readHostingConnectorToken(oma)).toThrow(/unsafe or invalid/i);
    rmSync(connector);
    writeFileSync(connector, `${connectorToken}\n`, { mode: 0o600 });
    expect(() => readHostingConnectorToken(oma)).toThrow(/^Unsafe or invalid OMA hosting enrollment state\.$/);
    expect(calls).toHaveLength(1);
  });
});

test('malformed local identity does not expose its contents in errors or send the installation bearer', async () => {
  await withOma(async oma => {
    const { calls, transport } = fixture(() => Response.json(credentials));
    await enrollHosting(oma, provisioningUrl, installationId, bootstrapToken, transport);
    const marker = join(oma, 'cloud/enrollment.json');
    for (const invalid of [installationToken, JSON.stringify({ ...enrollment, installationToken }),
      JSON.stringify({ ...enrollment, provisioningUrl: `${provisioningUrl}/redirect` })]) {
      writeFileSync(marker, invalid);
      expect(() => readHostingEnrollment(oma)).toThrow(/^Unsafe or invalid OMA hosting enrollment state\.$/);
      await expect(hostingRequest(oma, 'prepare-console', {}, transport)).rejects.toThrow(/^Unsafe or invalid OMA hosting enrollment state\.$/);
    }
    expect(calls).toHaveLength(1);
  });
});
