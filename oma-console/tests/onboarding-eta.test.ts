import assert from "node:assert/strict";
import { test } from "node:test";

import { remainingLabel, researchRemaining, typicalMs } from "../lib/onboarding-eta";
import type { ResearchStep, StepId } from "../lib/onboarding-progress";

const minute = 60_000;
const step = (id: StepId, state: ResearchStep["state"], startedAt: number | null = null): ResearchStep => ({
  id, label: id, state, now: "", startedAt, completedAt: null, problem: "",
});
const all = (states: Partial<Record<StepId, [ResearchStep["state"], number?]>>) =>
  (["brand", "market", "posts", "playbook", "campaigns"] as const).map((id) => step(id, states[id]?.[0] ?? "waiting", states[id]?.[1] ?? null));

test("the estimate counts down through brand, the longer of market and posts, and the playbook", () => {
  const start = all({});
  assert.equal(researchRemaining(start, 0), typicalMs.brand + typicalMs.market + typicalMs.playbook);
  const brandHalfway = all({ brand: ["running", 0] });
  assert.equal(researchRemaining(brandHalfway, 2 * minute), 2 * minute + typicalMs.market + typicalMs.playbook);
  const parallel = all({ brand: ["done"], market: ["running", 0], posts: ["done"] });
  assert.equal(researchRemaining(parallel, 3 * minute), minute + typicalMs.playbook);
});

test("the search foundation runs beside market and posts, and older plans without it wait for neither", () => {
  const withSearch = (states: Partial<Record<StepId, [ResearchStep["state"], number?]>>) =>
    (["brand", "market", "search", "posts", "playbook", "campaigns"] as const).map((id) => step(id, states[id]?.[0] ?? "waiting", states[id]?.[1] ?? null));
  const longest = Math.max(typicalMs.market, typicalMs.search, typicalMs.posts);
  assert.equal(researchRemaining(withSearch({}), 0), typicalMs.brand + longest + typicalMs.playbook);
  const searching = withSearch({ brand: ["done"], market: ["done"], posts: ["done"], search: ["running", 0] });
  assert.equal(researchRemaining(searching, 2 * minute), typicalMs.search - 2 * minute + typicalMs.playbook);
});

test("an overrunning step still leaves a minute, and a blocked step gives no estimate", () => {
  assert.equal(researchRemaining(all({ brand: ["done"], market: ["done"], posts: ["done"], playbook: ["running", 0] }), 20 * minute), minute);
  assert.equal(researchRemaining(all({ brand: ["blocked"] }), 0), null);
});

test("labels round to minutes and end with almost done", () => {
  assert.equal(remainingLabel(13 * minute), "About 13 min left");
  assert.equal(remainingLabel(70_000), "About a minute left");
  assert.equal(remainingLabel(30_000), "Almost done");
  assert.equal(remainingLabel(null), "");
});
