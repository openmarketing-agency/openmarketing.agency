/** Verifies Approvals: blockers up front in red, drafts drawn as their platforms show them, and a draft's own editor. */

import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";
import { test } from "node:test";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { createElement, useContext, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  approveLabel, approvedLine, headLine, heldOnReviewer, missedTimeLine, queueRows, rowTimes, sameTimeAhead, type Row,
} from "../app/(console)/(workspace)/approvals/queue";
import { CampaignChatContext } from "../components/campaign-chat-context";
import { missedTime } from "../lib/campaign-overview";
import { draftEditorPath } from "../lib/console-links";
import { draftAboutPrefix, draftThreadId } from "../lib/draft-chat";
import { draftHeadline, shapeLabel } from "../lib/draft-identity";
import type { CampaignPublication } from "../lib/server/agent-publications";
import type { BlockedTask } from "../lib/server/blocked-tasks";

// The pages' server actions need a request, and these tests render without one.
const require = createRequire(import.meta.url);
// The reader's clock: null as on the server, unless a test sets the minute it reads the page at.
let clock: number | null = null;
for (const [path, exports] of Object.entries<Record<string, unknown>>({
  "../app/actions/workspace.ts": { updateCampaignPublicationAction: async () => ({}) },
  "../app/actions/tasks.ts": { answerBlockedTask: async () => ({}) },
  "../app/actions/chat.ts": { sendChatMessage: async () => ({ ok: true }) },
  "../components/use-now.ts": { useNow: () => clock },
})) {
  const resolved = require.resolve(path);
  const stub = new Module(resolved);
  stub.exports = exports;
  stub.loaded = true;
  require.cache[resolved] = stub;
}
const { ApprovalQueue } = require("../app/(console)/(workspace)/approvals/approval-queue.tsx") as
  typeof import("../app/(console)/(workspace)/approvals/approval-queue");
const { DraftEditor } = require("../components/draft-editor.tsx") as typeof import("../components/draft-editor");
const { CampaignOverviewPanel } = require("../components/campaign-overview.tsx") as typeof import("../components/campaign-overview");

/** The panes refresh the page after an action, so they render inside the app router. */
function render(element: ReactElement) {
  const noop = () => {};
  return renderToStaticMarkup(createElement(AppRouterContext.Provider, {
    value: { back: noop, forward: noop, refresh: noop, push: noop, replace: noop, prefetch: noop, bfcacheId: "test" },
  }, element));
}

type Target = NonNullable<CampaignPublication["target"]>;
const target = (fields: Partial<Target>): Target => ({
  providerId: "1", url: "", text: "", author: "", authorName: "", handle: "", avatar: "", title: "", community: "", postedAt: null,
  stats: {}, parent: null, ...fields,
});

function publication(id: string, status: CampaignPublication["status"], text: string, extra: Partial<CampaignPublication> = {}): CampaignPublication {
  return {
    id, revision: 2, status, platform: "linkedin", kind: "post", awaitingPublisher: false, createdAt: "2035-01-01T08:00:00+00:00",
    account: { id: "acct-1", displayName: "Presenton", handle: "presentonai", avatar: "" }, accountChoice: null, accountOptions: [],
    content: { text, media: [] }, target: null, approval: null, result: null, answers: null, rationale: "", checks: [], author: "",
    scheduledAt: null, scheduleVersion: 0, scheduleEditable: false, scheduledHold: false, canPostNow: false, ...extra,
  };
}

const xReply = publication("x1", "pending_approval", "Self-hosting guide: https://presenton.ai/docs/self-host/a-very-long-path", {
  platform: "x", kind: "reply", answers: "post", author: "launch__responder",
  rationale: "Dana asked for exactly this, so naming Presenton fits.", checks: ["Says it’s our account"],
  target: target({ url: "https://x.com/dana_ships/status/9", text: "is there an AI slide generator?", handle: "dana_ships", authorName: "Dana",
    postedAt: "2035-01-01T03:00:00+00:00" }),
});
const redditReply = publication("r1", "pending_approval", "Depends how much AI you want in the loop.", {
  platform: "reddit", kind: "reply", createdAt: "2035-01-01T07:30:00+00:00",
  target: target({ url: "https://www.reddit.com/r/selfhosted/comments/abc/x/", text: "Self-hosted alternative to Gamma?", author: "kdelta",
    community: "r/selfhosted" }),
});
const failedPost = publication("f1", "failed", "Our launch is live", { platform: "x", createdAt: "2035-01-01T07:00:00+00:00",
  deliveryIssue: { error: "X refused the post: it repeats an earlier one.", nextStep: "revise" } });
