/** The monitoring plan decides what a campaign's dashboard shows, headline measures first. */

import assert from "node:assert/strict";
import { test } from "node:test";

import { orderedMeasures } from "../components/campaign-monitoring-plan";
import { dashboardSystemPrompt } from "../lib/server/analytics-program";
import { monitoringPlan, planScope, type MonitoringPlan } from "../lib/server/campaign-monitoring";

const measure = (id: string, source: string, metric: string, headline: boolean) => ({
  id, label: id, question: `What about ${id}?`, source, metric, unit: "ratio", window: "per-send", how: "API", headline,
});
const plan: MonitoringPlan = {
  summary: "Is the newsletter read?",
  measures: [measure("unsubscribes", "listmonk", "unsubscribes", false), measure("open-rate", "listmonk", "open_rate", true),
    measure("sent", "oma-publications", "published", false), measure("click-rate", "listmonk", "click_rate", true)],
  gaps: [], created_at: "2026-12-03T10:00:00+00:00",
};

test("the dashboard is offered only the measurements the plan names", () => {
  const rows = [
    { source: "listmonk", metric: "open_rate" }, { source: "google-analytics", metric: "activeUsers" },
    { source: "oma-publications", metric: "published" }, { source: "oma-publications", metric: "drafts_created" },
    { source: "google-analytics", metric: "open_rate" },
  ];
  assert.deepEqual(planScope(plan, rows), [{ source: "listmonk", metric: "open_rate" }, { source: "oma-publications", metric: "published" }]);
});

test("headline measures lead, in the plan's order", () => {
  assert.deepEqual(orderedMeasures(plan).map(({ id }) => id), ["open-rate", "click-rate", "unsubscribes", "sent"]);
});

test("a saved plan reads without its storage fields, and the prompt says how to use it", () => {
  const parsed = monitoringPlan.parse({ ...plan, campaign_id: "news", context: "abc" });
  assert.equal("context" in parsed, false);
  assert.match(dashboardSystemPrompt, /Monitoring plan: when the user message includes one/);
});

test("the first dashboard starts by itself once there is a plan, and retries a failure later", async () => {
  const { autoRetryMs, shouldAutoGenerate } = await import("../lib/server/analytics");
  const empty = { report: null, generating: false };
  const started = new Map<string, number>();
  const now = 1_000_000;
  assert.equal(shouldAutoGenerate(empty, plan, "u:c:1", started, now), true);
  assert.equal(shouldAutoGenerate(empty, null, "", started, now), false, "no plan");
  assert.equal(shouldAutoGenerate({ ...empty, generating: true }, plan, "u:c:1", started, now), false, "already generating");
  started.set("u:c:1", now);
  assert.equal(shouldAutoGenerate(empty, plan, "u:c:1", started, now + 1000), false, "just tried");
  assert.equal(shouldAutoGenerate(empty, plan, "u:c:1", started, now + autoRetryMs), true, "a failed try is retried later");
  assert.equal(shouldAutoGenerate(empty, plan, "u:c:2", started, now), true, "a new plan gets its own first dashboard");
});

test("a dashboard designed from the plan binds the rows collectors save later", async () => {
  const { plannedFields } = await import("../lib/server/campaign-monitoring");
  const { measurementFieldId } = await import("../lib/server/campaign-observations");
  const fields = plannedFields(plan, "digest");
  assert.equal(fields.length, plan.measures.length);
  const [first] = plan.measures;
  // A collector row: the campaign as account and one number as value, whose field path is [].
  assert.equal(fields[0].id, measurementFieldId(first.source, "digest", first.metric, first.unit, []));
  assert.deepEqual([fields[0].label, fields[0].periods, fields[0].active], [first.label, 0, false]);
});
