/**
 * Checks how an empty page points back to the first session. The open step is read only for an empty page, and past
 * the first session that read is one mark. Home and empty pages mark the session over the first time they see it done,
 * and Home keeps the day from then on. Approvals, Calendar and Assets name the step inside their own empty state, and
 * look as they did before when no step is open.
 */

import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";
import { test, type TestContext } from "node:test";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { createElement, type ComponentType, type ReactElement } from "react";
import { renderToReadableStream } from "react-dom/server";

import type { LibraryAsset } from "../lib/asset-library";
import { checklist, openStep, sessionDone, type FirstSessionState, type OpenStep, type SessionCampaign } from "../lib/first-session";
import type { CalendarPublication, CampaignPublication, CampaignPublicationGroup, PublicationCalendar } from "../lib/server/agent-publications";

const require = createRequire(import.meta.url);
const real = {
  workspace: require("../lib/server/agent-workspace.ts") as typeof import("../lib/server/agent-workspace"),
  publications: require("../lib/server/agent-publications.ts") as typeof import("../lib/server/agent-publications"),
  channels: require("../lib/server/channels.ts") as typeof import("../lib/server/channels"),
};
type ServerSession = typeof import("../lib/server/first-session");
type Page<Props = object> = { default: ComponentType<Props> };

/** Puts `exports` in place of a module until the test ends. */
function stub(t: TestContext, path: string, exports: object) {
  const file = require.resolve(path);
  const previous = require.cache[file];
  const replacement = new Module(file);
  replacement.exports = exports;
  replacement.loaded = true;
  require.cache[file] = replacement;
  t.after(() => { if (previous) require.cache[file] = previous; else delete require.cache[file]; });
}

/** Loads a module again, so it reads the stubs in place now. */
function fresh<T>(t: TestContext, path: string): T {
  const file = require.resolve(path);
  const previous = require.cache[file];
  delete require.cache[file];
  t.after(() => { if (previous) require.cache[file] = previous; else delete require.cache[file]; });
  return require(file) as T;
}

/** The pages import their styles, which Node can't load. */
function ignoreStyles(t: TestContext) {
  const css = require.extensions[".css"];
  require.extensions[".css"] = () => {};
  t.after(() => { if (css) require.extensions[".css"] = css; else delete require.extensions[".css"]; });
}

/** Renders inside the app router, as the console does, once every server part has loaded. */
async function render(element: ReactElement) {
  const noop = () => {};
  const stream = await renderToReadableStream(createElement(AppRouterContext.Provider, {
    value: { back: noop, forward: noop, refresh: noop, push: noop, replace: noop, prefetch: noop, bfcacheId: "test" },
  }, element));
  await stream.allReady;
  return (await new Response(stream).text()).replaceAll("<!-- -->", "");
}

const draftId = "4f1c9e2a7b3d4c5e8f9a0b1c2d3e4f5a";
/** A reply on Reddit, waiting for the person's OK. */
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
/** The same reply, approved by the person and gone out. */
const approved: CampaignPublication = {
  ...draft, status: "published", approval: { approvedBy: "owner", approvedAt: "2035-01-01T09:00:00+00:00", source: "human" },
};

type World = { lifecycle?: "paused" | "resumed"; publications?: CampaignPublication[]; marks?: Record<string, string>; down?: Error };

/**
 * Stubs everything the first session is read from: the confirmed plan and its one campaign, set up and paused or
 * running, that campaign's publications, and the person's marks. Says how often the session loaded and what was marked.
 */