const blockedTask = (id: string, createdAt: string, options: string[]): BlockedTask => ({
  board: "campaign-launch", boardName: "Launch week", id, title: `Pick a logo for ${id}`, assignee: "launch__writer",
  summary: "Which logo should the launch post use?", stopped: false, reason: "Which logo should the launch post use?",
  createdAt: Date.parse(createdAt) / 1000,
  campaign: { id: "launch", name: "Product Launch" }, block: { event: 4, options },
});

test("puts blockers up front in red, oldest first, and answers a task with the answers its agent offered", () => {
  const groups = [{ id: "launch", name: "Product Launch", skipped: 0, items: [xReply, failedPost, publication("p0", "published", "Already live")] }];
  const blocked = { items: [blockedTask("t1", "2035-01-01T06:00:00+00:00", ["Use the blue logo", "Use the green logo"])], more: 0 };
  const html = render(createElement(ApprovalQueue, { groups, blocked }));
  assert.match(html, /<h1>Approvals<\/h1><p>1 draft to approve and 2 blockers\. Nothing goes out without you\.<\/p>/);
  assert.match(html, /aria-selected="false"><svg[^]*?<\/svg>To approve<span class="tb">1<\/span>/);
  assert.match(html, /aria-selected="true" class="on"><svg[^]*?<\/svg>Blockers<span class="tb" data-tone="red">2<\/span>/,
    "with something blocked, the page opens on the blockers");
  assert.doesNotMatch(html, /Already live/, "what went out waits on nobody");
  assert.equal(html.match(/data-blocked="true"/g)?.length, 2, "each blocker is a red row");
  assert.match(html, /Pick a logo for t1[^]*didn’t go out/, "oldest first: the task stopped before the post failed");

  // The open task: its question, and each answer as a card to choose.
  assert.match(html, /<h2 class="q-h">Pick a logo for t1<\/h2><p class="q-p">Which logo should the launch post use\?<\/p>/);
  assert.match(html, /role="group" aria-label="Answers the agent offered">[^]*?<strong>Use the blue logo<\/strong><em>Choose this →<\/em>[^]*?<strong>Use the green logo<\/strong>/);
  assert.match(html, /placeholder="Or tell Writer something else"/, "or the person's own instructions");
  assert.match(html, /<div class="ap-dh"><svg[^]*?<\/svg><strong>Blocked<\/strong><span class="cp">Product Launch<\/span>/,
    "a task's head says its state and campaign, not its agent");
  assert.match(html, /<div class="ap-by">[^]*?<b>Writer<\/b>/, "the agent is named once, on the line below");
  assert.doesNotMatch(html, />(Continue|Unblock)</, "a task carries on only with an answer");
  assert.match(html, /href="\/tasks\?task=campaign-launch%2Ft1#task-detail"[^>]*>Open the task/);

  // A post the platform refused: what happened, the post itself, and a word to the team lead.
  const failed = render(createElement(ApprovalQueue, { groups, blocked, initial: { campaignId: "launch", publicationId: "f1" } }));
  assert.match(failed, /<h2 class="q-h">The post for [^<]+ didn’t go out<\/h2><p class="q-p">X refused the post: it repeats an earlier one\. The platform refused the words or the media, so it needs a new version\.<\/p>/);
  assert.match(failed, /aria-label="Preview on X"/);
  assert.match(failed, /placeholder="Tell the team lead what to do with it"/);
  assert.match(failed, /Platform said: X refused the post/);

  // A task OMA paused after its run was cut short: plain words on the card, the worker's output only in the details.
  const output = "pid 29627 exited with code 130 [owner admission settled interrupted] Worker's last output: 'Session: local-8dbd573ac697'";
  const paused = render(createElement(ApprovalQueue, { groups: [], blocked: { more: 0, items: [{ ...blockedTask("t9", "2035-01-01T06:00:00+00:00", []),
    board: "maintenance", boardName: "Maintenance", title: "OMA incident: tunnel", assignee: "maintenance", campaign: undefined, stopped: true,
    summary: "Its run was stopped before it finished, for example by a restart, so OMA paused the task.", reason: output }] } }));
  assert.match(paused, /<span class="r3"><span class="qtag">Paused<\/span><\/span>/, "a board named as its agent isn't named twice");
  assert.match(paused, /<div class="ap-dh"><svg[^]*?<\/svg><strong>Paused by OMA<\/strong><span class="pg">/);
  assert.match(paused, /<div class="ap-by">[^]*?<b>Maintenance<\/b>/);
  assert.equal(paused.match(/>Maintenance</g)?.length, 2, "the agent's name shows once in the list and once on the card");
  assert.match(paused, /<h2 class="q-h">OMA incident: tunnel<\/h2><p class="q-p">Its run was stopped before it finished, for example by a restart, so OMA paused the task\.<\/p>/);
  assert.match(paused, /<svg[^]*?<\/svg>Try again<\/button><button type="button" class="cb wh q-cush">Close task<\/button>/);
  assert.match(paused, /placeholder="Or tell Maintenance what to do differently"/);
  assert.equal(paused.split("pid 29627").length, 2, "the worker's output shows once");
  assert.match(paused, /<pre>[^<]*Last error:\npid 29627 exited with code 130/, "and only in the technical details");

  const more = render(createElement(ApprovalQueue, { groups: [], blocked: { ...blocked, more: 2 } }));
  assert.match(more, /3 blockers\. Nothing goes out without you\./);
  assert.match(more, /2 more blocked tasks\. Answer these first and the rest show up here\./);
});

