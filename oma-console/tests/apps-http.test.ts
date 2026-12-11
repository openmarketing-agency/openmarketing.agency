import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { appsClient } from "../lib/apps-client";
import { unwrapKeepAlive } from "../lib/keepalive";
import { appsResponse, consoleDomainResponse, hostingResponse } from "../lib/server/apps-http";

const user = async () => ({ id: "operator" });
const origin = "http://console.test";
const key = "a".repeat(64);
const remove = { action: "remove", app_id: "wordpress", deployment_id: "dep-1" };

/** Slow host changes stream keepalives; read the JSON answer they carry, as the browser client does. */
async function call(path = "", body?: unknown, options?: { origin?: string; who?: () => Promise<{ id: string } | null> }) {
  const [pathname] = path.split("?");
  return unwrapKeepAlive(await appsResponse(new Request(`${origin}/api/apps${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: body !== undefined ? { origin: options?.origin ?? origin, "content-type": "application/json" } : {},
    body: body === undefined ? undefined : JSON.stringify(body),
  }), pathname.split("/").filter(Boolean), options?.who ?? user));
}

const publicRoutes = { routes: [{ name: "web", host: "wordpress.localhost", domains: ["blog.example.test"] }] };
const domainsPath = "/wordpress/domains";

test("hosting settings rejects unauthenticated, cross-origin, and unknown fields before contacting the host", async () => {
  const change = { action: "plan", mode: "direct", consoleUrl: "https://console.example.test", acmeEmail: "ops@example.test" };
  const request = (body: object, sender = origin) => new Request(`${origin}/api/settings/hosting`, {
    method: "POST", headers: { origin: sender, "content-type": "application/json" }, body: JSON.stringify(body),
  });
  assert.equal((await hostingResponse(request(change), async () => null)).status, 401);
  assert.equal((await hostingResponse(request(change, "https://elsewhere.test"), user)).status, 403);
  assert.equal((await hostingResponse(request({ ...change, appDomains: ["unapproved.test"] }), user)).status, 422);
  assert.equal((await hostingResponse(request({ ...change, enrollmentToken: "fixture" }), user)).status, 422);
  assert.equal((await hostingResponse(request({ action: "plan", mode: "tunnel", consoleUrl: change.consoleUrl, connectorToken: "fixture" }), user)).status, 422);
});

test("hosting exposes a distinct read-only managed tunnel status without leaking private fields", async (t) => {
  const host = await fixture(t);
  const response = await hostingResponse(new Request(`${origin}/api/settings/hosting`), user);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { mode: "managed-tunnel", managed: true, applied: false, consoleUrl: origin,
    connectorState: "missing", canResume: true });
  assert.deepEqual(host.calls.map(call => call.path), ["/console/hosting"]);
});

test("hosting connects Cloudflare privately without a hostname before planning and applying without credentials", async (t) => {
  const host = await fixture(t);
  const loopback = "http://localhost:3000";
  const token = "synthetic-connector-credential";
  const connect = { mode: "tunnel", action: "connect", connectorToken: token };
  const connected = { mode: "local", consoleUrl: loopback, managed: false, applied: true, connectorState: "connected" };
  const request = (body?: object, sender = loopback) => new Request(`${sender}/api/settings/hosting`, {
    method: body ? "POST" : "GET", headers: body ? { origin: sender, "content-type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });

  assert.equal((await hostingResponse(request(connect), async () => null)).status, 401);
  assert.equal((await hostingResponse(request(connect, origin), user)).status, 403);
  for (const invalid of [
    { mode: "tunnel", action: "connect" }, { ...connect, mode: "direct" }, { ...connect, consoleUrl: "https://console.example.test" },
    { ...connect, bindAddress: "127.0.0.1" }, { ...connect, enrollmentToken: "synthetic" }, { ...connect, connectorToken: "bad token" },
    { mode: "tunnel", action: "plan" }, { mode: "tunnel", action: "apply", consoleUrl: "https://console.example.test", connectorToken: token },
  ]) assert.equal((await hostingResponse(request(invalid), user)).status, 422);
  assert.equal(host.calls.length, 0);

  const privateChange = { ...connected, appDomains: [], dnsRequired: false };
  host.setHostingStatus({ ...privateChange, connectorToken: token, transition: { state: "pending", message: `Connector detail: ${token}` } });
  const response = await hostingResponse(request(connect), user);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await response.json(), { ...privateChange, transition: { state: "pending" } });
  const status = await hostingResponse(request(), user);
  assert.deepEqual(await status.json(), { ...connected, transition: { state: "pending" } });

  const tunnel = { mode: "tunnel", consoleUrl: "https://console.example.test" };
  const change = { ...connected, ...tunnel, connectorState: "ready", origin: "http://oma-tunnel-origin:8093", appDomains: ["app.example.test"], dnsRequired: true };
  host.setHostingStatus(change);
  const preview = { ...tunnel, action: "plan" };
  const apply = { ...tunnel, action: "apply" };
  assert.deepEqual(await (await hostingResponse(request(preview), user)).json(), change);
  assert.deepEqual(await (await hostingResponse(request(apply), user)).json(), change);
  assert.deepEqual(host.calls.map(call => call.body), [connect, undefined, preview, apply]);
  assert.ok(host.calls.every(call => call.path === "/console/hosting" && call.auth === `Bearer ${key}`));
});

test("hosting exposes CLI-only public HTTP as read-only status", async (t) => {
  const status = { mode: "public-http", consoleUrl: "http://192.0.2.42:3000", bindAddress: "0.0.0.0", httpPort: 3000,
    managed: false, applied: true };
  const host = await fixture(t);
  host.setHostingStatus(status);
  const url = `${origin}/api/settings/hosting`;
  const response = await hostingResponse(new Request(url), user);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), status);

  for (const action of ["plan", "apply"]) {
    const rejected = await hostingResponse(new Request(url, {
      method: "POST", headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ action, mode: status.mode, consoleUrl: status.consoleUrl, httpPort: status.httpPort }),
    }), user);
    assert.equal(rejected.status, 422);
  }
  assert.deepEqual(host.calls, [{ path: "/console/hosting", auth: `Bearer ${key}`, body: undefined }]);
});

test("hosting API passes on tunnel switch capability and preview without accepting a connector instruction from the browser", async (t) => {
  const host = await fixture(t);
  const url = `${origin}/api/settings/hosting`;
  const tunnel = { mode: "tunnel", consoleUrl: "https://console.example.test", managed: false, applied: true, canSwitchFromTunnel: true };
  host.setHostingStatus({ ...tunnel, ownConnectorToDisable: key });
  const response = await hostingResponse(new Request(url), user);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), tunnel);

  const plan = { mode: "local", action: "plan" };
  const post = (body: object) => new Request(url, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body) });
  assert.equal((await hostingResponse(post({ ...plan, ownConnectorToDisable: key }), user)).status, 422);
  const change = { mode: "local", consoleUrl: "http://localhost:3000", managed: false, applied: false,
    appDomains: [], dnsRequired: false, stopsOwnConnector: true };
  host.setHostingStatus({ ...change, ownConnectorToDisable: key });
  const preview = await hostingResponse(post(plan), user);
  assert.equal(preview.status, 200);
  assert.deepEqual(await preview.json(), change);
  assert.deepEqual(host.calls.map(call => call.body), [undefined, plan]);
});

test("hosting confirmation is same-origin, signed-in, credential-free and round-trips its recorded status", async (t) => {
  const host = await fixture(t);
  const status = { mode: "public-http", consoleUrl: "http://192.0.2.42:3000", managed: false, applied: true, publicAccess: "confirmed" };
  host.setHostingStatus(status);
  const body = { action: "confirm-public-access", mode: status.mode, consoleUrl: status.consoleUrl };
  const url = `${origin}/api/settings/hosting`;
  const post = (input = body, sender = origin) => new Request(url, {
    method: "POST", headers: { origin: sender, "content-type": "application/json" }, body: JSON.stringify(input),
  });
  assert.equal((await hostingResponse(post(), async () => null)).status, 401);
  assert.equal((await hostingResponse(post(body, "https://other.test"), user)).status, 403);
  const extra = { ...body, connectorToken: "fixture" };
  assert.equal((await hostingResponse(post(extra), user)).status, 422);
  assert.equal((await hostingResponse(post({ ...body, mode: "local" }), user)).status, 422);
  const confirming = await hostingResponse(post(), user);
  assert.equal(confirming.status, 200);
  assert.deepEqual(await confirming.json(), status);
  assert.deepEqual(await (await hostingResponse(new Request(url), user)).json(), status);

  const verified = { ...status, publicAccess: "verified", publicVerifiedAt: "2026-11-30T08:00:00.000Z" };
  host.setHostingStatus(verified);
  const alreadyVerified = await hostingResponse(post(), user);
  assert.equal(alreadyVerified.status, 200);
  assert.deepEqual(await alreadyVerified.json(), verified);
  assert.deepEqual(host.calls.map(call => call.body), [body, undefined, body]);
});

test("hosting GET preserves the host's public verification status", async (t) => {
  const host = await fixture(t);
  const status = { mode: "direct", consoleUrl: "https://console.example.test", managed: false, applied: true,
    verificationEnabled: true };
  for (const access of [{ publicAccess: "unconfirmed" }, { publicAccess: "verified", publicVerifiedAt: "2026-11-30T08:00:00.000Z" }]) {
    const payload = { ...status, ...access };
    host.setHostingStatus({ ...payload, private: key });
    const response = await hostingResponse(new Request(`${origin}/api/settings/hosting`), user);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), payload);
  }
  assert.deepEqual(host.calls.map(call => call.body), [undefined, undefined]);
});

test("Console API preserves read-only capabilities and safe write refusals from the host", async (t) => {
  const host = await fixture(t);
  const status = { mode: "local", consoleUrl: "http://localhost:3000", managed: false, applied: true, editable: false };
  host.setHostingStatus(status);
  host.setDomainsReadOnly();
  assert.deepEqual(await (await hostingResponse(new Request(`${origin}/api/settings/hosting`), user)).json(), status);
  assert.deepEqual(await (await call(domainsPath)).json(), { ...publicRoutes, editable: false });
  host.setHostingStatus({ error: key }, 403);
  const hostingPost = new Request(`${origin}/api/settings/hosting`, { method: "POST", headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ mode: "local", action: "plan" }) });
  for (const reply of [await hostingResponse(hostingPost, user), await call(domainsPath, { action: "add", route: "web", host: "new.example.test" })]) {
    assert.equal(reply.status, 403);
    assert.doesNotMatch(await reply.text(), new RegExp(key));
  }
});

test("Cloudflare Connect only identifies the known local Docker ownership conflict", async (t) => {
  const host = await fixture(t);
  const loopback = "http://localhost:3000";
  const token = "synthetic-connector-credential";
  const connect = () => hostingResponse(new Request(`${loopback}/api/settings/hosting`, {
    method: "POST", headers: { origin: loopback, "content-type": "application/json" },
    body: JSON.stringify({ mode: "tunnel", action: "connect", connectorToken: token }),
  }), user);
  const conflict = "An existing Docker tunnel resource does not match this installation’s connector ownership. Nothing unowned was changed. Use private host recovery to review the old tunnel resources before retrying.";
  host.setHostingStatus({ error: conflict }, 409);
  const recognized = await connect();
  assert.equal(recognized.status, 409);
  assert.equal((await recognized.json()).code, "CONNECTOR_OWNERSHIP_CONFLICT");
  host.setHostingStatus({ error: `${conflict} ${token}` }, 409);
  const unrecognized = await connect();
  assert.equal(unrecognized.status, 409);
  const body = await unrecognized.text();
  assert.doesNotMatch(body, /CONNECTOR_OWNERSHIP_CONFLICT|synthetic-connector-credential/);
});

function consoleDomain(body?: unknown, options?: { origin?: string; fetchSite?: string; who?: () => Promise<{ id: string } | null> }) {
  return consoleDomainResponse(new Request(`${origin}/api/settings/console-domain`, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? {} : {
      origin: options?.origin ?? origin, "sec-fetch-site": options?.fetchSite ?? "same-origin", "content-type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), options?.who ?? user);
}

async function fixture(t: import("node:test").TestContext, camofox?: { status: number; body: unknown }) {
  const calls: Array<{ path: string; auth?: string; body?: unknown }> = [];
  let hostingStatus: object = { mode: "managed-tunnel", managed: true, applied: false, consoleUrl: origin,
    connectorState: "missing", canResume: true, installationToken: key };
  let hostingStatusCode = 200;
  let domainsReadOnly = false;
  let campaigns: unknown = [];
  let aliases = publicRoutes.routes[0].domains;
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const path = req.url!;
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
    calls.push({ path, auth: req.headers.authorization, body });
    res.setHeader("Content-Type", "application/json");
    if (path === "/console/hosting") {
      res.statusCode = hostingStatusCode;
      res.end(JSON.stringify(hostingStatus));
      return;
    }
    if (path === "/apps/camofox" && camofox) {
      res.statusCode = camofox.status;
      res.end(JSON.stringify(camofox.body));
      return;
    }
    if (path === "/console/domain") {
      if (body?.url === "https://claimed.example.test") {
        res.statusCode = 409;
        res.end(JSON.stringify({ error: key }));
        return;
      }
      res.end(JSON.stringify({ url: body?.url ?? "http://localhost:3000", applied: !body, internal: key }));
      return;
    }
    if (path === `/apps${domainsPath}`) {
      if (req.method === "POST") {
        const failure = domainsReadOnly ? 403 : body.host === "claimed.example.test" ? 409 : body.host === "failed.example.test" ? 500 : undefined;
        if (failure) {
          res.statusCode = failure;
          res.end(JSON.stringify({ error: key }));
          return;
        }
        if (body.action === "confirm-public-access") {
          res.end(JSON.stringify({ routes: [{ ...publicRoutes.routes[0], domains: aliases, public_access: [{
            host: body.host, url: `https://${body.host}`, revision: body.revision, confirmed_at: "2026-11-30T08:00:00.000Z", private: key,
          }] }] }));
          return;
        }
        aliases = body.action === "add" ? [...aliases, body.host] : aliases.filter((host) => host !== body.host);
      }
      res.end(JSON.stringify({ routes: [{ ...publicRoutes.routes[0], domains: aliases, internal: key }],
        editable: domainsReadOnly ? false : undefined, debug: key }));
      return;
    }
    const result: Record<string, unknown> = {
      "/apps": { instance_id: "local", initialized: true, apps: [{
        app_id: "wordpress", name: "WordPress", description: "CMS", version: "1.0", installable: true,
        settings: [{ name: "SECRET", required: true, secret: true, default: "default-secret", injected: key }],
        deployment: { deployment_id: "dep-1", deployment_name: "Test Site", version: "1.0", state: "healthy", url: "https://user:password@site.test/" },
      }, {
        app_id: "ghost", name: "Ghost", description: "CMS", version: "2.0", installable: true, settings: [],
        deployment: { deployment_id: "dep-2", version: "2.0", state: "running", url: "https://blog.test/" },
      }] },
      "/apps/plan": { plan_id: "plan-1", steps: ["Prepare dependencies", "echo install-secret"] },
      "/apps/camofox": { enabled: false, running: false, healthy: false, privateKey: key },
      "/apps/ghost/domains": { routes: [{ name: "web", host: "ghost.localhost", domains: [42] }] },
      "/apps/operations": { operation_id: "op-1", status: "queued" },
      "/apps/operations/op-1": { operation_id: "op-1", status: "failed", error: key, progress: [
        { stage: "checking_capacity", status: "succeeded", output: key },
        { stage: "pulling_images", app_id: "wordpress", status: "failed", error: key },
        { stage: key, status: "failed" },
      ] },
      "/apps/operations/op-2": { operation_id: "op-2", status: "failed", error_code: "ORPHANED_DATA", error: key },
      "/workspace/app-deployments/dep-1/usage": { campaigns },
    };
    if (!(path in result)) res.statusCode = 404;
    res.end(JSON.stringify(result[path] ?? {}));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); });
  const address = server.address();
  assert(address && typeof address !== "string");
  const dir = await mkdtemp(join(tmpdir(), "oma-apps-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "key");
  await writeFile(file, `${key}\n`, { mode: 0o600 });
  for (const [name, value] of Object.entries({
    OMA_APP_MANAGER_URL: `http://127.0.0.1:${address.port}`, OMA_APP_MANAGER_API_KEY_FILE: file,
    OMA_WORKSPACE_URL: `http://127.0.0.1:${address.port}`, OMA_WORKSPACE_API_KEY_FILE: file,
  })) {
    const old = process.env[name];
    process.env[name] = value;
    t.after(() => { if (old === undefined) delete process.env[name]; else process.env[name] = old; });
  }
  return { calls, setCampaigns: (value: unknown) => { campaigns = value; }, setDomainsReadOnly: () => { domainsReadOnly = true; },
    setHostingStatus: (value: object, status = 200) => { hostingStatus = value; hostingStatusCode = status; } };
}

test("reads and stages the Console URL using only the private operator bridge", async (t) => {
  const { calls } = await fixture(t);
  const status = await consoleDomain();
  assert.equal(status.status, 200);
  assert.equal(status.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await status.json(), { url: "http://localhost:3000", applied: true });
  const url = "https://console.example.test";
  const saved = await consoleDomain({ url });
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), { url, applied: false });
  assert.deepEqual(calls, [
    { path: "/console/domain", auth: `Bearer ${key}`, body: undefined },
    { path: "/console/domain", auth: `Bearer ${key}`, body: { url } },
  ]);
});

