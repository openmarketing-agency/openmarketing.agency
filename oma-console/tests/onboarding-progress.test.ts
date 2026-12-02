import assert from "node:assert/strict";
import { test } from "node:test";

import { mergeActivity, onboardingView, type OnboardingCard, type OnboardingSnapshot } from "../lib/onboarding-progress";

const initial: OnboardingSnapshot = {
  board: "ready", campaignIds: ["search"], cards: [],
  confirmed: false, startCampaigns: true, provisioningComplete: false, provisioningFailed: false,
};

const card = (key: string, status: string, fields?: Partial<OnboardingCard>): OnboardingCard => ({
  key, status, startedAt: null, completedAt: null, failure: "", blockReason: "", ...fields,
});
const research = ["brand-core", "market", "creatives-own", "playbook"];

test("a saved plan cannot move the screen past waiting research cards", () => {
  const missing = onboardingView({ ...initial, board: "missing" }, "example.com");
  assert.equal(missing.phase, "starting");
  assert.ok(missing.steps.every((step) => step.state === "waiting"));
  const active = onboardingView({
    ...initial, cards: [card("brand-core", "running", { startedAt: 50 }), card("playbook", "todo")],
  }, "example.com");
  assert.equal(active.phase, "researching");
  assert.deepEqual(active.steps.map(({ state }) => state), ["running", "waiting", "waiting", "waiting", "waiting"]);
  assert.equal(active.feed[0]?.at, 50_000);
});

test("review requires all four cards, and the playbook card completes both presentation steps", () => {
  assert.equal(onboardingView({ ...initial, cards: [card("playbook", "done")] }, "example.com").phase, "researching");
  const view = onboardingView({
    ...initial, cards: research.map((key) => card(key, "done", { completedAt: 50 })),
  }, "example.com");
  assert.equal(view.phase, "review");
  assert.ok(view.steps.every((step) => step.state === "done"));
  assert.ok(view.feed.some(({ id, text }) => id === "campaigns:done" && text.startsWith("1 campaign drafted")));
});

test("confirmation and provisioning are separate milestones, and a failed startup stays visible", () => {
  const cards = [
    ...research.map((key) => card(key, "done")),
    ...["visuals", "design-system", "playbook-refresh", "campaign-1", "campaign-2"].map((key) => card(key, "done")),
  ];
  assert.equal(onboardingView({ ...initial, cards }, "example.com").phase, "review", "a partial confirmation can be retried");
  const launching = { ...initial, cards, confirmed: true };
  assert.deepEqual(onboardingView(launching, "example.com").launch, {
    total: 4, done: 4, current: [], installing: true, problem: "",
  });
  const failed = onboardingView({ ...launching, provisioningFailed: true }, "example.com");
  assert.equal(failed.phase, "launching");
  assert.equal(failed.launch.installing, false);
  assert.match(failed.launch.problem, /startup needs attention/);
  assert.equal(onboardingView({ ...launching, provisioningComplete: true }, "example.com").phase, "live");
});

test("setup completed without auto-start is shown as saved, not live", () => {
  const confirmed = { ...initial, confirmed: true, startCampaigns: false };
  assert.equal(onboardingView(confirmed, "example.com").phase, "launching");
  const saved = onboardingView({ ...confirmed, provisioningComplete: true }, "example.com");
  assert.equal(saved.phase, "saved");
  assert.equal(saved.startCampaigns, false);
});

test("worker actions sit between the board's milestones, oldest first", () => {
  const feed = [
    { id: "brand:started", at: 10_000, text: "Started", tone: "started" as const },
    { id: "brand:done", at: 40_000, text: "Done", tone: "done" as const },
  ];
  const merged = mergeActivity(feed, {
    items: [
      { id: "7:0", at: 20, card: "brand-core", kind: "page", text: "Opened example.com/about" },
      { id: "9:0", at: 50, card: "market", kind: "search", text: "Searched for “clogs”" },
    ],
    totals: { pages: 1, searches: 1, files: 0, images: 0 },
  });
  assert.deepEqual(merged.map(({ id }) => id), ["brand:started", "activity:7:0", "brand:done", "activity:9:0"]);
  assert.equal(merged[1].tone, "activity");
  assert.equal(merged[1].kind, "page");
  assert.equal(mergeActivity(feed, undefined), feed);
});
