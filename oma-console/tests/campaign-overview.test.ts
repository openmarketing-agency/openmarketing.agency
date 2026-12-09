/** Verifies a campaign's Overview: what's waiting for the reviewer, the listing questions, and the activity timeline. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { CampaignOverviewPanel, draftAbout } from "../components/campaign-overview";
import type { ToolSyncNotice } from "../lib/campaign-tools-view";
import { CampaignToolsContext, type CampaignToolsState } from "../lib/use-campaign-tools-state";
import type { CampaignKanbanStatus } from "../lib/server/agent-workspace";
import { activityDays, draftLabels, listingAsk, publicationIssues, waitingForYou, type CampaignBlocker } from "../lib/campaign-overview";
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
  tools?: CampaignToolsState, taskCounts?: CampaignKanbanStatus) {
  const noop = () => {};
  const panel = createElement(CampaignOverviewPanel, {
    campaignId: "launch", publications, missingTools, agents: { launch__publisher: "Pia" }, update: async () => ({}),
    blockers, taskCounts, tasks: { answer: async () => ({}) },
    chat, crew: ["Team lead", "Scout"],
  });
  return renderToStaticMarkup(createElement(AppRouterContext.Provider, {
    value: { back: noop, forward: noop, refresh: noop, push: noop, replace: noop, prefetch: noop, bfcacheId: "test" },
  }, tools ? createElement(CampaignToolsContext.Provider, { value: tools }, panel) : panel));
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

test("shows what needs the reviewer: missing tools, listing questions and the draft deck", () => {
  const html = render([blog, xReply, redditReply, asking("d-g2", "g2", ["Year founded"]), listed],
    [{ id: "bing-webmaster-tools", name: "Bing Webmaster Tools" }]);
  assert.match(html, /<strong>Bing Webmaster Tools isn’t connected<\/strong><span>Connect it, or remove it from the campaign, to start or resume\.<\/span>[^]*?href="\/campaigns\/launch\/connect"[^>]*>Connect</);
  assert.match(html, /Publisher needs a few details<\/strong><span>It filled what it found on presenton\.ai\.<\/span><\/div><span class="cmp-dq-count">1 needed<\/span>/);
  assert.match(html, /<li class="cmp-dq-dir" data-state="done">Product Hunt<em>Listed<\/em><\/li>/);
  assert.match(html, /<label for="[^"]+">Year founded<span class="cmp-dq-tag">Needed<\/span><\/label>/);
  assert.equal(html.match(/role="tab"/g)?.length, 3);
  assert.match(html, /aria-selected="true"[^>]*><img src="\/design-system\/logos\/reddit\.svg"[^>]*\/><span>r\/selfhosted<\/span>/);
  assert.match(html, /<strong>Reply in r\/selfhosted<\/strong><span class="cmp-dcard-pos">1 of 3<\/span>/);
  // The reply is drawn as Reddit shows it: under the thread, in its community, from the account's handle.
  assert.match(html, /aria-label="Preview on Reddit"[^]*<strong>r\/selfhosted<\/strong><span>· u\/kdelta<\/span>/);
  assert.match(html, /<strong>u\/presentonai<\/strong> · your reply/);
  assert.match(html, /<button[^>]*class="ds-cushion cmp-act" type="button"><svg[^]*?<\/svg>Edit<\/button>/, "Edit opens the draft in place");
  assert.match(html, /<input type="hidden" name="operation" value="approve"\/><input type="hidden" name="revision" value="3"\/>/);
  assert.equal(html.match(/class="cmp-dlayer"/g)?.length, 2, "two more drafts stack under the card");
  assert.match(html, /href="\/campaigns\/launch\?view=activity"[^>]*>See all activity</);

  const empty = render([published]);
  assert.doesNotMatch(empty, /cmp-alert|cmp-dq|role="tab"|cmp-blocked/);
  assert.match(empty, /<strong>All caught up<\/strong>/);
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
});

test("shows the campaign's blocked tasks with the reason, offered answers and a reply, and held publications linked to their page", () => {
  const reason = "I need the brand's pricing page URL before I can write the comparison.";
  const html = render([published, publication({ id: "l-pw", platform: "indielineup", kind: "directory-listing",
    status: "failed", needsPassword: { message: "The saved password was refused." } })], [],
  { items: [{ board: "campaign-launch", id: "t_8f2a", title: "Write the comparison page", assignee: "launch__publisher", reason,
    latest: "No edits were made yet. ".repeat(8).trim(),
    block: { event: 7, options: ["Use /pricing", "Skip the comparison"] } }], more: 2 });
  assert.match(html, /<div class="cmp-block-latest"><p><strong>Latest<\/strong> No edits were made yet\.[^<]*<\/p><\/div><button type="button" class="cmp-block-more">Show all<\/button>/,
    "a long Latest is clamped on its text, and Show all opens it");
  assert.match(html, /<h2 id="cmp-blocked-h" class="cmp-h2">Blocked<\/h2><span class="cmp-count">4<\/span>/);
  assert.match(html, /<span class="cmp-block-who">Pia<span class="cmp-wchip" data-bad="">Blocked<\/span><\/span><strong class="cmp-block-title">Write the comparison page<\/strong>/);
  assert.match(html, new RegExp(`<p class="cmp-block-why">${reason.replace(/[.']/g, (c) => c === "." ? "\\." : "&#x27;")}<\/p>`));
  assert.match(html, /role="group" aria-label="Answers the task offers">[^]*?>Use \/pricing<\/button>[^]*?>Skip the comparison<\/button>/);
  assert.match(html, />Reply<\/button>/);
  assert.doesNotMatch(html, />Continue<\/button>|Answer in Approvals/, "a blocked task continues only with an answer");
  assert.match(html, /IndieLineup needs its password[^]*?href="\/approvals\/launch\/l-pw"[^>]*>Add password</);
  assert.match(html, /2 more blocked tasks on the board\./);
  assert.match(html, /href="\/approvals\?campaign=launch"[^>]*>Open in Approvals</);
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