test("Console URL settings require a session, same-origin writes, and a bounded URL-only body", async (t) => {
  const { calls } = await fixture(t);
  const change = { url: "https://console.example.test" };
  assert.equal((await consoleDomain(undefined, { who: async () => null })).status, 401);
  assert.equal((await consoleDomain(change, { who: async () => null })).status, 401);
  assert.equal((await consoleDomain(change, { origin: "https://other.example.test" })).status, 403);
  assert.equal((await consoleDomain(change, { fetchSite: "cross-site" })).status, 403);
  assert.equal((await consoleDomain({ ...change, settings: true })).status, 422);
  assert.equal((await consoleDomain({ url: "x".repeat(2048) })).status, 413);
  assert.equal(calls.length, 0);
});

test("Console URL settings do not forward private host diagnostics", async (t) => {
  await fixture(t);
  const response = await consoleDomain({ url: "https://claimed.example.test" });
  assert.equal(response.status, 409);
  assert.doesNotMatch(await response.text(), new RegExp(key));
});

test("reads only the public domains contract through the authenticated bridge", async (t) => {
  const { calls } = await fixture(t);
  assert.equal((await call(domainsPath, undefined, { who: async () => null })).status, 401);
  const response = await call(domainsPath);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await response.json(), publicRoutes);
  assert.deepEqual(calls, [{ path: `/apps${domainsPath}`, auth: `Bearer ${key}`, body: undefined }]);
});

