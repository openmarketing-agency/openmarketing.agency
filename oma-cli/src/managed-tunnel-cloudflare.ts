export type CloudflareOwnership = {
  accountId: string;
  zoneId: string;
  zoneName: string;
  name: string;
  owner: string;
  tunnelId?: string;
  // Checkpointed before POST; a name alone is never sufficient to adopt a tunnel.
  tunnelCreatePending?: boolean;
  dns: Record<string, string>;
  // A DNS comment identifies a retry only for a host with a checkpointed create intent.
  dnsPending?: string[];
  // A PUT can commit even if its response is lost; only reconcile either the last verified rules or the checkpointed candidate.
  ingress?: TunnelRule[];
  ingressPending?: TunnelRule[];
};

const api = 'https://api.cloudflare.com/client/v4';
const requestTimeoutMs = 15_000;
const identifier = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
const fqdn = (value: string) => value.length <= 253 && value.includes('.') && value.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
const dnsName = (value: string) => value.toLowerCase().replace(/\.$/, '');
const comment = (state: CloudflareOwnership) => `oma-tunnel:${state.owner}`;
const tunnelList = (state: CloudflareOwnership) => `/accounts/${state.accountId}/cfd_tunnel`;
const dnsList = (state: CloudflareOwnership) => `/zones/${state.zoneId}/dns_records`;
const addressTypes = new Set(['A', 'AAAA', 'CNAME', 'NS']);
type JsonObject = Record<string, unknown>;
type TunnelRule = { hostname?: string; service: string };
const object = (value: unknown): value is JsonObject => value !== null && typeof value === 'object' && !Array.isArray(value);
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const dnsId = (state: CloudflareOwnership, host: string) => Object.hasOwn(state.dns, host) ? state.dns[host] : undefined;

class CloudflareError extends Error {
  constructor(operation: string, detail: string, readonly status?: number) {
    super(`Cloudflare ${operation}: ${detail}`);
  }
}

function invalid(operation: string): never {
  throw new CloudflareError(operation, 'invalid response; check the provider API and retry.');
}

function validateState(state: CloudflareOwnership, hosts: string[]) {
  if (!identifier(state.accountId) || !identifier(state.zoneId) || !fqdn(state.zoneName)) throw new Error('Invalid Cloudflare account or zone identity.');
  if (!uuid(state.owner) || !/^[A-Za-z0-9_-]{1,64}$/.test(state.name) || !state.name.includes(state.owner)) {
    throw new Error('The Cloudflare tunnel name must contain the installation ownership UUID.');
  }
  if (state.tunnelId !== undefined && !uuid(state.tunnelId)) throw new Error('Invalid Cloudflare tunnel identity.');
  if (Object.values(state.dns).some(id => !identifier(id))) throw new Error('Invalid Cloudflare DNS ownership IDs.');
  if (new Set(hosts).size !== hosts.length) throw new Error('List each tunnel hostname only once.');
  for (const host of [...hosts, ...Object.keys(state.dns), ...(state.dnsPending ?? [])]) {
    if (!fqdn(host) || (host !== state.zoneName && !host.endsWith(`.${state.zoneName}`))) {
      throw new Error('Tunnel hostnames must be canonical DNS names in the selected Cloudflare zone.');
    }
  }
}

async function save(state: CloudflareOwnership, changes: Partial<CloudflareOwnership>, checkpoint: () => Promise<void>) {
  const previous = { ...state };
  Object.assign(state, changes);
  try { await checkpoint(); } catch {
    for (const key of Object.keys(changes) as (keyof CloudflareOwnership)[]) {
      if (Object.hasOwn(previous, key)) Object.assign(state, { [key]: previous[key] });
      else delete state[key];
    }
    throw new Error('Could not checkpoint Cloudflare ownership locally; retry after checking state storage.');
  }
}

function ownedRecord(record: JsonObject, state: CloudflareOwnership, host: string, tunnelId?: string) {
  return tunnelId !== undefined && record.type === 'CNAME' && record.comment === comment(state) && record.proxied === true && record.ttl === 1
    && typeof record.name === 'string' && dnsName(record.name) === host
    && typeof record.content === 'string' && dnsName(record.content) === `${tunnelId}.cfargotunnel.com`;
}

