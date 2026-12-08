/** Verifies that the approvals queue lists posts beside a review pane that renders Markdown copy. */

import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";
import { test } from "node:test";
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

function publication(id: string, status: CampaignPublication["status"], text: string): CampaignPublication {
  return {
    id, revision: 2, status, platform: "linkedin", kind: "post", awaitingPublisher: false,
    account: { id: "acct-1", displayName: "Retail Co", handle: "", avatar: "" }, accountChoice: null, accountOptions: [],
    content: { text, media: [] }, target: null, approval: null, result: null,
    scheduledAt: null, scheduleVersion: 0, scheduleEditable: false, scheduledHold: false, canPostNow: false,
  };
}

test("shows pending posts first with the full Markdown copy and the approval action in the review pane", (t) => {
  const require = createRequire(import.meta.url);
  const actionsPath = require.resolve("../app/actions/workspace.ts");
  const queuePath = require.resolve("../app/(console)/(workspace)/approvals/approval-queue.tsx");
  const original = require.cache[actionsPath];
  const actions = new Module(actionsPath);
  actions.exports = { updateCampaignPublicationAction: async () => ({}) };
  actions.loaded = true;
  require.cache[actionsPath] = actions;
  t.after(() => {
    if (original) require.cache[actionsPath] = original;
    else delete require.cache[actionsPath];
    delete require.cache[queuePath];
  });
  const { ApprovalQueue } = require(queuePath) as typeof import("../app/(console)/(workspace)/approvals/approval-queue");
  const html = render(createElement(ApprovalQueue, {
    selected: false,
    groups: [{ id: "seo", name: "Retail search", skipped: 0, items: [
      publication("p1", "published", "Already live"),
      { ...publication("p2", "pending_approval", "**Launch day**\n\n- Free shipping\n- New arrivals"),
        scheduledAt: "2035-01-01T09:30:00+00:00", scheduleVersion: 1, scheduleEditable: true, canPostNow: true },
    ] }],
  }));
  assert.match(html, /aria-pressed="true">Needs approval <span>1<\/span>/);
  assert.doesNotMatch(html, /Already live/);
  assert.match(html, /<span class="approval-list-preview">Launch day Free shipping New arrivals<\/span>/);
  assert.match(html, /<strong>Launch day<\/strong>/);
  assert.match(html, /<li>Free shipping<\/li>/);
  assert.match(html, /Approve and schedule/);
  assert.match(html, />Post now</);
  assert.match(html, /Release time .*2035-01-01/);
  assert.match(html, /aria-pressed="false">Exact text/);
  assert.match(html, /class="ds-cushion publication-edit" type="button"><svg[^]*?<\/svg>Edit<\/button>/, "a pending post can be reworded");

  const { PublicationReview } = require(queuePath) as typeof import("../app/(console)/(workspace)/approvals/approval-queue");
  const wordpress = publication("wp", "published", "Exact body");
  const review = render(createElement(PublicationReview, {
    campaignId: "seo", publication: { ...wordpress, platform: "wordpress",
      content: { ...wordpress.content, title: "Our new launch" },
      target: { providerId: "deployment-id", url: "http://blog.local/", author: "", text: "" },
      result: { providerId: "42", url: "http://blog.local/?p=42" },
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
  assert.doesNotMatch(listing, /publication-edit/, "a listing comes from the brand answers, not an edit");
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
  const require = createRequire(import.meta.url);
  const actionsPath = require.resolve("../app/actions/workspace.ts");
  const queuePath = require.resolve("../app/(console)/(workspace)/approvals/approval-queue.tsx");
  const original = require.cache[actionsPath];
  const actions = new Module(actionsPath);
  actions.exports = { updateCampaignPublicationAction: async () => ({}) };
  actions.loaded = true;
  require.cache[actionsPath] = actions;
  t.after(() => {
    if (original) require.cache[actionsPath] = original;
    else delete require.cache[actionsPath];
    delete require.cache[queuePath];
  });
  const { ApprovalQueue, PublicationReview } = require(queuePath) as typeof import("../app/(console)/(workspace)/approvals/approval-queue");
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
    selected: false, groups: [{ id: "seo", name: "Listings", skipped: 0, items: [asking, solving] }] }));
  assert.match(queue, /aria-pressed="true">Needs approval <span>2<\/span>/);
});

test("asks the reviewer to choose a connected account when none matches the brand", (t) => {
  const require = createRequire(import.meta.url);
  const actionsPath = require.resolve("../app/actions/workspace.ts");
  const queuePath = require.resolve("../app/(console)/(workspace)/approvals/approval-queue.tsx");
  const original = require.cache[actionsPath];
  const actions = new Module(actionsPath);
  actions.exports = { updateCampaignPublicationAction: async () => ({}) };
  actions.loaded = true;
  require.cache[actionsPath] = actions;
  t.after(() => {
    if (original) require.cache[actionsPath] = original;
    else delete require.cache[actionsPath];
    delete require.cache[queuePath];
  });
  const { PublicationReview } = require(queuePath) as typeof import("../app/(console)/(workspace)/approvals/approval-queue");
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