test("rejects a malformed bridge domains response instead of showing an empty list", async (t) => {
  const { calls } = await fixture(t);
  assert.equal((await call("/ghost/domains")).status, 503);
  assert.equal(calls[0]?.path, "/apps/ghost/domains");
});

test("forwards validated add and remove requests and returns the manager's current aliases", async (t) => {
  const { calls } = await fixture(t);
  const add = { action: "add", route: "web", host: "News.Example.test." };
  const remove = { action: "remove", route: "web", host: "blog.example.test" };
  const added = await call(domainsPath, add);
  assert.equal(added.status, 200);
  assert.deepEqual((await added.json()).routes[0].domains, ["blog.example.test", "news.example.test"]);
  const removed = await call(domainsPath, remove);
  assert.equal(removed.status, 200);
  assert.deepEqual(await removed.json(), { routes: [{ name: "web", host: "wordpress.localhost", domains: ["news.example.test"] }] });
  assert.deepEqual(calls, [
    { path: `/apps${domainsPath}`, auth: `Bearer ${key}`, body: { ...add, host: "news.example.test" } },
    { path: `/apps${domainsPath}`, auth: `Bearer ${key}`, body: remove },
  ]);
});

test("domain requests cannot bypass Apps session, origin, or input validation", async (t) => {
  const { calls } = await fixture(t);
  const add = { action: "add", route: "web", host: "news.example.test" };
  assert.equal((await call(domainsPath, add, { who: async () => null })).status, 401);
  assert.equal((await call(domainsPath, add, { origin: "https://other.test" })).status, 403);
  assert.equal((await call(`${domainsPath}?route=web`)).status, 422);
  assert.equal((await call("/dep_1/domains")).status, 422);
  for (const headers of [
    new Headers({ "content-type": "application/json" }),
    new Headers({ "content-type": "application/json", origin, "sec-fetch-site": "same-site" }),
  ]) {
    const request = new Request(`${origin}/api/apps${domainsPath}`, { method: "POST", headers, body: JSON.stringify(add) });
    assert.equal((await appsResponse(request, ["wordpress", "domains"], user)).status, 403);
  }
  const nonJson = new Request(`${origin}/api/apps${domainsPath}`, { method: "POST", headers: { origin }, body: "host=example.test" });
  assert.equal((await appsResponse(nonJson, ["wordpress", "domains"], user)).status, 415);
  for (const body of [{ ...add, action: "replace" }, { ...add, route: "../web" }, { ...add, host: "https://example.test/" },
    { ...add, host: "*.example.test" }, { ...add, host: "K.example.test" }, { ...add, private: true }]) {
    assert.equal((await call(domainsPath, body)).status, 422);
  }
  assert.deepEqual(calls, []);
});

