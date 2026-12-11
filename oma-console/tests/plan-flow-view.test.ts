/** Checks how the Plan tab draws a campaign's plan flow: cards, lanes, the goal, and the fallback. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { CampaignPlan } from "../components/campaign-plan";
import { PlanFlowView } from "../components/plan-flow";
import { flowAgents } from "../lib/campaign-plan";
import { parsePlanFlow, type PlanFlow } from "../lib/plan-flow";

const example = readFileSync(new URL("../lib/plan-flow/example.yaml", import.meta.url), "utf8");
const flow = (parsePlanFlow(example) as { ok: true; flow: PlanFlow }).flow;
const agentIds = ["technical-seo__orchestrator", "technical-seo__technical-auditor", "technical-seo__publisher", "technical-seo__analyst"];
const tools = [
  { id: "google-search-console", name: "Google Search Console", slug: "google_search_console" },
  { id: "github", name: "GitHub", slug: "github" },
  { id: "dataforseo", name: "DataForSEO", slug: "dataforseo" },
];
const plans = Array.from({ length: 14 }, (_, i) => `Plan item ${i + 1} as **written**.`);

test("names the flow's roles after the campaign's agents, with the coordinator as team lead", () => {
  const agents = flowAgents(agentIds, "technical-seo__orchestrator");
  assert.deepEqual(agents["technical-auditor"], { label: "Technical auditor", face: "Technical auditor" });
  assert.deepEqual(agents.orchestrator, { label: "Team lead", face: "lead" });
  assert.equal(agents["team-lead"], agents.orchestrator);
  assert.deepEqual(agents.publisher, { label: "Publisher", face: "Publisher" });
});

test("draws the plan at a glance: one card per phase with its icon, name, timing and crew; then the goal", () => {
  const html = renderToStaticMarkup(createElement(PlanFlowView, {
    flow, agents: flowAgents(agentIds, "technical-seo__orchestrator"),
    tools: Object.fromEntries(tools.map((tool) => [tool.id, { name: tool.name, slug: tool.slug }])),
  }));
  // Drawn finished before the run starts, so the page reads without motion.
  assert.match(html, /<section class="pf" data-state="still" data-columns="3" aria-label="How the plan runs">/);
  assert.equal(html.match(/class="pf-card"/g)?.length, 3);
  assert.deepEqual([...html.matchAll(/<b class="pf-title">([^<]+)<\/b><small class="pf-when">([^<]+)<\/small>/g)].map((m) => `${m[1]} · ${m[2]}`),
    ["Baseline · Weeks 0–2", "Fix · Weeks 2–6", "Keep healthy · Week 6 on"]);
  // A phase's tile is its first tool's logo (the design system's own GitHub mark for the fix phase).
  assert.match(html, /<span class="pf-tile" data-tool=""><img src="\/design-system\/logos\/github\.svg/);
  // Everyone who works in the phase, named for screen readers, the person included.
  assert.match(html, /aria-label="Fix, Weeks 2–6, Technical auditor, Publisher, You"/);
  assert.match(html, /aria-label="Baseline, Weeks 0–2, Team lead, Technical auditor"/);
  assert.match(html, /<li class="pf-goal"[^>]*>.*?<small>Goal<\/small><b>Searchers reach fast, indexed pages that lead to sign-ups\.<\/b>/);
  // No step cards, side labels, descriptions or pills.
  assert.doesNotMatch(html, /pf-lane|Speed and crawl|pf-pill|pf-badge|pf-chips/);
  // Nothing is open until a card is chosen; there is nothing to replay before a run.
  assert.doesNotMatch(html, /class="pf-detail"|class="pf-play"/);
});

test("shows a crowded phase's first faces and a count of the rest", () => {
  const crowded: PlanFlow = { goal: "Grow.", phases: [{ name: "Launch", steps: ["writer", "designer", "publisher", "analyst"].map((agent) => ({ title: agent, agent, glyph: "post" })) }] };
  const html = renderToStaticMarkup(createElement(PlanFlowView, { flow: crowded, agents: {}, tools: {} }));
  assert.equal(html.match(/class="ds-avatar"/g)?.length, 2);
  assert.match(html, /<span class="pf-more">\+2<\/span>/);
  assert.match(html, /aria-label="Launch, Writer, Designer, Publisher, Analyst"/);
});

test("shows the flow on the Plan tab in place of the written steps and goals, and falls back when it doesn't read", () => {
  const campaign = {
    id: "technical-seo", orchestrator: "technical-seo__orchestrator", description: "Make the site crawlable.",
    goals: ["A long goal paragraph."], plans, requiredIntegrations: tools, flow,
  };
  const html = renderToStaticMarkup(createElement(CampaignPlan, { campaign, agentIds, original: null }));
  assert.match(html, /<h2 id="pln-steps">How it runs<\/h2><span>The plan at a glance\. Open a phase to see its steps\.<\/span>/);
  assert.match(html, /class="pf"/);
  assert.doesNotMatch(html, /pln-callout|pln-step"/);
  // The tools list stays.
  assert.match(html, /GitHub<\/li>/);

  // A flow saved in the format before the overview still animates.
  const old = { ...flow, scope: "Older format.", goal: { text: flow.goal, measures: ["Pages"] },
    phases: flow.phases.map((phase) => ({ ...phase, steps: phase.steps.map((step) => ({ ...step, text: "A description.", handoff: "Brief" })) })) };
  const older = renderToStaticMarkup(createElement(CampaignPlan, { campaign: { ...campaign, flow: old }, agentIds, original: null }));
  assert.equal(older.match(/class="pf-card"/g)?.length, 3);
  assert.doesNotMatch(older, /A description\.|Older format/);

  const broken = renderToStaticMarkup(createElement(CampaignPlan, {
    campaign: { ...campaign, flow: { phases: "not a list" } }, agentIds, original: null,
  }));
  assert.doesNotMatch(broken, /class="pf"/);
  // The whole plan still shows below.
  assert.match(broken, /The plan in full/);
  assert.equal(broken.match(/class="pp-step"/g)?.length, 14);
});