function stubSession(t: TestContext, { lifecycle = "resumed", publications = [], marks = {}, down }: World = {}) {
  const campaign = {
    id: "buying-intent", name: "Buying-Intent Listening", installationState: "installed", lifecycleState: lifecycle,
    configuration: { revision: "rev-1", mode: "approve", replies: "approve" },
  };
  const seen = { loads: 0, writes: [] as string[][], campaign, get over() { return this.writes.filter(([, mark]) => mark === "session"); } };
  stub(t, "../lib/server/onboarding-progress.ts", {
    readOnboarding: async () => {
      seen.loads++;
      if (down) throw down;
      return {
        progress: { phase: "saved", campaignIds: [campaign.id], brandName: "Presenton", launch: { steps: [], problem: "" } },
        records: { campaigns: [campaign], brands: [] }, campaignIds: [campaign.id],
      };
    },
  });
  const unread = async () => { throw new real.workspace.WorkspaceRequestError(503, "Couldn’t read the tools."); };
  stub(t, "../lib/server/agent-workspace.ts", {
    ...real.workspace, refreshCampaignToolConnections: unread, readCampaignToolConnections: unread,
    loadAgentWorkspace: async () => ({ records: { campaigns: [campaign], brands: [] } }),
  });
  stub(t, "../lib/server/agent-publications.ts", {
    ...real.publications,
    listCampaignPublications: async () => ({ publications, skipped: 0 }),
    loadPublicationCalendar: async () => ({ publications: [], skipped: 0, truncated: false, unavailableCampaigns: [] }),
  });
  stub(t, "../lib/server/channels.ts", { ...real.channels, loadChannelSettings: async () => null });
  stub(t, "../lib/server/user-marks.ts", {
    readUserMarks: () => ({ ...marks }),
    setUserMark: (userId: string, mark: string, value = "1") => { marks[mark] = value; seen.writes.push([userId, mark, value]); },
  });
  return seen;
}

const loadServer = (t: TestContext) => fresh<ServerSession>(t, "../lib/server/first-session.ts");

test("past the first session, an empty page reads one mark and loads nothing else", async (t) => {
  // Every campaign paused would open a step again, but the session is over.
  const seen = stubSession(t, { lifecycle: "paused", marks: { session: "done" } });
  assert.equal(await loadServer(t).readOpenStep("owner"), null);
  assert.equal(seen.loads, 0, "the session isn't loaded once it's over");
  assert.deepEqual(seen.writes, []);
});

test("while the session is open, an empty page gets the step to do now, by key and label", async (t) => {
  const cases: [string, World, OpenStep][] = [
    ["a campaign to start", { lifecycle: "paused" }, { key: "connect", label: "Connect accounts" }],
    ["the rules to set", { lifecycle: "resumed" }, { key: "rules", label: "Set the ground rules" }],
    ["the first draft to approve", { marks: { rules: "saved" }, publications: [draft] }, { key: "draft", label: "Approve your first draft" }],
  ];
  for (const [name, world, step] of cases) {
    await t.test(name, async (t) => {
      const seen = stubSession(t, world);
      assert.deepEqual(await loadServer(t).readOpenStep("owner"), step);
      assert.equal(seen.loads, 1);
      assert.deepEqual(seen.over, [], "an open session isn't marked over");
    });
  }
});

test("the first time an empty page finds the session done, it marks it over, and the next page reads only the mark", async (t) => {
  const seen = stubSession(t, { marks: { rules: "saved" }, publications: [approved] });
  const { readOpenStep } = loadServer(t);
  assert.equal(await readOpenStep("owner"), null);
  assert.deepEqual(seen.over, [["owner", "session", "done"]]);
  assert.equal(await readOpenStep("owner"), null);
  assert.equal(seen.loads, 1, "marked over, the session isn't loaded again");
});

test("a workspace that can't be read leaves the page as it is, and anything else still surfaces", async (t) => {
  await t.test("the agent is down", async (t) => {
    stubSession(t, { down: new real.workspace.WorkspaceRequestError(503, "Couldn’t reach the agent workspace.") });
    assert.equal(await loadServer(t).readOpenStep("owner"), null);
  });
  await t.test("a bug", async (t) => {
    stubSession(t, { down: new TypeError("broken") });
    await assert.rejects(loadServer(t).readOpenStep("owner"), /broken/);
  });
});

test("Home marks the session over once, and the mark reads back as the session's flag", async (t) => {
  const seen = stubSession(t, { marks: { rules: "saved" }, publications: [approved] });
  const { markSessionDone, readFirstSession } = loadServer(t);
  const state = await readFirstSession("owner");
  assert.equal(state.finished, false);
  assert.equal(markSessionDone("owner", state).finished, true);
  assert.deepEqual(seen.over, [["owner", "session", "done"]]);
  const writes = seen.writes.length;
  const again = await readFirstSession("owner");
  assert.equal(again.finished, true);
  markSessionDone("owner", again);
  assert.equal(seen.writes.length, writes, "already over, and its facts already kept: nothing more to write");

  // A session still open is left alone.
  seen.campaign.lifecycleState = "paused";
  const open = { ...again, finished: false, started: false, campaigns: again.campaigns.map((item) => ({ ...item, state: "ready" as const })) };
  assert.equal(markSessionDone("owner", open), open);
  assert.equal(seen.over.length, 1);
});