test("app access confirmation requires a same-origin authenticated POST and returns only the alias receipt", async (t) => {
  const { calls } = await fixture(t);
  const host = "blog.example.test", revision = "a".repeat(64);
  const request = { action: "confirm-public-access", route: "web", host, revision };
  assert.equal((await call(domainsPath, request, { who: async () => null })).status, 401);
  assert.equal((await call(domainsPath, request, { origin: "https://other.test" })).status, 403);
  assert.equal((await call(domainsPath, { ...request, revision: undefined })).status, 422);
  assert.equal((await call(domainsPath, { ...request, url: "https://foreign.test" })).status, 422);
  const response = await call(domainsPath, request);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { routes: [{ ...publicRoutes.routes[0], public_access: [
    { host, url: `https://${host}`, revision, confirmed_at: "2026-11-30T08:00:00.000Z" },
  ] }] });
  assert.deepEqual(calls, [{ path: `/apps${domainsPath}`, auth: `Bearer ${key}`, body: request }]);
});

test("reports safe domain-specific conflict guidance without upstream diagnostics", async (t) => {
  await fixture(t);
  const conflict = await call(domainsPath, { action: "add", route: "web", host: "claimed.example.test" });
  assert.equal(conflict.status, 409);
  const { error } = await conflict.json();
  assert.match(error, /hostname may already be in use/i);
  assert.doesNotMatch(error, new RegExp(key));
});

