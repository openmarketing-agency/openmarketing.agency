import assert from "node:assert/strict";
import test from "node:test";

import { duration, filterItems, runFacts } from "../components/campaign-run-view";
import type { CampaignActivityRunItem } from "../lib/server/campaign-activity";

const step = (patch: Partial<Extract<CampaignActivityRunItem, { type: "step" }>>): CampaignActivityRunItem => ({
  type: "step", id: 1, at: 1, tool: "read_file", label: "Read", target: "a.md", effect: "read", status: "ok",
  outcome: "", arguments: "", ...patch,
});

test("the facts line says only what the run has", () => {
  const header = { started: 100, ended: 257, steps: 27, failed: 1, changes: 2, modelCalls: 16, peakContext: 124576,
    outputTokens: 1, warnings: 2, errors: 1 };
  assert.deepEqual(runFacts(header), ["2m 37s", "27 steps", "2 changes", "1 failed",
    "16 model calls · peak context 124.6k tokens", "1 error, 2 warnings in the runtime"]);
  assert.deepEqual(runFacts({ ...header, started: null, steps: 1, failed: 0, changes: 0, modelCalls: 0, warnings: 0, errors: 0 }), ["1 step"]);
  assert.equal(duration(3725), "1h 2m");
  assert.equal(duration(9), "9s");
});

test("filters keep changes or problems and drop the narration", () => {
  const items: CampaignActivityRunItem[] = [
    { type: "note", id: 1, at: 1, text: "Reading." },
    step({ effect: "change", label: "Wrote" }),
    step({ status: "error" }),
    step({}),
    { type: "problem", at: 2, level: "warning", text: "API call failed", detail: [] },
  ];
  assert.deepEqual(filterItems(items, "changes").map((item) => "label" in item && item.label), ["Wrote"]);
  assert.deepEqual(filterItems(items, "problems").map((item) => item.type), ["step", "problem"]);
  assert.equal(filterItems(items, "all").length, 5);
});
