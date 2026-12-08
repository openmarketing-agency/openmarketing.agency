import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { composioConnectUrl, connectionForSource, externalMcpChoices, localAppPreview, toolSourceOptions } from "../lib/campaign-tools-view";
import type { CampaignToolConnections, SavedCampaign, ToolIntegration } from "../lib/server/agent-workspace";

const deployment = { instance_id: "host-1", app_id: "wordpress", deployment_id: "site-1", state: "running", url: "https://blog.test/" };
const binding = { source: "oma-managed", instance_id: "host-1", app_id: "wordpress", deployment_id: "site-1" } as const;
const row: ToolIntegration = {
  id: "wordpress", name: "WordPress", local: true, composio: "wordpress_com", binding: null,
  deployments: [deployment], local_status: "running", external_endpoints: [{ id: "endpoint-1", name: "Approved publisher" }], applied: true,
};
const status: CampaignToolConnections = { configured: true, connections: { wordpress_com: true } };

test("lists campaign integrations together and opens Composio Connect for missing authorization", (t) => {
  const require = createRequire(import.meta.url);
  const actionsPath = require.resolve("../app/actions/workspace.ts");
  const rowPath = require.resolve("../components/campaign-integration-row.tsx");
  const toolsPath = require.resolve("../components/campaign-tools.tsx");
  const original = require.cache[actionsPath];
  const actions = new Module(actionsPath);
  actions.exports = { saveCampaignIntegrationConnectionAction: () => { assert.fail("Rendering must not save a connection"); } };
  actions.loaded = true;
  require.cache[actionsPath] = actions;
  const css = require.extensions[".css"];
  require.extensions[".css"] = () => {};
  t.after(() => {
    if (original) require.cache[actionsPath] = original;
    else delete require.cache[actionsPath];
    if (css) require.extensions[".css"] = css;
    else delete require.extensions[".css"];
    delete require.cache[rowPath];
    delete require.cache[toolsPath];
  });
  const { CampaignIntegrationRow } = require(rowPath) as typeof import("../components/campaign-integration-row");
  const { CampaignIntegrations } = require(toolsPath) as typeof import("../components/campaign-tools");
  const props = { status, campaignId: "demo", revision: "a".repeat(64), disabled: false, refresh() {} };

  const selected = renderToStaticMarkup(createElement(CampaignIntegrationRow, { ...props, row }));
  assert.match(selected, />No source chosen</);
  assert.match(selected, />Composio account authorized · not selected for this campaign</);
  assert.doesNotMatch(selected, /data-connected=|Saved source|sync required/);
  assert.match(selected, />Change source<\/button>/);

  const unsynced = renderToStaticMarkup(createElement(CampaignIntegrationRow, { ...props, row: { ...row, applied: false } }));
  assert.match(unsynced, />No source chosen</);
  assert.match(unsynced, />Sync required</);
  assert.doesNotMatch(unsynced, /Saved source|Saved · sync required/);

  const optedOut = renderToStaticMarkup(createElement(CampaignIntegrationRow, {
    ...props, row: { ...row, explicit: true, applied: false },
  }));
  assert.match(optedOut, />Saved source: No connection</);
  assert.match(optedOut, />Composio account authorized · not selected for this campaign</);
  assert.match(optedOut, />Saved · sync required</);

  const missing = { configured: true, connections: { wordpress_com: false } };
  const optedOutWithoutAuth = renderToStaticMarkup(createElement(CampaignIntegrationRow, {
    ...props, row: { ...row, explicit: true }, status: missing,
  }));
  assert.doesNotMatch(optedOutWithoutAuth, /Open Composio Connect|>Not connected</);
  const bound: ToolIntegration = { ...row, binding: { source: "composio" } };
  const reconnect = renderToStaticMarkup(createElement(CampaignIntegrationRow, { ...props, row: bound, status: missing }));
  assert.match(reconnect, />Not connected</);
  assert.match(reconnect, /href="https:\/\/dashboard\.composio\.dev\/~\/connect\/apps\?q=WordPress"[^>]*>Open Composio Connect<\/a>/);
  // Composio Connect opens searched for the tool, by its name or else its toolkit slug.
  assert.equal(composioConnectUrl({ name: "Bing Webmaster Tools", composio: "bing_webmaster_tools" }),
    "https://dashboard.composio.dev/~/connect/apps?q=Bing+Webmaster+Tools");
  assert.equal(composioConnectUrl({ name: " ", composio: "toolfound_mcp" }), "https://dashboard.composio.dev/~/connect/apps?q=toolfound+mcp");
  assert.match(reconnect, />Change source<\/button>/);

  const connected = renderToStaticMarkup(createElement(CampaignIntegrationRow, { ...props, row: bound }));
  assert.match(connected, />Current source: Composio</);
  assert.match(connected, /data-connected="true">Composio account authorized/);
  assert.doesNotMatch(connected, /Open Composio Connect/);

  const savedComposio = renderToStaticMarkup(createElement(CampaignIntegrationRow, {
    ...props, row: { ...bound, explicit: true, applied: false },
  }));
  assert.match(savedComposio, />Saved source: Composio</);
  assert.match(savedComposio, />Saved · sync required</);

  const gitHub: ToolIntegration = {
    ...row, id: "github", name: "GitHub", local: false, composio: "github", deployments: [],
  };
  const campaign: SavedCampaign = {
    id: "demo", name: "Demo", description: "", version: "", playbookId: "", orchestrator: "", agentIds: [],
    goals: [], plans: [], board: "",
  };
  const combined = renderToStaticMarkup(createElement(CampaignIntegrations, {
    campaign, disabled: false, refresh() {},
    status: { loading: false, data: { ...status, revision: props.revision, integrations: [bound, gitHub],
      connections: { ...status.connections, github: false } } },
  }));
  assert.equal(combined.match(/<ul class="campaign-tools-list">/g)?.length, 1);
  assert.match(combined, /<h3 id="campaign-integrations">Integrations<\/h3>/);
  assert.match(combined, /WordPress.*GitHub.*Not connected.*Open Composio Connect/);
  assert.equal(combined.match(/>GitHub<\/strong>/g)?.length, 1);
  assert.doesNotMatch(combined, /No integrations saved/);
});