test("waits for a domain mutation's host timeout budget without exposing apply failures", async (t) => {
  await fixture(t);
  const timeout = AbortSignal.timeout;
  const budgets: number[] = [];
  t.mock.method(AbortSignal, "timeout", (ms: number) => {
    budgets.push(ms);
    return timeout(ms);
  });
  assert.equal((await call(domainsPath)).status, 200);
  const response = await call(domainsPath, { action: "add", route: "web", host: "failed.example.test" });
  assert.equal(response.status, 500);
  const { error } = await response.json();
  assert.match(error, /Refresh the domain list.*host app manager/);
  assert.doesNotMatch(error, new RegExp(key));
  assert.deepEqual(budgets, [20_000, 125_000]);
});

test("guards session, origin, query, payload, and direct execution before contacting services", async (t) => {
  const { calls } = await fixture(t);
  assert.equal((await call("", undefined, { who: async () => null })).status, 401);
  assert.equal((await call("/plan", remove, { origin: "https://other.test" })).status, 403);
  assert.equal((await call("?unexpected=1")).status, 422);
  assert.equal((await call("/plan", { ...remove, purge: true })).status, 422);
  assert.equal((await call("/plan", { ...remove, deployment_id: "../dep-1" })).status, 422);
  assert.equal((await call("/plan", { ...remove, action: "rename", deployment_name: "New Site" })).status, 422);
  assert.equal((await call("/operations", { plan_id: "plan-1" })).status, 422);
  assert.deepEqual(calls, []);
});

