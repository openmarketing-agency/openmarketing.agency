/** Verifies a campaign's Overview: what's waiting for the reviewer, the listing questions, and the activity timeline. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { CampaignOverviewPanel, FirstRun, draftAbout } from "../components/campaign-overview";
import type { ToolSyncNotice } from "../lib/campaign-tools-view";
import { CampaignToolsContext, type CampaignToolsState } from "../lib/use-campaign-tools-state";
import type { CampaignKanbanStatus } from "../lib/server/agent-workspace";
import {
  activityDays, comingUp, draftLabels, goesOutAt, justStarted, listingAsk, publicationIssues, shortWhen, waitedFor, waitingForYou, wentOutToday,
  type CampaignBlocker,
} from "../lib/campaign-overview";
import type { CampaignPublication } from "../lib/server/agent-publications";
import type { CampaignActivityEntry } from "../lib/server/campaign-activity";

const base = {
  revision: 3, scheduledAt: null, scheduleVersion: 1, scheduleEditable: false, scheduledHold: false, canPostNow: false,
  awaitingPublisher: false, accountChoice: null, accountOptions: [], approval: null, result: null,
  account: { id: "acct", displayName: "Presenton", handle: "presentonai", avatar: "" },
  content: { text: "Presenton does this.", media: [] }, target: null,
} as const;
const publication = (fields: Record<string, unknown>) => ({ ...base, ...fields }) as unknown as CampaignPublication;

const redditReply = publication({ id: "p-reddit", platform: "reddit", kind: "reply", status: "pending_approval",
  target: { providerId: "t3", url: "https://www.reddit.com/r/selfhosted/comments/abc/x/", text: "Self-hosted alternative?", author: "kdelta" } });
const xReply = publication({ id: "p-x", platform: "x", kind: "reply", status: "pending_approval",
  target: { providerId: "1", url: "https://x.com/dana/status/1", text: "is there an AI slide generator…", author: "dana_ships" } });
const blog = publication({ id: "p-blog", platform: "wordpress", kind: "post", status: "pending_approval",
  content: { title: "How to make presentations with a local LLM", text: "Which model size you need…", media: [] } });
const published = publication({ id: "p-old", platform: "x", kind: "post", status: "published" });
const asking = (id: string, platform: string, questions: string[]) => publication({ id, platform, kind: "directory-listing", status: "failed",
  needsInput: { message: "It filled what it found on presenton.ai.", questions } });
const listed = publication({ id: "d-ph", platform: "product-hunt", kind: "directory-listing", status: "published" });
const queued = publication({ id: "d-ih", platform: "indiehackers", kind: "directory-listing", status: "queued" });

test("lists the drafts waiting for approval, oldest first, labelled where they go", () => {
  // The workspace lists newest first.
  const waiting = waitingForYou([blog, published, xReply, redditReply, asking("d-g2", "g2", ["Year founded"])]);
  assert.deepEqual(waiting.map(({ id }) => id), ["p-reddit", "p-x", "p-blog"]);
  assert.deepEqual(draftLabels(redditReply), { tab: "r/selfhosted", title: "Reply in r/selfhosted" });
  assert.deepEqual(draftLabels(xReply), { tab: "@dana_ships", title: "Reply to @dana_ships" });
  assert.deepEqual(draftLabels(blog), { tab: "WordPress", title: "How to make presentations with a local LLM" });
});

test("gathers the listings' questions once each, with every directory's state", () => {
  assert.equal(listingAsk([listed, redditReply]), undefined, "nothing to ask");
  const ask = listingAsk([listed, asking("d-g2", "g2", ["Year founded", "Contact email"]),
    asking("d-alt", "alternativeto", ["Contact email"]), queued])!;
  assert.deepEqual(ask.questions, ["Year founded", "Contact email"]);
  assert.deepEqual(ask.listings.map(({ id, questions }) => [id, questions]),
    [["d-g2", ["Year founded", "Contact email"]], ["d-alt", ["Contact email"]]]);
  assert.deepEqual(ask.directories.map(({ name, state }) => `${name}:${state}`),
    ["Product Hunt:done", "G2:you", "Alternativeto:you", "Indiehackers:queued"]);
  assert.equal(ask.message, "It filled what it found on presenton.ai.");
});

const entry = (fields: Partial<CampaignActivityEntry>): CampaignActivityEntry => ({
  kind: "session", category: "agent", profile: "launch__publisher", ref: "s1", parent: null, title: "", at: null,
  status: "completed", messages: 4, tools: 2, ...fields,
});

test("lays the agents' work out by day, newest first, with open sessions marked as now", () => {
  const now = new Date(2026, 11, 8, 11, 45);
  const at = (day: number, hour: number) => new Date(2026, 11, day, hour, 30).getTime() / 1000;
  const days = activityDays([
    entry({ ref: "old", at: at(7, 9), title: "Checked yesterday's replies" }),
    entry({ ref: "live", at: at(8, 11), status: "", profile: "launch__responder", title: "Drafting reply 4 of 5" }),
    entry({ ref: "fail", at: at(8, 10), status: "error: sign-in expired", title: "Couldn't post the X reply" }),
    entry({ ref: "chat", category: "chat", at: at(8, 11), title: "You asked about r/sysadmin" }),
    entry({ ref: "helper", category: "delegated", at: at(8, 11), title: "Search r/selfhosted" }),
    entry({ ref: "review", at: at(8, 9), category: "cron", title: "oma:campaign-review · Dec 08 09:30" }),
    entry({ ref: "follow", category: "worker", at: at(8, 8), title: "Follow up on completed task t_6e20d499" }),
    entry({ ref: "task", category: "worker", at: at(8, 8), title: "" }),
    entry({ ref: "quiet", category: "cron", status: "", at: at(8, 7), title: "" }),
    entry({ ref: "errors.log", kind: "profile-log", at: at(8, 11), status: "", title: "errors.log", category: "agent" }),
    entry({ ref: "agent.log", kind: "profile-log", at: at(8, 11), status: "", title: "agent.log", category: "agent" }),
    entry({ ref: "t1.log", kind: "task-log", at: at(8, 8), status: "", title: "t1 · worker log", category: "worker" }),
  ], { "launch__publisher": "Publisher" }, now);
  assert.deepEqual(days.map(({ label, rows }) => [label, rows.map(({ entry: { ref } }) => ref)]),
    [["Today", ["live", "fail", "review", "follow", "task", "quiet"]], ["Yesterday", ["old"]]],
    "log files, campaign chats and helper sessions stay out of the feed");
  const [live, fail, review, follow, task, quiet] = days[0].rows;
  assert.equal(live.time, "Now");
  assert.equal(live.live, true);
  assert.equal(live.who, "Responder", "an agent without a saved name goes by its role");
  assert.equal(fail.stuck, true);
  assert.equal(fail.who, "Publisher");
  assert.equal(review.what, "Campaign review", "a command name reads as words");
  assert.equal(follow.what, "Follow up on completed task", "task IDs drop out");
  assert.equal(task.what, "Worked on a task");
  assert.equal(quiet.live, false, "a session silent for hours has stopped, even without an end");
  assert.equal(quiet.what, "Ran a scheduled check");
});

function render(publications: CampaignPublication[], missingTools: { id: string; name: string }[] = [],
  blockers: { items: CampaignBlocker[]; more: number; error?: string } = { items: [], more: 0 }, chat?: ReturnType<typeof createElement>,
  tools?: CampaignToolsState, taskCounts?: CampaignKanbanStatus, running = false) {
  const panel = createElement(CampaignOverviewPanel, {
    campaignId: "launch", publications, missingTools, agents: { launch__publisher: "Pia" }, update: async () => ({}),
    blockers, taskCounts, tasks: { answer: async () => ({}), operate: async () => ({}) },
    chat, crew: ["Team lead", "Scout"], running,
  });
  return withRouter(tools ? createElement(CampaignToolsContext.Provider, { value: tools }, panel) : panel);
}

function withRouter(element: ReturnType<typeof createElement>) {
  const noop = () => {};
  return renderToStaticMarkup(createElement(AppRouterContext.Provider, {
    value: { back: noop, forward: noop, refresh: noop, push: noop, replace: noop, prefetch: noop, bfcacheId: "test" },
  }, element));
}

/** The campaign's shared tools state, as the campaign page would hold it. */
function toolsState(missing: string[], notice?: ToolSyncNotice): CampaignToolsState {
  const rows = missing.map((name) => ({
    id: name.toLowerCase(), name, composio: null, local: false, binding: null, deployments: [], external_endpoints: [], applied: false,
  }));
  return {
    status: { loading: false, data: { configured: true, connections: {}, revision: "a".repeat(64), integrations: rows } },
    missing: rows, notice, applying: false,
    refresh() {}, expectSignIn() {}, syncNow() { assert.fail("Rendering must not sync"); },
  };
}

