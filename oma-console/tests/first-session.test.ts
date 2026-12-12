/** Checks Home's first session: the "Getting started" list from real state, the team lead's thread, and its blocks. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { createParser, type LibrarySpec } from "@openuidev/lang-core";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { foldedMessages, homeHeading, HomeView } from "../app/(console)/(workspace)/home/home-view";
import type { ChatBlockActions } from "../components/chat-blocks";
import { chatLibrary } from "../lib/chat-library";
import {
  approvalLevel, approvalModes, checklist, firstSessionThread, focusCampaign, openStep, rulesLine, sessionDone,
  type FirstSessionState, type SessionCampaign,
} from "../lib/first-session";
import type { CampaignPublication } from "../lib/server/agent-publications";
import spec from "../lib/server/chat-library.spec.json";

const parser = createParser((spec as LibrarySpec).schema!, (spec as LibrarySpec).root);

const campaign = (fields: Partial<SessionCampaign> & Pick<SessionCampaign, "id" | "name">): SessionCampaign => ({
  state: "ready", revision: "rev-1", mode: "approve", replies: "approve", tools: [], ...fields,
});
const pulse = campaign({ id: "presentation-pulse", name: "Presentation Pulse", tools: [
  { id: "resend", name: "Resend", connected: false }, { id: "google-analytics", name: "Google Analytics", connected: false },
] });
const listening = campaign({ id: "buying-intent", name: "Buying-Intent Listening", tools: [{ id: "reddit", name: "Reddit", connected: false }] });
const tutorials = campaign({ id: "youtube-tutorials", name: "YouTube tutorials", state: "setting-up", tools: [
  { id: "youtube", name: "YouTube", connected: false },
] });
const connectedListening = { ...listening, tools: [{ id: "reddit", name: "Reddit", connected: true }] };
const runningListening = { ...connectedListening, state: "running" as const };

const draftId = "4f1c9e2a7b3d4c5e8f9a0b1c2d3e4f5a";
const draft: CampaignPublication = {
  id: draftId, revision: 2, status: "pending_approval", platform: "reddit", kind: "reply", awaitingPublisher: false,
  createdAt: "2035-01-01T07:30:00+00:00", account: { id: "acct-1", displayName: "Presenton", handle: "presenton_dev", avatar: "" },
  accountChoice: null, accountOptions: [], content: { text: "Depends how much AI you want in the loop.", media: [] },
  target: {
    providerId: "1", url: "https://www.reddit.com/r/selfhosted/comments/abc/x/", text: "Self-hosted alternative to Gamma?",
    author: "kdelta", authorName: "", handle: "", avatar: "", title: "", community: "r/selfhosted", postedAt: null, stats: {}, parent: null,
  },
  approval: null, result: null, answers: null, rationale: "", checks: [], author: "", scheduledAt: null, scheduleVersion: 0,
  scheduleEditable: false, scheduledHold: false, canPostNow: false,
};

/** Right after confirming: one campaign still being set up, nothing connected, no draft yet. */
function session(fields: Partial<FirstSessionState> = {}): FirstSessionState {
  return {
    brand: "Presenton", confirmed: true, phase: "launching", finished: false, started: false,
    setup: { steps: [{ key: "campaign-3", label: "Campaign 3", state: "running", campaignId: "youtube-tutorials" }], running: true, problem: "" },
    campaigns: [pulse, listening, tutorials], draft: null, waiting: 0, approved: null,
    rules: { saved: false }, apps: { telegram: true, slack: false, whatsapp: false, discord: false }, tips: [], today: [],
    ...fields,
  };
}

/** Everything done: the campaigns set up, one running, the rules saved, the first draft approved. */
const finished = () => session({
  setup: { steps: [], running: false, problem: "" },
  campaigns: [pulse, runningListening, { ...tutorials, state: "ready" }],
  rules: { saved: true },
  approved: { id: draftId, campaignId: "buying-intent", title: "Reply in r/selfhosted", platform: "reddit", at: null, status: "approved", sentAt: null, by: "person" },
});

const noAction = async () => ({});
const actions: ChatBlockActions = {
  saveRules: noAction, closeTip: async () => {}, changeRun: noAction, updatePublication: noAction,
};

/** Home refreshes the page after an action, so it renders inside the app router. */
function render(element: ReactElement) {
  const noop = () => {};
  return renderToStaticMarkup(createElement(AppRouterContext.Provider, {
    value: { back: noop, forward: noop, refresh: noop, push: noop, replace: noop, prefetch: noop, bfcacheId: "test" },
  }, element));
}

const home = (state: FirstSessionState | null, error?: string) =>
  render(createElement(HomeView, { session: state, error, actions, chat: createElement("p", null, "the workspace chat") }));

test("the list starts where a confirmed plan leaves the person: setup running, accounts to connect", () => {
  const items = checklist(session());
  assert.deepEqual(items.map(({ key, state }) => [key, state]), [
    ["plan", "done"], ["setup", "running"], ["connect", "now"], ["rules", "next"], ["draft", "next"],
  ]);
  assert.equal(items[1].detail, "2 of 3 ready");
  assert.equal(items[2].detail, "0 of 4 connected");
  assert.equal(openStep(session())?.label, "Connect accounts");
  assert.equal(openStep(session({ confirmed: false })), null);
});

