import { expect, test } from 'bun:test';
import { CloudflareTunnel, type CloudflareOwnership } from '../src/managed-tunnel-cloudflare';

const accountId = 'a'.repeat(32);
const zoneId = 'b'.repeat(32);
const tunnelId = '90000000-0000-4000-8000-000000000001';
const owner = '90000000-0000-4000-8000-000000000002';
const recordId = 'c'.repeat(32);
const host = 'console.example.com';
const accountPath = `/accounts/${accountId}/cfd_tunnel`;
const tunnelPath = `${accountPath}/${tunnelId}`;
const zonePath = `/zones/${zoneId}`;
const dnsPath = `${zonePath}/dns_records`;
const managedDns = { id: recordId, name: host, type: 'CNAME', content: `${tunnelId}.cfargotunnel.com`, proxied: true, ttl: 1, comment: `oma-tunnel:${owner}` };
const remoteTunnel = { id: tunnelId, name: `oma-${owner}`, config_src: 'cloudflare', deleted_at: null, account_tag: accountId };
const activeZone = { id: zoneId, name: 'example.com', account: { id: accountId }, status: 'active' };
const apiToken = 'fixture-management-token';

function ownership(fields: Partial<CloudflareOwnership> = {}): CloudflareOwnership {
  return { accountId, zoneId, zoneName: 'example.com', owner, name: `oma-${owner}`, dns: {}, ...fields };
}
function success(result: unknown, resultInfo?: object): Response {
  return Response.json({ success: true, errors: [], messages: [], result, result_info: resultInfo });
}
function fixture(respond: (method: string, url: URL, body: unknown) => Response | Promise<Response>) {
  const calls: { method: string; path: string; body: unknown }[] = [];
  const transport = (async (input: string, options: RequestInit) => {
    expect(new Headers(options.headers).get('authorization')).toBe(`Bearer ${apiToken}`);
    expect(options.signal).toBeInstanceOf(AbortSignal);
    const url = new URL(input);
    expect(url.origin).toBe('https://api.cloudflare.com');
    expect(url.pathname.startsWith('/client/v4/')).toBe(true);
    url.pathname = url.pathname.slice('/client/v4'.length);
    const method = options.method ?? 'GET';
    const body = options.body ? JSON.parse(String(options.body)) : undefined;
    calls.push({ method, path: `${url.pathname}${url.search}`, body });
    return respond(method, url, body);
  }) as typeof fetch;
  return { client: new CloudflareTunnel(apiToken, transport), calls };
}

test('preflight validates scope and ownership without mutating or writing', async () => {
  const state = ownership({ tunnelId, dns: { [host]: recordId } });
  const original = structuredClone(state);
  const { client, calls } = fixture((method, url) => {
    if (url.pathname === zonePath) return success(activeZone);
    if (url.pathname === tunnelPath) return success(remoteTunnel);
    if (url.pathname === dnsPath && url.searchParams.get('name.exact') === host) return success([managedDns]);
    throw new Error(`Unexpected fixture request: ${method} ${url}`);
  });
  await client.preflight(state, [host]);
  expect(calls.map((call) => call.method)).toEqual(['GET', 'GET', 'GET']);
  expect(state).toEqual(original);
});

test('preflight rejects an inactive zone or a zone in another account', async () => {
  for (const zone of [{ ...activeZone, status: 'pending' }, { ...activeZone, account: { id: 'e'.repeat(32) } }]) {
    const { client, calls } = fixture(() => success(zone));
    await expect(client.preflight(ownership(), [host])).rejects.toThrow(/active zone.*selected account/i);
    expect(calls).toEqual([{ method: 'GET', path: zonePath, body: undefined }]);
  }
});

test('preflight refuses foreign address records even on later pages', async () => {
  const { client, calls } = fixture((method, url) => {
    if (url.pathname === zonePath) return success(activeZone);
    if (url.pathname === accountPath) return success([]);
    if (url.pathname === dnsPath) {
      const page = Number(url.searchParams.get('page'));
      return success(page === 2 ? [{ id: recordId, name: host, type: 'AAAA' }] : [], { page, total_pages: 2 });
    }
    throw new Error(`Unexpected fixture request: ${method} ${url}`);
  });
  await expect(client.preflight(ownership(), [host])).rejects.toThrow(/DNS conflict.*console\.example\.com/i);
  expect(calls.every((call) => call.method === 'GET')).toBe(true);
});