test("the Overview follows the campaign's live tools: what to connect, changes waiting on it, and a failed sync", () => {
  // The page's own check said GitHub was missing; the live state has since seen it connected.
  assert.doesNotMatch(render([published], [{ id: "github", name: "GitHub" }], undefined, undefined, toolsState([])), /cmp-alert/);
  const waiting = { kind: "waiting", title: "Tool changes are waiting to sync", text: "…", sync: true } as const;
  const held = render([published], [], undefined, undefined, toolsState(["GitHub"], waiting));
  assert.match(held, /<strong>GitHub isn’t connected<\/strong>[^]*<span class="cmp-alert-held">Your saved tool changes sync once it’s connected\. <button type="button" class="ds-quiet-link">Sync now<\/button>/);
  assert.equal(held.match(/class="cmp-alert"/g)?.length, 1, "one alert for the tool and the changes waiting on it");
  assert.doesNotMatch(render([published], [], undefined, undefined, toolsState(["GitHub"])), /cmp-alert-held/, "nothing waits");
  const failed = render([published], [], undefined, undefined,
    toolsState([], { kind: "failed", title: "Tool changes didn’t reach the agents", text: "Campaign stopped. Sync to try again.", sync: true }));
  assert.match(failed, /<strong>Tool changes didn’t reach the agents<\/strong><span>Campaign stopped\. Sync to try again\.<\/span><\/div><button[^>]*>Sync tools<\/button>/);
});

