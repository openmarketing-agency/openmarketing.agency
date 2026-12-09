/** Verifies the connect step: which tools count as connected, and what each card offers until they are. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { CampaignConnect } from "../components/campaign-connect";
import { toolConnected, unconnectedTools } from "../lib/campaign-tools-view";
import { readToolsLaterCookie, toolsLaterCampaigns, toolsLaterCookieValue } from "../lib/tools-later";
import type { CampaignToolConnections, ToolIntegration } from "../lib/server/agent-workspace";

const binding = { source: "oma-managed", instance_id: "inst_0123456789ab", app_id: "wordpress",
  deployment_id: "74f98ef1-888f-4fb8-ad4e-89eb1c38ff1c" } as const;
const deployment = { instance_id: binding.instance_id, app_id: binding.app_id, deployment_id: binding.deployment_id,
  state: "running", url: "http://blog.local/" };
const base = {
  local: false, binding: null, explicit: false, effective_source: null, deployments: [], local_status: "unsupported",
  external_endpoints: [], applied: true,
};
const youtube: ToolIntegration = { ...base, id: "youtube", name: "YouTube", composio: "youtube" };
const wordpress: ToolIntegration = { ...base, id: "wordpress", name: "WordPress", composio: "wordpress_com", local: true,
  binding, explicit: true, effective_source: "oma-managed", deployments: [deployment], local_status: "ready" };
const ghost: ToolIntegration = { ...base, id: "ghost", name: "Ghost", composio: null, local: true, local_status: "missing" };
const status = (integrations: ToolIntegration[], connections: Record<string, boolean | null> = {}): CampaignToolConnections =>
  ({ configured: true, connections, revision: "a".repeat(64), integrations });

test("a tool counts as connected only when its saved source works now", () => {
  assert.equal(toolConnected(wordpress, status([wordpress])), true);
  assert.equal(toolConnected({ ...wordpress, deployments: [{ ...deployment, state: "stopped" }] }, status([])), false);
  assert.equal(toolConnected(youtube, status([], { youtube: true })), false, "a signed-in account still needs choosing");
  const viaComposio = { ...youtube, binding: { source: "composio" as const } };
  assert.equal(toolConnected(viaComposio, status([], { youtube: true })), true);
  assert.equal(toolConnected(viaComposio, status([], { youtube: false })), false);
  assert.equal(toolConnected({ ...viaComposio, composio_instant: true }, status([])), true);
  assert.equal(toolConnected(viaComposio, { ...status([], { youtube: true }), configured: false }), false);
  const viaEndpoint = { ...youtube, binding: { source: "external-mcp" as const, endpoint_id: "approved-1" } };
  assert.equal(toolConnected({ ...viaEndpoint, external_endpoints: [{ id: "approved-1", name: "Hub" }] }, status([])), true);
  assert.equal(toolConnected(viaEndpoint, status([])), false);
  assert.deepEqual(unconnectedTools(status([wordpress, youtube, ghost])).map(({ id }) => id), ["youtube", "ghost"]);
});

function renderConnect(props: Partial<ComponentProps<typeof CampaignConnect>> & { initial?: CampaignToolConnections }) {
  const noop = () => {};
  return renderToStaticMarkup(createElement(AppRouterContext.Provider, {
    value: { back: noop, forward: noop, refresh: noop, push: noop, replace: noop, prefetch: noop, bfcacheId: "test" },
  }, createElement(CampaignConnect, {
    campaign: { id: "launch", name: "Feature Tutorials", revision: "a".repeat(64), installed: false, running: false },
    save: async () => ({ staged: true }), remove: async () => ({ staged: true }), startRun: async () => ({}), ...props,
  })));
}

test("shows each needed tool with one way to connect it, and keeps Start shut until all are connected", () => {
  const html = renderConnect({ initial: status([youtube, wordpress, ghost]) });
  assert.match(html, /<span class="cnx-campaign">Feature Tutorials<\/span><h1>Connect these to start<\/h1>/);
  assert.match(html, /<h2 id="cnx-needed">Needed to start<\/h2>/);
  assert.equal(html.match(/<article class="cnx-card"/g)?.length, 3);
  // YouTube signs in through Composio; WordPress is already running on the user's server; Ghost installs there.
  assert.match(html, /YouTube<\/strong><p class="cnx-caption">In Composio, open Connect, then Apps, choose YouTube and sign in to the account OMA should use\. Then come back here\.<\/p><button[^>]*>Sign in with YouTube</);
  assert.match(html, /data-on="true"[^]*?WordPress<\/strong><p class="cnx-caption">Runs on your server · blog\.local<\/p><span class="cnx-done ds-cushion" data-tone="white">/);
  assert.match(html, /Ghost<\/strong><p class="cnx-caption">We set up Ghost on your own server\.<\/p><a [^>]*href="\/apps\?app=ghost&amp;intent=install&amp;campaign=launch"[^>]*>Install Ghost</);
  assert.doesNotMatch(html, /How to connect/, "a connected tool or a one-way tool has no switch");
  assert.match(html, /<span>1 of 3 connected<\/span>/);
  assert.match(html, /<span class="cnx-start-idle" aria-disabled="true">Start campaign<\/span><button type="button" class="cnx-later">Set up later<\/button>/);
  assert.match(html, /src="\/design-system\/logos\/youtube\.svg"/);
  // Every card, connected or not, can take its tool off the campaign.
  assert.equal(html.match(/<button type="button" class="cnx-remove">Remove from campaign<\/button>/g)?.length, 3);

  // A tool that works both ways starts on Connect; Self-host would use the app already running on the server.
  const both = renderConnect({ initial: status([{ ...wordpress, binding: null, explicit: false }]) });
  assert.match(both, /role="radiogroup" aria-label="How to connect WordPress"><button type="button" role="radio" aria-checked="true" data-on="true">Connect<\/button><button type="button" role="radio" aria-checked="false">Self-host<\/button>/);
});

test("sends a missing Composio setup to Settings, and offers Start once every tool is connected", () => {
  const unset = renderConnect({ initial: { ...status([youtube]), configured: false } });
  assert.match(unset, /Add your Composio key in Settings to connect YouTube\.[^]*href="\/settings#composio-url"[^>]*>Open Settings</);

  const ready = renderConnect({ initial: status([wordpress]) });
  assert.match(ready, /<span>All set<\/span>/);
  assert.doesNotMatch(ready, /cnx-later/, "nothing to continue without");
  assert.match(ready, /<input type="hidden" name="state" value="resumed"\/><button[^>]*class="ds-cushion cnx-start ds-pop"[^>]*>Start campaign/);

  const resume = renderConnect({ initial: status([wordpress]),
    campaign: { id: "launch", name: "Launch", revision: "a".repeat(64), installed: true, running: false } });
  assert.match(resume, />Resume campaign</);
});

test("remembers each campaign the user continued without its tools", () => {
  assert.deepEqual(toolsLaterCampaigns(undefined), []);
  const first = toolsLaterCookieValue(undefined, "launch");
  assert.equal(first, "oma-tools-later=launch; Path=/; Max-Age=31536000; SameSite=Lax");
  const value = readToolsLaterCookie(`oma-chat-minimized=1; ${first.split(";")[0]}`);
  assert.equal(value, "launch");
  const both = toolsLaterCookieValue(value, "social").split(";")[0].split("=")[1];
  assert.deepEqual(toolsLaterCampaigns(both), ["launch", "social"]);
  assert.deepEqual(toolsLaterCampaigns(toolsLaterCookieValue(both, "launch").split(";")[0].split("=")[1]), ["social", "launch"]);
  assert.deepEqual(toolsLaterCampaigns("launch.Bad!.<x>.social"), ["launch", "social"], "only campaign IDs are read back");
});