function choice(source: Parameters<typeof connectionForSource>[3], integration = row) {
  return connectionForSource(integration, status, localAppPreview(integration), source);
}

test("a unique local match previews the site and maps only the observed IDs to the binding", () => {
  assert.deepEqual(localAppPreview(row), { state: "ready", url: deployment.url, replaced: false, binding });
  assert.deepEqual(choice({ source: "oma-managed" }), binding);
  assert.equal(choice({ source: "" }), undefined, "previewing inventory alone is not a connection choice");
  for (const deployments of [[deployment, deployment], [{ ...deployment, app_id: "ghost" }]]) {
    const invalid = { ...row, deployments };
    assert.equal(localAppPreview(invalid).state, "unavailable");
    assert.equal(choice({ source: "oma-managed" }, invalid), undefined);
  }
});

test("a supported non-WordPress app uses the same automatic local selection without a Composio mapping", () => {
  for (const [id, name] of [["ghost", "Ghost"], ["listmonk", "Listmonk"], ["umami", "Umami"]]) {
    const installation = { ...deployment, app_id: id, url: `https://${id}.test/` };
    const integration = { ...row, id, name, composio: null, deployments: [installation] };
    assert.equal(localAppPreview(integration).url, installation.url);
    assert.deepEqual(choice({ source: "oma-managed" }, integration), { ...binding, app_id: id });
    assert.equal(choice({ source: "composio" }, integration), undefined);
    assert.equal(choice({ source: "oma-managed" }, { ...integration, local_status: "unsupported" }), undefined);
  }
});

test("local readiness separates install, start, refresh, recovery and retry from a bound app", () => {
  for (const state of ["stopped", "starting", "unhealthy", "unavailable"] as const) {
    const notReady = { ...row, deployments: [{ ...deployment, state }], local_status: state };
    assert.equal(localAppPreview(notReady).state, state);
    assert.equal(choice({ source: "oma-managed" }, notReady), undefined);
  }
  assert.equal(localAppPreview({ ...row, deployments: [], local_status: "missing" }).state, "missing");
  assert.equal(localAppPreview({ ...row, deployments: [], local_status: "uninitialized" }).state, "uninitialized");
  assert.equal(localAppPreview({ ...row, local_status: "unavailable" }).state, "unavailable");
  assert.equal(choice({ source: "oma-managed" }, { ...row, local_status: "unhealthy" }), undefined);
  const unsafe = { ...row, deployments: [{ ...deployment, url: "https://user:secret@blog.test/" }] };
  assert.equal(localAppPreview(unsafe).url, undefined);
  assert.equal(choice({ source: "oma-managed" }, unsafe), undefined);
  const connected = { ...row, binding, local_status: "connected" };
  assert.equal(localAppPreview(connected).state, "connected");
  assert.equal(choice({ source: "oma-managed" }, connected), undefined);
  assert.deepEqual(choice({ source: "oma-managed" }, { ...connected, local_status: "needs-setup" }), binding);
});

test("replacement of any saved identity field cannot get the old binding", () => {
  for (const next of [{ ...deployment, deployment_id: "site-2" }, { ...deployment, instance_id: "host-2" }]) {
    const replaced = { ...row, binding, deployments: [next], local_status: "replaced" };
    assert.equal(localAppPreview(replaced).replaced, true);
    assert.deepEqual(choice({ source: "oma-managed" }, replaced), {
      source: "oma-managed", deployment_id: next.deployment_id, instance_id: next.instance_id, app_id: next.app_id,
    });
    assert.equal(replaced.binding, binding, "preview must not change the saved binding");
  }
  const removed = { ...row, binding, deployments: [], local_status: "replaced" };
  assert.equal(localAppPreview(removed).replaced, true);
  assert.equal(choice({ source: "oma-managed" }, removed), undefined);
  assert.equal(choice({ source: "oma-managed" }, { ...row, binding, local_status: "replaced" }), undefined, "a claimed replacement must have a different identity");
});