test("the Overview tallies every task quietly, each group opening the task list on it", () => {
  const tally = render([published], [], undefined, undefined, undefined, { state: "ready", counts: { done: 4, todo: 2, blocked: 1 } });
  assert.match(tally, /<nav class="cmp-tally" aria-label="Tasks"><span class="cmp-tally-h">Tasks<\/span>/);
  assert.match(tally, /<a class="cmp-tally-group" href="\/campaigns\/launch\?view=tasks&amp;status=done"><i data-group="done" aria-hidden="true"><\/i>4 done<\/a>/);
  assert.match(tally, /href="\/campaigns\/launch\?view=tasks&amp;status=todo">[^]*2 to do<\/a>[^]*status=attention">[^]*1 needs attention<\/a>/);
  assert.match(tally, /<a class="cmp-link" href="\/campaigns\/launch\?view=tasks">All 7 tasks<\/a><\/nav>/);
  assert.doesNotMatch(tally, /in progress/, "an empty group says nothing");
  assert.match(render([published], [], undefined, undefined, undefined, { state: "ready", counts: {} }), /Tasks<\/span><span class="cmp-tally-none">None yet<\/span><\/nav>/);
  assert.doesNotMatch(render([published], [], undefined, undefined, undefined, { state: "unavailable" }), /cmp-tally/,
    "an unreadable board leaves the Overview as it was");
});

test("shows what needs the reviewer: missing tools, then one deck with the listings' details first and the drafts after", () => {
  const html = render([blog, xReply, redditReply, asking("d-g2", "g2", ["Year founded"]), listed],
    [{ id: "bing-webmaster-tools", name: "Bing Webmaster Tools" }]);
  assert.match(html, /<strong>Bing Webmaster Tools isn’t connected<\/strong><span>Connect it, or remove it from the campaign, to start or resume\.<\/span>[^]*?href="\/campaigns\/launch\/connect"[^>]*>Connect</);
  assert.equal(html.match(/role="tab"/g)?.length, 4, "the listings' details are one card in the deck");
  assert.match(html, /<button type="button" role="tab" aria-selected="true"[^>]*>(?:(?!<\/button>).)*<span>G2<\/span><\/button><button type="button" role="tab" aria-selected="false"[^>]*><img src="\/design-system\/logos\/reddit\.svg"/,
    "Publisher waits on the details, so they come first");
  assert.match(html, /<strong id="[^"]+">List on G2<\/strong><span class="cmp-dq-count">1 detail needed<\/span><span class="cmp-pager"><button type="button" aria-label="Previous" disabled=""><svg[^]*?<\/svg><\/button><span>1 of 4<\/span><button type="button" aria-label="Next"><svg/,
    "each card says where it is in the deck, with a step either way; the first has none before it");
  assert.match(html, /<p class="cmp-dq-copy"><span>It filled what it found on presenton\.ai\.<\/span><\/p>/);
  assert.match(html, /<li class="cmp-dq-dir" data-state="done">Product Hunt<em>Listed<\/em><\/li>/);
  assert.match(html, /<label for="[^"]+">Year founded<span class="cmp-dq-tag">Needed<\/span><\/label>/);
  assert.match(html, /Send to Publisher<\/button><button[^>]*type="button">Later<\/button><span>Saved for the campaign’s other listings too\.<\/span>/,
    "Later moves on to the next card");
  assert.doesNotMatch(html, /Publisher needs a few details/, "no second form above the deck");
  assert.equal(html.match(/class="cmp-dlayer"/g)?.length, 2, "the drafts stack under the card");
  assert.doesNotMatch(render([asking("d-g2", "g2", ["Year founded"])]), />Later</, "with nothing after it, there is no Later");

  const drafts = render([blog, xReply, redditReply]);
  assert.equal(drafts.match(/role="tab"/g)?.length, 3);
  assert.match(drafts, /aria-selected="true"[^>]*><img src="\/design-system\/logos\/reddit\.svg"[^>]*\/><span>r\/selfhosted<\/span>/);
  assert.match(drafts, /<strong>Reply in r\/selfhosted<\/strong><span class="cmp-pager">[^]*?<span>1 of 3<\/span>/);
  // The reply is drawn as Reddit shows it: under the thread, in its community, from the account's handle.
  assert.match(drafts, /aria-label="Preview on Reddit"[^]*<strong>r\/selfhosted<\/strong><br\/><span class="np-rd-author">kdelta<\/span>/);
  assert.match(drafts, /<strong>presentonai<\/strong> · your reply/);
  assert.match(drafts, /<a[^>]*class="ds-cushion cmp-act" href="\/campaigns\/launch\/drafts\/p-reddit"><svg[^]*?<\/svg>Edit<\/a>/,
    "Edit opens the draft's own editor");
  assert.match(drafts, /<input type="hidden" name="operation" value="approve"\/><input type="hidden" name="revision" value="3"\/>/);
  assert.equal(drafts.match(/class="cmp-dlayer"/g)?.length, 2, "two more drafts stack under the card");
  assert.match(drafts, /href="\/campaigns\/launch\?view=activity"[^>]*>See all activity</);

  const empty = render([published]);
  assert.doesNotMatch(empty, /cmp-alert|cmp-dq|role="tab"|cmp-bq|cmp-count/);
  assert.match(empty, /<strong>All caught up<\/strong><span>Nothing needs you right now\. New drafts show up here as soon as the agents write them\.<\/span>/);
  assert.doesNotMatch(empty, /Went out today|Coming up/, "nothing went out today, and the schedule isn't read yet");
});

