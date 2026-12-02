import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IncidentDetails, MaintenanceTasksPanel } from "../components/incidents-view";
import type { Incident } from "../lib/incidents";

const incident: Incident = {
  id: "d71c8a3b-86fb-4fdc-a07e-63d17bc93b72", source: "catalog", target: "CMS", app_id: "wordpress", instance_id: "local",
  deployment_id: "dep-1", first_seen: 1_720_000_000_000, last_seen: 1_720_000_001_000, occurrences: 2, state: "recovered",
  delivery: "pending", task_id: null, evidence: { reason: "exited", services: [{ service: "web", state: "exited", exit_code: 1 }] },
};

test("incident evidence distinguishes recovery, pending delivery and the linked card", () => {
  const pending = renderToStaticMarkup(createElement(IncidentDetails, { incident, discussHref: "/incidents?discussion=valid#maintenance-chat" }));
  for (const label of [/Recovered/, /Delivery pending/, /Discuss this incident/, /web/, /2024-07/]) assert.match(pending, label);
  assert.doesNotMatch(pending, /task-detail/);
  const linked = renderToStaticMarkup(createElement(IncidentDetails, { incident: { ...incident, delivery: "delivered", task_id: "t_exact" } }));
  assert.match(linked, /\/tasks\?board=maintenance&amp;task=maintenance%2Ft_exact#task-detail/);
});

test("Maintenance tasks remain an independent source with exact card links and a specific outage", () => {
  const available = renderToStaticMarkup(createElement(MaintenanceTasksPanel, { result: {
    state: "ready", board: { slug: "maintenance", name: "Maintenance", unavailable: false, tasks: [
      { id: "t_manual", title: "Manual card", status: "blocked", createdAt: null, assignee: "operator", commentCount: 0, summary: "", failure: "" },
    ] },
  } }));
  assert.match(available, /Blocked/);
  assert.match(available, /Manual card/);
  assert.match(available, /maintenance%2Ft_manual/);
  const unavailable = renderToStaticMarkup(createElement(MaintenanceTasksPanel, { result: { state: "unavailable" } }));
  assert.match(unavailable, /Kanban is unavailable/);
  assert.doesNotMatch(unavailable, /oma doctor|No tasks/);
});
