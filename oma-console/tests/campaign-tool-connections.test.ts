import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readCampaignToolConnections, saveCampaignIntegrationConnection, saveCampaignConfiguration } from "../lib/server/agent-workspace";

const revision = "a".repeat(64);
const binding = { source: "oma-managed", instance_id: "inst_0123456789ab", app_id: "wordpress",
  deployment_id: "74f98ef1-888f-4fb8-ad4e-89eb1c38ff1c" } as const;
const credentials = { username: "editor", application_password: "synthetic app password" };
const integration = {
  id: "wordpress", name: "WordPress", composio: "wordpress_com", local: true,
  binding, explicit: true, effective_source: "oma-managed", composio_status: "not-selected",
  deployments: [{ ...binding, deployment_name: "Company Blog", state: "running", url: "http://blog.local/" }],
  local_status: "ready", external_endpoints: [{ id: "approved-1", name: "Approved endpoint" }], applied: false,
};

test("reads tool sources without leaking unknown properties and stages only a typed binding", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "oma-"));
  const socket = join(dir, "ws");
  const previous = process.env.OMA_WORKSPACE_SOCKET;
  const path = "/workspace/campaigns/demo";
  const legacy = { configured: false, connections: {} };
  const configuration = { revision, provider: "", modelId: "", baseUrl: "", hasModelKey: false };
  let returned: unknown = legacy;
  let conflict = false;
  const writes: { method?: string; url?: string; body: unknown }[] = [];
  const server = createServer(async (req, res) => {
    if (req.url === `${path}/tool-connections`) {
      res.end(JSON.stringify(returned));
      return;
    }
    if (req.url === "/workspace") {
      res.end(JSON.stringify({ brands: [], playbooks: [], agents: [], skipped: 0, campaigns: [{
        id: "demo", name: "Demo", description: "", playbookId: "", version: "", orchestrator: "",
        agentIds: [], goals: [], plans: [], board: "", configuration,
        manualIntegrations: [{ id: "wordpress", name: "WordPress", url: "" }],
      }] }));
      return;
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    writes.push({ method: req.method, url: req.url, body: JSON.parse(body) });
    if (conflict) res.writeHead(409).end(JSON.stringify({ message: credentials.application_password }));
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
    ...integration, id: "github", composio: "github", local: false, binding: null, explicit: false,
    effective_source: "composio", composio_status: "unavailable", deployments: [],
  }] };
  const modern = await readCampaignToolConnections("demo");
  assert.equal(modern.integrations?.[0]?.deployments[0]?.deployment_name, "Company Blog");
  assert.deepEqual(modern.integrations?.[0]?.binding, binding);
  assert.equal(modern.integrations?.[1]?.composio_status, "unavailable");
  assert.equal(modern.revision, revision);
  assert.doesNotMatch(JSON.stringify(modern), /synthetic app password/);

  const input = { revision, integration_id: "wordpress", binding, credentials };
  assert.deepEqual(await saveCampaignIntegrationConnection("demo", input), { staged: true });
  assert.deepEqual(writes.splice(0), [{ method: "POST", url: `${path}/integration-connection`, body: input }]);
  await assert.rejects(saveCampaignIntegrationConnection("demo", { ...input, binding: { source: "external-mcp", url: "https://unapproved.test" } }));
  assert.deepEqual(writes, []);
  conflict = true;
  await assert.rejects(saveCampaignIntegrationConnection("demo", input), { status: 409, message: "This campaign changed. Reload it and try again." });
  conflict = false;
  writes.length = 0;
  const model = { ...configuration, modelKey: "" };
  assert.equal((await saveCampaignConfiguration("demo", model, true)).deployed, true, "local selection doesn't need a legacy MCP URL");
  assert.deepEqual(writes.splice(0).map(({ url }) => url), ["config", "sync", "deploy", "lifecycle"].map((part) => `${path}/${part}`));
  returned = { ...legacy, integrations: [{ ...integration, deployments: [] }] };
  assert.match((await saveCampaignConfiguration("demo", model, true)).error ?? "", /WordPress/);
  assert.deepEqual(writes, []);

  const disconnect = { revision, integration_id: "wordpress", binding: null };
  assert.deepEqual(await saveCampaignIntegrationConnection("demo", disconnect), { staged: true });
  assert.deepEqual(writes.splice(0), [{ method: "POST", url: `${path}/integration-connection`, body: disconnect }]);
  returned = { ...legacy, integrations: [{ ...integration, binding: null, effective_source: null, applied: true }] };
  assert.equal((await saveCampaignConfiguration("demo", model, true)).deployed, true, "explicit disconnect is not a legacy MCP requirement");
});