const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const now = new Date(2026, 11, 10, 11, 45);
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute);
const iso = (day: number, hour: number, minute = 0) => at(day, hour, minute).toISOString();

test("says when things happen as briefly as the page needs", () => {
  const saturday = new Intl.DateTimeFormat(undefined, { weekday: "short" }).format(at(12, 9));
  assert.equal(shortWhen(at(10, 13), now), clock.format(at(10, 13)), "today: the time alone");
  assert.equal(shortWhen(at(11, 9), now), `Tomorrow ${clock.format(at(11, 9))}`);
  assert.equal(shortWhen(at(12, 9), now), `${saturday} ${clock.format(at(12, 9))}`, "this week: the day and time");
  assert.equal(shortWhen(at(18, 9), now), new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(at(18, 9)));
  assert.equal(goesOutAt(at(10, 13), now), `at ${clock.format(at(10, 13))}`);
  assert.equal(goesOutAt(at(11, 9), now), `tomorrow at ${clock.format(at(11, 9))}`);
  assert.equal(goesOutAt(at(12, 9), now), `on ${saturday} at ${clock.format(at(12, 9))}`);
});

const reply = (id: string, community: string, status: string, publishedAt?: string) => publication({
  id, platform: "reddit", kind: "reply", status,
  target: { providerId: id, url: `https://www.reddit.com/r/${community}/comments/${id}/x/`, text: "", author: "kdelta" },
  ...(publishedAt && { result: { providerId: id, url: `https://www.reddit.com/r/${community}/comments/${id}/c/`, publishedAt } }),
});

