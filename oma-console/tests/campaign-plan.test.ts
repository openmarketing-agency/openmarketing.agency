/** Checks how the Plan tab reads the team lead's plan steps and lays out a campaign's plan. */

import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { CampaignPlan } from "../components/campaign-plan";
import { planStep, stepCount } from "../lib/campaign-plan";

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
});

test("keeps steps without a title or agents as they were written", () => {
  assert.deepEqual(planStep("KPIs (authority): leading - prospects", agents), { title: "KPIs", body: "Leading - prospects", times: [], who: [] });
  assert.deepEqual(planStep("Just a sentence.", agents), { body: "Just a sentence.", times: [], who: [] });
  assert.equal(stepCount(7), "Seven steps");
  assert.equal(stepCount(18), "18 steps");
});

test("shows the plan's description, goal, numbered steps and tools, with the original text on request", () => {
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
  assert.match(html, /<strong>Goal<\/strong><p>Publishers mention the brand\.<\/p>/);
  assert.match(html, /One step, in the order the team works/);
  assert.match(html, /<span class="pln-num" aria-hidden="true">1<\/span><div><h3>Link gap<\/h3><p>List the sites<\/p>/);
  assert.match(html, /data-kind="time">.*Weeks 2-6<\/span>/);
  assert.match(html, /data-kind="who">.*Researcher<\/span>/);
  assert.match(html, /Gmail<\/li>/);
  assert.match(html, /href="\/campaigns\/pr\?view=tools">Setup<\/a>/);
  // The original is behind the toggle.
  assert.doesNotMatch(html, /As written/);
  assert.match(html, /<button type="button" aria-pressed="true">Plan<\/button>/);
});

test("hides the parts of the plan that weren't written", () => {
  const html = renderToStaticMarkup(createElement(CampaignPlan, {
    campaign: { id: "pr", orchestrator: "", description: "", goals: [], plans: [], requiredIntegrations: [] },
    agentIds: [], original: null,
  }));
  assert.doesNotMatch(html, /pln-callout|How it runs|>Tools</);
  assert.match(html, /No plan saved yet/);
});