test('preflight never adopts a matching CNAME target without the owner comment', async () => {
  const { client } = fixture((method, url) => {
    if (url.pathname === zonePath) return success(activeZone);
    if (url.pathname === tunnelPath) return success(remoteTunnel);
    if (url.pathname === dnsPath) return success([{ ...managedDns, comment: null }]);
    throw new Error(`Unexpected fixture request: ${method} ${url}`);
  });
  await expect(client.preflight(ownership({ tunnelId, dns: { [host]: recordId } }), [host])).rejects.toThrow(/DNS conflict.*console\.example\.com/i);
});

test('ensure persists create intent before POST and the verified tunnel ID before returning the connector token', async () => {
  const state = ownership();
  const snapshots: CloudflareOwnership[] = [];
  const { client, calls } = fixture((method, url, body) => {
    if (url.pathname === zonePath) return success(activeZone);
    if (url.pathname === accountPath && method === 'GET') return success([]);
    if (url.pathname === accountPath && method === 'POST') {
      expect(snapshots.at(-1)?.tunnelCreatePending).toBe(true);
      expect(body).toEqual({ config_src: 'cloudflare', name: state.name });
      return success(remoteTunnel);
    }
    if (url.pathname === tunnelPath) return success(remoteTunnel);
    if (url.pathname === `${tunnelPath}/token`) {
      expect(snapshots.at(-1)?.tunnelId).toBe(tunnelId);
      return success('connector-fixture');
    }
    throw new Error(`Unexpected fixture request: ${method} ${url}`);
  });
  const checkpoint = async () => { snapshots.push(structuredClone(state)); };
  expect(await client.ensure(state, checkpoint)).toBe('connector-fixture');
  expect(state.tunnelId).toBe(tunnelId);
  expect(state.tunnelCreatePending).toBeUndefined();
  expect(await client.ensure(state, checkpoint)).toBe('connector-fixture');
  expect(snapshots).toHaveLength(2);
  expect(calls.filter(call => call.method === 'POST')).toHaveLength(1);
});

test('ensure recovers a creation committed before a transport failure without a duplicate POST', async () => {
  let state = ownership();
  let persisted = structuredClone(state);
  let remoteExists = false;
  const { client, calls } = fixture((method, url) => {
    if (url.pathname === zonePath) return success(activeZone);
    if (url.pathname === accountPath && method === 'GET') return success(remoteExists ? [remoteTunnel] : []);
    if (url.pathname === accountPath && method === 'POST') {
      remoteExists = true;
      throw new Error(apiToken);
    }
    if (url.pathname === tunnelPath) return success(remoteTunnel);
    if (url.pathname === `${tunnelPath}/token`) return success('connector-fixture');
    throw new Error(`Unexpected fixture request: ${method} ${url}`);
  });
  const checkpoint = async () => { persisted = structuredClone(state); };
  await expect(client.ensure(state, checkpoint)).rejects.toThrow(/create tunnel.*retry/i);
  expect(persisted.tunnelId).toBeUndefined();
  expect(persisted.tunnelCreatePending).toBe(true);
  state = structuredClone(persisted);
  expect(await client.ensure(state, checkpoint)).toBe('connector-fixture');
  expect(persisted.tunnelId).toBe(tunnelId);
  expect(calls.filter(call => call.method === 'POST')).toHaveLength(1);
});

test('ensure refuses adoption of a named tunnel without a durable create intent', async () => {
  const { client, calls } = fixture((_method, url) => success(url.pathname === zonePath ? activeZone : [remoteTunnel]));
  await expect(client.ensure(ownership(), async () => { throw new Error('must not checkpoint'); })).rejects.toThrow(/tunnel name conflict/i);
  expect(calls.every(call => call.method === 'GET')).toBe(true);
});

test('ensure emits no mutation when persisting create intent fails', async () => {
  const state = ownership();
  const { client, calls } = fixture((_method, url) => success(url.pathname === zonePath ? activeZone : []));
  await expect(client.ensure(state, async () => { throw new Error('storage unavailable'); })).rejects.toThrow(/checkpoint/i);
  expect(calls.every(call => call.method === 'GET')).toBe(true);
  expect(state.tunnelCreatePending).toBeUndefined();
});