test("starts with the campaign that can show a result fastest, and keeps the plan's order on a tie", () => {
  assert.equal(focusCampaign([pulse, listening, tutorials])?.id, "buying-intent");
  assert.equal(focusCampaign([pulse, listening, { ...tutorials, state: "running" }])?.id, "youtube-tutorials");
  assert.equal(focusCampaign([campaign({ id: "a", name: "A" }), campaign({ id: "b", name: "B" })])?.id, "a");
  // A campaign whose tools couldn't be read never wins over one that can be checked.
  assert.equal(focusCampaign([campaign({ id: "unknown", name: "Unknown", tools: null }), pulse])?.id, "presentation-pulse");
});

test("each step is done only when the workspace says so", () => {
  // Connected but not started: Start is still to do, so the step stays open.
  const connectedNow = checklist(session({ campaigns: [pulse, connectedListening, tutorials] }));
  assert.deepEqual(connectedNow.map(({ state }) => state), ["done", "running", "now", "next", "next"]);
  assert.equal(connectedNow[2].detail, "Connected. Start it when you’re ready");
  const started = checklist(session({ campaigns: [pulse, runningListening, tutorials] }));
  assert.deepEqual(started.map(({ state }) => state), ["done", "running", "done", "now", "next"]);
  assert.equal(started[2].detail, "1 of 4 connected, enough to start");
  assert.equal(started[4].detail, "Arrives in a few minutes");
  const rules = checklist(session({ campaigns: [pulse, runningListening, tutorials], rules: { saved: true } }));
  assert.deepEqual(rules.map(({ state }) => state), ["done", "running", "done", "done", "now"]);
  assert.ok(sessionDone(finished()));
  assert.equal(openStep(finished()), null);
  assert.ok(!sessionDone({ ...finished(), confirmed: false }));
});

test("the approval choices are the campaign modes, both ways", () => {
  for (const level of ["all", "big", "none"] as const) {
    const { mode, replies = "approve" } = approvalModes[level];
    assert.equal(approvalLevel({ mode, replies }), level);
  }
  // Control holds everything for the person too.
  assert.equal(approvalLevel({ mode: "control", replies: "auto" }), "all");
  assert.equal(rulesLine("big"), "Saved. Replies go out on their own, and everything else waits for your OK.");
});

test("the team lead's messages follow the workspace, naming campaigns and drafts by ID only", () => {
  const start = firstSessionThread(session());
  assert.deepEqual(start.map(({ id }) => id), ["setup", "connect", "others"]);
  assert.equal(start[1].program, "root = Blocks([ConnectAccounts(\"buying-intent\")])");
  assert.equal(start[2].program, "root = Blocks([CampaignsWaiting([\"presentation-pulse\", \"youtube-tutorials\"])])");

  // Connected while setup still runs: Start comes before the rules.
  assert.deepEqual(firstSessionThread(session({ campaigns: [pulse, connectedListening, tutorials] })).map(({ id }) => id),
    ["setup", "connect", "others"]);
  const rules = firstSessionThread(session({ campaigns: [pulse, runningListening, tutorials] }));
  assert.deepEqual(rules.map(({ id }) => id), ["setup", "connect", "others", "rules", "drafting"]);
  assert.match(rules[3].program!, /GroundRules\(\[SettingChoice\("approvals"\), SettingChoice\("budget"\), SettingChoice\("reach"\)\]\)/);

  const first = firstSessionThread(session({
    campaigns: [pulse, runningListening, tutorials], draft: { campaignId: "buying-intent", item: draft },
  }));
  assert.equal(first.at(-1)?.program, `root = Blocks([DraftPreview("buying-intent", "${draftId}"), Tip("approving")])`);
  // A tip shows once: seen, it stays away.
  const seen = firstSessionThread(session({
    campaigns: [pulse, runningListening, tutorials], draft: { campaignId: "buying-intent", item: draft }, tips: ["approving"],
  }));
  assert.equal(seen.at(-1)?.program, `root = Blocks([DraftPreview("buying-intent", "${draftId}")])`);

  const done = firstSessionThread(finished());
  assert.deepEqual(done.map(({ id }) => id), ["setup", "connect", "others", "rules", "draft", "loop", "open", "map"]);
  assert.equal(firstSessionThread(session({ confirmed: false })).length, 0);

  // Every program is one the agent could write: it parses against the chat blocks without a problem.
  for (const message of [...start, ...rules, ...first, ...done]) {
    if (!message.program) continue;
    const { root, meta } = parser.parse(message.program);
    assert.equal(root?.typeName, "Blocks", message.id);
    assert.deepEqual(meta.errors.filter(({ severity }) => severity !== "warning"), [], message.id);
  }
});

