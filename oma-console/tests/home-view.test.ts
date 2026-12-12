/**
 * Checks how Home behaves over a visit: when it reads the workspace again, what it shows when a read fails, where it
 * sends someone without a confirmed plan, what a screen reader hears when a message arrives, what folds under
 * "Earlier", and how "Getting started" shows on a narrow screen.
 */

import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";
import { test, type TestContext } from "node:test";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { getURLFromRedirectError } from "next/dist/client/components/redirect";
import { isRedirectError } from "next/dist/client/components/redirect-error";
import { createElement, useContext, type ComponentType, type ReactElement } from "react";
import { renderToReadableStream, renderToStaticMarkup } from "react-dom/server";

import { foldedMessages, foldedThisVisit, HomeView, homeWait, newMessagesLine, pollDelay } from "../app/(console)/(workspace)/home/home-view";
import type { ChatBlockActions } from "../components/chat-blocks";
import { CampaignChatContext } from "../components/campaign-chat-context";
import { checklist, firstSessionThread, type FirstSessionState, type SessionCampaign } from "../lib/first-session";
import type { OnboardingPhase } from "../lib/onboarding-progress";
import type { CampaignPublication } from "../lib/server/agent-publications";

const require = createRequire(import.meta.url);
const real = { workspace: require("../lib/server/agent-workspace.ts") as typeof import("../lib/server/agent-workspace") };

const second = 1_000;
const minute = 60 * second;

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
const running = { ...listening, state: "running" as const, tools: [{ id: "reddit", name: "Reddit", connected: true }] };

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
const approved: FirstSessionState["approved"] = {
  id: draftId, campaignId: "buying-intent", title: "Reply in r/selfhosted", platform: "reddit", at: null, status: "approved", sentAt: null, by: "person",
};

/** Right after confirming: one campaign still being set up, nothing connected, no draft yet. */
function session(fields: Partial<FirstSessionState> = {}): FirstSessionState {
  return {
    brand: "Presenton", confirmed: true, phase: "launching", finished: false, started: false,
    setup: { steps: [{ key: "campaign-3", label: "Campaign 3", state: "running", campaignId: "youtube-tutorials" }], running: true, problem: "" },
    campaigns: [pulse, listening, tutorials], draft: null, waiting: 0, approved: null,
    rules: { saved: false }, apps: null, tips: [], today: [],
    ...fields,
  };
}
const setUp = { steps: [], running: false, problem: "" };
/** A campaign runs and its first draft is on its way. */
const drafting = () => session({ setup: setUp, campaigns: [pulse, running, { ...tutorials, state: "ready" }], started: true, rules: { saved: true } });
/** All five done. */
const finished = () => ({ ...drafting(), approved });

const noAction = async () => ({});
const actions: ChatBlockActions = { saveRules: noAction, closeTip: async () => {}, changeRun: noAction, updatePublication: noAction };
const noop = () => {};
const router = { back: noop, forward: noop, refresh: noop, push: noop, replace: noop, prefetch: noop, bfcacheId: "test" };

const inRouter = (element: ReactElement) => createElement(AppRouterContext.Provider, { value: router }, element);
const home = (state: FirstSessionState | null, error?: string) =>
  renderToStaticMarkup(inRouter(createElement(HomeView, { session: state, error, actions, chat: createElement("p", null, "the workspace chat") })));
/** The page without its "Technical details", where the server's own words may stay. */
const plainPart = (html: string) => html.replace(/<details class="ds-tech">[^]*?<\/details>/g, "");

test("Home reads again only while something is on its way, less often as it stays quiet, and never once the session is over", () => {
  // Setup runs: every 15 s, until half an hour goes by without a change.
  assert.equal(homeWait(session()), "setup");
  assert.deepEqual([0, 29 * minute, 30 * minute].map((quiet) => pollDelay("setup", quiet)), [15 * second, 15 * second, null]);
  // A campaign runs and its first draft is on its way: every 30 s, then every minute after five quiet minutes.
  assert.equal(homeWait(drafting()), "draft");
  assert.deepEqual([0, 5 * minute - 1, 5 * minute, 30 * minute - 1, 30 * minute].map((quiet) => pollDelay("draft", quiet)),
    [30 * second, 30 * second, minute, minute, null]);
  // Nothing on its way: the person's turn, the draft already here, a setup that stopped, or no session at all.
  assert.equal(homeWait(session({ setup: setUp, campaigns: [pulse, listening, { ...tutorials, state: "ready" }] })), null);
  assert.equal(homeWait({ ...drafting(), draft: { campaignId: "buying-intent", item: draft }, waiting: 1 }), null);
  assert.equal(homeWait(session({ setup: { ...setUp, problem: "This step stopped and needs a look." } })), null);
  assert.equal(homeWait(null), null);
  assert.equal(pollDelay(null, 0), null);
  // Over is over: all five done, or done once and kept, even while the workspace says setup runs again.
  assert.equal(homeWait(finished()), null);
  assert.equal(homeWait({ ...finished(), approved: null, finished: true, setup: { ...setUp, running: true } }), null);
});

