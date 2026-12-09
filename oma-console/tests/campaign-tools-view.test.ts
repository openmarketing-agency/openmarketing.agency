import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TriangleAlert } from "lucide-react";
import { ToolsChip } from "../components/campaign-tool-sync";
import { autoSyncDue, composioConnectUrl, connectionForSource, customAuthGuide, toolkitAuthGuide, externalMcpChoices, localAppPreview, maxAutoSyncs, needsConnectStep, toolSourceOptions, toolState, toolStep, toolSyncNotice, toolsSummary, toolVia, toolWay } from "../lib/campaign-tools-view";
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
  const editorsPath = require.resolve("../components/campaign-editors.tsx");
  const toolsPath = require.resolve("../components/campaign-tools.tsx");
  const original = require.cache[actionsPath];
  const actions = new Module(actionsPath);
  actions.exports = {
    saveCampaignIntegrationConnectionAction: () => { assert.fail("Rendering must not save a connection"); },
    syncCampaignAgentsAction: () => { assert.fail("Rendering must not sync"); },
  };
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
    delete require.cache[editorsPath];
    delete require.cache[toolsPath];
  });
  const { CampaignIntegrationRow } = require(rowPath) as typeof import("../components/campaign-integration-row");
  const { CampaignIntegrations } = require(toolsPath) as typeof import("../components/campaign-tools");
  const props = { status, campaignId: "demo", revision: "a".repeat(64), disabled: false, refresh() {} };

  // Signed in to Composio but no source saved yet: one click uses the account.
  const selected = renderToStaticMarkup(createElement(CampaignIntegrationRow, { ...props, row }));
  assert.match(selected, /<span class="set-logo"><img src="\/design-system\/logos\/wordpress\.svg"/);
  assert.match(selected, /<strong>WordPress<\/strong><span>Your WordPress account is signed in\. Use it for this campaign\. <button/);
  assert.match(selected, /data-state="missing"><i aria-hidden="true"><\/i>Not connected</);
  assert.match(selected, /aria-expanded="false">Other ways to connect<\/button>/);
  assert.match(selected, /title="Use WordPress">Connect<\/button>/);

  // A connection the agents haven't picked up yet is still connected; syncing is the campaign's job, not the row's.
  const unsynced = renderToStaticMarkup(createElement(CampaignIntegrationRow, {
    ...props, row: { ...row, binding: { source: "composio" }, applied: false },
  }));
  assert.match(unsynced, /<span>Connected through Composio<\/span>/);
  assert.match(unsynced, /data-state="connected"><i aria-hidden="true"><\/i>Connected</);
  assert.doesNotMatch(unsynced, /Not synced|Sync so/);
  assert.doesNotMatch(unsynced, />Connect<\/button>/);

  const optedOut = renderToStaticMarkup(createElement(CampaignIntegrationRow, {
    ...props, row: { ...row, explicit: true, applied: false },
  }));
  assert.match(optedOut, /<span>Set to no connection\.<\/span>/);
  assert.match(optedOut, /data-state="off"><i aria-hidden="true"><\/i>Not used</);
  assert.doesNotMatch(optedOut, />Connect<\/button>/);

  const missing = { configured: true, connections: { wordpress_com: false } };
  const optedOutWithoutAuth = renderToStaticMarkup(createElement(CampaignIntegrationRow, {
    ...props, row: { ...row, explicit: true }, status: missing,
  }));
  assert.doesNotMatch(optedOutWithoutAuth, /Sign in|>Not connected</);
  // A saved Composio source whose account isn't signed in needs attention, and signing in opens the Composio dashboard.
  const bound: ToolIntegration = { ...row, binding: { source: "composio" } };
  const reconnect = renderToStaticMarkup(createElement(CampaignIntegrationRow, { ...props, row: bound, status: missing }));
  assert.match(reconnect, /<span>In Composio, open Connect, then Apps, choose WordPress and sign in to the account OMA should use\. Then come back here\. <button/);
  assert.match(reconnect, />Needs attention</);
  assert.match(reconnect, /title="Sign in with WordPress">Reconnect<\/button>/);
  // Composio's pages sit under the person's own workspace, which OMA doesn't know: link to the dashboard itself.
  assert.equal(composioConnectUrl(), "https://dashboard.composio.dev");

  const connected = renderToStaticMarkup(createElement(CampaignIntegrationRow, { ...props, row: bound }));
  assert.match(connected, /<span>Connected through Composio<\/span>/);
  assert.match(connected, /data-state="connected"><i aria-hidden="true"><\/i>Connected</);
  assert.match(connected, /aria-expanded="false">Manage<\/button>/);
  assert.doesNotMatch(connected, />(Re)?[Cc]onnect<\/button>/);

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
  assert.equal(combined.match(/<ul class="set-list">/g)?.length, 1);
  assert.match(combined, /<h2 id="set-connections" class="cmp-h2">Connections<\/h2><span>This campaign uses WordPress and GitHub\.<\/span>/);
  assert.match(combined, /WordPress.*GitHub.*Not connected.*Sign in with GitHub/);
  assert.equal(combined.match(/<strong>GitHub<\/strong>/g)?.length, 1);
  assert.match(combined, /<button data-tone="white"[^>]*class="ds-cushion set-add" type="button" aria-expanded="false">[^]*?Add tool<\/button>/);
  assert.ok(combined.indexOf("Add tool") < combined.indexOf("set-list"), "Add tool sits in the header, above the tools");
  assert.equal(combined.match(/<button type="button" class="set-remove"[^>]*aria-label="Remove (WordPress|GitHub) from this campaign"/g)?.length, 2,
    "every tool shows its remove button");
  assert.match(combined, /class="set-quiet"[^>]*>Check again<\/button>/);
  assert.doesNotMatch(combined, /Sync tools/, "nothing waits to sync, and syncing is automatic");
  assert.doesNotMatch(combined, /doesn’t use any tools/);
  const waitingStatus = { loading: false, data: { ...status, revision: props.revision, integrations: [{ ...bound, applied: false }] } };
  // Before the first start, Start applies the changes; nothing offers to sync.
  const draft = renderToStaticMarkup(createElement(CampaignIntegrations, { campaign, disabled: false, refresh() {}, status: waitingStatus }));
  assert.match(draft, /Changes reach the agents when the campaign starts\./);
  assert.doesNotMatch(draft, /Sync tools|Applying/);
  // A started campaign syncs by itself, so the first render offers no button either.
  const started = renderToStaticMarkup(createElement(CampaignIntegrations, {
    campaign: { ...campaign, installationState: "installed" }, disabled: false, refresh() {}, status: waitingStatus,
  }));
  assert.match(started, /data-state="connected"/);
  assert.doesNotMatch(started, /Sync tools|when the campaign starts/);
});