test("opens a draft's own link drawn as its platform shows it, with its checks, Edit and Approve", () => {
  const groups = [{ id: "launch", name: "Product Launch", skipped: 0, items: [redditReply, xReply] }];
  const html = render(createElement(ApprovalQueue, { groups, initial: { campaignId: "launch", publicationId: "x1" } }));
  assert.match(html, /aria-selected="true" class="on"><svg[^]*?<\/svg>To approve<span class="tb">2<\/span>/);
  assert.match(html, /aria-current="true"[^>]*>[^]*?<strong>@dana_ships<\/strong>/, "the linked draft is the open one");
  assert.match(html, /<strong>r\/selfhosted<\/strong>/, "a Reddit reply is listed by its community");
  assert.match(html, /<span class="k">Reply to a post<\/span>/, "the system names what the draft is");
  assert.match(html, /<b>Responder<\/b>/, "and which agent wrote it");
  assert.match(html, /aria-label="Preview on X"/);
  assert.match(html, /<span class="nck">43 \/ 280 characters<\/span>/, "X counts a link as 23 characters");
  assert.match(html, /<span class="nck"><svg[^]*?<\/svg>Says it’s our account<\/span>/);
  assert.match(html, />Why this one\?<\/button>/);
  assert.match(html, /href="\/campaigns\/launch\/drafts\/x1\?from=approvals"><svg[^]*?<\/svg>Edit<\/a>/);
  assert.match(html, /aria-expanded="false"><svg[^]*?<\/svg>Ask for changes<\/button>/);
  assert.match(html, /<div class="ap-time">[^]*?<button type="button" class="qb ap-reject"><svg[^]*?<\/svg>Reject<\/button>/,
    "the reviewer can say no as well as yes");
  assert.match(html, /class="cb pri q-cush"><svg[^]*?<\/svg>Approve<\/button>/);

  const long = render(createElement(ApprovalQueue, { groups: [{ id: "launch", name: "Product Launch", skipped: 0,
    items: [{ ...xReply, content: { text: "word ".repeat(70), media: [] } }] }] }));
  assert.match(long, /<span class="nck" data-bad="true">349 \/ 280 characters<\/span>/);
  assert.match(long, /X allows 280 characters and this is 349\./);

  // A draft that waits on nobody still opens from its link, with where it stands.
  const posted = { ...xReply, status: "published" as const, result: { providerId: "9", url: "https://x.com/presentonai/status/10", publishedAt: "2035-01-01T09:00:00+00:00" } };
  const done = render(createElement(ApprovalQueue, { groups: [{ id: "launch", name: "Product Launch", skipped: 0, items: [posted] }],
    initial: { campaignId: "launch", publicationId: "x1" } }));
  assert.match(done, /<span class="qtag">Went out<\/span>/);
  assert.match(done, /href="https:\/\/x\.com\/presentonai\/status\/10"[^>]*>View it on X/);
  assert.doesNotMatch(done, />Approve</);
  assert.doesNotMatch(done, />(?:Reject|Delete)</, "what went out can't be deleted from here");
  const queued = render(createElement(ApprovalQueue, { groups: [{ id: "launch", name: "Product Launch", skipped: 0,
    items: [{ ...xReply, status: "approved" as const }] }], initial: { campaignId: "launch", publicationId: "x1" } }));
  assert.match(queued, /<div class="ap-acts"><button type="button" class="cb wh q-cush ml"><svg[^]*?<\/svg>Delete<\/button><\/div>/,
    "an approved post that hasn't gone out can still be taken back");
});