test("lists what went out today in the order it went out, with the link to each", () => {
  const out = wentOutToday([
    reply("late", "LocalLLaMA", "published", iso(10, 11, 20)),
    reply("early", "selfhosted", "published", iso(10, 10, 42)),
    reply("yesterday", "opensource", "published", iso(9, 16)),
    publication({ id: "ph", platform: "product-hunt", kind: "directory-listing", status: "published",
      result: { providerId: "ph", url: "", publishedAt: iso(10, 9) } }),
    redditReply,
  ], now);
  assert.deepEqual(out.map(({ id, title, time }) => [id, title, time]), [
    ["ph", "Listed on Product Hunt", clock.format(at(10, 9))],
    ["early", "Reply in r/selfhosted", clock.format(at(10, 10, 42))],
    ["late", "Reply in r/LocalLLaMA", clock.format(at(10, 11, 20))],
  ]);
  assert.equal(out[1].url, "https://www.reddit.com/r/selfhosted/comments/early/c/");
  assert.equal(out[0].url, "", "without a link, View opens the publication in Approvals");

  const html = render([reply("early", "selfhosted", "published", new Date().toISOString())]);
  assert.match(html, /<section class="cmp-glance" aria-label="Went out today"><h3 class="cmp-glance-h"><svg[^]*?<\/svg>Went out today<span class="cmp-glance-n">1<\/span><\/h3>/);
  assert.match(html, /<span class="cmp-glance-what">Reply in r\/selfhosted<\/span><span class="cmp-glance-when">[^<]+<\/span><a class="cmp-link" href="https:\/\/www\.reddit\.com\/r\/selfhosted\/comments\/early\/c\/" target="_blank" rel="noreferrer">View<\/a>/);
});

test("lists what comes next soonest first: approved posts waiting for their time, then the agents' scheduled runs", () => {
  const next = comingUp([
    publication({ id: "launch", platform: "x", kind: "post", status: "approved", scheduledAt: iso(10, 13),
      content: { title: "Launch post", text: "We shipped.", media: [] } }),
    publication({ id: "held", platform: "x", kind: "post", status: "approved", scheduledAt: iso(10, 12), scheduledHold: true }),
    publication({ id: "due", platform: "x", kind: "post", status: "approved", scheduledAt: iso(10, 9) }),
    publication({ id: "waiting", platform: "x", kind: "post", status: "pending_approval", scheduledAt: iso(10, 12) }),
  ], [
    { id: "launch__scout:check", agent: "launch__scout", name: "oma:thread-check", state: "scheduled", nextRun: iso(10, 14) },
    { id: "launch__orchestrator:review", agent: "launch__orchestrator", name: "oma:campaign-review", state: "scheduled", nextRun: iso(11, 9) },
    { id: "launch__orchestrator:perf", agent: "launch__orchestrator", name: "performance-review", state: "scheduled", nextRun: iso(15, 15) },
    { id: "launch__publisher:post", agent: "launch__publisher", name: "Publish", state: "paused", nextRun: iso(10, 12) },
    { id: "launch__analyst:analytics", agent: "launch__analyst", name: "Campaign analytics", state: "scheduled", nextRun: "" },
    { id: "launch__analyst:old", agent: "launch__analyst", name: "Campaign analytics", state: "scheduled", nextRun: iso(4, 12) },
  ], { launch__orchestrator: "Team lead" }, now);
  assert.deepEqual(next.map(({ what, who, when }) => [what, who, when]), [
    ["Launch post goes out", undefined, clock.format(at(10, 13))],
    ["Thread check", "Scout", clock.format(at(10, 14))],
    ["Campaign review", "Team lead", `Tomorrow ${clock.format(at(11, 9))}`],
    ["Performance review", "Team lead", `${new Intl.DateTimeFormat(undefined, { weekday: "short" }).format(at(15, 15))} ${clock.format(at(15, 15))}`],
  ], "a held post, a paused run and times already past stay out; a job's slug reads as words");
});