test('provider failures expose operation and status, not raw response or transport errors', async () => {
  const secretEcho = `provider raw body with ${apiToken}`;
  const scenarios: [() => Response, RegExp][] = [
    [() => { throw new Error(secretEcho); }, /read zone.*request failed/i],
    [() => new Response(secretEcho, { status: 401 }), /read zone.*HTTP 401/i],
    [() => Response.json({ success: false, result: null, errors: [{ message: secretEcho }] }), /read zone.*unsuccessful/i],
    [() => Response.json({ result: activeZone, errors: [secretEcho] }), /read zone.*invalid/i],
  ];
  for (const [respond, diagnostic] of scenarios) {
    const { client } = fixture(respond);
    const error = await client.preflight(ownership(), [host]).catch((reason: unknown) => reason);
    expect(String(error)).toMatch(diagnostic);
    expect(String(error)).not.toContain(secretEcho);
    expect(String(error)).not.toContain(apiToken);
  }
});

test('sync writes and verifies explicit ingress and DNS, replays safely, and unpublishes only owned records', async () => {
  const state = ownership({ tunnelId });
  const origin = 'http://oma-tunnel-origin:80';
  let ingress: unknown[] = [];
  let record: typeof managedDns | undefined;
  const { client, calls } = fixture((method, url, body) => {
    if (url.pathname === zonePath) return success(activeZone);
    if (url.pathname === tunnelPath) return success(remoteTunnel);
    if (url.pathname === `${tunnelPath}/configurations`) {
      if (method === 'PUT') ingress = (body as { config: { ingress: unknown[] } }).config.ingress;
      return success({ config: { ingress } });
    }
    if (url.pathname === dnsPath) {
      if (method === 'POST') {
        expect(state.dnsPending).toContain(host);
        expect(ingress).toEqual([{ hostname: host, service: origin }, { service: 'http_status:404' }]);
        expect(body).toEqual({ name: host, type: 'CNAME', content: managedDns.content, proxied: true, ttl: 1, comment: managedDns.comment });
        record = managedDns;
        return success(record);
      }
      return success(record ? [record] : []);
    }
    if (url.pathname === `${dnsPath}/${recordId}`) {
      if (method === 'DELETE') {
        expect(ingress).toEqual([{ service: 'http_status:404' }]);
        record = undefined;
        return success({ id: recordId });
      }
      return record ? success(record) : new Response(null, { status: 404 });
    }
    throw new Error(`Unexpected fixture request: ${method} ${url}`);
  });
  await client.sync(state, [host], origin, async () => {});
  expect(state.dns[host]).toBe(recordId);
  const mutations = () => calls.filter(call => call.method !== 'GET').map(call => call.method);
  expect(mutations()).toEqual(['PUT', 'POST']);
  await client.sync(state, [host], origin, async () => {});
  expect(mutations()).toEqual(['PUT', 'POST']);
  await client.sync(state, [], origin, async () => {});
  expect(mutations()).toEqual(['PUT', 'POST', 'PUT', 'DELETE']);
  expect(state.dns).toEqual({});
});

test('sync refuses to overwrite provider ingress added outside OMA', async () => {
  const state = ownership({ tunnelId });
  const { client, calls } = fixture((_method, url) => {
    if (url.pathname === zonePath) return success(activeZone);
    if (url.pathname === tunnelPath) return success(remoteTunnel);
    if (url.pathname === dnsPath) return success([]);
    return success({ config: { ingress: [{ hostname: 'someone-else.example.com', service: 'http://other:80' }, { service: 'http_status:404' }] } });
  });
  await expect(client.sync(state, [host], 'http://oma-tunnel-origin:80', async () => {})).rejects.toThrow(/ingress/i);
  expect(calls.every(call => call.method === 'GET')).toBe(true);
});

test('sync can replay an initial ingress PUT that never committed', async () => {
  const state = ownership({ tunnelId });
  const origin = 'http://oma-tunnel-origin:80';
  let ingress: unknown[] | undefined;
  let fail = true;
  const { client } = fixture((method, url, body) => {
    if (url.pathname === zonePath) return success(activeZone);
    if (url.pathname === tunnelPath) return success(remoteTunnel);
    if (url.pathname === `${tunnelPath}/configurations`) {
      if (method === 'PUT') {
        if (fail) { fail = false; throw new Error('temporary transport failure'); }
        ingress = (body as { config: { ingress: unknown[] } }).config.ingress;
      }
      return ingress ? success({ config: { ingress } }) : new Response(null, { status: 404 });
    }
    throw new Error(`Unexpected fixture request: ${method} ${url}`);
  });
  await expect(client.sync(state, [], origin, async () => {})).rejects.toThrow(/write tunnel ingress.*retry/i);
  expect(state.ingressPending).toBeDefined();
  await client.sync(state, [], origin, async () => {});
  expect(state.ingress).toEqual([{ service: 'http_status:404' }]);
  expect(state.ingressPending).toBeUndefined();
});
