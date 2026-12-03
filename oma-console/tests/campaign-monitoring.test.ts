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