test("asks for what a held publication needs: answers, a browser step, a password or an account", () => {
  const listing = publication("listing", "failed", "Listing copy", { platform: "tracxn-com", kind: "directory-listing",
    account: { id: "listings@product.example", displayName: "", handle: "", avatar: "" } });
  const open = (item: CampaignPublication) => render(createElement(ApprovalQueue, {
    groups: [{ id: "seo", name: "Listings", skipped: 0, items: [item] }], initial: { campaignId: "seo", publicationId: item.id } }));

  const questions = open({ ...listing, needsInput: { message: "Tracxn needs the founding date.", questions: ["Founding date (month and year)"] } });
  assert.match(questions, /aria-selected="true" class="on"><svg[^]*?<\/svg>Blockers/);
  assert.match(questions, /has questions about your brand<\/h2>/);
  assert.match(questions, /<label[^>]*>Founding date \(month and year\)<\/label>/);
  assert.match(questions, /name="operation" value="answer"/);
  assert.match(questions, /<svg[^]*?<\/svg>Delete<\/button>/, "a failed listing can be dropped");

  const browser = open({ ...listing, status: "publishing", directoryCaptcha: "reCAPTCHA",
    personStep: { url: "https://tracxn.com/submit", reason: "Solve the CAPTCHA on Tracxn, then press Done", askedAt: "2035-01-01T08:10:00+00:00" } });
  assert.match(browser, /needs you in the publisher’s browser<\/h2>/);
  assert.match(browser, /Solve the CAPTCHA on Tracxn, then press Done/);
  assert.match(browser, /name="operation" value="person-done"/);
  assert.doesNotMatch(browser, />Delete</, "one the publisher is sending stays");

  const locked = open({ ...listing, platform: "azn8",
    needsPassword: { message: "AZN8 already has an account for maker@gmail.com, and OMA doesn't know its password." } });
  assert.match(locked, /AZN8 needs its password<\/h2>/);
  assert.match(locked, /AZN8 password/);

  const choosing = open(publication("ig", "pending_approval", "New colours are here", { platform: "instagram",
    account: { id: "", displayName: "", handle: "", avatar: "" }, accountChoice: "choose", accountOptions: [
      { id: "17841", displayName: "Shiva", handle: "shiva.r", avatar: "" },
      { id: "17842", displayName: "Sneaker Lab", handle: "sneakerlab", avatar: "" },
    ] }));
  assert.match(choosing, /<label for="[^"]+">Post from<\/label><select[^>]*required/);
  assert.match(choosing, /<option value="17842">Sneaker Lab · @sneakerlab<\/option>/);
  assert.match(choosing, /class="cb pri q-cush" disabled=""><svg[^]*?<\/svg>Approve<\/button>/, "Approve waits for the account");
});

