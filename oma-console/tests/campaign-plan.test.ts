/** Checks how the Plan tab reads the team lead's plan steps and lays out a campaign's plan. */

import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { CampaignPlan } from "../components/campaign-plan";
import { PlanRestore, type PlanChange } from "../components/plan-history";
import { planStep, stepCount, stepParts } from "../lib/campaign-plan";

const agents = ["pr__orchestrator", "pr__researcher", "pr__writer", "pr__publisher"];

test("reads a step's title, the agents it names and when it happens", () => {
  assert.deepEqual(planStep("Listings (researcher, then publisher; weeks 2-6): audit the four listings", agents, "pr__orchestrator"), {
    title: "Listings",
    body: "Audit the four listings",
    times: ["Weeks 2-6"],
    who: [
      { id: "pr__researcher", label: "Researcher", face: "Researcher" },
      { id: "pr__publisher", label: "Publisher", face: "Publisher" },
    ],
  });
  const recheck = planStep("Recheck and report (researcher monthly; orchestrator weekly; weeks 6-12 and after): recheck", agents, "pr__orchestrator");
  assert.deepEqual(recheck.times, ["Monthly", "Weekly", "Weeks 6-12 and after"]);
  assert.deepEqual(recheck.who.map(({ label }) => label), ["Researcher", "Team lead"]);
  // A role the plan names differently from the roster stays out of the timing.
  assert.deepEqual(planStep("Page-speed fixes (technical-seo-engineer, weeks 2-6): fix", ["ts__seo-engineer"]).times, ["Weeks 2-6"]);
  assert.deepEqual(planStep("Handoffs (orchestrator, ongoing): send", agents, "pr__orchestrator").times, ["Ongoing"]);
});

test("splits a step's text into what happens and its labelled parts", () => {
  assert.deepEqual(stepParts("Decide where each host lives. Output: the written decision. Fallback: keep the sample."), [
    { text: "Decide where each host lives." }, { label: "Output", text: "The written decision." }, { label: "Fallback", text: "Keep the sample." },
  ]);
  // A colon inside a sentence, or a time like 10:30, isn't a label.
  assert.deepEqual(stepParts("Post at 10:30 daily: one thread."), [{ text: "Post at 10:30 daily: one thread." }]);
  assert.deepEqual(stepParts("Output: a list."), [{ label: "Output", text: "A list." }]);
});

test("keeps steps without a title or agents as they were written", () => {
  assert.deepEqual(planStep("KPIs (authority): leading - prospects", agents), { title: "KPIs", body: "Leading - prospects", times: [], who: [] });
  assert.deepEqual(planStep("Just a sentence.", agents), { body: "Just a sentence.", times: [], who: [] });
  assert.equal(stepCount(7), "Seven steps");
  assert.equal(stepCount(18), "18 steps");
});

test("shows the plan's description, the whole plan laid out and its tools, with the original text on request", () => {
  const html = renderToStaticMarkup(createElement(CampaignPlan, {
    campaign: {
      id: "pr", orchestrator: "pr__orchestrator", description: "Earn mentions and listings.",
      goals: ["Publishers mention the brand."], plans: ["Link gap (researcher; weeks 2-6): list the sites"],
      requiredIntegrations: [{ id: "gmail", name: "Gmail", slug: "gmail" }],
    },
    agentIds: agents,
    original: createElement("p", null, "As written"),
  }));
  assert.match(html, /<h2 id="pln-title">The plan<\/h2><p>Earn mentions and listings\.<\/p>/);
  // Before any arranged design, the plan reads in a plain layout from its own timings, goals first.
  assert.match(html, /<h2 id="pln-full">The plan in full<\/h2>/);
  assert.match(html, /<section class="pp-goals" data-tint="sky">.*?Goal<\/h3><p class="pp-aim">Publishers mention the brand\.<\/p>/);
  // The plain layout names a phase by its timing, so its step doesn't repeat it.
  assert.match(html, /<h3>Weeks 2-6<\/h3>.*?<h4>Link gap<\/h4><\/div><p class="pp-lead">List the sites<\/p>/);
  assert.match(html, /title="Researcher".*?<\/span>Researcher<\/span>/);
  assert.doesNotMatch(html, /pln-callout|pln-step"/);
  assert.match(html, /Gmail<\/li>/);
  assert.match(html, /href="\/campaigns\/pr\?view=tools">Setup<\/a>/);
  // The original is behind the toggle.
  assert.doesNotMatch(html, /As written/);
  assert.match(html, /<button type="button" aria-pressed="true">Plan<\/button>/);
});

test("shows the goals on their own when there are no plan steps yet", () => {
  const html = renderToStaticMarkup(createElement(CampaignPlan, {
    campaign: { id: "pr", orchestrator: "", description: "", goals: ["Publishers mention the brand."], plans: [], requiredIntegrations: [] },
    agentIds: [], original: null,
  }));
  assert.match(html, /<strong>Goal<\/strong><p>Publishers mention the brand\.<\/p>/);
  assert.doesNotMatch(html, /The plan in full/);
});

test("hides the parts of the plan that weren't written", () => {
  const html = renderToStaticMarkup(createElement(CampaignPlan, {
    campaign: { id: "pr", orchestrator: "", description: "", goals: [], plans: [], requiredIntegrations: [] },
    agentIds: [], original: null,
  }));
  assert.doesNotMatch(html, /pln-callout|How it runs|The plan in full|>Tools<|pln-learned|pln-changes/);
  assert.match(html, /No plan saved yet/);
});

test("shows what the team lead learned and why it changed the plan, with Restore only where the plan is editable", () => {
  const campaign = {
    id: "pr", orchestrator: "pr__orchestrator", description: "", goals: ["Win trials"], plans: ["Write comparison pages"],
    requiredIntegrations: [], learnings: "- Comparison pages convert **best**.",
    planChanges: [{ at: "2026-12-11T05:00:00+00:00", reason: "Moved effort to comparison pages.", goals: ["Measure demand"], plans: ["Review evidence"] }],
  };
  const render = (restore?: (change: PlanChange) => void) => renderToStaticMarkup(createElement(PlanRestore, { value: restore },
    createElement(CampaignPlan, { campaign, agentIds: agents, original: null })));
  const html = render();
  assert.match(html, /<h2 id="pln-learned">What the team lead learned<\/h2>/);
  assert.match(html, /Comparison pages convert <strong>best<\/strong>\./);
  assert.match(html, /<h2 id="pln-changes">Changes by the team lead<\/h2>/);
  assert.match(html, /<time dateTime="2026-12-11T05:00:00\+00:00">[^<]+<\/time><p>Moved effort to comparison pages\.<\/p>/);
  assert.doesNotMatch(html, />Restore</);
  assert.match(render(() => {}), /<\/svg>Restore<\/button>/);
});
