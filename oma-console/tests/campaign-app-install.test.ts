import assert from "node:assert/strict";
import { test } from "node:test";
import type { AppInventory, LocalApp } from "../lib/apps";
import { campaignInstallCandidate } from "../lib/campaign-tools-view";
import type { ToolIntegration } from "../lib/server/agent-workspace";

const row: ToolIntegration = {
  id: "wordpress", name: "WordPress", local: true, composio: "wordpress_com", binding: null,
  deployments: [], local_status: "missing", external_endpoints: [], applied: true,
};
const app: LocalApp = {
  app_id: "wordpress", name: "WordPress", description: "", version: "1", installable: true, settings: [], deployment: null,
};
const inventory: AppInventory = { instance_id: "host-1", initialized: true, apps: [app] };
const deployment = { deployment_id: "site-1", state: "stopped", version: "1", url: null };

test("offers only the unique installable exact app when both the campaign row and initialized inventory confirm absence", () => {
  const other = { ...app, app_id: "ghost", name: "Ghost" };
  assert.equal(campaignInstallCandidate(row, { ...inventory, apps: [other, app] }), app);
  for (const invalid of [[], [other], [app, app], [{ ...app, installable: false }], [{ ...app, deployment }]]) {
    assert.equal(campaignInstallCandidate(row, { ...inventory, apps: invalid }), undefined);
  }
  assert.equal(campaignInstallCandidate(row, { ...inventory, initialized: false }), undefined);
  assert.equal(campaignInstallCandidate(row, { ...inventory, instance_id: null }), undefined);
});

test("inventory absence cannot override an unknown, unhealthy, stopped or replaced campaign app", () => {
  for (const local_status of [undefined, "unavailable", "unknown", "uninitialized", "started", "stopped", "unhealthy", "replaced", "unsupported"]) {
    assert.equal(campaignInstallCandidate({ ...row, local_status }, inventory), undefined, String(local_status));
  }
  assert.equal(campaignInstallCandidate({ ...row, local: false }, inventory), undefined);
  const identity = { app_id: row.id, deployment_id: "site-1", instance_id: "host-1" };
  assert.equal(campaignInstallCandidate({ ...row, deployments: [{ ...deployment, ...identity }] }, inventory), undefined);
  assert.equal(campaignInstallCandidate({ ...row, binding: { source: "oma-managed", ...identity } }, inventory), undefined);
});