test("filters by campaign and channel, and says all caught up when nothing waits", () => {
  const groups = [
    { id: "social", name: "Social & Community", skipped: 0, items: [xReply, redditReply] },
    { id: "seo", name: "Retail search", skipped: 0, items: [publication("l1", "pending_approval", "Spring sale starts today")] },
  ];
  const html = render(createElement(ApprovalQueue, { groups, campaign: "social" }));
  assert.match(html, /<option value="social" selected="">Social &amp; Community<\/option>/);
  assert.match(html, /aria-pressed="true">All<em>2<\/em>/);
  assert.match(html, /aria-pressed="false"><img[^>]*x\.svg[^>]*\/>X<em>1<\/em>/);
  assert.match(html, /aria-pressed="false"><img[^>]*reddit\.svg[^>]*\/>Reddit<em>1<\/em>/);
  assert.doesNotMatch(html, /Spring sale/, "another campaign's drafts stay out of the chosen campaign's list");

  const quiet = render(createElement(ApprovalQueue, { groups: [
    { id: "social", name: "Social", skipped: 0, items: [publication("p0", "published", "Already live")] },
    { id: "seo", name: "Search", skipped: 0, items: [] },
  ] }));
  assert.match(quiet, /<strong>All caught up<\/strong><span>Nothing needs you across your 2 campaigns\./);
  assert.doesNotMatch(quiet, /role="tablist"/);
});

test("orders the queue and says what Approve does and when", () => {
  const now = Date.parse("2035-01-01T08:00:00+00:00");
  const later = { ...xReply, id: "later", scheduledAt: "2035-01-01T15:00:00+00:00" };
  const sooner = { ...xReply, id: "sooner", scheduledAt: "2035-01-01T10:00:00+00:00" };
  const skipped = { ...failedPost, id: "skip", skipped: { reason: "broken" as const, message: "The directory is down." } };
  const posted = publication("done", "published", "Already live");
  const { drafts, blockers } = queueRows([{ id: "c", name: "C", skipped: 0, items: [later, xReply, sooner, redditReply, failedPost, skipped, posted] }],
    [blockedTask("t1", "2035-01-01T07:30:00+00:00", [])], { campaignId: "c", publicationId: "done" });
  const keys = (rows: Row[]) => rows.map(({ key }) => key);
  assert.deepEqual(keys(drafts), ["c/done", "c/r1", "c/x1", "c/sooner", "c/later"],
    "the linked draft first, then what goes out on approval (oldest first), then by when it goes out");
  assert.deepEqual(keys(blockers), ["c/f1", "task:campaign-launch/t1"], "blockers oldest first; a skipped one waits on nobody");
  assert.equal(heldOnReviewer(skipped), false);

  assert.equal(headLine(0, 0), "Nothing waiting for you.");
  assert.equal(headLine(1, 0), "1 draft to approve. Nothing goes out without you.");
  assert.equal(headLine(3, 1), "3 drafts to approve and 1 blocker. Nothing goes out without you.");

  assert.equal(approveLabel(xReply, now), "Approve");
  assert.match(approveLabel(later, now), /^Approve and post /);
  assert.match(approveLabel({ ...later, platform: "listmonk", kind: "post" }, now), /^Approve and send /);
  assert.equal(approveLabel({ ...xReply, kind: "directory-listing" }, now), "Approve and submit");
  assert.equal(approvedLine(xReply, now), "Approved. The publisher posts it in a few minutes.");
  assert.match(approvedLine(later, now), /^Approved\. It goes out /);

  // Times say who did what, and how long ago, in words.
  const comment = { ...redditReply, answers: "comment" as const, target: target({ ...redditReply.target, postedAt: "2035-01-01T03:00:00+00:00" }) };
  assert.equal(rowTimes({ type: "draft", key: "c/r1", campaignId: "c", entry: { campaignId: "c", campaignName: "C", publication: comment } }, now).long,
    "u/kdelta commented 5 hours ago");
  const task = blockers[1];
  assert.deepEqual(rowTimes(task, now + 2 * 86_400_000), { short: "2 d", long: "stuck for 2 days" });
  if (task.type !== "task") throw new Error("expected a task row");
  const paused = { ...task, task: { ...task.task, stopped: true, block: { event: 3, options: [], at: Date.parse("2035-01-01T06:00:00+00:00") / 1000 } } };
  assert.deepEqual(rowTimes(paused, now + 3_600_000), { short: "3 h", long: "paused for 3 hours" }, "a paused task waits from when it was paused");
});