test("done once, the session stays over: the list still reads the workspace, but nothing is open", () => {
  const running: SessionCampaign = {
    id: "buying-intent", name: "Buying-Intent Listening", state: "running", revision: "rev-1", mode: "approve", replies: "approve", tools: [],
  };
  const done: FirstSessionState = {
    brand: "Presenton", confirmed: true, phase: "saved", finished: false, started: true, setup: { steps: [], running: false, problem: "" }, campaigns: [running],
    draft: null, waiting: 0, approved: { id: draftId, campaignId: "buying-intent", title: "Reply in r/selfhosted", platform: "reddit", at: null, status: "approved", sentAt: null, by: "person" },
    rules: { saved: true }, apps: null, tips: [], today: [],
  };
  assert.ok(sessionDone(done));
  // Every campaign paused, with no campaign known to have run: connecting is open again.
  const paused = { ...done, started: false, campaigns: [{ ...running, state: "ready" as const }] };
  const now = (state: FirstSessionState) => checklist(state).find(({ state: item }) => item === "now")?.key;
  assert.equal(now(paused), "connect");
  assert.ok(!sessionDone(paused));
  assert.equal(openStep(paused)?.label, "Connect accounts");
  const kept = { ...paused, finished: true };
  assert.equal(now(kept), "connect", "the list still reads the workspace");
  assert.ok(sessionDone(kept));
  assert.equal(openStep(kept), null);
  assert.ok(!sessionDone({ ...kept, confirmed: false }), "no confirmed plan, no session to be over");
});

test("Home marks the session over the first time it sees it done, and keeps the day when a step opens again", async (t) => {
  ignoreStyles(t);
  const seen = stubSession(t, { marks: { rules: "saved" }, publications: [approved] });
  stub(t, "../lib/dal.ts", { requireUser: async () => ({ id: "owner" }) });
  stub(t, "../lib/server/agent-setup.ts", { requireAgentSetup: () => {} });
  stub(t, "../app/(console)/@conversation/conversation.tsx", { Conversation: () => null });
  stub(t, "../app/actions/home.ts", { saveGroundRules: async () => ({}), closeTip: async () => {} });
  stub(t, "../app/actions/workspace.ts", { changeCampaignRunAction: async () => ({}), updateCampaignPublicationAction: async () => ({}) });
  loadServer(t);
  const { default: Home } = fresh<Page>(t, "../app/(console)/(workspace)/home/page.tsx");

  const first = await render(createElement(Home));
  assert.deepEqual(seen.over, [["owner", "session", "done"]]);
  assert.match(first, /<h1>You’re all set<\/h1><p>1 of 1 campaign running<\/p>/);
  assert.match(first, /Setup complete<small>5 of 5<\/small>/);

  // Every campaign paused: the list would open "Connect accounts" again, but Home keeps the day.
  seen.campaign.lifecycleState = "paused";
  const later = await render(createElement(Home));
  assert.match(later, /<h1>You’re all set<\/h1><p>0 of 1 campaign running<\/p>/);
  assert.match(later, /Setup complete<small>5 of 5<\/small>/);
  assert.match(later, /Going out today/);
  assert.doesNotMatch(later, /Getting started<span>/);
  assert.equal(seen.over.length, 1);
});

const connect: OpenStep = { key: "connect", label: "Connect accounts" };
const rules: OpenStep = { key: "rules", label: "Set the ground rules" };
const firstDraft: OpenStep = { key: "draft", label: "Approve your first draft" };
/** The note's link: to Home, naming the step. */
const toStep = (step: OpenStep) => `<a[^>]*href="/home"[^>]*>Next step: ${step.label}<svg`;

/** Stubs the signed-in person and the open step; says whom the step was read for. */
function stubStep(t: TestContext, step: OpenStep | null) {
  ignoreStyles(t);
  const readFor: string[] = [];
  stub(t, "../lib/dal.ts", { requireUser: async () => ({ id: "owner" }) });
  stub(t, "../lib/server/first-session.ts", { readOpenStep: async (userId: string) => { readFor.push(userId); return step; } });
  return readFor;
}

const group = (items: CampaignPublication[]): CampaignPublicationGroup => ({ id: "buying-intent", name: "Buying-Intent Listening", skipped: 0, items });