test("after a read fails, Home keeps the session it has on screen and says so in plain words, with Try again", () => {
  const raw = "Couldn’t reach the agent workspace. Check that oma-agent is running.";
  // The last good session stays, drawn with the banner over it: the thread, the open form and the list.
  const kept = home(session({ campaigns: [pulse, running, tutorials], started: true }), raw);
  assert.match(kept, /<h1>Getting you started<\/h1>/);
  assert.match(kept, /<section class="hm-thread" aria-label="Team lead">/);
  assert.match(kept, /Save these rules/);
  assert.match(kept, /Getting started<span>2 of 5<\/span>/);
  assert.match(kept, /<div class="ds-warn hm-alert"><span role="alert">Couldn’t reach your workspace just now\.<\/span><button[^>]*>Try again<\/button>/);
  // The server's words, which name oma-agent, show only inside Technical details.
  assert.match(kept, /<details class="ds-tech"><summary>Technical details<svg[^]*?<\/summary><pre>Couldn’t reach the agent workspace\. Check that oma-agent is running\.<\/pre><\/details>/);
  assert.doesNotMatch(plainPart(kept), /oma-agent|agent workspace/);

  // A first load that fails has nothing to keep: the same plain line and Try again, and no empty thread or list.
  const first = home(null, raw);
  assert.match(first, /<h1>Home<\/h1>/);
  assert.match(first, /<span role="alert">Couldn’t reach your workspace just now\.<\/span><button[^>]*>Try again<\/button>/);
  assert.doesNotMatch(first, /hm-thread|<aside/);
  assert.doesNotMatch(plainPart(first), /oma-agent|agent workspace/);
  assert.doesNotMatch(home(session()), /hm-alert|Technical details/, "a good read shows no banner");
});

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

/**
 * Renders the Home page on the server with the person, the chat and the actions stubbed, and the session read as
 * given. Says where it redirected, if anywhere, and for whom the session was offered to be marked done.
 */
async function homePage(t: TestContext, read: FirstSessionState | Error) {
  const css = require.extensions[".css"];
  require.extensions[".css"] = () => {};
  t.after(() => { if (css) require.extensions[".css"] = css; else delete require.extensions[".css"]; });
  stub(t, "../lib/dal.ts", { requireUser: async () => ({ id: "owner" }) });
  stub(t, "../lib/server/agent-setup.ts", { requireAgentSetup: () => {} });
  stub(t, "../app/(console)/@conversation/conversation.tsx", { Conversation: () => null });
  stub(t, "../app/actions/home.ts", { saveGroundRules: async () => ({}), closeTip: async () => {} });
  stub(t, "../app/actions/workspace.ts", { changeCampaignRunAction: async () => ({}), updateCampaignPublicationAction: async () => ({}) });
  const marked: string[] = [];
  stub(t, "../lib/server/first-session.ts", {
    readFirstSession: async () => { if (read instanceof Error) throw read; return read; },
    markSessionDone: (userId: string, state: FirstSessionState) => { marked.push(userId); return state; },
  });
  const { default: Home } = fresh<{ default: ComponentType }>(t, "../app/(console)/(workspace)/home/page.tsx");
  const thrown: unknown[] = [];
  const stream = await renderToReadableStream(inRouter(createElement(Home)), { onError: (error) => { thrown.push(error); } });
  await stream.allReady;
  const html = (await new Response(stream).text()).replaceAll("<!-- -->", "");
  const redirects = thrown.filter(isRedirectError).map(getURLFromRedirectError);
  assert.deepEqual(thrown.filter((error) => !isRedirectError(error)), [], "nothing but a redirect stops the page");
  return { html, to: redirects[0] ?? null, marked };
}

test("someone without a confirmed plan goes back to their step, and a confirmed session never leaves Home", async (t) => {
  const cases: [OnboardingPhase, string][] = [
    ["researching", "/onboarding/progress"], ["review", "/onboarding/progress"],
    // Onboarding skipped or not begun.
    ["starting", "/onboarding"],
    // A plan not confirmed can't be launching or saved; if it says so anyway, the dashboard, never Home again.
    ["launching", "/dashboard"], ["saved", "/dashboard"],
  ];
  for (const [phase, to] of cases) {
    await t.test(`not confirmed, ${phase}`, async (t) => {
      const { to: went, marked } = await homePage(t, session({ confirmed: false, phase }));
      assert.equal(went, to);
      // React renders a component that threw again in development, so the read may happen twice here.
      assert.ok(marked.length > 0 && marked.every((id) => id === "owner"), "the session is still offered to be marked done");
    });
  }
  for (const phase of ["launching", "saved"] as const) {
    await t.test(`confirmed, ${phase}`, async (t) => {
      const { to, html } = await homePage(t, session({ phase }));
      assert.equal(to, null);
      assert.match(html, /<h1>Welcome aboard<\/h1>/);
    });
  }
  await t.test("the workspace can't be read", async (t) => {
    const { to, html, marked } = await homePage(t,
      new real.workspace.WorkspaceRequestError(503, "Couldn’t reach the agent workspace. Check that oma-agent is running."));
    assert.equal(to, null);
    assert.deepEqual(marked, []);
    assert.match(html, /<span role="alert">Couldn’t reach your workspace just now\.<\/span><button[^>]*>Try again<\/button>/);
    assert.match(html, /<pre>Couldn’t reach the agent workspace\. Check that oma-agent is running\.<\/pre><\/details>/);
    assert.doesNotMatch(plainPart(html), /oma-agent/);
  });
});