test("knows a campaign has only just started: it runs, nothing is drafted yet, and all its work is from the last day", () => {
  const seconds = (day: number, hour: number) => at(day, hour).getTime() / 1000;
  const recent = { entries: [entry({ at: seconds(10, 9) })], nextOffset: null };
  assert.equal(justStarted(true, [], recent, now), true);
  assert.equal(justStarted(true, [], { entries: [], nextOffset: null }, now), true, "no work yet");
  assert.equal(justStarted(true, [], { entries: [entry({ category: "chat", at: seconds(1, 9) }), ...recent.entries], nextOffset: null }, now), true,
    "an old chat is not the agents' work");
  assert.equal(justStarted(false, [], recent, now), false, "a paused campaign");
  assert.equal(justStarted(true, [published], recent, now), false, "something went out already");
  assert.equal(justStarted(true, [], { entries: [entry({ at: seconds(8, 9) })], nextOffset: null }, now), false, "work from days ago");
  assert.equal(justStarted(true, [], { ...recent, nextOffset: 30 }, now), false, "more work than one page");
  assert.equal(justStarted(true, [], undefined, now), undefined, "not read yet");
  assert.match(render([], [], undefined, undefined, undefined, undefined, true), /<p class="cmp-note" role="status">Checking the campaign…<\/p>/,
    "a running campaign with nothing drafted waits for its activity before it says which");
});

test("a new campaign's first run shows what's done, what the agents do now and what comes to the reviewer", () => {
  const firstRun = (approves: boolean) => withRouter(createElement(FirstRun, {
    campaignId: "launch", now, approves, connected: ["Reddit", "X", "WordPress"], agents: { launch__orchestrator: "Team lead" },
    activity: { entries: [entry({ profile: "launch__scout", status: "", at: at(10, 11, 40).getTime() / 1000, title: "Running the first search" })],
      nextOffset: null, partial: false },
    runs: [{ id: "launch__orchestrator:review", agent: "launch__orchestrator", name: "oma:campaign-review", state: "scheduled", nextRun: iso(11, 9) }],
  }));
  const html = firstRun(true);
  assert.match(html, /<strong>Your campaign just started<\/strong><span>Nothing to approve yet\. The first drafts show up here as soon as the agents write them\.<\/span>/);
  assert.deepEqual([...html.matchAll(/<li data-state="(\w+)">[^]*?<span class="cmp-glance-what">([^]*?)<\/span>(?:<span class="cmp-glance-when"[^>]*>([^<]*)<\/span>)?<\/li>/g)]
    .map(([, state, what, when]) => [state, what.replace(/<[^>]+>/g, ""), when ?? ""]), [
    ["done", "Campaign started", ""],
    ["done", "Reddit, X and WordPress connected", ""],
    ["now", "Scout · Running the first search", "now"],
    ["next", "First drafts show up here for you to approve", ""],
    ["next", "Each one goes out once you approve it", ""],
    ["next", "Team lead · first campaign review", `Tomorrow ${clock.format(at(11, 9))}`],
  ]);
  assert.match(html, /href="\/campaigns\/launch\?view=overview"[^>]*>Review the plan<\/a>/);
  assert.match(html, /href="\/campaigns\/launch\?view=tools"[^>]*>Check setup<\/a><span>You can close this page\. Drafts wait here until you approve them\.<\/span>/);

  const own = firstRun(false);
  assert.match(own, /First posts go out as the agents write them/);
  assert.doesNotMatch(own, /once you approve|for you to approve/, "nothing waits for approval when the agents post on their own");
});

test("lists the publications held on the reviewer, newest first, and leaves out what the Overview asks itself", () => {
  const issues = publicationIssues([
    publication({ id: "l-g2", platform: "g2", kind: "directory-listing", status: "pending_approval" }),
    publication({ id: "l-pw", platform: "indielineup", kind: "directory-listing", status: "failed",
      needsPassword: { message: "The saved password was refused." } }),
    publication({ id: "l-cap", platform: "tracxn", kind: "directory-listing", status: "publishing",
      personStep: { url: "https://tracxn.com/submit", reason: "Solve the CAPTCHA, then press Done" } }),
    publication({ id: "p-fail", platform: "x", kind: "reply", status: "failed",
      target: { providerId: "1", url: "https://x.com/dana/status/1", text: "", author: "dana_ships" },
      deliveryIssue: { error: "The X sign-in expired.", nextStep: null } }),
    asking("l-ask", "saashub", ["Year founded"]),
    publication({ id: "l-skip", platform: "capterra", kind: "directory-listing", status: "failed",
      skipped: { reason: "paid", message: "Paid only" }, deliveryIssue: { error: "Paid", nextStep: null } }),
    xReply, published,
  ]);
  assert.deepEqual(issues.map(({ id, title, action }) => [id, title, action]), [
    ["p-fail", "Reply to @dana_ships didn’t go out", "See why"],
    ["l-cap", "Tracxn needs you in the publisher’s browser", "Open browser"],
    ["l-pw", "IndieLineup needs its password", "Add password"],
    ["l-g2", "The G2 listing is ready for approval", "Review"],
  ]);
  assert.equal(issues[0].detail, "The X sign-in expired.");
  assert.deepEqual(issues.map(({ stuck }) => stuck), [true, true, true, false], "a listing to check waits its turn; the rest hold things up");
});