async function approvalsPage(t: TestContext, queue: { groups: CampaignPublicationGroup[]; error?: string }, step: OpenStep | null) {
  const readFor = stubStep(t, step);
  stub(t, "../app/(console)/(workspace)/approvals/load-queue.ts", {
    loadApprovalQueue: async () => ({ blocked: { items: [], more: 0 }, ...queue }),
  });
  // The queue's server actions need a request, and these render without one.
  stub(t, "../app/actions/workspace.ts", { updateCampaignPublicationAction: async () => ({}) });
  stub(t, "../app/actions/tasks.ts", { answerBlockedTask: async () => ({}), operateTask: async () => ({}) });
  stub(t, "../app/actions/chat.ts", { sendChatMessage: async () => ({ ok: true }) });
  const { default: Approvals } = fresh<Page<{ searchParams: Promise<object> }>>(t, "../app/(console)/(workspace)/approvals/page.tsx");
  return { html: await render(createElement(Approvals, { searchParams: Promise.resolve({}) })), readFor };
}

test("Approvals names the open step inside All caught up, and reads it only when nothing waits", async (t) => {
  await t.test("nothing waits", async (t) => {
    const { html, readFor } = await approvalsPage(t, { groups: [group([approved])] }, connect);
    assert.deepEqual(readFor, ["owner"]);
    assert.match(html, new RegExp(`<div class="cu ds-pop">[^]*?<strong>All caught up</strong>[^]*?<span class="ds-next-step">`
      + `<span>Your first draft will wait here for your OK\\.</span>${toStep(connect)}`));
  });
  await t.test("nothing waits and no step is open", async (t) => {
    const { html, readFor } = await approvalsPage(t, { groups: [group([approved])] }, null);
    assert.deepEqual(readFor, ["owner"]);
    assert.match(html, /<strong>All caught up<\/strong>/);
    assert.doesNotMatch(html, /ds-next-step|href="\/home"/);
  });
  await t.test("a draft waits", async (t) => {
    const { html, readFor } = await approvalsPage(t, { groups: [group([draft])] }, connect);
    assert.deepEqual(readFor, [], "a page with something on it never reads the step");
    assert.match(html, /Depends how much AI you want in the loop\./);
    assert.doesNotMatch(html, /All caught up|ds-next-step/);
  });
  await t.test("the queue can't be read", async (t) => {
    const { html, readFor } = await approvalsPage(t, { groups: [], error: "Couldn’t reach the agent workspace." }, connect);
    assert.deepEqual(readFor, []);
    assert.match(html, /role="alert"[^>]*>Couldn’t reach the agent workspace\./);
    assert.doesNotMatch(html, /ds-next-step/);
  });
});

const planned: CalendarPublication = {
  campaignId: "buying-intent", campaignName: "Buying-Intent Listening", id: draftId, revision: 2, status: "approved", kind: "reply",
  platform: "reddit", account: "", title: "Reply in r/selfhosted", excerpt: "Depends how much AI you want in the loop.", mediaCount: 0,
  approvalSource: "human", url: "", error: "", scheduledAt: "2035-01-15T09:00:00+00:00", scheduleVersion: 1, scheduleEditable: false,
  at: "2035-01-15T09:00:00+00:00", basis: "scheduled",
};
const month = (publications: CalendarPublication[], more: Partial<PublicationCalendar> = {}): PublicationCalendar =>
  ({ publications, skipped: 0, truncated: false, unavailableCampaigns: [], ...more });

async function calendarPage(t: TestContext, calendar: PublicationCalendar | Error, step: OpenStep | null) {
  const readFor = stubStep(t, step);
  stub(t, "../lib/server/agent-workspace.ts", {
    ...real.workspace, loadAgentWorkspace: async () => ({ records: { campaigns: [{ id: "buying-intent", name: "Buying-Intent Listening" }] } }),
  });
  stub(t, "../lib/server/agent-publications.ts", {
    ...real.publications, loadPublicationCalendar: async () => { if (calendar instanceof Error) throw calendar; return calendar; },
  });
  stub(t, "../app/actions/workspace.ts", { updateCampaignPublicationAction: async () => ({}) });
  const { default: Calendar } = fresh<Page<{ searchParams: Promise<object> }>>(t, "../app/(console)/(workspace)/calendar/page.tsx");
  return { html: await render(createElement(Calendar, { searchParams: Promise.resolve({ month: "2035-01" }) })), readFor };
}

