import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import Module, { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  readCampaignToolConnections, refreshCampaignToolConnections, saveCampaignIntegrationConnection, saveCampaignConfiguration,
} from "../lib/server/agent-workspace";

const revision = "a".repeat(64);
const binding = { source: "oma-managed", instance_id: "inst_0123456789ab", app_id: "wordpress",
  deployment_id: "74f98ef1-888f-4fb8-ad4e-89eb1c38ff1c" } as const;
const credentials = { username: "editor", application_password: "synthetic app password" };
const deployment = { instance_id: binding.instance_id, app_id: binding.app_id, deployment_id: binding.deployment_id,
  state: "running", url: "http://blog.local/" };
const integration = {
  id: "wordpress", name: "Wordpress", composio: "wordpress_com", local: true,
  binding, explicit: true, effective_source: "oma-managed", composio_status: "not-selected",
  deployments: [deployment],
  local_status: "ready", external_endpoints: [{ id: "approved-1", name: "Approved endpoint" }], applied: false,
};
const legacySuggestion = {
  id: "reddit", name: "Reddit", composio: "reddit", local: false, binding: null, explicit: false,
  effective_source: null, composio_status: "not-selected", deployments: [], local_status: "unsupported",
  external_endpoints: [], applied: true, suggested: true,
};

