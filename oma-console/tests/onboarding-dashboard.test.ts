/** Verifies the dashboard during onboarding: the setup steps, and which campaigns are still drafts. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { draftCampaigns } from "../components/campaign-library";
import { OnboardingStatus } from "../components/onboarding-banner";
import type { LaunchStep } from "../lib/onboarding-progress";
import type { OnboardingProgress } from "../lib/server/onboarding-progress";

const steps: LaunchStep[] = [
  { key: "visuals", label: "Site visuals", state: "done" },
  { key: "design-system", label: "Design system", state: "done" },
  { key: "playbook-refresh", label: "Playbook", state: "done" },
  { key: "campaign-1", label: "Campaign 1", state: "done", campaignId: "launch" },
  { key: "campaign-2", label: "Campaign 2", state: "running", campaignId: "social" },
  { key: "campaign-3", label: "Campaign 3", state: "waiting", campaignId: "seo" },
];
const progress = (fields: Partial<OnboardingProgress["launch"]> = {}, phase: OnboardingProgress["phase"] = "launching"): OnboardingProgress => ({
  phase, steps: [], feed: [], revising: false, campaignIds: ["launch", "social", "seo"], site: "example.com", brandName: null,
  setupRun: "complete" as never,
  launch: { total: 6, done: 4, current: ["Briefing the agents for campaign 2"], installing: false, problem: "", steps, ...fields },
});

test("every campaign is a draft until onboarding has set it up and installed it", () => {
  assert.equal(draftCampaigns(undefined), undefined);
  assert.equal(draftCampaigns(progress({}, "saved")), undefined, "nothing is a draft once the campaigns are saved");
  assert.deepEqual(Object.fromEntries(draftCampaigns(progress())!), { launch: "briefed", social: "preparing", seo: "waiting" });
  const installing = progress({ done: 6, installing: true, steps: steps.map((step) => ({ ...step, state: "done" })) });
  assert.deepEqual(Object.fromEntries(draftCampaigns(installing)!), { launch: "preparing", social: "preparing", seo: "preparing" });
  assert.deepEqual(Object.fromEntries(draftCampaigns(progress({}, "review"))!), { launch: "waiting", social: "waiting", seo: "waiting" });
});

test("the setup banner lists each step by name, with briefings named after their campaigns", () => {
  const html = renderToStaticMarkup(createElement(OnboardingStatus, {
    progress: progress(), campaignNames: { launch: "Launch Week", social: "Social Pulse" },
  }));
  assert.match(html, /<span class="onb-eyebrow">Setting up · 4 of 7 done<\/span><h2>Setting up your campaigns<\/h2><p>Briefing the agents for Social Pulse<\/p>/);
  const labels = [...html.matchAll(/class="onb-step" data-state="(\w+)">.*?<span class="onb-step-label">([^<]+)<\/span>/g)].map(([, state, label]) => `${label}:${state}`);
  assert.deepEqual(labels, [
    "Site visuals:done", "Design system:done", "Playbook:done", "Launch Week:done", "Social Pulse:running", "Campaign 3:waiting",
    "Install campaigns:waiting",
  ]);
  assert.match(html, /data-clay="lilac"/);
  assert.match(html, /<span class="sr-only">, in progress<\/span>/);

  const failed = renderToStaticMarkup(createElement(OnboardingStatus, {
    progress: progress({ done: 6, problem: "Campaign installation needs attention.", steps: steps.map((step) => ({ ...step, state: "done" })) }),
  }));
  assert.match(failed, /data-clay="peach"[^]*<p>Campaign installation needs attention\.<\/p>[^]*href="\/tasks"/);
  assert.match(failed, /data-state="blocked">[^]*?Install campaigns/);
});
