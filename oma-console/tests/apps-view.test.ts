import assert from "node:assert/strict";
import { test } from "node:test";
import { readAppsSelection, appState, appCardActions, appUsage, usedBy } from "../lib/apps-view";

test("campaign handoffs accept one valid app and intent, and generate a fixed internal return route", () => {
  assert.deepEqual(readAppsSelection({ app: "wordpress", intent: "start", campaign: "my-campaign" }), {
    appId: "wordpress", intent: "start", backHref: "/campaigns/my-campaign?view=tools", invalid: false,
  });
  assert.deepEqual(readAppsSelection({ app: ["wordpress", "ghost"], intent: "remove", campaign: "//other.test" }), {
    appId: undefined, intent: undefined, backHref: undefined, invalid: true,
  });
  assert.equal(readAppsSelection({ campaign: "a%2Fb" }).backHref, undefined);
});

test("installed states offer appropriate lifecycle actions without treating degraded apps as uninstalled", () => {
  assert.deepEqual(appCardActions("stopped"), ["start", "remove"]);
  assert.deepEqual(appCardActions("healthy"), ["stop", "restart", "remove"]);
  assert.deepEqual(appCardActions("degraded"), ["stop", "restart", "remove"]);
  assert.deepEqual(appCardActions("starting"), []);
  assert.deepEqual(appCardActions("new-state"), ["remove"]);
  assert.equal(appState("running").label, "Running");
  assert.equal(appState("healthy").label, "Healthy");
  assert.equal(appState("degraded").label, "Degraded");
  assert.equal(appState("stopped").label, "Stopped");
});

test("names the campaigns whose tools use each app", () => {
  const usage = appUsage([
    { name: "Presentation Pulse", requiredIntegrations: [{ id: "listmonk" }, { id: "wordpress" }] },
    { name: "Feature Tutorials", requiredIntegrations: [{ id: "wordpress" }] },
    { name: "Draft" },
  ]);
  assert.deepEqual(usage, { listmonk: ["Presentation Pulse"], wordpress: ["Presentation Pulse", "Feature Tutorials"] });
  assert.equal(usedBy(usage.wordpress), "Used by Presentation Pulse and Feature Tutorials");
  assert.equal(usedBy([]), "Not used by a campaign yet");
});
