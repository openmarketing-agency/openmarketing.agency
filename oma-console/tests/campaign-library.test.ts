/** Verifies that campaign views and tool scopes use the saved agent workspace records. */

import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";
import { test } from "node:test";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { CampaignKanban } from "../components/campaign-kanban";
import { CampaignLibrary } from "../components/campaign-library";
import { campaignAgentIds, campaignLifecycleLabel, CampaignAgents, CampaignOverview } from "../components/workspace-records";
import { type AgentWorkspace, type SavedCampaign } from "../lib/server/agent-workspace";

function renderLibrary(props: ComponentProps<typeof CampaignLibrary>) {
  const noop = () => {};
  return renderToStaticMarkup(createElement(AppRouterContext.Provider, {
    value: { back: noop, forward: noop, refresh: noop, push: noop, replace: noop, prefetch: noop, bfcacheId: "test" },
  }, createElement(CampaignLibrary, props)));
}

test("offers a new campaign instead of an empty list when the agent has saved none", () => {
  const html = renderLibrary({ saved: [] });
  assert.match(html, /class="camp-new"[^>]*>.*New campaign.*Tell Orca the goal/);
  assert.match(html, /href="\/dashboard\?chat=new"/);
  assert.doesNotMatch(html, /href="\/campaigns\/|role="tablist"/);
});

test("separates unavailable workspace data from an empty campaign list", () => {
  const html = renderLibrary({ error: "Could not reach oma-agent." });
  assert.match(html, /Campaign workspace unavailable/);
  assert.match(html, /role="alert">Could not reach oma-agent\./);
  assert.doesNotMatch(html, /class="camp-new"/);
});

test("shows a single setup action and explains when saved links need a retry", () => {
  const html = renderLibrary({ saved: [], setup: { needsRetry: true } });
  assert.match(html, /Your project links are saved/);
  assert.match(html, /href="\/onboarding"[^>]*>Finish project setup/);
  assert.doesNotMatch(html, /href="\/chat"|Set up your project/);
});

const summary = { description: "", agentCount: 1, status: "Paused", installed: true, blocked: false };
const changeRun = async () => ({});

test("lists an agent-saved campaign without a bundled fallback", () => {
  const html = renderLibrary({
    saved: [{ ...summary, id: "seo", name: "Retail search" }],
  });
  assert.match(html, /Retail search/);
  assert.match(html, /href="\/campaigns\/seo"/);
  assert.doesNotMatch(html, /href="\/campaigns\/social-media"|Mission owner/);
  // Each card is marked by its campaign's word in clay, as on the onboarding plan, not a picture.
  assert.match(html, /class="camp-band" data-clay="lilac">.*<span class="ds-clay-word-face">SEO<\/span>/);
  assert.doesNotMatch(html, /<img/);
});

test("a campaign name no pattern knows takes its word from the description", () => {
  const html = renderLibrary({
    saved: [{ ...summary, id: "pulse", name: "Presentation Pulse", description: "A daily newsletter on the presentation industry." }],
  });
  assert.match(html, /<span class="ds-clay-word-face">Email<\/span>/);
});

test("shows OMA’s GEO proposal outside the saved campaigns list", () => {
  const html = renderLibrary({
    saved: [{ ...summary, id: "technical-seo", name: "Technical SEO" }],
    suggestion: {
      name: "AI Search Visibility", description: "Measure citations across AI search surfaces.", goals: ["Track linked sources."],
      cadence: "Weekly", tasks: [{ name: "Capture the baseline", work: "Run public queries.",
        verification: "Save cited source URLs.", toolsets: ["web"], connectors: ["dataforseo"],
        fallback: "Record citations from supported public surfaces." }],
    },
  });
  assert.match(html, /Suggested GEO campaign.*AI Search Visibility.*Capture the baseline.*Save cited source URLs/);
  assert.match(html, /\/campaigns\/technical-seo/);
  assert.doesNotMatch(html, /href="\/campaigns\/ai-search/);
});

test("shows board task counts with the campaign lifecycle on its card", () => {
  const html = renderLibrary({
    changeRun,
    saved: [{
      ...summary, id: "seo", name: "Retail search", status: "Running", revision: "r1",
      kanban: { state: "ready", counts: { done: 3, blocked: 1, ready: 0, running: 2 } },
    }],
  });
  assert.match(html, /data-state="running"><span class="camp-live"><\/span>Running</);
  assert.match(html, /role="img" aria-label="3 done, 1 blocked, 2 in progress"/);
  assert.doesNotMatch(html, /0 ready|to do/);
  // A running campaign offers Pause, sent with its revision.
  assert.match(html, /name="revision" value="r1".*name="state" value="paused".*>Pause<\/button>/);
});

test("filters by running and paused, and resumes a paused campaign", () => {
  const html = renderLibrary({
    changeRun,
    saved: [
      { ...summary, id: "a", name: "A", status: "Running", revision: "r1" },
      { ...summary, id: "b", name: "B", revision: "r2", kanban: { state: "ready", counts: {} } },
      { ...summary, id: "c", name: "C", status: "Draft", installed: false },
    ],
  });
  assert.match(html, /aria-selected="true"[^>]*>All 3<\/button>.*>Running 1<\/button>.*>Paused 2<\/button>/);
  assert.match(html, /name="revision" value="r2".*name="state" value="resumed".*Resume<\/button>/);
  assert.match(html, />No tasks yet</);
  // Without a configuration revision the card can't change the run state; it only opens.
  assert.equal(html.match(/name="state"/g)?.length, 2);
});

test("distinguishes empty boards from unavailable, missing, and ambiguous boards", () => {
  for (const [status, message] of [
    [{ state: "ready", counts: {} }, "No tasks yet"],
    [{ state: "unconfigured" }, "No board configured"],
    [{ state: "unavailable" }, "Status unavailable"],
    [{ state: "missing" }, "Board not found"],
    [{ state: "ambiguous" }, "Board name matches multiple boards"],
  ] as const) {
    const html = renderToStaticMarkup(createElement(CampaignKanban, { status }));
    assert.ok(html.includes(message));
  }
});

const campaign: SavedCampaign = {
  id: "seo", name: "Retail search", description: "", version: "", playbookId: "",
  orchestrator: "seo__orchestrator", agentIds: [], goals: [], plans: [], board: "",
};
const workspace: AgentWorkspace = { campaigns: [campaign], agents: [], brands: [], playbooks: [], skipped: 0 };

test("distinguishes running, paused, and draft campaigns and keeps status in the header", () => {
  for (const [lifecycleState, expected] of [["resumed", "Running"], ["paused", "Paused"], ["pausing", "Pausing…"]]) {
    const installed = { ...campaign, installationState: "installed", lifecycleState };
    assert.equal(campaignLifecycleLabel(installed), expected);
    const overview = renderToStaticMarkup(createElement(CampaignOverview, { workspace, campaign: installed }));
    assert.doesNotMatch(overview, /<dt>Status<\/dt>|<dt>Installation<\/dt>/);
  }
  assert.equal(campaignLifecycleLabel(campaign), "Draft");
  assert.equal(campaignLifecycleLabel({ ...campaign, installationState: "installed" }), "Running");
  assert.equal(campaignLifecycleLabel({ ...campaign, installationState: "installing", lifecycleState: "resumed" }), "Setup incomplete");
});

test("leaves campaign details empty when records are absent", () => {
  const html = renderToStaticMarkup(createElement(CampaignOverview, { workspace, campaign }));
  assert.doesNotMatch(html, /<h2|<dt|<li/);
});

test("shows campaign agents and scheduled work in the dedicated roster", () => {
  const researcher = {
    id: "seo__researcher", campaignId: "seo", name: "Retail insights", description: "Reviews retailer search trends.", toolsets: ["web"],
    jobs: [{ name: "Review traffic", schedule: "Daily", timezone: "UTC", repeat: 2 }],
  };
  const data = { ...workspace, agents: [
    { ...researcher, revision: "a".repeat(64), jobs: [{ ...researcher.jobs[0], id: "review-traffic" }] },
    { ...researcher, id: "seo__orchestrator" },
    { ...researcher, id: "seo__writer", campaignId: "social-media" },
  ] };
  const declaredCampaign = { ...campaign, agentIds: ["seo__researcher", "seo__missing"] };
  const ids = campaignAgentIds(data, declaredCampaign);
  assert.deepEqual(ids, ["seo__researcher", "seo__missing", "seo__orchestrator"]);
  const noop = () => {};
  const html = renderToStaticMarkup(createElement(AppRouterContext.Provider, {
    value: { back: noop, forward: noop, refresh: noop, push: noop, replace: noop, prefetch: noop, bfcacheId: "test" },
  }, createElement(CampaignAgents, { workspace: data, campaign: declaredCampaign, ids })));
  assert.match(html, /href="\/workspace\/agents\/seo__researcher"/);
  assert.match(html, /Coordinator/);
  assert.match(html, /<strong>Review traffic<\/strong><span title="Daily">Daily · UTC · 2 runs<\/span>/);
  assert.equal(html.match(/aria-label="Edit schedule for Review traffic \(Retail insights\)"/g)?.length, 1);
  assert.match(html, /<p>3 agents · 2 scheduled jobs<\/p>/);
  assert.match(html, /<li class="campaign-agent-card" data-missing="true">/);
  // The coordinator comes first, with the readable name derived from its ID.
  assert.ok(html.indexOf("seo__orchestrator") < html.indexOf("seo__researcher<"));
  assert.match(html, /<span class="campaign-agent-avatar" aria-hidden="true">RI<\/span>/);
  assert.match(html, /seo__missing/);
  assert.doesNotMatch(html, /href="[^"]*seo__missing|seo__writer|Google Search Console|Google Analytics/);
});

test("keeps campaign goals and plans with their linked brand and playbook in the overview", () => {
  const saved = { ...campaign, playbookId: "retail-plan", goals: ["Grow organic sales"], plans: ["Review search traffic"] };
  const data = {
    ...workspace,
    brands: [{ id: "retail", name: "Retail Brand", description: "", revision: "", knowledge: "", palette: {}, logos: {}, assets: {} }],
    playbooks: [{ id: "retail-plan", name: "Retail strategy", description: "", revision: "", brandId: "retail", strategy: "" }],
  };
  const html = renderToStaticMarkup(createElement(CampaignOverview, { workspace: data, campaign: saved }));
  assert.match(html, /<h2 id="campaign-goals-heading">Goals<\/h2><ul class="campaign-goal-list"><li>Grow organic sales<\/li>/);
  assert.match(html, /<h2 id="campaign-steps-heading">Plan steps<\/h2><ol class="campaign-step-list"><li><span>Review search traffic<\/span><\/li>/);
  assert.match(html, /href="\/workspace\/brands\/retail"/);
  assert.match(html, /href="\/workspace\/playbooks\/retail-plan"/);
});

test("renders Markdown inside campaign goals and plan steps", () => {
  const saved = { ...campaign, goals: ["Reach **500** subscribers"], plans: ["Read [the brief](https://example.com/brief)", "<b>raw</b>"] };
  const html = renderToStaticMarkup(createElement(CampaignOverview, { workspace, campaign: saved }));
  assert.match(html, /<li>Reach <strong>500<\/strong> subscribers<\/li>/);
  assert.match(html, /<a href="https:\/\/example.com\/brief" target="_blank" rel="noopener noreferrer nofollow">the brief<\/a>/);
  assert.match(html, /&lt;b&gt;raw&lt;\/b&gt;/);
});

test("shows the primary campaign plan and links to Tools for declared Composio connections", () => {
  const saved = {
    ...campaign,
    goals: ["Understand the mobile checkout experience."],
    plans: ["Record page speed and mobile metrics on the storefront."],
    requiredIntegrations: [
      { id: "page-vitals", name: "PageVitals", slug: "page_vitals" },
    ],
    toolPlan: {
      tasks: [{
        task: "Measure mobile speed", agent: "seo__auditor", toolsets: ["browser"], connectors: ["page-vitals"],
        work: "Sample the storefront.", verification: "Save mobile metrics.", fallback: "Run the public speed test.",
      }],
      channels: { reddit: { mode: "listen", reason: "Record buyer questions." } },
    },
  };
  const html = renderToStaticMarkup(createElement(CampaignOverview, { workspace, campaign: saved }));
  assert.match(html, /<li>Understand the mobile checkout experience\.<\/li>/);
  assert.match(html, /<span>Record page speed and mobile metrics on the storefront\.<\/span>/);
  assert.doesNotMatch(html, /Planned tasks|Measure mobile speed|Sample the storefront|Social channels|Record buyer questions|PageVitals/);
  assert.match(html, /href="\/campaigns\/seo\?view=tools"[^>]*>Manage tool connections/);
});

test("shows the saved plan with an Edit plan action instead of a hidden form", (t) => {
  const require = createRequire(import.meta.url);
  const actionsPath = require.resolve("../app/actions/workspace.ts");
  const editorsPath = require.resolve("../components/campaign-editors.tsx");
  const original = require.cache[actionsPath];
  const actions = new Module(actionsPath);
  actions.exports = { saveCampaignPlanAction: async () => ({}) };
  actions.loaded = true;
  require.cache[actionsPath] = actions;
  t.after(() => {
    if (original) require.cache[actionsPath] = original;
    else delete require.cache[actionsPath];
    delete require.cache[editorsPath];
  });
  const { CampaignPlanEditor } = require(editorsPath) as typeof import("../components/campaign-editors");
  const content = createElement("p", null, "Saved plan");
  const html = renderToStaticMarkup(createElement(CampaignPlanEditor, { campaign, revision: "r1" }, content));
  assert.match(html, /class="campaign-plan-toolbar"/);
  assert.match(html, /Edit plan<\/button><\/div><\/div><p>Saved plan<\/p>$/);
  assert.doesNotMatch(html, /<form|<details|textarea/);
  assert.doesNotMatch(html, /Suggest tools from plan/);

  const paused = { ...campaign, installationState: "installed", lifecycleState: "paused" };
  const pausedHtml = renderToStaticMarkup(createElement(CampaignPlanEditor, { campaign: paused, revision: "r1" }, content));
  assert.match(pausedHtml, /Edit plan.*Saved plan/);
  assert.doesNotMatch(pausedHtml, /Suggest tools from plan|Regenerate planned tasks/);
});

test("offers an independent AI search coverage check with saved campaigns", () => {
  const html = renderLibrary({
    saved: [{ ...summary, id: "seo", name: "Retail search", status: "Resumed" }],
  });
  assert.match(html, />Check AI search coverage<\/button>/);
  assert.doesNotMatch(html, /Suggest tools from paused plans|Regenerate paused tool plans/);
});

test("derives readable agent names and initials from profile IDs", async () => {
  const { agentDisplayName, agentInitials } = await import("../lib/agent-name");
  assert.equal(agentDisplayName({ id: "seo__content_writer", name: "seo__content_writer" }), "Content Writer");
  assert.equal(agentDisplayName({ id: "seo__writer", name: "Editorial lead" }), "Editorial lead");
  assert.equal(agentInitials("Content Writer"), "CW");
  assert.equal(agentInitials("Researcher"), "RE");
});

test("describes activity times relative to now", async () => {
  const { relativeTime } = await import("../lib/relative-time");
  const now = 1_800_000_000_000;
  assert.equal(relativeTime(new Date(now - 10_000), now), "just now");
  assert.equal(relativeTime(new Date(now - 3 * 3600_000), now), "3 h ago");
  assert.equal(relativeTime(new Date(now - 2 * 86400_000), now), "2 days ago");
  assert.equal(relativeTime(new Date(now + 5 * 60_000), now), "in 5 min");
});

test("offers publishing modes as option cards with the saved mode marked", (t) => {
  const require = createRequire(import.meta.url);
  const actionsPath = require.resolve("../app/actions/workspace.ts");
  const modePath = require.resolve("../components/campaign-mode-settings.tsx");
  const original = require.cache[actionsPath];
  const actions = new Module(actionsPath);
  actions.exports = { saveCampaignModeAction: async () => ({}) };
  actions.loaded = true;
  require.cache[actionsPath] = actions;
  t.after(() => {
    if (original) require.cache[actionsPath] = original;
    else delete require.cache[actionsPath];
    delete require.cache[modePath];
  });
  const { CampaignModeSettings } = require(modePath) as typeof import("../components/campaign-mode-settings");
  const html = renderToStaticMarkup(createElement(CampaignModeSettings, {
    campaignId: "seo", installed: true,
    configuration: { revision: "a".repeat(64), provider: "", modelId: "", baseUrl: "", hasModelKey: false, mode: "control" },
  }));
  assert.equal(html.match(/type="radio" name="mode"/g)?.length, 3);
  assert.match(html, /<input type="radio" name="mode" checked="" value="control"\/>/);
  assert.match(html, /Control<span class="campaign-mode-current">Current<\/span>/);
  assert.match(html, /<button[^>]*type="submit"[^>]*disabled=""[^>]*>Save mode<\/button>/);
});