test("a draft whose time passed says so: Approve sends it now, or the reviewer picks a new time", () => {
  // A day after it was due, and an hour either side of now stays the same day in every time zone.
  const now = Date.parse("2035-01-02T06:00:00+00:00");
  const issue = (id: string, status: CampaignPublication["status"], extra: Partial<CampaignPublication> = {}) =>
    publication(id, status, "Presentation Pulse", { platform: "listmonk", ...extra });
  const late = issue("n8", "pending_approval", { scheduledAt: "2035-01-01T06:00:00+00:00" });
  assert.equal(missedTime(late, now), Date.parse("2035-01-01T06:00:00+00:00"));
  assert.equal(missedTime({ ...late, status: "approved" }, now), null, "only a draft still waiting for approval is late");
  assert.equal(missedTime({ ...late, kind: "directory-listing" }, now), null);
  assert.equal(approveLabel(late, now), "Approve and send now");
  assert.equal(approveLabel({ ...late, platform: "linkedin" }, now), "Approve and post now");
  assert.match(approvedLine(late, now), /^Approved\. The publisher sends it in a few minutes\.$/);

  assert.match(missedTimeLine(late, [], now), /^It was due yesterday at [^.]+\. Send it now, or pick a new time\.$/);
  assert.match(missedTimeLine({ ...late, scheduledAt: "2035-01-02T05:00:00+00:00" }, [], now), /^It was due today at /);
  assert.match(missedTimeLine({ ...late, platform: "linkedin" }, [], now), /\. Post it now, or pick a new time\.$/);
  assert.equal(missedTimeLine({ ...late, scheduledAt: "2035-01-02T09:00:00+00:00" }, [], now), "", "a time still ahead says nothing");

  // Sending it now would make two in a day, so the line names the other one.
  const tonight = issue("n9", "approved", { scheduledAt: "2035-01-02T07:00:00+00:00" });
  assert.match(missedTimeLine(late, [late, tonight], now), /\. Send it now, or pick a new time\. Another newsletter from this campaign is set for today at [^.]+\.$/);
  const sent = issue("n7", "published", { result: { providerId: "7", url: "", publishedAt: "2035-01-02T05:00:00+00:00" } });
  assert.match(missedTimeLine(late, [tonight, sent], now), /\. Another newsletter from this campaign went out today at [^.]+\.$/);
  const post = issue("p1", "approved", { platform: "linkedin", scheduledAt: "2035-01-02T07:00:00+00:00" });
  assert.doesNotMatch(missedTimeLine(late, [post], now), /Another/, "only the same kind on the same channel counts");
  assert.doesNotMatch(missedTimeLine(late, [{ ...tonight, scheduledAt: "2035-01-03T07:00:00+00:00" }], now), /Another/);

  assert.deepEqual(rowTimes({ type: "draft", key: "c/n8", campaignId: "c", entry: { campaignId: "c", campaignName: "C", publication: late } }, now),
    { short: "1 d late", long: "was due 1 day ago" });
  // A new time starts at its own time of day, on the first day that is still ahead.
  const due = new Date("2035-01-01T14:45:00+00:00");
  assert.equal(sameTimeAhead(due, Date.parse("2035-01-02T04:08:00+00:00")).getTime(), Date.parse("2035-01-02T14:45:00+00:00"));
  assert.equal(sameTimeAhead(due, Date.parse("2035-01-02T15:00:00+00:00")).getTime(), Date.parse("2035-01-03T14:45:00+00:00"));

  // The open card says it above its buttons, and offers a new time where Post now would repeat Approve.
  const editable = { ...late, scheduleEditable: true, canPostNow: true };
  clock = now;
  try {
    const html = render(createElement(ApprovalQueue, { groups: [{ id: "news", name: "Newsletter", skipped: 0, items: [tonight, editable] }],
      initial: { campaignId: "news", publicationId: "n8" } }));
    assert.match(html, /<p class="ap-note" data-tone="late">It was due yesterday at [^<]+\. Another newsletter from this campaign is set for today at [^<]+\.<\/p><div class="ap-acts">/);
    assert.match(html, /class="cb pri q-cush"><svg[^]*?<\/svg>Approve and send now<\/button>/);
    assert.match(html, /<div class="ap-time"><span>Was due <time /);
    assert.match(html, />Pick a new time<\/button>/);
    assert.doesNotMatch(html, />Post now</);
    assert.match(html, /<span class="np-chip"><svg[^]*?<\/svg><span>When you approve it<\/span><\/span>/, "the email's send time too");
    assert.match(html, /<span>1 d late<\/span>/, "the list marks it late too");

    // The campaign page's card for the same draft says it too, and sends to Approvals for a new time.
    const page = render(createElement(CampaignOverviewPanel, {
      campaignId: "news", publications: [late], missingTools: [], agents: {}, update: async () => ({}), blockers: { items: [], more: 0 },
      tasks: { answer: async () => ({}), operate: async () => ({}) }, crew: ["Team lead"], running: false,
    }));
    assert.match(page, /<span data-late="true">was due yesterday at [^<]+<\/span>/);
    assert.match(page, /href="\/approvals\/news\/n8"[^>]*>Pick a new time<\/a>/);
    assert.match(page, /<\/svg>Approve and send now<\/button>/);
  } finally {
    clock = null;
  }
});