test("says how long something has waited", () => {
  const start = now.getTime() / 1000;
  assert.equal(waitedFor(start - 20, now), "1 min");
  assert.equal(waitedFor(start - 40 * 60, now), "40 min");
  assert.equal(waitedFor(start - 3 * 3600 - 59 * 60, now), "3 h");
  assert.equal(waitedFor(start - 26 * 3600, now), "1 day");
  assert.equal(waitedFor(start - 50 * 3600, now), "2 days");
});

test("puts blocked tasks and stuck publications first in the deck, on red tabs, each answered on its own card", () => {
  const reason = "I need the brand's pricing page URL before I can write the comparison.";
  const blocker: CampaignBlocker = { board: "campaign-launch", id: "t_8f2a", title: "Write the comparison page", assignee: "launch__publisher",
    reason, summary: reason, stopped: false, latest: "No edits were made yet. ".repeat(8).trim(),
    block: { event: 7, options: ["Use /pricing", "Skip the comparison"], at: Math.floor(Date.now() / 1000) - 3 * 3600 - 60 } };
  const password = publication({ id: "l-pw", platform: "indielineup", kind: "directory-listing", status: "failed",
    needsPassword: { message: "The saved password was refused." } });
  const html = render([redditReply, published, password, publication({ id: "l-g2", platform: "g2", kind: "directory-listing", status: "pending_approval" })],
    [], { items: [blocker], more: 2 });
  const tabs = [...html.matchAll(/<button type="button" role="tab"([^>]*)>(?:(?!<\/button>).)*?(?:<span>([^<]*)<\/span>)?<\/button>/g)]
    .map(([, attrs, label]) => [label ?? "", /data-blocked="true"/.test(attrs)]);
  assert.deepEqual(tabs, [["Write the comparison page", true], ["IndieLineup", true], ["G2", false], ["r/selfhosted", false]],
    "what holds things up comes first, red; a listing to check and the drafts after");
  assert.match(html, /<strong>Pia<\/strong><span>stuck 3 h<\/span><span class="cmp-pager">/, "how long the task has waited");
  assert.match(html, /<h3 id="[^"]+" class="cmp-bq-h">Write the comparison page<\/h3><p class="cmp-bq-p">I need the brand&#x27;s pricing page URL before I can write the comparison\.<\/p>/);
  assert.match(html, /<p class="cmp-bq-latest"><strong>Latest<\/strong> No edits were made yet\.[^<]*<\/p><button type="button" class="cmp-bq-more">Show all<\/button>/,
    "a long Latest is clamped, and Show all opens it");
  assert.match(html, /role="group" aria-label="Answers the task offers">[^]*?<strong>Use \/pricing<\/strong><em>Choose →<\/em><\/button>[^]*?<strong>Skip the comparison<\/strong>/);
  assert.match(html, /<input [^>]*aria-label="Or tell Pia something else" placeholder="Or tell Pia something else" name="reply"\/><button type="submit" class="cmp-bq-send" aria-label="Send and continue">/);
  assert.doesNotMatch(html, />Continue<\/button>|Answer in Approvals/, "a blocked task continues only with an answer");
  assert.match(html, /<summary>Technical details<svg[^]*?<\/summary><pre>Task: t_8f2a\nBoard: campaign-launch\nAgent: launch__publisher\nBlocked since: \d{4}-\d\d-\d\d \d\d:\d\d UTC<\/pre>/);
  assert.match(html, /href="\/tasks\?task=campaign-launch%2Ft_8f2a#task-detail">Open task<\/a>/);
  assert.match(html, /<h2 id="cmp-waiting-h" class="cmp-h2">Waiting for you<\/h2><span class="cmp-count">6<\/span><a class="cmp-link" href="\/approvals\?campaign=launch">Open in Approvals<\/a>/,
    "everything waiting counts under Waiting for you: the task, 2 more on the board, 2 held listings and a draft");
  assert.match(html, /2 more tasks need your answer on the board\./);
  assert.doesNotMatch(html, /cmp-blocked|cmp-block-|>Blocked<\/h2>|All caught up/, "no separate Blocked section, and nothing caught up");

  const held = render([password]);
  assert.match(held, /data-blocked="true"[^>]*>[^]*?<span>IndieLineup<\/span><\/button>/);
  assert.match(held, /<strong>IndieLineup<\/strong><span>needs you<\/span>[^]*?<h3 class="cmp-bq-h">IndieLineup needs its password<\/h3><p class="cmp-bq-p">The saved password was refused\.<\/p>[^]*?href="\/approvals\/launch\/l-pw"[^>]*>Add password</);

  const older = { ...blocker, block: { event: 7, options: [] } };
  assert.match(render([], [], { items: [older], more: 0 }), /<strong>Pia<\/strong><span>blocked<\/span>[^]*?placeholder="Reply to Pia: answer, or say what to do instead"/,
    "an agent that doesn't say when the task stopped, and a task with no offered answers");

  const crash = "pid 32586 exited with code 130 [owner admission settled interrupted]";
  const stopped = render([], [], { more: 0, items: [{ ...blocker, reason: crash, summary: "The run failed twice in a row, so OMA paused the task.",
    stopped: true, latest: undefined, technical: "Superseded by t_5ef3a6a8; recommend closing.", block: { event: 9, options: [], at: null } }] });
  assert.match(stopped, /<strong>Pia<\/strong><span>paused by OMA<\/span>[^]*?<p class="cmp-bq-p">The run failed twice in a row, so OMA paused the task\.<\/p>/);
  assert.match(stopped, /<button [^>]*type="button">Try again<\/button><button [^>]*type="button">Close task<\/button>/, "nobody asked a question: try again or close it");
  assert.match(stopped, /placeholder="Or tell Pia what to change, then try again"/);
  assert.match(stopped, /<pre>Task: t_8f2a\n[^<]*\n\nLast error:\npid 32586 exited with code 130 \[owner admission settled interrupted\]\n\nLatest comment:\nSuperseded by t_5ef3a6a8; recommend closing\.<\/pre>/,
    "the exit and the raw comment stay in the technical details");
  assert.doesNotMatch(stopped.replace(/<pre>[^]*?<\/pre>/g, ""), /exited with code|t_5ef3a6a8|cmp-bq-latest/, "no exit codes or task ids on the card itself");

  const crowded = render([blog, xReply, redditReply, reply("r1", "LocalLLaMA", "pending_approval"), reply("r2", "opensource", "pending_approval")], [],
    { items: [blocker], more: 0 });
  assert.equal(crowded.match(/role="tab"/g)?.length, 6);
  assert.equal(crowded.match(/data-icon=""/g)?.length, 5, "with many cards, the drafts' tabs show only their marks");
  assert.match(crowded, /data-blocked="true"[^>]*>[^]*?<span>Write the comparison page<\/span>/, "a red tab keeps its name");
});

test("holds the campaign's chat beside what needs the reviewer, with Ask for changes pointed at it", () => {
  const without = render([redditReply]);
  assert.doesNotMatch(without, /cmp-chat|Ask for changes/, "no chat, no Ask for changes to send nowhere");
  const html = render([redditReply], [], undefined, createElement("p", { id: "the-chat" }, "chat"));
  assert.match(html, /<div class="cmp-ovg"><div class="cmp-ovg-main"><div class="cmp-overview">[^]*?<\/div><\/div><aside id="ask-the-agents" class="cmp-chat" aria-label="Ask the agents"><p id="the-chat">chat<\/p><\/aside><\/div><section class="cmp-activities"/,
    "the chat sits beside the main column, and Activities run under both");
  assert.match(html, /<button[^>]*class="ds-cushion cmp-act" type="button">Ask for changes<\/button>/);

  const about = draftAbout(redditReply, 3);
  assert.equal(about.label, "Reply in r/selfhosted");
  assert.equal(about.key, 3);
  assert.match(about.prefix, /^\[About the draft "Reply in r\/selfhosted" waiting for my approval in this campaign \(publication p-reddit, revision 3\)\. It reads:\nPresenton does this\.\nWhat should change:\]$/);
});