test("a message that arrives during a visit is announced in one short line, and the thread itself stays quiet", () => {
  const arrived = (before: FirstSessionState, after: FirstSessionState) => {
    const seen = new Set(firstSessionThread(before).map(({ id }) => id));
    return firstSessionThread(after).filter(({ id }) => !seen.has(id));
  };
  const ready = { ...drafting(), draft: { campaignId: "buying-intent", item: draft }, waiting: 1 };
  assert.equal(newMessagesLine(arrived(drafting(), ready)), "Team lead: Here’s your first draft.");
  assert.equal(newMessagesLine(arrived(session(), session({ campaigns: [pulse, running, tutorials], started: true }))),
    "Team lead: 2 new messages.", "the rules and the wait for the draft arrive together");
  assert.equal(newMessagesLine(arrived(ready, ready)), "");

  // The thread isn't a live region, so a refresh or "Earlier" reads nothing; one status line, empty on load, speaks.
  const html = home(ready);
  assert.match(html, /<section class="hm-thread" aria-label="Team lead">/);
  assert.match(html, /<\/section><p class="sr-only" role="status"><\/p><p>the workspace chat<\/p>/);
});

test("a step finished during the visit stays open until the next visit, and one that opens again unfolds", () => {
  const folds = (state: FirstSessionState) => foldedMessages(firstSessionThread(state), checklist(state));
  // Loaded with the rules to set: the connect messages fold, the rules don't.
  const load = session({ campaigns: [pulse, running, tutorials], started: true });
  const atLoad = folds(load);
  assert.deepEqual([...atLoad], ["connect", "others"]);
  // Saved while the draft is on its way: by the rule the rules would fold now...
  const saved = session({ campaigns: [pulse, running, tutorials], started: true, rules: { saved: true } });
  assert.deepEqual([...folds(saved)], ["connect", "others", "rules"]);
  // ...but they were open when the page loaded, so they and their "Saved." line stay in view.
  assert.deepEqual([...foldedThisVisit(atLoad, folds(saved))], ["connect", "others"]);
  // The next visit folds them.
  assert.match(home(saved), /Earlier · 3 messages/);
  // Every campaign paused before one ever ran: connecting is open again, and its messages come back out.
  const paused = session({ campaigns: [pulse, { ...running, state: "ready" }, tutorials] });
  assert.deepEqual([...foldedThisVisit(atLoad, folds(paused))], []);
});

test("on a narrow screen a line at the top of the column leads to the list, and the chat goes on under the thread", () => {
  const html = home(session());
  assert.ok(html.includes('<a class="hm-start-line" href="#hm-start"><span>Getting started · 1 of 5 · Next: Connect accounts</span>'));
  assert.match(html, /<h2 class="ds-eyebrow" id="hm-start">Getting started<span>1 of 5<\/span><\/h2>/);
  // In reading order: the heading, the line, the thread, the chat, and the full list last.
  const order = ["<h1>", 'class="hm-start-line"', 'class="hm-thread"', "the workspace chat", 'id="hm-start"'].map((part) => html.indexOf(part));
  assert.ok(order.every((at, index) => at >= 0 && (index === 0 || at > order[index - 1])), order.join(" < "));
  // While setup runs and nothing waits for the person, the line names what runs.
  const waiting = session({ campaigns: [pulse, running, tutorials], started: true, rules: { saved: true }, approved });
  assert.ok(home(waiting).includes("<span>Getting started · 4 of 5 · Campaigns being set up</span>"));
  // Done, there is no list to lead to.
  assert.doesNotMatch(home(finished()), /hm-start-line/);

  // The running step's marker is the ring itself, the size of the circle.
  assert.match(html, /<li data-state="running"><i aria-hidden="true" class="ds-ring" style="--ring-size:26px"><\/i><span>Campaigns being set up/);
  // One conversation: no card or second title around the chat.
  assert.doesNotMatch(html, /hm-chat|Ask the team lead/);
});

test("the chat is Home's own conversation: under the thread, as the team lead, with no card or title on screen", () => {
  function Chat() {
    const panel = useContext(CampaignChatContext);
    return createElement("p", null, `page=${panel?.page} from=${panel?.agentName} fixed=${panel?.fixed}`);
  }
  const html = renderToStaticMarkup(inRouter(createElement(HomeView, { session: session(), actions, chat: createElement(Chat) })));
  assert.match(html, /<\/section><p class="sr-only" role="status"><\/p><p>page=true from=Team lead fixed=true<\/p>/);
});