test("names what each draft is, and gives it its own editor and chat thread", () => {
  const reply = (platform: string, answers: CampaignPublication["answers"]) => publication("a", "pending_approval", "Hi", { platform, kind: "reply", answers,
    target: target({ handle: "dana_ships" }) });
  assert.equal(shapeLabel(reply("x", "post")), "Reply to a post");
  assert.equal(shapeLabel(reply("x", "comment")), "Reply to a comment");
  assert.equal(shapeLabel(reply("reddit", null)), "Comment on a post");
  assert.equal(shapeLabel(reply("reddit", "comment")), "Reply to a comment");
  assert.equal(shapeLabel(reply("youtube", null)), "Comment on a video");
  assert.equal(shapeLabel(reply("linkedin", "comment")), "Reply to a comment");
  assert.equal(shapeLabel(reply("discord", null)), "Reply in a chat");
  assert.equal(shapeLabel(reply("google-business-profile", "review")), "Reply to a review");
  assert.equal(shapeLabel(publication("n", "pending_approval", "Issue", { platform: "listmonk" })), "Newsletter issue");
  assert.equal(shapeLabel(publication("b", "pending_approval", "Body", { platform: "ghost" })), "Blog article");
  assert.equal(shapeLabel(publication("t", "pending_approval", "One\n---\nTwo", { platform: "x" })), "Thread");
  assert.equal(shapeLabel(publication("p", "pending_approval", "Pin", { platform: "pinterest" })), "Pin");
  assert.equal(draftHeadline(xReply), "Reply to @dana_ships");

  const thread = draftThreadId("0123456789abcdef0123456789abcdef");
  assert.match(thread, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/, "a valid chat thread id");
  assert.equal(draftThreadId("0123456789abcdef0123456789abcdef"), thread, "the same draft keeps its thread");
  assert.notEqual(draftThreadId("fedcba9876543210fedcba9876543210"), thread);

  const about = draftAboutPrefix(xReply);
  assert.match(about, /^\[About the draft "Reply to @dana_ships" waiting for my approval in this campaign \(publication x1, revision 2\)\. It reads:\n/);
  assert.match(about, /What should change:\]$/);
  assert.match(draftAboutPrefix(failedPost, "duplicate"), /that didn’t go out \(the platform said: duplicate\)[^]*What to do:\]$/);

  assert.equal(draftEditorPath("launch", "x1"), "/campaigns/launch/drafts/x1");
  assert.equal(draftEditorPath("launch", "x1", "approvals"), "/campaigns/launch/drafts/x1?from=approvals");
});