test("Calendar names the open step on a month with nothing at all in it, and reads it only then", async (t) => {
  await t.test("an empty month", async (t) => {
    const { html, readFor } = await calendarPage(t, month([]), rules);
    assert.deepEqual(readFor, ["owner"]);
    assert.match(html, new RegExp(`<span class="ds-next-step"><span>Your posts and emails will show here on the day they go out\\.</span>`
      + `${toStep(rules)}[^]*?</span><div class="calendar-layout"`));
  });
  await t.test("an empty month and no step open", async (t) => {
    const { html, readFor } = await calendarPage(t, month([]), null);
    assert.deepEqual(readFor, ["owner"]);
    assert.match(html, /<h1>Calendar<\/h1>/);
    assert.doesNotMatch(html, /ds-next-step|href="\/home"/);
  });
  await t.test("a month with a publication", async (t) => {
    const { html, readFor } = await calendarPage(t, month([planned]), rules);
    assert.deepEqual(readFor, []);
    assert.match(html, /Reddit · Reply in r\/selfhosted/);
    assert.doesNotMatch(html, /ds-next-step/);
  });
  await t.test("a month only partly read", async (t) => {
    const { readFor } = await calendarPage(t, month([], { unavailableCampaigns: ["Buying-Intent Listening"] }), rules);
    assert.deepEqual(readFor, [], "a campaign that couldn't be read may have something this month");
  });
  await t.test("a calendar that can't be read", async (t) => {
    const { html, readFor } = await calendarPage(t, new real.workspace.WorkspaceRequestError(503, "Couldn’t reach the agent workspace."), rules);
    assert.deepEqual(readFor, []);
    assert.match(html, /role="alert"[^>]*>Couldn’t reach the agent workspace\./);
    assert.doesNotMatch(html, /ds-next-step/);
  });
});

const brief: LibraryAsset = {
  campaign: "buying-intent", campaignName: "Buying-Intent Listening", brand: "Presenton", name: "weekly-brief", title: "Weekly brief",
  type: "doc", kind: "Brief", version: 1, versions: 1, createdAt: "2035-01-01T09:00:00+00:00",
};

async function assetsPage(t: TestContext, library: { assets: LibraryAsset[]; error?: string }, step: OpenStep | null) {
  const readFor = stubStep(t, step);
  stub(t, "../lib/server/asset-library.ts", { loadAssetLibrary: async () => ({ campaigns: [], ...library }) });
  stub(t, "next/navigation", { useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push() {}, refresh() {} }) });
  // The grid reads the stubbed link, so load its folder again.
  const folder = require.resolve("../app/(console)/(workspace)/previews/asset-library.tsx").replace(/asset-library\.tsx$/, "");
  for (const file of Object.keys(require.cache)) if (file.startsWith(folder)) delete require.cache[file];
  const { default: Assets } = fresh<Page>(t, "../app/(console)/(workspace)/previews/page.tsx");
  return { html: await render(createElement(Assets)), readFor };
}

test("Assets names the open step when there are no assets at all, and reads it only then", async (t) => {
  await t.test("no assets", async (t) => {
    const { html, readFor } = await assetsPage(t, { assets: [] }, firstDraft);
    assert.deepEqual(readFor, ["owner"]);
    assert.match(html, new RegExp(`<p class="al-empty">No assets yet\\.<span class="ds-next-step">`
      + `<span>The emails, videos, pages and docs your agents make will show here\\.</span>${toStep(firstDraft)}`));
  });
  await t.test("no assets and no step open", async (t) => {
    const { html, readFor } = await assetsPage(t, { assets: [] }, null);
    assert.deepEqual(readFor, ["owner"]);
    assert.match(html, /<p class="al-empty">No assets yet\. The emails, videos, pages and docs your agents make for you to review show up here\.<\/p>/);
    assert.doesNotMatch(html, /ds-next-step|href="\/home"/);
  });
  await t.test("an asset", async (t) => {
    const { html, readFor } = await assetsPage(t, { assets: [brief] }, firstDraft);
    assert.deepEqual(readFor, []);
    assert.match(html, /<strong>Weekly brief<\/strong>/);
    assert.doesNotMatch(html, /ds-next-step/);
  });
  await t.test("a library that can't be read", async (t) => {
    const { readFor } = await assetsPage(t, { assets: [], error: "Couldn’t load assets." }, firstDraft);
    assert.deepEqual(readFor, []);
  });
});
