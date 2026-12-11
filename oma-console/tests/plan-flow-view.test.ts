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

test("draws what the campaign does: a card per step saying what it does, who and how often, with hand-offs and the goal", () => {
  const html = renderToStaticMarkup(createElement(PlanFlowView, {
    flow, plans, agents: flowAgents(agentIds, "technical-seo__orchestrator"),
    tools: Object.fromEntries(tools.map((tool) => [tool.id, { name: tool.name, slug: tool.slug }])),
  }));
  // Drawn finished before the run starts, so the page reads without motion.
  assert.match(html, /<section class="pf" data-state="still" data-columns="3" aria-label="What the campaign does">/);
  assert.equal(html.match(/class="pf-card"/g)?.length, 6);
  assert.match(html, /<b class="pf-title">Search Console<\/b><span class="pf-text">Connects the site&#x27;s property and reads what Google indexes\.<\/span>/);
  assert.match(html, /<span class="pf-chips"><span class="pf-chip">First<\/span><\/span>.*?<span class="pf-agent"><span class="ds-avatar"[^>]*title="Team lead"[^>]*>.*?<\/span><b>Team lead<\/b><\/span>/);
  // A tool's logo is the tile (the design system's own GitHub mark); a step without one gets its stage's icon.
  assert.match(html, /<span class="pf-tile" data-tool=""><img src="\/design-system\/logos\/github\.svg/);
  assert.match(html, /<span class="pf-tile" data-stage="plan"><svg/);
  // The person's step stands out and says You.
  assert.match(html, /<button type="button" class="pf-card" data-person=""[^>]*aria-label="Merge and deploy\. You review, merge and deploy\. The team never does\.\. You\. Per fix"/);
  assert.deepEqual([...html.matchAll(/<span class="pf-pill"[^>]*>(?:<svg.*?<\/svg>)?([^<]+)<\/span>/g)].map((m) => m[1]),
    ["Index data", "Findings", "Fixes", "Pull request", "Release", "Next week"]);
  assert.match(html, /<div class="pf-goal"[^>]*>.*?<small>Goal<\/small><b>Searchers reach fast, indexed pages that lead to sign-ups\.<\/b>/);
  // Nothing is open until a card is chosen; there is nothing to replay before a run.
  assert.doesNotMatch(html, /class="pf-detail"|class="pf-play"/);
});

test("shares the tile between the tools a step goes out on", () => {
  const channels: PlanFlow = { goal: "Grow.", steps: [{ title: "Channels", text: "Approved posts go out on four networks.", agent: "publisher",
    tool: ["linkedin", "youtube", "instagram", "x"], when: "On approval" }] };
  const html = renderToStaticMarkup(createElement(PlanFlowView, { flow: channels, plans: [], agents: {}, tools: {} }));
  assert.match(html, /<span class="pf-tile" data-tool="" data-count="4">/);
});

test("shows the flow on the Plan tab, and falls back when it doesn't read", () => {
  const campaign = {
    id: "technical-seo", orchestrator: "technical-seo__orchestrator", description: "Make the site crawlable.",
    goals: ["A long goal paragraph."], plans, requiredIntegrations: tools, flow,
  };
  const html = renderToStaticMarkup(createElement(CampaignPlan, { campaign, agentIds, original: null }));
  assert.match(html, /<h2 id="pln-steps">What it does<\/h2><span>The campaign at a glance\. Open a step to see that part of the plan\.<\/span>/);
  assert.match(html, /class="pf"/);
  // The tools list stays.
  assert.match(html, /GitHub<\/li>/);

  // A flow saved in an earlier format, with phases, still draws: one card per phase.
  const short = flow.steps.map((step) => ({ ...step, text: undefined }));
  const old = { goal: { text: flow.goal, measures: ["Pages"] }, scope: "Older format.", phases: [
    { name: "Baseline", when: "Weeks 0-2", steps: short.slice(0, 3) }, { name: "Keep healthy", steps: short.slice(3) },
  ] };
  const older = renderToStaticMarkup(createElement(CampaignPlan, { campaign: { ...campaign, flow: old }, agentIds, original: null }));
  assert.equal(older.match(/class="pf-card"/g)?.length, 2);
  assert.match(older, /<b class="pf-title">Baseline<\/b><span class="pf-text">Search Console, Site audit and Fix list\.<\/span>/);
  assert.doesNotMatch(older, /Older format/);

  const broken = renderToStaticMarkup(createElement(CampaignPlan, {
    campaign: { ...campaign, flow: { steps: "not a list" } }, agentIds, original: null,
  }));
  assert.doesNotMatch(broken, /class="pf"/);
  // The whole plan still shows below.
  assert.match(broken, /The plan in full/);
  assert.equal(broken.match(/class="pp-card"/g)?.length, 14);
});