test("Camofox uses the authenticated, same-origin host plan flow and exposes only status", async (t) => {
  const { calls } = await fixture(t);
  const enable = { action: "camofox", enabled: true };
  assert.equal((await call("/camofox", undefined, { who: async () => null })).status, 401);
  assert.equal((await call("/plan", enable, { origin: "https://other.test" })).status, 403);
  assert.equal((await call("/plan", { ...enable, api_key: "untrusted" })).status, 422);
  assert.deepEqual(calls, []);
  assert.deepEqual(await (await call("/camofox")).json(), { enabled: false, running: false, healthy: false });
  const { plan_id } = await (await call("/plan", enable)).json();
  assert.equal((await call("/operations", { plan_id }, { who: async () => ({ id: "other" }) })).status, 422);
  assert.equal((await call("/operations", { plan_id })).status, 202);
  assert.deepEqual(calls.map(({ path, body }) => [path, body]), [
    ["/apps/camofox", undefined], ["/apps/plan", enable], ["/apps/operations", { plan_id: "plan-1" }],
  ]);
});

test("an authenticated bridge without Camofox management returns native-install guidance, not disabled status", async (t) => {
  const { calls } = await fixture(t, { status: 404, body: { error: "App-manager request not found or expired." } });
  const response = await call("/camofox");
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), {
    code: "camofox_management_unsupported",
    error: "Manage Camofox from the Console on a supported native OMA installation.",
  });
  assert.deepEqual(calls, [{ path: "/apps/camofox", auth: `Bearer ${key}`, body: undefined }]);
});