/** What the editor tells its chat panel, written out so the test can read it. */
function ChatProbe() {
  const panel = useContext(CampaignChatContext);
  return createElement("output", null, JSON.stringify({ heading: panel?.heading, subheading: panel?.subheading, intro: panel?.intro,
    suggestions: panel?.suggestions, placeholder: panel?.placeholder, about: panel?.about?.label, fixed: panel?.fixed }));
}

test("the draft editor draws the draft to change in place, with its checks and a chat with the agent that wrote it", () => {
  const editor = (item: CampaignPublication, from: "approvals" | "overview" = "approvals") => render(createElement(DraftEditor, {
    campaign: { id: "launch", name: "Product Launch" }, item, from, author: { name: "Responder", role: "responder" }, chat: createElement(ChatProbe),
  }));
  const html = editor(xReply);
  assert.match(html, /<a href="\/dashboard">Campaigns<\/a>[^]*<a href="\/campaigns\/launch">Product Launch<\/a>[^]*Edit draft/);
  assert.match(html, /href="\/approvals\/launch\/x1"><svg[^]*?<\/svg>Approvals<\/a>/, "back to where the reviewer came from");
  assert.match(html, /<h1>Reply to @dana_ships <span class="de-pill" data-status="pending_approval">Waiting for you<\/span><\/h1><p>X · reply to a post · by Responder<\/p>/);
  assert.match(html, /Click your reply to change it/);
  assert.match(html, /role="button" tabindex="0" aria-label="Change [^"]+" title="Click to change"/, "the reply's words change in place");
  assert.match(html, /<span class="de-count">Reply 43 \/ 280<\/span>/);
  assert.match(html, /Under 280 characters<\/span>/);
  assert.match(html, /One link<\/span>/);
  assert.match(html, /Says it’s our account<\/span>/);
  assert.match(html, /class="cb pri q-cush"><svg[^]*?<\/svg>Approve<\/button>/);
  assert.doesNotMatch(html, />Save</, "nothing to save until the words change");

  const panel = JSON.parse(html.match(/<output>([^<]*)<\/output>/)?.[1].replaceAll("&quot;", "\"") ?? "{}");
  assert.deepEqual(panel, {
    heading: "Edit with Responder", subheading: "Changes show up in the reply",
    intro: { title: "Why Responder wrote it", text: "Dana asked for exactly this, so naming Presenton fits.", from: { name: "Responder", role: "responder" } },
    suggestions: ["Make it shorter", "Make it more casual", "Leave out the link"], placeholder: "Tell Responder what to change",
    about: "Reply to @dana_ships", fixed: true,
  });

  // A listing is changed field by field, in the form its directory asks for.
  const listing = editor(publication("l1", "pending_approval", "Open-source AI presentations", { platform: "toolfound-mcp", kind: "directory-listing",
    content: { title: "Presenton", text: "Open-source AI presentations", media: [] } }));
  assert.match(listing, /<svg[^]*?<\/svg>Change the listing’s fields<\/button>/);
  assert.doesNotMatch(listing, /Click any text|role="button" tabindex="0"/);

  const posted = editor({ ...xReply, status: "published" }, "overview");
  assert.match(posted, /href="\/campaigns\/launch"><svg[^]*?<\/svg>Overview<\/a>/);
  assert.match(posted, /data-status="published">Went out</);
  assert.doesNotMatch(posted, /Click your reply|>Approve</, "what went out can't be changed");
});

test("a Reel shows as a playable vertical video, and a carousel can mix pictures and videos", () => {
  const reel = publication("reel", "pending_approval", "Thirty seconds on the CMS decision clock", { platform: "instagram",
    content: { text: "Thirty seconds on the CMS decision clock", media: [
      { assetId: "clip", kind: "video", url: "/preview-files/t/reel.mp4", alt: "The decision clock, beat by beat" }] } });
  const html = render(createElement(ApprovalQueue, { groups: [{ id: "social", name: "Social", skipped: 0, items: [reel] }] }));
  assert.match(html, /<video class="np-ig-photo" src="\/preview-files\/t\/reel\.mp4" aria-label="The decision clock, beat by beat" controls=""/);
  assert.match(html, /<span class="np-ig-count" aria-hidden="true">Reel<\/span>/);
  assert.doesNotMatch(html, /has no preview yet/);
});