test("finished steps fold under Earlier once something newer shows", () => {
  const state = session({ campaigns: [pulse, runningListening, tutorials], rules: { saved: true },
    draft: { campaignId: "buying-intent", item: draft } });
  const messages = firstSessionThread(state);
  // Setup still runs, so its message stays; the connect messages and the saved rules fold.
  assert.deepEqual([...foldedMessages(messages, checklist(state))], ["connect", "others", "rules"]);
  const done = finished();
  assert.deepEqual([...foldedMessages(firstSessionThread(done), checklist(done))], ["setup", "connect", "others", "rules", "draft", "loop"]);
});

test("Home walks the person through the first session with real blocks", () => {
  const html = home(session());
  assert.match(html, /<h1>Welcome aboard<\/h1><p>Your plan for Presenton is confirmed\. Let’s get your first campaign running\.<\/p>/);
  assert.match(html, /Setting up your campaigns.*2 of 3 ready/);
  assert.match(html, /YouTube tutorials<\/b><small>Briefing its agents<\/small>/);
  // The campaign to start with: connecting Reddit is the step to take, and Start comes after it.
  assert.match(html, /data-tone="navy"[^>]*href="\/campaigns\/buying-intent\?view=tools">Connect<\/a>/);
  assert.match(html, /<span class="cb-hint">Connect Reddit, then start it here\.<\/span>/);
  assert.doesNotMatch(html, /Start this campaign/);
  assert.match(html, /Needs Resend and Google Analytics before it can start/);
  assert.match(html, /Getting started<span>1 of 5<\/span>/);
  assert.match(html, /aria-current="step"><i aria-hidden="true">3<\/i><span>Connect accounts/);
  assert.match(html, /the workspace chat/);
  assert.doesNotMatch(html, /GroundRules|SettingChoice|ConnectAccounts/, "a block's program never shows as text");
});

test("the ground rules start on the careful choice and say plainly what is real", () => {
  const html = home(session({ campaigns: [pulse, runningListening, tutorials] }));
  assert.match(html, /<input type="radio" name="approvals" checked="" value="all"\/><b>Everything<\/b>/);
  assert.match(html, /OMA has no spending limit yet\./);
  // Where to hear from the team lead isn’t a choice: it names the chat apps already connected.
  assert.match(html, /You can also talk to me in Telegram\./);
  assert.doesNotMatch(html, /name="reach"/);
  assert.match(html, /<button[^>]*type="submit"[^>]*>.*?Save these rules<\/button>/);
  assert.match(html, /<h1>Getting you started<\/h1><p>Step 4 of 5 · your ground rules<\/p>/);
  // Saved, the rules fold away under Earlier while the first draft is on its way.
  const waiting = home(session({ campaigns: [pulse, runningListening, tutorials], rules: { saved: true } }));
  assert.match(waiting, /Earlier · 3 messages/);
  assert.match(waiting, /The agents are at work\. Your first draft shows up here as soon as it’s ready\./);
  // Saved rules read back as one line, with Change.
  const saved = home(session({
    setup: { steps: [], running: false, problem: "" }, campaigns: [pulse, listening, { ...tutorials, state: "ready" }],
    rules: { saved: true },
  }));
  assert.match(saved, /Saved\. Everything waits for your OK\.<\/span><button type="button" class="cb-link">Change<\/button>/);
});

test("the first draft shows as it will look, with Approve and the tip on approving", () => {
  const html = home(session({
    campaigns: [pulse, runningListening, tutorials], rules: { saved: true },
    draft: { campaignId: "buying-intent", item: draft }, waiting: 1,
  }));
  assert.match(html, /<h1>Getting you started<\/h1><p>Step 5 of 5 · your first draft is ready<\/p>/);
  assert.match(html, /Depends how much AI you want in the loop\./);
  assert.match(html, /<input type="hidden" name="operation" value="approve"\/><input type="hidden" name="revision" value="2"\/>/);
  assert.match(html, /How approving works/);
  assert.match(html, new RegExp(`href="/campaigns/buying-intent/drafts/${draftId}"`));
});

test("once all five are done, the list gives way to today", () => {
  const done = finished();
  assert.deepEqual(homeHeading(done, checklist(done)), { title: "You’re all set", line: "1 campaign running, 2 waiting for a connection" });
  const html = home(done);
  assert.match(html, /Setup complete<small>5 of 5<\/small>/);
  assert.match(html, /Going out today/);
  assert.doesNotMatch(html, /Getting started<span>/);
  // The first session folds away; what's still open and where things live stay.
  assert.match(html, /Earlier · 6 messages/);
  assert.match(html, /Needs Resend and Google Analytics before it can start/);
  assert.match(html, /href="\/previews"/);
  assert.doesNotMatch(html, /Approved\. It goes out/);
});

test("Home says plainly when the workspace can't be read", () => {
  const html = home(null, "Couldn’t reach the agent workspace. Check that oma-agent is running.");
  assert.match(html, /<h1>Home<\/h1>/);
  assert.match(html, /role="alert">Couldn’t reach your workspace just now\.</);
});

test("the agent is told about exactly the blocks Home draws", () => {
  assert.deepEqual(spec, JSON.parse(JSON.stringify(chatLibrary.toSpec())));
});