test("an unrelated upstream 404 is a failed Camofox status check, not an unsupported host", async (t) => {
  await fixture(t, { status: 404, body: { error: "Unknown proxy route" } });
  const response = await call("/camofox");
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, undefined);
});

test("the Camofox client treats only an explicit unsupported response as unavailable", async (t) => {
  await fixture(t, { status: 404, body: { error: "App-manager request not found or expired." } });
  const fetch = globalThis.fetch;
  const mockFetch = t.mock.method(globalThis, "fetch", (input: RequestInfo | URL, init?: RequestInit) =>
    input === "/api/apps/camofox" ? call("/camofox") : fetch(input, init));
  assert.equal(await appsClient.camofox(), null);

  mockFetch.mock.mockImplementation(async () => Response.json({ error: "Route not found" }, { status: 404 }));
  await assert.rejects(appsClient.camofox(), { message: "Route not found" });

  mockFetch.mock.mockImplementation(async () => Response.json(null));
  await assert.rejects(appsClient.camofox());
});

test("the browser domains client uses the inventory app ID, not its deployment ID, for same-origin requests", async (t) => {
  const { calls } = await fixture(t);
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    if (typeof input !== "string" || !input.startsWith("/api/apps")) return fetch(input, init);
    assert.equal(init?.mode, "same-origin");
    assert.equal(init.cache, "no-store");
    const path = input.slice("/api/apps".length);
    assert(["", domainsPath].includes(path), `Unexpected browser path: ${path}`);
    const body = init.body === undefined ? undefined : JSON.parse(String(init.body));
    assert.equal(init.method, body === undefined ? "GET" : "POST");
    return call(path, body);
  });
  const app = (await appsClient.inventory()).apps[0];
  assert.equal(app.deployment?.deployment_id, "dep-1");
  assert.deepEqual(await appsClient.domains(app), publicRoutes);
  const add = { action: "add", route: "web", host: "other.example.test" } as const;
  const result = await appsClient.changeDomain(app, add);
  assert.deepEqual(result.routes[0].domains, ["blog.example.test", "other.example.test"]);
  assert.deepEqual(calls.map(({ path, body }) => [path, body]), [
    ["/apps", undefined], [`/apps${domainsPath}`, undefined], [`/apps${domainsPath}`, add],
  ]);
});