test("names a tool's next step for each way of connecting it", () => {
  const ghost: ToolIntegration = { ...row, id: "ghost", name: "Ghost", composio: null, deployments: [], local_status: "missing" };
  assert.equal(toolWay(ghost), "self");
  assert.equal(toolWay(row), "connect");
  assert.deepEqual(toolStep(ghost, status, "launch", "self"),
    { note: "We set up Ghost on your own server.", label: "Install Ghost", href: "/apps?app=ghost&intent=install&campaign=launch" });
  assert.deepEqual(toolStep(row, { configured: false, connections: {} }, "launch", "connect"),
    { note: "Add your Composio key in Settings to connect WordPress.", label: "Open Settings", href: "/settings#composio-url" });
  assert.equal(toolStep(row, status, "launch", "self").binding?.source, "oma-managed");
  // Vercel has a Composio toolkit but no Composio-managed sign-in: the step explains the person's own credentials.
  const vercel: ToolIntegration = { ...row, id: "vercel", name: "Vercel", local: false, composio: "vercel", deployments: [], connectable: false };
  assert.deepEqual(toolStep(vercel, { configured: true, connections: {} }, "launch", "connect"), {
    note: "Composio has no one-click sign-in for Vercel. Add your own Vercel credentials as a custom auth config in Composio, or remove Vercel from this campaign.",
    label: "Add your own credentials", href: "https://docs.composio.dev/toolkits/vercel",
  });
  // X has no managed sign-in either; its own page walks through the developer app and the auth config.
  assert.equal(toolStep({ ...vercel, id: "x", name: "X (Twitter)", composio: "twitter" }, { configured: true, connections: {} },
    "launch", "connect").href, "https://docs.composio.dev/toolkits/twitter");
  assert.equal(toolkitAuthGuide(null), customAuthGuide);
  assert.equal(toolStep(vercel, { configured: true, connections: { vercel: true } }, "launch", "connect").label, "Use Vercel");
  assert.equal(toolVia({ ...row, binding }, status), "Runs on your server · blog.test");
  assert.equal(toolVia({ ...row, binding: { source: "external-mcp", endpoint_id: "endpoint-1" } }, status), "Connected through Approved publisher");
  assert.equal(toolState({ ...row, binding }, status), "connected");
  assert.equal(toolState({ ...row, binding: { source: "external-mcp", endpoint_id: "gone" } }, status), "attention");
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

test("a started campaign syncs a saved tool change once per revision, and stops for a retry when it won't take", () => {
  const due = (changes: Partial<Parameters<typeof autoSyncDue>[0]>) => autoSyncDue({
    started: true, waiting: true, connected: true, revision: "r1", busy: false, apply: { applying: false, syncs: 0 }, ...changes,
  });
  assert.equal(due({}), true);
  assert.equal(due({ started: false }), false, "before the first start, Start applies the changes");
  assert.equal(due({ waiting: false }), false, "nothing waits for the agents");
  assert.equal(due({ connected: false }), false, "a tool that isn't connected holds the change for the person");
  assert.equal(due({ busy: true }), false, "a check, a run change or a problem goes first");
  assert.equal(due({ apply: { applying: true, revision: "r1", syncs: 1 } }), false, "one sync at a time");
  assert.equal(due({ apply: { applying: false, revision: "r1", syncs: 1, error: "Failed" } }), false, "the same revision isn't retried by itself");
  assert.equal(due({ revision: "r2", apply: { applying: false, revision: "r1", syncs: 1 } }), true, "a new change syncs again");
  assert.equal(due({ revision: "r3", apply: { applying: false, revision: "r2", syncs: maxAutoSyncs } }), false,
    "syncs that leave changes waiting give way to the person");
});

test("says whether saved tool changes are syncing, failed, or wait for a tool to be connected", () => {
  const idle = { applying: false, syncs: 0 };
  const notice = (changes: Partial<Parameters<typeof toolSyncNotice>[0]>) => toolSyncNotice({
    started: true, waiting: true, connected: true, due: false, apply: idle, running: true, missing: [], ...changes,
  });
  assert.equal(notice({ started: false }), undefined, "before the first start, Start applies them");
  assert.equal(notice({ waiting: false }), undefined, "the agents have them");
  assert.deepEqual(notice({ due: true }), { kind: "applying", title: "Syncing tool changes", sync: false,
    text: "Applying your tool changes to the agents… The campaign pauses for a moment while they update." });
  assert.equal(notice({ apply: { applying: true, revision: "r1", syncs: 1 }, running: false })?.text,
    "Applying your tool changes to the agents…");
  assert.deepEqual(notice({ connected: false, missing: ["GitHub"] }), { kind: "waiting", title: "Tool changes are waiting to sync",
    sync: true, text: "GitHub isn’t connected yet. Connect it and the changes sync by themselves, or sync now." });
  assert.match(notice({ connected: false, missing: ["GitHub", "Slack"] })?.text ?? "", /^GitHub and Slack aren’t connected yet\. Connect them/);
  const failed = notice({ apply: { applying: false, revision: "r1", syncs: 1, error: "Campaign stopped." } });
  assert.equal(failed?.kind, "failed");
  assert.equal(failed?.text, "Campaign stopped. Sync to try again.");
  assert.equal(failed?.sync, true);
});

test("the campaign header sums up its tools in one chip", () => {
  const summary = (changes: Partial<Parameters<typeof toolsSummary>[0]>) => toolsSummary({ checked: true, total: 3, missing: 0, ...changes });
  assert.equal(summary({ checked: false }), undefined, "nothing before the first check");
  assert.equal(summary({ total: 0 }), undefined, "a campaign without tools");
  assert.deepEqual(summary({}), { tone: "mint", label: "Tools connected" });
  assert.deepEqual(summary({ total: 1 }), { tone: "mint", label: "Tool connected" });
  assert.deepEqual(summary({ missing: 1 }), { tone: "peach", label: "1 tool not connected" });
  assert.deepEqual(summary({ missing: 2 }), { tone: "peach", label: "2 tools not connected" });
  const applying = { kind: "applying", title: "", text: "", sync: false } as const;
  assert.deepEqual(summary({ missing: 2, notice: applying }), { tone: "sky", label: "Syncing tools…" }, "a sync shows first");
  assert.deepEqual(summary({ notice: { ...applying, kind: "failed", sync: true } }), { tone: "peach", label: "Tool sync failed" });

  const tools = { status: { loading: false, data: { ...status, revision: "a".repeat(64), integrations: [row] } }, missing: [row],
    applying: false, refresh() {}, expectSignIn() {}, syncNow() {} };
  assert.equal(renderToStaticMarkup(createElement(ToolsChip, { tools, href: "/campaigns/demo?view=tools" })),
    "<a class=\"cmp-tools-chip\" data-tint=\"peach\" href=\"/campaigns/demo?view=tools\">"
    + renderToStaticMarkup(createElement(TriangleAlert, { size: 13, strokeWidth: 2.6, "aria-hidden": "true" })) + "1 tool not connected</a>");
});

test("a started campaign, running or paused, opens without the connect step, whatever isn't connected", () => {
  assert.equal(needsConnectStep({ started: false, later: false, unconnected: 2 }), true, "before it first starts, connect first");
  assert.equal(needsConnectStep({ started: true, later: false, unconnected: 2 }), false, "started: straight to the campaign");
  assert.equal(needsConnectStep({ started: false, later: true, unconnected: 2 }), false, "the person chose to continue without them");
  assert.equal(needsConnectStep({ started: false, later: false, unconnected: 0 }), false, "everything is connected");
});
