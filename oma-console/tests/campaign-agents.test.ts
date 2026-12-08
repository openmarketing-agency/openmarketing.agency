/** Verifies a campaign's Agents tab: the flow of work, each agent's current work, schedule and status, and its page. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { CampaignAgentsPanel } from "../components/campaign-agents";
import { crewFace } from "../components/design-system/crew";
import { agentFlow, agentLabel, agentNow, agentRuns, agentTools, type TeamAgent } from "../lib/campaign-agents";
import type { CampaignProgressSnapshot } from "../lib/server/campaign-progress";

const agent = (id: string, fields: Partial<TeamAgent> = {}): TeamAgent =>
  ({ id: `bil__${id}`, name: `Buying-Intent ${id}`, description: `Does ${id} work.`, toolsets: [], jobs: [], ...fields });
const lead = agent("orchestrator", { description: "Keeps the search list sharp.", jobs: [{ id: "review", name: "campaign-review", schedule: "8 9 * * 1" }],
  toolsets: ["file", "web", "kanban", "browser", "camofox"], revision: "a".repeat(64) });
const scout = agent("researcher");
const writer = agent("writer");
const publisher = agent("publisher");
const analyst = agent("analyst");
const team = [lead, scout, writer, publisher, analyst];
const orchestrator = lead.id;

const task = (assignee: string, status: string, title: string) => ({ id: `t-${assignee}-${status}`, title, status, assignee,
  createdAt: null, startedAt: null, completedAt: null, summary: "", failure: "" });
const snapshot = (tasks: ReturnType<typeof task>[], jobs: { agent: string; nextRun: string }[] = []) => ({
  board: { state: "ready", tasks },
  schedule: { state: "ready", jobs: jobs.map((job, index) => ({ id: String(index), name: "", schedule: "", state: "scheduled",
    lastRun: "", lastStatus: "", ...job })) },
  publications: { state: "ready", items: [], skipped: 0 },
}) as unknown as CampaignProgressSnapshot;

test("names the coordinator Team lead and other agents by role", () => {
  assert.equal(agentLabel(lead.id, orchestrator), "Team lead");
  assert.equal(agentLabel("bil__seo-specialist", orchestrator), "SEO specialist");
});

test("gives each role its face by whole words, so a researcher isn't taken for search work", () => {
  assert.equal(crewFace("Researcher"), "researcher");
  assert.equal(crewFace("AI search specialist"), "seo");
  assert.equal(crewFace("Partner outreach"), "outreach");
  assert.equal(crewFace("Art director"), "video");
});

test("orders the team the way work passes through it, with approval before publishing", () => {
  const flow = agentFlow([publisher, writer, lead, analyst, scout], orchestrator, true);
  assert.deepEqual(flow.steps.map((step) => step.kind === "approve" ? "you" : step.agent.id.split("__")[1]),
    ["researcher", "orchestrator", "writer", "you", "publisher"]);
  assert.deepEqual(flow.aside.map(({ id }) => id), [analyst.id], "an analyst reports on the work rather than doing a step of it");
  assert.ok(!agentFlow(team, orchestrator, false).steps.some(({ kind }) => kind === "approve"), "no approval step on autopilot");
});

test("says what each agent is doing from its tasks, schedule and the drafts waiting", () => {
  const next = new Date(2026, 11, 9, 9, 0).toISOString();
  const board = snapshot([task(writer.id, "running", "Shortening the r/selfhosted reply"), task(scout.id, "todo", "Find threads"),
    task(scout.id, "ready", "Check rules"), task(analyst.id, "blocked", "Weekly report")], [{ agent: lead.id, nextRun: next }]);
  const context = { snapshot: board, running: true, waiting: 4, orchestrator };
  assert.deepEqual(agentNow(writer, context), { status: "working", now: "Shortening the r/selfhosted reply" });
  assert.deepEqual(agentNow(scout, context), { status: "idle", now: "2 tasks queued" });
  assert.deepEqual(agentNow(publisher, context), { status: "waiting", now: "Holding 4 until you approve" });
  assert.deepEqual(agentNow(analyst, context), { status: "stuck", now: "Blocked on “Weekly report”" });
  assert.match(agentNow(lead, context).now, /^Next run Wednesday/);
  assert.equal(agentNow(writer, { ...context, running: false }).status, "paused", "a paused campaign's agents are paused");
  assert.deepEqual(agentNow(scout, { ...context, snapshot: undefined }), { status: "idle", now: "Nothing queued" });
});

test("describes when each agent runs and the tools it works with", () => {
  assert.equal(agentRuns(lead, orchestrator, true), "Every Monday at 09:08");
  assert.equal(agentRuns(publisher, orchestrator, true), "When you approve");
  assert.equal(agentRuns(publisher, orchestrator, false), "When given a task");
  assert.equal(agentRuns(scout, orchestrator, true), "When given a task");
  assert.deepEqual(agentTools(lead.toolsets), ["Web", "Task board", "Browser"]);
});

function render(props: Partial<ComponentProps<typeof CampaignAgentsPanel>> & { query?: string }) {
  const noop = () => {};
  return renderToStaticMarkup(createElement(AppRouterContext.Provider, {
    value: { back: noop, forward: noop, refresh: noop, push: noop, replace: noop, prefetch: noop, bfcacheId: "test" },
  }, createElement(SearchParamsContext.Provider, { value: new URLSearchParams(props.query ?? "view=agents") as never },
    createElement(CampaignAgentsPanel, {
      campaign: { id: "bil", orchestrator, running: true, approves: true, editable: [lead.id] },
      agents: [scout, writer, lead, publisher, analyst], missing: ["bil__ghost"], waiting: 4, ...props,
    }))));
}

test("lists the team as a flow and a table, and opens each agent from either", () => {
  const html = render({});
  assert.match(html, /How the work gets done/);
  assert.match(html, /<strong>You approve<\/strong><span>4 waiting<\/span>/);
  assert.match(html, /aria-label="Open Researcher’s activity" href="\/campaigns\/bil\?view=agents&amp;agent=bil__researcher"><img class="ds-figure ds-bob" src="\/design-system\/figures\/researcher\.webp"/);
  assert.match(html, /<strong>Analyst<\/strong> does analyst work\./);
  const rows = [...html.matchAll(/<span class="agt-who"><strong>([^<]+)<\/strong>/g)].map(([, name]) => name);
  assert.deepEqual(rows, ["Team lead", "Researcher", "Writer", "Publisher", "Analyst", "Ghost"], "the lead first, then the saved order");
  assert.match(html, /No profile is saved for this agent yet\./);
  assert.match(html, /<span class="agt-runs">Every Monday at 09:08<\/span>/);
});

test("an agent's page shows who it is, its schedule to edit and a way back", () => {
  const html = render({ query: `view=agents&agent=${lead.id}` });
  assert.match(html, /href="\/campaigns\/bil\?view=agents"[^>]*>.*All agents</);
  assert.match(html, /Agents <span aria-hidden="true">\/<\/span> <strong>Team lead<\/strong>/);
  assert.match(html, /<h2 id="agt-h" class="agt-h">Team lead<span class="agt-pill" data-status="idle">/);
  assert.match(html, /<p class="agt-d">Keeps the search list sharp\.<\/p>/);
  assert.match(html, /Runs: Every Monday at 09:08/);
  assert.match(html, /Uses: Web, Task board, Browser/);
  assert.match(html, /href="\/workspace\/agents\/bil__orchestrator"/);
  assert.match(html, /aria-label="Edit schedule for campaign-review \(Team lead\)"/);
  assert.match(html, /aria-current="true"[^>]*>.*?Team lead<\/a>/);
  assert.match(html, /Everything Team lead did, newest first/);
  // Another campaign's agents' schedules aren't editable here.
  assert.doesNotMatch(render({ query: `view=agents&agent=${scout.id}` }), /Edit schedule/);
});