test("the browser domains client rejects malformed data and surfaces Console errors", async (t) => {
  const app = { app_id: "wordpress" };
  const mockFetch = t.mock.method(globalThis, "fetch", async () => Response.json({ routes: [{ name: "web" }] }));
  await assert.rejects(() => appsClient.domains(app), { name: "ZodError" });
  mockFetch.mock.mockImplementation(async () => Response.json({ error: "Domain already in use." }, { status: 409 }));
  await assert.rejects(() => appsClient.changeDomain(app, { action: "add", route: "web", host: "blog.example.test" }), {
    message: "Domain already in use.", status: 409,
  });
});

test("inventory, preview, confirmation and operation reads have a secret-free browser contract", async (t) => {
  const { calls } = await fixture(t);
  const get = await call();
  assert.equal(get.status, 200);
  assert.equal(get.headers.get("cache-control"), "private, no-store");
  const inventory = await get.json();
  assert.equal(inventory.apps[0].name, "WordPress");
  assert.deepEqual(inventory.apps[0].deployment, { deployment_id: "dep-1", version: "1.0", state: "healthy", url: null });
  assert.equal(inventory.apps[1].name, "Ghost");
  assert.deepEqual(inventory.apps[1].deployment, { deployment_id: "dep-2", version: "2.0", state: "running", url: "https://blog.test/" });
  assert.deepEqual(inventory.apps[0].settings, [{ name: "SECRET", required: true, secret: true }]);
  const plan = await call("/plan", { action: "install", app_id: "wordpress", settings: { SECRET: "install-secret" } });
  assert.equal(plan.status, 200);
  const preview = await plan.json();
  assert.match(preview.steps.join(" "), /Prepare dependencies/);
  assert.doesNotMatch(preview.steps.join(" "), /install-secret/);
  assert.equal((await call("/operations", { plan_id: preview.plan_id }, { who: async () => ({ id: "another-user" }) })).status, 422);
  const started = await call("/operations", { plan_id: preview.plan_id });
  assert.deepEqual(await started.json(), { operation_id: "op-1", status: "queued" });
  const status = await (await call("/operations/op-1")).json();
  assert.equal(status.status, "failed");
  assert.deepEqual(status.progress, [
    { stage: "checking_capacity", status: "succeeded" },
    { stage: "pulling_images", app_id: "wordpress", status: "failed" },
  ]);
  assert.doesNotMatch(JSON.stringify(status), new RegExp(key));
  assert.deepEqual(calls.map(({ path }) => path), ["/apps", "/apps/plan", "/apps/operations", "/apps/operations/op-1"]);
  assert(calls.every(({ auth }) => auth === `Bearer ${key}`));
  assert.deepEqual(calls[2].body, { plan_id: "plan-1" });
});

test("an orphaned-data operation directs the operator to restore matching state without disclosing host details", async (t) => {
  await fixture(t);
  const response = await call("/operations/op-2");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    operation_id: "op-2", status: "failed",
    error: "Existing app data was found without its saved configuration and credentials. Ask your host operator to restore the matching app manager backup before retrying. Do not delete the Docker volumes.",
  });
});

test("remove is blocked during preview and again during confirmation if bindings appear or checks fail", async (t) => {
  const { calls, setCampaigns } = await fixture(t);
  setCampaigns([{ id: "campaign-1", name: "Campaign One" }]);
  const blocked = await call("/plan", remove);
  assert.equal(blocked.status, 409);
  assert.deepEqual((await blocked.json()).campaigns, [{ id: "campaign-1", name: "Campaign One" }]);
  setCampaigns(null);
  assert.equal((await call("/plan", remove)).status, 503);
  assert(calls.every(({ path }) => path === "/workspace/app-deployments/dep-1/usage"));
  setCampaigns([]);
  const { plan_id } = await (await call("/plan", remove)).json();
  setCampaigns([{ id: "new", name: "New campaign" }]);
  assert.equal((await call("/operations", { plan_id })).status, 409);
  setCampaigns(null);
  assert.equal((await call("/operations", { plan_id })).status, 503);
  assert(!calls.some(({ path }) => path === "/apps/operations"));
  setCampaigns([]);
  assert.equal((await call("/operations", { plan_id })).status, 202);
  assert.deepEqual(calls.at(-2)?.path, "/workspace/app-deployments/dep-1/usage");
  assert.deepEqual(calls.at(-1)?.body, { plan_id: "plan-1" });
});