export class CloudflareTunnel {
  constructor(private readonly token: string, private readonly transport: typeof fetch = fetch) {}

  private async request(operation: string, path: string, method = 'GET', body?: object) {
    let response: Response;
    try {
      response = await this.transport(`${api}${path}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(requestTimeoutMs),
        headers: { Authorization: `Bearer ${this.token}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw new CloudflareError(operation, 'request failed or timed out; retry to reconcile provider state.');
    }
    if (!response.ok) throw new CloudflareError(operation, `HTTP ${response.status}; check token scope and provider state.`, response.status);
    let payload: unknown;
    try { payload = await response.json(); } catch { invalid(operation); }
    if (!object(payload) || typeof payload.success !== 'boolean') invalid(operation);
    if (!payload.success) throw new CloudflareError(operation, 'unsuccessful response; check token scope and provider state.');
    if (!Object.hasOwn(payload, 'result') || payload.errors !== undefined && (!Array.isArray(payload.errors) || payload.errors.length !== 0)) {
      invalid(operation);
    }
    return payload;
  }

  private async list(operation: string, path: string, query: Record<string, string>) {
    const records: JsonObject[] = [];
    const perPage = 100;
    for (let page = 1; page <= 100; page++) {
      const search = new URLSearchParams({ ...query, page: String(page), per_page: String(perPage) });
      const { result, result_info: info } = await this.request(operation, `${path}?${search}`);
      if (!Array.isArray(result) || !result.every(object)) invalid(operation);
      records.push(...result);
      if (info !== undefined && !object(info)) invalid(operation);
      const totalPages = info?.total_pages, totalCount = info?.total_count;
      if ((totalPages !== undefined && !count(totalPages)) || (totalCount !== undefined && !count(totalCount))
        || (info?.page !== undefined && info.page !== page) || (info?.per_page !== undefined && (!count(info.per_page) || info.per_page === 0))) invalid(operation);
      if (totalPages !== undefined ? page >= totalPages : totalCount !== undefined ? records.length >= totalCount : result.length < (info?.per_page as number | undefined ?? perPage)) {
        return records;
      }
    }
    throw new CloudflareError(operation, 'pagination limit exceeded; no ownership decision made.');
  }

  private async verifyZone(state: CloudflareOwnership) {
    const { result } = await this.request('read zone', `/zones/${state.zoneId}`);
    if (!object(result) || result.id !== state.zoneId || result.status !== 'active' || typeof result.name !== 'string'
      || !fqdn(dnsName(result.name)) || (state.zoneName && dnsName(result.name) !== state.zoneName)
      || !object(result.account) || result.account.id !== state.accountId) {
      throw new Error('Cloudflare requires the selected active zone and its matching name in the selected account.');
    }
    return dnsName(result.name);
  }

  private async verifyTunnel(state: CloudflareOwnership, id: string) {
    const { result } = await this.request('read tunnel', `${tunnelList(state)}/${id}`);
    if (!object(result) || result.id !== id || result.name !== state.name || result.deleted_at != null
      || (result.account_tag !== undefined && result.account_tag !== state.accountId)
      || (result.config_src === undefined ? result.remote_config !== true : result.config_src !== 'cloudflare')
      || (result.remote_config !== undefined && result.remote_config !== true)
      || (result.tun_type !== undefined && result.tun_type !== 'cfd_tunnel')) {
      throw new Error('Cloudflare tunnel ownership changed or the tunnel is not remotely managed. Inspect the exact tunnel in Cloudflare.');
    }
    return id;
  }

  private async findTunnel(state: CloudflareOwnership) {
    if (state.tunnelId) return this.verifyTunnel(state, state.tunnelId);
    const records = await this.list('list named tunnels', tunnelList(state), { name: state.name, is_deleted: 'false' });
    const matches = records.filter(record => record.name === state.name && record.deleted_at == null);
    if (matches.length === 0) return undefined;
    if (matches.length !== 1 || !state.tunnelCreatePending || !uuid(matches[0].id)) {
      throw new Error('Cloudflare tunnel name conflict: no matching pending create or the match is ambiguous. Do not reuse the existing tunnel.');
    }
    return this.verifyTunnel(state, matches[0].id);
  }

  private async recordAt(state: CloudflareOwnership, host: string, tunnelId?: string) {
    const records = await this.list('list DNS records', dnsList(state), { 'name.exact': host });
    if (records.some(record => !identifier(record.id) || typeof record.name !== 'string' || typeof record.type !== 'string')) invalid('list DNS records');
    const conflicts = records.filter(record => typeof record.name === 'string' && dnsName(record.name) === host
      && (addressTypes.has(String(record.type)) || record.comment === comment(state) || record.id === dnsId(state, host)));
    const [record] = conflicts;
    if (!record) return undefined;
    const storedId = dnsId(state, host);
    if (conflicts.length !== 1 || !ownedRecord(record, state, host, tunnelId)
      || (storedId !== undefined ? storedId !== record.id : !state.dnsPending?.includes(host))) {
      throw new Error(`Cloudflare DNS conflict at ${host}: record is unowned, changed, or ambiguous. Inspect it before retrying.`);
    }
    return record;
  }

  async ensure(state: CloudflareOwnership, checkpoint: () => Promise<void>): Promise<string> {
    validateState(state, []);
    await this.verifyZone(state);
    let id = await this.findTunnel(state);
    if (!id) {
      if (!state.tunnelCreatePending) await save(state, { tunnelCreatePending: true }, checkpoint);
      const { result } = await this.request('create tunnel', tunnelList(state), 'POST', { name: state.name, config_src: 'cloudflare' });
      if (!object(result) || !uuid(result.id)) invalid('create tunnel');
      id = await this.verifyTunnel(state, result.id);
    }
    if (state.tunnelId !== id || state.tunnelCreatePending) await save(state, { tunnelId: id, tunnelCreatePending: undefined }, checkpoint);
    const { result } = await this.request('read connector token', `${tunnelList(state)}/${id}/token`);
    if (typeof result !== 'string' || !result || /\s/.test(result)) invalid('read connector token');
    return result;
  }

  async preflight(state: CloudflareOwnership, hosts: string[]): Promise<string> {
    if (!identifier(state.accountId) || !identifier(state.zoneId)) throw new Error('Invalid Cloudflare account or zone identity.');
    const zoneName = await this.verifyZone(state);
    const scope = { ...state, zoneName };
    validateState(scope, hosts);
    const tunnelId = await this.findTunnel(scope);
    for (const host of hosts) {
      const record = await this.recordAt(scope, host, tunnelId);
      if (!record && dnsId(scope, host)) throw new Error(`Cloudflare DNS ownership changed at ${host}: the recorded ID is absent or its name changed.`);
    }
    return zoneName;
  }

  private async readIngress(state: CloudflareOwnership, tunnelId: string) {
    let result: unknown;
    try { ({ result } = await this.request('read tunnel ingress', `${tunnelList(state)}/${tunnelId}/configurations`)); }
    catch (error) {
      if (error instanceof CloudflareError && error.status === 404 && !state.ingress) return [];
      throw error;
    }
    if (!object(result)) invalid('read tunnel ingress');
    const config = result.config;
    if (config === null && !state.ingress) return [];
    if (!object(config)) invalid('read tunnel ingress');
    const empty = (value: unknown) => value === undefined || object(value) && Object.keys(value).length === 0;
    if (Object.keys(config).some(key => !['ingress', 'originRequest', 'warp-routing'].includes(key)) || !empty(config.originRequest)
      || config['warp-routing'] !== undefined && JSON.stringify(config['warp-routing']) !== '{"enabled":false}') {
      throw new Error('Cloudflare tunnel ingress has options outside OMA ownership. Inspect the configuration before changing it.');
    }
    if (config.ingress === undefined) return [];
    if (!Array.isArray(config.ingress)) invalid('read tunnel ingress');
    return config.ingress.map(rule => {
      if (!object(rule) || typeof rule.service !== 'string' || rule.hostname !== undefined && typeof rule.hostname !== 'string'
        || Object.keys(rule).some(key => !['service', 'hostname', 'originRequest', 'path'].includes(key)) || !empty(rule.originRequest)
        || rule.path !== undefined && rule.path !== '') {
        throw new Error('Cloudflare tunnel ingress rule changed outside OMA ownership.');
      }
      return rule.hostname ? { hostname: rule.hostname, service: rule.service } : { service: rule.service };
    });
  }

  private async recordById(state: CloudflareOwnership, id: string) {
    try {
      const { result } = await this.request('read exact DNS record', `${dnsList(state)}/${id}`);
      if (!object(result) || result.id !== id) invalid('read exact DNS record');
      return result;
    } catch (error) {
      if (error instanceof CloudflareError && error.status === 404) return undefined;
      throw error;
    }
  }

  async sync(state: CloudflareOwnership, hosts: string[], origin: string, checkpoint: () => Promise<void>) {
    if (!state.tunnelId || !/^http:\/\/[a-z0-9-]+:80$/.test(origin)) throw new Error('An owned tunnel and its private Traefik origin are required.');
    const tunnelId = state.tunnelId;
    await this.preflight(state, hosts);
    const same = (a: TunnelRule[], b: TunnelRule[]) => JSON.stringify(a) === JSON.stringify(b);
    const desired = [...hosts].sort().map<TunnelRule>(hostname => ({ hostname, service: origin }));
    desired.push({ service: 'http_status:404' });
    const live = await this.readIngress(state, tunnelId);
    if (state.ingressPending && same(live, state.ingressPending)) {
      await save(state, { ingress: state.ingressPending, ingressPending: undefined }, checkpoint);
    } else if (state.ingress ? !same(live, state.ingress) : live.length > 0 && !same(live, [{ service: 'http_status:404' }])) {
      throw new Error('Cloudflare tunnel ingress changed outside OMA. Refusing to replace it.');
    }

    const removed = [...new Set([...Object.keys(state.dns), ...(state.dnsPending ?? [])])].filter(host => !hosts.includes(host));
    for (const host of removed) await this.recordAt(state, host, tunnelId);
    if (!same(live, desired)) {
      await save(state, { ingressPending: desired }, checkpoint);
      await this.request('write tunnel ingress', `${tunnelList(state)}/${tunnelId}/configurations`, 'PUT', { config: { ingress: desired } });
      if (!same(await this.readIngress(state, tunnelId), desired)) throw new Error('Could not verify the applied Cloudflare tunnel ingress.');
    }
    if (!state.ingress || !same(state.ingress, desired) || state.ingressPending) {
      await save(state, { ingress: desired, ingressPending: undefined }, checkpoint);
    }
    for (const host of hosts) {
      const existing = await this.recordAt(state, host, tunnelId);
      if (existing && existing.id === dnsId(state, host)) continue;
      if (!existing && dnsId(state, host)) throw new Error(`Cloudflare DNS ownership changed at ${host}.`);
      let id: unknown = existing?.id;
      if (!existing) {
        if (!state.dnsPending?.includes(host)) await save(state, { dnsPending: [...(state.dnsPending ?? []), host] }, checkpoint);
        const { result } = await this.request('create DNS record', dnsList(state), 'POST', {
          name: host, type: 'CNAME', content: `${tunnelId}.cfargotunnel.com`, proxied: true, ttl: 1, comment: comment(state),
        });
        if (!object(result) || !identifier(result.id)) invalid('create DNS record');
        id = result.id;
      }
      if (!identifier(id)) invalid('create DNS record');
      const confirmed = await this.recordById(state, id);
      if (!confirmed || !ownedRecord(confirmed, state, host, tunnelId)) throw new Error(`Cloudflare DNS ownership could not be verified at ${host}.`);
      await save(state, { dns: { ...state.dns, [host]: id }, dnsPending: state.dnsPending?.filter(value => value !== host) }, checkpoint);
    }
    for (const host of removed) {
      const exact = await this.recordAt(state, host, tunnelId);
      const id = exact?.id ?? dnsId(state, host);
      if (identifier(id)) {
        const record = await this.recordById(state, id);
        if (record) {
          if (!exact || !ownedRecord(record, state, host, tunnelId)) throw new Error(`Cloudflare DNS ownership changed at ${host}.`);
          await this.request('delete DNS record', `${dnsList(state)}/${id}`, 'DELETE');
          if (await this.recordById(state, id)) throw new Error(`Cloudflare did not remove the exact DNS record for ${host}.`);
        }
      }
      const dns = { ...state.dns };
      delete dns[host];
      await save(state, { dns, dnsPending: state.dnsPending?.filter(value => value !== host) }, checkpoint);
    }
  }
}
