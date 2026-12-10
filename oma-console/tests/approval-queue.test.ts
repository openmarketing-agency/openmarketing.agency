/** Verifies that the approvals queue lists posts beside a review pane that renders Markdown copy. */

import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";
import { test, type TestContext } from "node:test";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { CampaignPublication } from "../lib/server/agent-publications";

/** The review pane refreshes the page after an edit, so it renders inside the app router. */
function render(element: ReactElement) {
  const noop = () => {};
  return renderToStaticMarkup(createElement(AppRouterContext.Provider, {
    value: { back: noop, forward: noop, refresh: noop, push: noop, replace: noop, prefetch: noop, bfcacheId: "test" },
  }, element));
}

/** The queue with its server actions stubbed: they need a request, and the test renders without one. */
function loadQueue(t: TestContext) {
  const require = createRequire(import.meta.url);
  const stubs: Record<string, Record<string, unknown>> = {
    "../app/actions/workspace.ts": { updateCampaignPublicationAction: async () => ({}) },
    "../app/actions/tasks.ts": { answerBlockedTask: async () => ({}) },
  };
  const loaded = ["../app/(console)/(workspace)/approvals/approval-queue.tsx", "../app/(console)/(workspace)/approvals/blocked-tasks.tsx"]
    .map((path) => require.resolve(path));
  const originals = Object.entries(stubs).map(([path, exports]) => {
    const resolved = require.resolve(path);
    const original = require.cache[resolved];
    const stub = new Module(resolved);
    stub.exports = exports;
    stub.loaded = true;
    require.cache[resolved] = stub;
    return [resolved, original] as const;
  });
  t.after(() => {
    for (const [resolved, original] of originals) {
      if (original) require.cache[resolved] = original;
      else delete require.cache[resolved];
    }
    for (const path of loaded) delete require.cache[path];
  });
  return require(loaded[0]) as typeof import("../app/(console)/(workspace)/approvals/approval-queue");
}

function publication(id: string, status: CampaignPublication["status"], text: string): CampaignPublication {
  return {
    id, revision: 2, status, platform: "linkedin", kind: "post", awaitingPublisher: false, createdAt: "2035-01-01T08:00:00+00:00",
    account: { id: "acct-1", displayName: "Retail Co", handle: "", avatar: "" }, accountChoice: null, accountOptions: [],
    content: { text, media: [] }, target: null, approval: null, result: null,
    scheduledAt: null, scheduleVersion: 0, scheduleEditable: false, scheduledHold: false, canPostNow: false,
  };
}

