/** Verifies how Approvals describes a product launch on its way to the launch board. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { directoryProgress } from "../app/(console)/(workspace)/approvals/directory-progress";
import type { CampaignPublication } from "../lib/server/agent-publications";

const launch = (extra: Partial<CampaignPublication>) => ({
  kind: "product-launch", platform: "tinylaunch", status: "publishing", ...extra,
}) as CampaignPublication;

test("a booked launch names its day and a live one is done", () => {
  const booked = directoryProgress(launch({ directoryState: "queued", launchDate: "2026-12-09" }), "TinyLaunch");
  assert.equal(booked?.owner, "directory");
  assert.equal(booked?.label, "Launches December 9");
  assert.match(booked?.explanation ?? "", /sends you the launch page/);
  assert.deepEqual(directoryProgress(launch({ directoryState: "live" }), "TinyLaunch"),
    { owner: "done", label: "Live", explanation: "The product is live on TinyLaunch." });
  assert.equal(directoryProgress(launch({ directoryState: "prepared" }), "TinyLaunch")?.label, "OMA is about to launch");
  assert.equal(directoryProgress(launch({ directoryState: "blocked" }), "TinyLaunch")?.owner, "you");
  assert.equal(directoryProgress({ ...launch({ directoryState: "queued" }), kind: "post" }, "X"), null);
});