test("External MCP is selectable even without a local connector, toolkit or approved endpoint", () => {
  const externalOnly = { ...row, local: false, local_status: "unsupported", composio: null, deployments: [], external_endpoints: [] };
  assert.deepEqual(toolSourceOptions(externalOnly), [
    { source: "oma-managed", enabled: false }, { source: "composio", enabled: false },
    { source: "external-mcp", enabled: true }, { source: "none", enabled: true },
  ]);
  assert.equal(choice({ source: "external-mcp", endpointId: "endpoint-1" }, externalOnly), undefined);
  assert.deepEqual(choice({ source: "external-mcp", endpointId: "endpoint-1" }, { ...externalOnly, external_endpoints: row.external_endpoints }), {
    source: "external-mcp", endpoint_id: "endpoint-1",
  });
});

test("switching sources does not carry an endpoint selection or turn a local ID into an endpoint ID", () => {
  assert.deepEqual(choice({ source: "external-mcp", endpointId: "endpoint-1" }), { source: "external-mcp", endpoint_id: "endpoint-1" });
  assert.deepEqual(choice({ source: "oma-managed" }), binding);
  assert.deepEqual(choice({ source: "composio" }), { source: "composio" });
  assert.equal(choice({ source: "external-mcp" }), undefined);
  assert.equal(choice({ source: "external-mcp", endpointId: deployment.deployment_id }), undefined);
});

test("External MCP choices display registered names and save the stable ID", () => {
  const [named] = externalMcpChoices(row);
  assert.equal(named.label, "Approved publisher");
  assert.notEqual(named.value, named.label);
  assert.deepEqual(choice(named.selection), { source: "external-mcp", endpoint_id: "endpoint-1" });
  const renamed = { ...row, external_endpoints: [{ id: "endpoint-1", name: "Blog publisher" }] };
  assert.equal(externalMcpChoices(renamed)[0].label, "Blog publisher");
  assert.equal(externalMcpChoices(renamed)[0].value, named.value);
  assert.deepEqual(externalMcpChoices({ ...row, external_endpoints: [] }), []);
});

test("choosing the current Composio binding is a no-op, but an implicit source can still be saved", () => {
  assert.equal(choice({ source: "composio" }, { ...row, binding: { source: "composio" }, composio_status: "connected" }), undefined);
  assert.deepEqual(choice({ source: "composio" }, { ...row, composio_status: "connected" }), { source: "composio" });
});

test("No connection stages null before or after the default without revoking Composio authorization", () => {
  const none = { source: "none" } as const;
  const optedOut = { ...row, explicit: true };
  assert.equal(choice({ source: "" }), undefined, "the placeholder is not an opt-out");
  assert.equal(choice(none), null, "opt out before an automatic source has been saved");
  assert.equal(choice(none, { ...row, explicit: true, binding: { source: "composio" } }), null);
  assert.equal(choice(none, { ...row, explicit: true, binding }), null);
  assert.equal(choice(none, { ...row, explicit: true, binding: { source: "external-mcp", endpoint_id: "endpoint-1" } }), null);
  assert.equal(choice(none, optedOut), undefined, "already opted out");
  assert.equal(toolSourceOptions(optedOut).find(({ source }) => source === "none")?.enabled, false);
  assert.deepEqual(choice({ source: "composio" }, optedOut), { source: "composio" });
});

test("only a different approved External MCP endpoint is a complete new choice", () => {
  const saved: ToolIntegration = {
    ...row,
    binding: { source: "external-mcp", endpoint_id: "endpoint-1" },
    external_endpoints: [...row.external_endpoints, { id: "endpoint-2", name: "Another endpoint" }],
  };
  assert.equal(choice({ source: "external-mcp", endpointId: "endpoint-1" }, saved), undefined);
  assert.deepEqual(choice({ source: "external-mcp", endpointId: "endpoint-2" }, saved), { source: "external-mcp", endpoint_id: "endpoint-2" });
  assert.equal(choice({ source: "external-mcp", endpointId: "revoked" }, saved), undefined);
});

test("an Instant Composio toolkit can be chosen without a connected account", () => {
  const instant: ToolIntegration = {
    ...row, id: "composio-search", name: "Composio Search", local: false, composio: "composio_search",
    deployments: [], local_status: "unsupported", composio_status: "needs-setup", composio_instant: true,
  };
  const unconnected: CampaignToolConnections = { configured: true, connections: { composio_search: false } };
  const local = localAppPreview(instant);
  assert.deepEqual(connectionForSource(instant, unconnected, local, { source: "composio" }), { source: "composio" });
  assert.equal(connectionForSource({ ...instant, composio_instant: false }, unconnected, local, { source: "composio" }), undefined);
  assert.equal(connectionForSource(instant, { ...unconnected, configured: false }, local, { source: "composio" }), undefined);
});
