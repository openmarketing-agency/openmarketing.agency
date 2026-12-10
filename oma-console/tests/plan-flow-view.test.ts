/** Checks how the Plan tab draws a campaign's plan flow: cards, lanes, hand-offs, the goal, and the fallback. */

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

test("draws each phase's cards in order with their tool or step icon, agent, hand-offs and the goal", () => {
  const html = renderToStaticMarkup(createElement(PlanFlowView, {
    flow, plans, agents: flowAgents(agentIds, "technical-seo__orchestrator"),
    tools: Object.fromEntries(tools.map((tool) => [tool.id, { name: tool.name, slug: tool.slug }])),
  }));
  // Drawn finished before the run starts, so the page reads without motion.
  assert.match(html, /<section class="pf" data-state="still" data-columns="3" aria-label="How the plan runs">/);
  assert.match(html, /<p class="pf-scope">Technical SEO for www\.example\.com\. You merge and deploy every change\.<\/p>/);
  assert.equal(html.match(/class="pf-card"/g)?.length, 9);
  assert.deepEqual([...html.matchAll(/<div class="pf-lane"[^>]*><b>([^<]+)<\/b><span>([^<]+)<\/span>/g)].map((m) => `${m[1]} · ${m[2]}`),
    ["Baseline · Weeks 0–2", "Fix · Weeks 2–6", "Keep healthy · Week 6 on"]);
  assert.deepEqual([...html.matchAll(/<span class="pf-tt"><b>([^<]+)<\/b>/g)].map((m) => m[1]), [
    "Search Console", "Speed and crawl", "Fix list", "Write fixes", "GitHub", "Merge and deploy", "Verify live", "Weekly check", "Review",
  ]);
  // A tool's logo is the tile (the design system's own GitHub mark); a step without one gets its stage's icon.
  assert.match(html, /<span class="pf-tile" data-tool=""><img src="\/design-system\/logos\/github\.svg/);
  assert.match(html, /<span class="pf-tile" data-stage="plan"><svg/);
  // The person's step stands out and says You; agents show by their campaign names.
  assert.match(html, /<button type="button" class="pf-card" data-person=""[^>]*>.*?<b>Merge and deploy<\/b>.*?<b>You<\/b>/);
  assert.match(html, /<b>Technical auditor<\/b>/);
  assert.match(html, /<b>Team lead<\/b>/);
  assert.match(html, /data-kind="milestone">.*?First deliverable<\/span>/);
  assert.match(html, /<span class="pf-badge" data-kind="repeat"><svg[^>]*>.*?<\/svg>Every week<\/span>/);
  assert.match(html, /<span class="pf-chips"><span>Markup<\/span><span>Sitemap<\/span><span>Analytics<\/span><span>Routes<\/span><\/span>/);
  assert.deepEqual([...html.matchAll(/class="pf-pill"[^>]*>([^<]+)</g)].map((m) => m[1]), [
    "Index data", "Findings", "Approved fix", "Patch", "Pull request", "Release", "Before and after", "Regressions",
  ]);
  assert.match(html, /<li class="pf-goal"[^>]*>.*?<small>Goal<\/small><b>Searchers reach fast, correctly indexed pages/);
  assert.match(html, /<span class="pf-measures"><span>Pages indexed<\/span><span>Mobile speed<\/span><span>Brand search<\/span><\/span>/);
  assert.match(html, /<ul class="pf-notes"><li>Hands thin pages and new routes to the Search Content campaign\.<\/li><\/ul>/);
  // Nothing is open until a card is chosen; there is nothing to replay before a run.
  assert.doesNotMatch(html, /class="pf-detail"|class="pf-play"/);
});

test("shows the flow on the Plan tab in place of the written steps and goals, and falls back when it doesn't read", () => {
  const campaign = {
    id: "technical-seo", orchestrator: "technical-seo__orchestrator", description: "Make the site crawlable.",
    goals: ["A long goal paragraph."], plans, requiredIntegrations: tools, flow,
  };
  const html = renderToStaticMarkup(createElement(CampaignPlan, { campaign, agentIds, original: null }));
  assert.match(html, /<h2 id="pln-steps">How it runs<\/h2><span>Open a step to read that part of the plan\.<\/span>/);
  assert.match(html, /class="pf"/);
  assert.doesNotMatch(html, /pln-callout|pln-step"/);
  // The tools list stays.
  assert.match(html, /GitHub<\/li>/);

  const broken = renderToStaticMarkup(createElement(CampaignPlan, {
    campaign: { ...campaign, flow: { phases: "not a list" } }, agentIds, original: null,
  }));
  assert.doesNotMatch(broken, /class="pf"/);
  assert.match(broken, /pln-callout/);
  assert.match(broken, /14 steps, in the order the team works/);
});