test("reads tool sources without leaking unknown properties and stages only a typed binding", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "oma-"));
  const socket = join(dir, "ws");
  const previous = process.env.OMA_WORKSPACE_SOCKET;
  const path = "/workspace/campaigns/demo";
  const legacy = { configured: false, connections: {} };
  const configuration = { revision, provider: "", modelId: "", baseUrl: "", hasModelKey: false };
  let returned: unknown = legacy;
  let error: { status: number; message: string } | undefined;
  let refreshError: { status: number; message: string } | undefined;
  let rejectFresh = false;
  const connectionCalls: { method?: string; body?: unknown }[] = [];
  const writes: { method?: string; url?: string; body: unknown }[] = [];
  const server = createServer(async (req, res) => {
    if (req.url === `${path}/tool-connections`) {
      if (req.method === "POST") {
        let body = "";
        for await (const chunk of req) body += chunk;
        connectionCalls.push({ method: req.method, body: JSON.parse(body) });
        if (rejectFresh && JSON.parse(body).fresh) {
          res.writeHead(422).end(JSON.stringify({ message: "Refresh campaign tools without supplying connection settings." }));
          return;
        }
        if (refreshError) {
          res.writeHead(refreshError.status).end(JSON.stringify({ message: refreshError.message }));
          return;
        }
      } else {
        connectionCalls.push({ method: req.method });
      }
      res.end(JSON.stringify(returned));
      return;
    }
    if (req.url === "/workspace") {
      res.end(JSON.stringify({ brands: [], playbooks: [], agents: [], skipped: 0, campaigns: [{
        id: "demo", name: "Demo", description: "", playbookId: "", version: "", orchestrator: "",
        agentIds: [], goals: [], plans: [], board: "", configuration,

      }] }));
      return;
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    writes.push({ method: req.method, url: req.url, body: JSON.parse(body) });
    if (error) res.writeHead(error.status).end(JSON.stringify({ message: error.message }));
    else if (req.url?.endsWith("/lifecycle")) res.end(JSON.stringify({ id: "demo", state: "resumed", revision }));
    else res.end(JSON.stringify({ ...configuration, credentials }));
  });
  t.after(async () => {
    if (previous === undefined) delete process.env.OMA_WORKSPACE_SOCKET;
    else process.env.OMA_WORKSPACE_SOCKET = previous;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(socket, resolve));
  process.env.OMA_WORKSPACE_SOCKET = socket;

  assert.deepEqual(await readCampaignToolConnections("demo"), legacy);
  returned = { configured: true, connections: {}, revision, integrations: [{ ...integration, credentials }, {
    ...integration, id: "github", name: "GitHub", composio: "github", local: false, binding: null, explicit: false,
    effective_source: null, composio_status: "not-selected", deployments: [],
  }, {
    ...integration, id: "legacy", name: "Legacy", deployments: [{ ...deployment, deployment_name: "Company Blog" }],
  }, legacySuggestion] };
  const modern = await readCampaignToolConnections("demo");
  assert.deepEqual(modern.integrations?.[0]?.deployments, [deployment]);
  assert.deepEqual(modern.integrations?.[2]?.deployments, [deployment]);
  assert.equal(modern.integrations?.[0]?.name, "WordPress");
  assert.equal(modern.integrations?.[1]?.name, "GitHub");
  assert.deepEqual(modern.integrations?.[0]?.binding, binding);
  assert.equal(modern.integrations?.[1]?.composio_status, "not-selected");
  assert.deepEqual(modern.integrations?.map(({ id }) => id), ["wordpress", "github", "legacy"]);
  assert.equal(modern.revision, revision);
  assert.doesNotMatch(JSON.stringify(modern), /synthetic app password/);
  assert.deepEqual(connectionCalls.splice(0), [{ method: "GET" }, { method: "GET" }]);

  assert.deepEqual(await refreshCampaignToolConnections("demo"), modern);
  assert.deepEqual(connectionCalls.splice(0), [{ method: "POST", body: {} }]);
  // Check again asks the agent for a fresh Composio answer; an agent from before the cache turns that down.
  assert.deepEqual(await refreshCampaignToolConnections("demo", true), modern);
  assert.deepEqual(connectionCalls.splice(0), [{ method: "POST", body: { fresh: true } }]);
  rejectFresh = true;
  assert.deepEqual(await refreshCampaignToolConnections("demo", true), modern);
  assert.deepEqual(connectionCalls.splice(0), [{ method: "POST", body: { fresh: true } }, { method: "POST", body: {} }]);
  rejectFresh = false;
  refreshError = { status: 404, message: "Unknown workspace request." };
  assert.deepEqual(await refreshCampaignToolConnections("demo"), modern);
  assert.deepEqual(connectionCalls.splice(0), [{ method: "POST", body: {} }, { method: "GET" }]);
  refreshError = { status: 405, message: "Method not allowed." };
  assert.deepEqual(await refreshCampaignToolConnections("demo"), modern);
  assert.deepEqual(connectionCalls.splice(0), [{ method: "POST", body: {} }, { method: "GET" }]);
  refreshError = { status: 404, message: "Campaign not found." };
  await assert.rejects(refreshCampaignToolConnections("demo"), refreshError);
  assert.deepEqual(connectionCalls.splice(0), [{ method: "POST", body: {} }]);
  refreshError = undefined;

  const require = createRequire(import.meta.url);
  const dalPath = require.resolve("../lib/dal.ts");
  const routePath = require.resolve("../app/api/campaigns/[id]/tools/route.ts");
  const previousDal = require.cache[dalPath];
  const dal = new Module(dalPath);
  dal.exports = { getSessionUser: async () => ({ id: "operator" }) };
  dal.loaded = true;
  require.cache[dalPath] = dal;
  t.after(() => {
    if (previousDal) require.cache[dalPath] = previousDal;
    else delete require.cache[dalPath];
    delete require.cache[routePath];
  });
  const { POST } = require(routePath) as typeof import("../app/api/campaigns/[id]/tools/route");
  const submit = (data: unknown) => POST(new Request("https://console.test/api/campaigns/demo/tools", {
    method: "POST", headers: { origin: "https://console.test", "Content-Type": "application/json" },
    body: JSON.stringify(data),
  }), { params: Promise.resolve({ id: "demo" }) });
  assert.equal((await submit({ revision })).status, 422, "the former planner input cannot trigger a request");
  assert.deepEqual(connectionCalls, []);
  assert.deepEqual(writes, []);
  const refreshed = await submit({});
  assert.equal(refreshed.status, 200);
  assert.deepEqual(await refreshed.json(), modern);
  assert.deepEqual(connectionCalls.splice(0), [{ method: "POST", body: {} }]);
  assert.equal((await submit({ fresh: true })).status, 200);
  assert.deepEqual(connectionCalls.splice(0), [{ method: "POST", body: { fresh: true } }]);
  for (const invalid of [{ fresh: "yes" }, { fresh: true, revision }]) {
    assert.equal((await submit(invalid)).status, 422);
  }
  assert.deepEqual(connectionCalls, []);

  const input = { revision, integration_id: "wordpress", binding };
  assert.deepEqual(await saveCampaignIntegrationConnection("demo", input), { staged: true });
  assert.deepEqual(writes.splice(0), [{ method: "POST", url: `${path}/integration-connection`, body: input }]);
  await assert.rejects(saveCampaignIntegrationConnection("demo", { ...input, credentials }), { status: 422 });
  await assert.rejects(saveCampaignIntegrationConnection("demo", { ...input, binding: { source: "external-mcp", url: "https://unapproved.test" } }));
  assert.deepEqual(writes, []);
  const external = { revision, integration_id: "slack", binding: { source: "external-mcp", endpoint_id: "approved-1" } };
  assert.deepEqual(await saveCampaignIntegrationConnection("demo", external), { staged: true });
  assert.deepEqual(writes.splice(0), [{ method: "POST", url: `${path}/integration-connection`, body: external }]);

  error = { status: 409, message: credentials.application_password };
  await assert.rejects(saveCampaignIntegrationConnection("demo", input), { status: 409, message: "This campaign changed. Reload it and try again." });
  error = undefined;
  writes.length = 0;
  const model = { ...configuration, modelKey: "" };
  const unconnected = await saveCampaignConfiguration("demo", model, true);
  assert.equal(unconnected.error, "Connect GitHub before starting, or remove it from the campaign’s tools.",
    "every tool the campaign keeps must be connected to start");
  assert.deepEqual(writes, [], "a blocked start changes nothing");
  assert.deepEqual(connectionCalls.splice(0), [{ method: "GET" }]);
  // Removing the tool it doesn't want lets it start.
  returned = { ...legacy, integrations: [integration] };
  assert.equal((await saveCampaignConfiguration("demo", model, true)).deployed, true);
  assert.deepEqual(writes.splice(0).map(({ url }) => url), ["config", "sync", "deploy", "lifecycle"].map((part) => `${path}/${part}`));
  connectionCalls.length = 0;
  returned = { ...legacy, integrations: [integration, legacySuggestion] };
  assert.equal((await saveCampaignConfiguration("demo", model, true)).deployed, true, "legacy recommendations do not block start");
  assert.deepEqual(writes.splice(0).map(({ url }) => url), ["config", "sync", "deploy", "lifecycle"].map((part) => `${path}/${part}`));
  returned = { ...legacy, integrations: [{ ...integration, name: "WordPress", deployments: [] }] };
  assert.match((await saveCampaignConfiguration("demo", model, true)).error ?? "", /WordPress/);
  assert.deepEqual(writes, []);

  await assert.rejects(saveCampaignIntegrationConnection("demo", { revision, integration_id: "wordpress" }), { status: 422 });
  assert.deepEqual(writes, [], "an omitted binding is not an opt-out");
  const disconnect = { revision, integration_id: "wordpress", binding: null };
  assert.deepEqual(await saveCampaignIntegrationConnection("demo", disconnect), { staged: true });
  assert.deepEqual(writes.splice(0), [{ method: "POST", url: `${path}/integration-connection`, body: disconnect }]);
  returned = { ...legacy, integrations: [{ ...integration, binding: null, effective_source: null, applied: true }] };
  const disconnected = await saveCampaignConfiguration("demo", model, true);
  assert.match(disconnected.error ?? "", /^Connect WordPress before starting, or remove it/, "no connection is not a way to start without it");
  assert.deepEqual(writes, []);
  returned = { ...legacy, integrations: [] };
  assert.equal((await saveCampaignConfiguration("demo", model, true)).deployed, true, "a campaign without tools starts");
});