test("shows pending posts first with the full Markdown copy and the approval action in the review pane", (t) => {
  const { ApprovalQueue, PublicationReview } = loadQueue(t);
  const html = render(createElement(ApprovalQueue, {
    groups: [{ id: "seo", name: "Retail search", skipped: 0, items: [
      publication("p1", "published", "Already live"),
      { ...publication("p2", "pending_approval", "**Launch day**\n\n- Free shipping\n- New arrivals"),
        scheduledAt: "2035-01-01T09:30:00+00:00", scheduleVersion: 1, scheduleEditable: true, canPostNow: true },
    ] }],
  }));
  assert.match(html, /aria-pressed="true">Waiting for you <span>1<\/span>/);
  assert.doesNotMatch(html, /Already live/);
  assert.match(html, /<span class="approval-list-preview">Launch day Free shipping New arrivals<\/span>/);
  // LinkedIn posts the words as written, so the preview shows the asterisks it would show rather than bold type.
  assert.match(html, /aria-label="Preview on LinkedIn"[^]*\*\*Launch day\*\*/);
  assert.doesNotMatch(html, /<strong>Launch day<\/strong>/);
  assert.match(html, /href="\/campaigns\/seo\?ask=p2#ask-the-agents"[^>]*>[^]*?Ask for changes/, "a pending post can be talked over in its campaign's chat");
  assert.match(html, /Approve and schedule/);
  assert.match(html, />Post now</);
  assert.match(html, /Goes out <time dateTime="2035-01-01T09:30:00\+00:00">/);
  assert.match(html, /aria-pressed="false">Exact text/);
  assert.match(html, /class="ds-cushion publication-edit" type="button"><svg[^]*?<\/svg>Edit<\/button>/, "a pending post can be reworded");

  const wordpress = publication("wp", "published", "Exact body");
  const review = render(createElement(PublicationReview, {
    campaignId: "seo", publication: { ...wordpress, platform: "wordpress",
      content: { ...wordpress.content, title: "Our new launch" },
      target: { providerId: "deployment-id", url: "http://blog.local/", author: "", text: "" },
      result: { providerId: "42", url: "http://blog.local/?p=42", publishedAt: "2035-01-01T00:00:00+00:00" },
    },
  }));
  assert.match(review, /WordPress · Post/);
  assert.match(review, /Our new launch/);
  assert.match(review, /Destination.*http:\/\/blog\.local\//);
  assert.match(review, /href="http:\/\/blog\.local\/\?p=42"/);
  assert.match(review, /Published ID 42/);
  assert.doesNotMatch(review, /Replying to|Approve and queue|Post now/);
  assert.doesNotMatch(review, /publication-edit/, "a published post can't be reworded");

  const listing = render(createElement(PublicationReview, {
    campaignId: "seo", publication: { ...publication("listing", "pending_approval", "Approved description"),
      platform: "toolfound-mcp", kind: "directory-listing",
      account: { id: "listings@product.example", displayName: "", handle: "", avatar: "" },
      content: { text: "Approved description", title: "Example product", media: [] },
      target: { providerId: "product.example", url: "https://product.example/", author: "", text: "" },
    },
  }));
  assert.match(listing, /Toolfound · Directory listing/);
  assert.match(listing, /Product website.*https:\/\/product\.example\//);
  assert.match(listing, /Verification inbox listings@product\.example/);
  assert.match(listing, /Approve and queue/);
  assert.match(listing, /class="ds-cushion publication-edit" type="button"><svg[^]*?<\/svg>Edit<\/button>/,
    "a pending listing can be reworded before it is approved");
  assert.doesNotMatch(listing, /Replying to/);

  const structured = render(createElement(PublicationReview, {
    campaignId: "seo", publication: { ...publication("azn8", "publishing", '{"tagline":"Exact tagline"}'),
      platform: "azn8", kind: "directory-listing", directoryState: "ready-to-publish",
      account: { id: "maker@gmail.com", displayName: "", handle: "", avatar: "" },
    },
  }));
  assert.match(structured, /AZN8 · Directory listing/);
  assert.match(structured, /OMA is publishing/);
  assert.match(structured, /Exact tagline/);
  assert.doesNotMatch(structured, /Copy view/);

  // Each listing on its way out says who the wait is on, so a directory's queue never looks like an OMA bug.
  const outgoing = (platform: string, extra: Partial<CampaignPublication>) => render(createElement(PublicationReview, {
    campaignId: "seo", publication: { ...publication(platform, "publishing", "Listing copy"), platform, kind: "directory-listing",
      directorySentAt: "2035-01-01T06:16:00+00:00", directoryNextCheckAt: "2035-01-01T07:16:00+00:00", ...extra },
  }));
  const badge = outgoing("indielineup", { directoryState: "unknown", directoryDetail: "awaiting-directory-badge-check" });
  assert.match(badge, /Waiting on IndieLineup’s badge check/);
  assert.match(badge, /Waiting on IndieLineup\.<\/strong>/);
  assert.match(badge, /up to 21 days/);
  assert.match(badge, /OMA checks again at/);
  assert.match(outgoing("shapeless-directory", { directoryState: "queued" }), /In Shapeless Directory’s review/);
  const retry = outgoing("another-directory", { directoryState: "prepared", directoryDetail: "check-failed-1" });
  assert.match(retry, /OMA is retrying/);
  const broken = outgoing("another-directory", { directoryState: "prepared", directoryDetail: "check-failed-7" });
  assert.match(broken, /OMA can’t check this/);
  assert.match(broken, /data-status="failed"/);
  assert.match(broken, /not with your listing/);
  assert.match(outgoing("another-directory", { directoryState: "prepared" }), /OMA is about to submit/);

  // A directory account OMA can't open asks for its password or a reset; other listings offer their sign-in.
  const locked = render(createElement(PublicationReview, {
    campaignId: "seo", publication: { ...publication("azn8", "failed", "Listing copy"), platform: "azn8", kind: "directory-listing",
      needsPassword: { message: "AZN8 already has an account for maker@gmail.com, and OMA doesn't know its password." } },
  }));
  assert.match(locked, /Needs the account password/);
  assert.match(locked, /AZN8 password/);
  assert.match(locked, /Reset it through the inbox/);
  assert.doesNotMatch(locked, /Show the sign-in OMA uses/);
  assert.match(outgoing("startuptracker-io", { directoryState: undefined }), /Show the sign-in OMA uses/);
  assert.doesNotMatch(outgoing("indielineup", { directoryState: "unknown" }), /Show the sign-in OMA uses/);

  const waiting = render(createElement(PublicationReview, {
    campaignId: "seo", publication: { ...publication("waiting", "approved", "Approved copy"), awaitingPublisher: true },
  }));
  assert.match(waiting, /Approved · waiting for publisher/);
  assert.doesNotMatch(waiting, /Approve and queue|Publisher queued|Post now/);

  const held = render(createElement(PublicationReview, {
    campaignId: "seo", publication: { ...publication("held", "approved", "Approved copy"),
      scheduledAt: "2035-01-01T09:30:00+00:00", scheduleVersion: 1, scheduleEditable: true, scheduledHold: true, canPostNow: true },
  }));
  assert.match(held, /Approved · scheduled/);
  assert.match(held, />Post now</);
  assert.match(held, /Change time/);
  assert.doesNotMatch(held, /Approve and queue/);
});

test("asks for missing listing details and shows the publisher's tab when a CAPTCHA needs a person", (t) => {
  const { ApprovalQueue, PublicationReview } = loadQueue(t);
  const listing = { ...publication("listing", "failed", "Approved copy"), platform: "tracxn-com", kind: "directory-listing" as const,
    account: { id: "listings@product.example", displayName: "", handle: "", avatar: "" } };
  const asking = { ...listing, needsInput: { message: "Tracxn needs the founding date.", questions: ["Founding date (month and year)"] } };
  const questions = render(createElement(PublicationReview, { campaignId: "seo", publication: asking }));
  assert.match(questions, /Needs your input/);
  assert.match(questions, /Tracxn needs the founding date\./);
  assert.match(questions, /<label[^>]*>Founding date \(month and year\)<\/label>/);
  assert.match(questions, /name="operation" value="answer"/);
  assert.match(questions, /Save answers and retry/);

  const solving = { ...listing, status: "publishing" as const, directoryCaptcha: "reCAPTCHA",
    personStep: { url: "https://tracxn.com/submit", reason: "Solve the CAPTCHA on Tracxn, then press Done", askedAt: "now" } };
  const browser = render(createElement(PublicationReview, { campaignId: "seo", publication: solving }));
  assert.match(browser, /Needs you in the browser/);
  assert.match(browser, /Solve the CAPTCHA on Tracxn, then press Done/);
  assert.match(browser, /name="operation" value="person-done"/);
  assert.doesNotMatch(browser, /This directory shows a bot check/);

  const ahead = render(createElement(PublicationReview, {
    campaignId: "seo", publication: { ...listing, status: "pending_approval", directoryCaptcha: "Cloudflare Turnstile" } }));
  assert.match(ahead, /This directory shows a bot check \(Cloudflare Turnstile\)/);

  const queue = render(createElement(ApprovalQueue, {
    groups: [{ id: "seo", name: "Listings", skipped: 0, items: [asking, solving] }] }));
  assert.match(queue, /aria-pressed="true">Waiting for you <span>2<\/span>/);
});

test("asks the reviewer to choose a connected account when none matches the brand", (t) => {
  const { PublicationReview } = loadQueue(t);
  const base = publication("ig", "pending_approval", "New colours are here");
  const choosing = render(createElement(PublicationReview, {
    campaignId: "social", publication: { ...base, platform: "instagram", account: { id: "", displayName: "", handle: "", avatar: "" },
      accountChoice: "choose", canPostNow: false, accountOptions: [
        { id: "17841", displayName: "Shiva", handle: "shiva.r", avatar: "" },
        { id: "17842", displayName: "Sneaker Lab", handle: "sneakerlab", avatar: "" },
      ] },
  }));
  assert.match(choosing, /Choose an account/);
  assert.match(choosing, /<select[^>]*name="account_id"[^>]*required/);
  assert.match(choosing, /<option value="17842">Sneaker Lab · @sneakerlab<\/option>/);
  assert.doesNotMatch(choosing, /Account ID/);

  const matched = render(createElement(PublicationReview, {
    campaignId: "social", publication: { ...base, status: "failed", platform: "instagram",
      account: { id: "17843", displayName: "Clozva", handle: "clozvaa", avatar: "" }, accountChoice: "brand",
      deliveryIssue: { error: "Instagram 24h window closed.", nextStep: "manual" } },
  }));
  assert.match(matched, /Posting from @clozvaa · Matches the brand/);
  assert.match(matched, /Instagram 24h window closed\. A person can still send this from the platform’s app\./);
  assert.doesNotMatch(matched, /<select/);
});

test("filters drafts by campaign and platform and draws each in its platform's own look", (t) => {
  const { ApprovalQueue, PublicationReview } = loadQueue(t);
  const tweet = { ...publication("x1", "pending_approval", "Self-hosting guide: https://presenton.ai/docs/self-host/a-very-long-path"),
    platform: "x", account: { id: "1", displayName: "Presenton", handle: "presentonai", avatar: "" },
    target: { providerId: "9", url: "https://x.com/dana_ships/status/9", author: "@dana_ships", text: "is there an AI slide generator?" } };
  const thread = { ...publication("r1", "pending_approval", "Depends how much AI you want in the loop."), platform: "reddit", kind: "reply" as const,
    account: { id: "2", displayName: "", handle: "presenton_dev", avatar: "" },
    target: { providerId: "t3", url: "https://www.reddit.com/r/selfhosted/comments/abc/x/", author: "kdelta", text: "Self-hosted alternative to Gamma?" } };
  const posted = { ...publication("l1", "published", "Shipped"), createdAt: "2035-01-02T08:00:00+00:00" };
  const queue = render(createElement(ApprovalQueue, {
    campaign: "social",
    groups: [
      { id: "social", name: "Social & Community", skipped: 0, items: [tweet, thread] },
      { id: "seo", name: "Retail search", skipped: 0, items: [posted] },
      { id: "quiet", name: "No drafts", skipped: 0, items: [] },
    ],
  }));
  // Campaigns with drafts get a chip with what waits on the reviewer; the one the address names is chosen.
  assert.match(queue, /aria-pressed="false">All campaigns<span class="aq-chip-n" data-hot="true">2<\/span>/);
  assert.match(queue, /aria-pressed="true">Social &amp; Community<span class="aq-chip-n" data-hot="true">2<\/span>/);
  assert.match(queue, /aria-pressed="false">Retail search<\/button>/);
  assert.doesNotMatch(queue, /No drafts/, "a campaign with nothing to review stays out of the filter");
  assert.doesNotMatch(queue, /Shipped/, "another campaign's drafts stay out of the chosen campaign's list");
  assert.match(queue, /role="group" aria-label="Platform"[^]*>All platforms<[^]*>X<span class="aq-chip-n">1<\/span>[^]*>Reddit<span/);
  assert.match(queue, /aria-label="Preview on X"/);
  assert.match(queue, /Replying to <span class="np-link">@dana_ships<\/span>/);
  assert.match(queue, /presenton\.ai\/docs\/self-host\/a-v…/, "links show the way X shortens them");
  assert.match(queue, /class="aq-budget">43 \/ 280</, "X counts a link as 23 characters");

  const reply = render(createElement(PublicationReview, { campaignId: "social", publication: thread }));
  assert.match(reply, /aria-label="Preview on Reddit"[^]*r\/selfhosted[^]*u\/presenton_dev<\/strong> · your reply/);

  const long = render(createElement(PublicationReview, { campaignId: "social", publication: { ...tweet, target: null, content: { text: "word ".repeat(70), media: [] } } }));
  assert.match(long, /class="aq-budget" data-over="true">350 \/ 280</);
  assert.match(long, /X allows 280 characters and this is 350\. Edit it down before approving/);

  const photo = render(createElement(PublicationReview, { campaignId: "social", publication: { ...tweet, platform: "instagram", target: null } }));
  assert.match(photo, /aria-label="Preview on Instagram"[^]*Instagram posts need an image/);

  const article = render(createElement(PublicationReview, { campaignId: "social", publication: {
    ...publication("g1", "pending_approval", "## Setup\n\nRun it **locally**."), platform: "ghost", content: { title: "Local LLM slides", text: "## Setup\n\nRun it **locally**.", media: [] } } }));
  assert.match(article, /aria-label="Preview as a blog article"[^]*<h3>Local LLM slides<\/h3>[^]*<strong>locally<\/strong>/, "a blog renders its Markdown");
});

test("lists blocked tasks above the drafts with their offered answers and own instructions, never a bare Continue", (t) => {
  const { ApprovalQueue } = loadQueue(t);
  const blockedTask = (id: string, campaign: { id: string; name: string } | undefined, options: string[]) => ({
    board: "campaign-launch", boardName: "Launch week", id, title: `Pick for ${id}`, assignee: "launch__writer",
    reason: "Which logo should the launch post use?", comments: [], createdAt: 1, ...(campaign && { campaign }),
    block: { event: 4, options },
  });
  const launch = { id: "launch", name: "Product Launch" };
  const blocked = { items: [blockedTask("t1", launch, ["Use the blue logo", "Use the green logo"]), blockedTask("t2", undefined, [])], more: 1 };
  const html = render(createElement(ApprovalQueue, { groups: [], blocked, focusTask: "campaign-launch/t1" }));
  assert.match(html, /3 blocked tasks are waiting for you/);
  assert.match(html, /<h2 id="approval-group-blocked">Blocked tasks<span>3<\/span><\/h2>/, "blocked tasks list like the drafts");
  assert.match(html, /aria-current="true"[^>]*>[^]*?Pick for t1/, "the linked task is the open one");
  assert.match(html, /Pick for t2/);
  assert.match(html, /role="group" aria-label="Answers the task offers">[^]*?>Use the blue logo<\/button>[^]*?>Use the green logo<\/button>/);
  assert.match(html, />Send and continue<\/button>/);
  assert.doesNotMatch(html, />Continue<\/button>/, "a blocked task continues only with an answer");
  assert.doesNotMatch(html, /Unblock/, "the person continues a task; they don't unblock it");
  assert.match(html, /class="aq-card-sub"><span>Product Launch<\/span>/, "the open task's campaign");
  const board = render(createElement(ApprovalQueue, { groups: [], blocked, focusTask: "campaign-launch/t2" }));
  assert.match(board, /class="aq-card-sub"><span>Launch week<\/span>/, "its board when no campaign owns it");
  assert.doesNotMatch(html, /No drafts yet/, "blocked tasks are something to do");

  const filtered = render(createElement(ApprovalQueue, { groups: [], blocked, campaign: "other" }));
  assert.match(filtered, /Pick for t1/, "a campaign the queue doesn't list shows every blocked task");
});
