/** Verifies the calendar: each publication a mark coloured by where it stands, by month, week or list, and the open one beside the days. */

import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";
import { test } from "node:test";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  calendarChannels, calendarState, dayHeading, earlierCount, itemHeadline, itemWhere, listDays, statusTag,
} from "../app/(console)/(workspace)/calendar/calendar-items";
import { calendarGrid, weekGrid } from "../app/(console)/(workspace)/calendar/calendar-range";
import type { CalendarPublication, CampaignPublication } from "../lib/server/agent-publications";

// The panel's server actions need a request, and these tests render without one.
const require = createRequire(import.meta.url);
for (const [path, exports] of Object.entries<Record<string, unknown>>({
  "../app/actions/workspace.ts": { updateCampaignPublicationAction: async () => ({}) },
  "../app/actions/tasks.ts": { answerBlockedTask: async () => ({}), operateTask: async () => ({}) },
  "../app/actions/chat.ts": { sendChatMessage: async () => ({ ok: true }) },
})) {
  const resolved = require.resolve(path);
  const stub = new Module(resolved);
  stub.exports = exports;
  stub.loaded = true;
  require.cache[resolved] = stub;
}
const { CalendarView, calendarHref } = require("../app/(console)/(workspace)/calendar/calendar-view.tsx") as
  typeof import("../app/(console)/(workspace)/calendar/calendar-view");

function render(element: ReactElement) {
  const noop = () => {};
  return renderToStaticMarkup(createElement(AppRouterContext.Provider, {
    value: { back: noop, forward: noop, refresh: noop, push: noop, replace: noop, prefetch: noop, bfcacheId: "test" },
  }, element));
}

function item(id: string, status: CalendarPublication["status"], at: string | null, extra: Partial<CalendarPublication> = {}): CalendarPublication {
  return {
    campaignId: "launch", campaignName: "Product Launch", id, revision: 1, status, kind: "post", platform: "x", account: "Presenton",
    title: "", excerpt: `Post ${id}`, mediaCount: 0, approvalSource: null, url: "", error: "", scheduledAt: at, scheduleVersion: 1,
    scheduleEditable: status !== "published", at, basis: at ? (status === "published" ? "published" : "scheduled") : "unscheduled", ...extra,
  };
}

function publication(id: string, status: CampaignPublication["status"], text: string, extra: Partial<CampaignPublication> = {}): CampaignPublication {
  return {
    id, revision: 1, status, platform: "x", kind: "post", awaitingPublisher: false, createdAt: "2035-01-01T08:00:00+00:00",
    account: { id: "acct-1", displayName: "Presenton", handle: "presentonai", avatar: "" }, accountChoice: null, accountOptions: [],
    content: { text, media: [] }, target: null, approval: null, result: null, answers: null, rationale: "", checks: [], author: "launch__writer",
    scheduledAt: "2035-01-10T03:45:00+00:00", scheduleVersion: 1, scheduleEditable: true, scheduledHold: false, canPostNow: false, ...extra,
  };
}

const publications = [
  item("p1", "pending_approval", "2035-01-10T03:45:00+00:00"),
  item("p2", "approved", "2035-01-10T05:00:00+00:00", { platform: "reddit", title: "Self-hosted alternative to Gamma?" }),
  item("p3", "failed", "2035-01-10T06:00:00+00:00"),
  item("p4", "published", "2035-01-10T07:00:00+00:00", { platform: "listmonk", title: "Issue 07" }),
  item("p5", "published", "2035-01-02T10:00:00+00:00", { platform: "listmonk", title: "Issue 06" }),
  item("p6", "approved", null, { title: "No time yet" }),
];
const campaigns = [{ id: "launch", name: "Product Launch" }, { id: "news", name: "Newsletter" }];
const calendar = { publications, skipped: 0, truncated: false, unavailableCampaigns: [] };
const base = { month: "2035-01", week: "2035-01-07", campaigns, calendar, current: { month: "2035-01", week: "2035-01-07" } };

test("colours each publication by where it stands, and names it in plain words", () => {
  assert.deepEqual((["draft", "pending_approval", "approved", "publishing", "published", "failed"] as const).map((status) => calendarState({ status })),
    ["scheduled", "waiting", "scheduled", "scheduled", "posted", "hold"]);
  assert.deepEqual([
    statusTag({ status: "draft", at: null }), statusTag({ status: "publishing", at: "x" }), statusTag({ status: "approved", at: null }),
    statusTag({ status: "approved", at: "x" }), statusTag({ status: "pending_approval", at: "x" }), statusTag({ status: "failed", at: "x" }),
  ], ["Draft", "Going out", "Approved", "Scheduled", "Waiting for you", "On hold"]);
  assert.equal(itemHeadline({ title: "", excerpt: "\n  First line\nSecond", kind: "post" }), "First line");
  assert.equal(itemHeadline({ title: "", excerpt: "", kind: "directory-listing" }), "Directory listing");
  assert.equal(itemHeadline({ title: "x".repeat(120), excerpt: "", kind: "post" }).length, 90);
  assert.equal(itemWhere({ platform: "reddit", kind: "post", account: "r/selfhosted" }), "Reddit · r/selfhosted");
  assert.equal(itemWhere({ platform: "listmonk", kind: "post", account: "Presentation Pulse" }), "Newsletter · Presentation Pulse · via Listmonk");
  assert.equal(itemWhere({ platform: "listmonk", kind: "post", account: "Presentation Pulse" }, ""), "Newsletter · via Listmonk");
  assert.equal(itemWhere({ platform: "", kind: "post", account: "" }), "No destination yet");
  assert.deepEqual(calendarChannels(publications).map(([id, { count }]) => [id, count]), [["x", 3], ["email", 2], ["reddit", 1]],
    "channels come most first, a newsletter's platform under one channel");
});

test("the list opens on what comes next: days before today fold away, and each day says when it is", () => {
  assert.equal(dayHeading("2035-01-10", "2035-01-10"), "Today · Wed 10 Jan");
  assert.equal(dayHeading("2035-01-11", "2035-01-10"), "Tomorrow · Thu 11 Jan");
  assert.equal(dayHeading("2035-01-31", "2035-01-30"), "Tomorrow · Wed 31 Jan");
  assert.equal(dayHeading("2035-01-12", null), "Fri 12 Jan");
  const dayOf = (at: string) => at.slice(0, 10);
  const today = listDays(publications, dayOf, "2035-01", "2035-01-10");
  assert.deepEqual(today.earlier.map(({ id }) => id), ["p5"]);
  assert.equal(earlierCount(today.earlier), "1 posted");
  assert.deepEqual(today.days.map(({ day, items }) => [day, items.map(({ id }) => id)]), [["2035-01-10", ["p1", "p2", "p3", "p4"]]]);
  const past = listDays(publications, dayOf, "2035-01", "2035-03-01");
  assert.deepEqual(past.earlier, [], "a month that's over lists every day");
  assert.deepEqual(past.days.map(({ day }) => day), ["2035-01-02", "2035-01-10"]);
  assert.equal(earlierCount([publications[0], publications[4]]), "2 items");
});

test("draws the month as the design does: marks by state, a legend, filters, and room for more", () => {
  const busy = [...publications, item("p7", "approved", "2035-01-10T09:00:00+00:00"), item("p8", "approved", "2035-01-10T10:00:00+00:00")];
  const html = render(createElement(CalendarView, { ...base, layout: "month", days: calendarGrid("2035-01").days,
    calendar: { ...calendar, publications: busy } }));
  assert.match(html, /<h1>Calendar<\/h1><p>Everything that goes out, on the day it goes live\. Times in UTC\.<\/p>/);
  assert.match(html, /aria-label="Previous month" href="\/calendar\?month=2034-12">[^]*?<strong>January 2035<\/strong>[^]*?href="\/calendar\?month=2035-02"/);
  assert.match(html, /<a aria-current="page" href="\/calendar\?month=2035-01">[^]*?Month<\/a>/);
  assert.match(html, /href="\/calendar\?view=week&amp;week=2034-12-31">[^]*?Week<\/a>/, "the week of the month's first day");
  assert.match(html, /href="\/calendar\?view=list&amp;month=2035-01">[^]*?List<\/a>/);
  assert.match(html, /<option value="all" selected="">All campaigns<\/option><option value="launch">Product Launch<\/option>/);
  assert.match(html, /aria-label="Channel"><button type="button" class="ap-ch on" aria-pressed="true">All<\/button>[^]*?>X<\/button>[^]*?>Newsletter<\/button>[^]*?>Reddit<\/button>/);
  assert.match(html, /<i data-state="scheduled"><\/i>Scheduled<\/span><span><i data-state="waiting"><\/i>Waiting for you<\/span><span><i data-state="hold"><\/i>On hold<\/span><span><i data-state="posted"><\/i>Posted/);
  assert.equal(html.match(/class="cal-mo-w"/g)?.length, 5, "a trailing week of only February is left out");
  assert.match(html, /<button type="button" class="cal-ch" data-state="waiting" aria-pressed="false" title="03:45 · X · Post p1 · Waiting for you"/);
  assert.match(html, /data-state="posted"[^>]*title="10:00 · Listmonk · Issue 06 · Posted"/);
  assert.equal(html.match(/<span class="cal-dn">10<\/span><div class="cal-chs">(.*?)<\/div><a/)?.[1].match(/class="cal-ch"/g)?.length, 2,
    "a full day shows two marks and a link to the rest");
  assert.match(html, /<a class="cal-more" href="\/calendar\?view=week&amp;week=2035-01-07">\+4 more<\/a>/);
  assert.match(html, /No release time yet<\/span><em>1<\/em>[^]*?<strong>No time yet<\/strong>/, "one with no release time waits below the days");
  assert.doesNotMatch(html, /class="cal-p"/, "nothing is open");
});

test("a week shows every publication of each day; the list shows them by day with where each goes", () => {
  const week = render(createElement(CalendarView, { ...base, layout: "week", days: weekGrid("2035-01-07").days }));
  assert.match(week, /<strong>7 – 13 Jan 2035<\/strong>/);
  assert.match(week, /aria-label="Previous week" href="\/calendar\?view=week&amp;week=2034-12-31"/);
  assert.match(week, /data-state="hold"[^>]*><span class="cal-wc-r"><img[^>]*><svg[^]*?lucide-circle-pause[^]*?<\/svg>06:00<\/span>/,
    "a publication on hold carries a pause mark");
  assert.equal(week.match(/class="cal-wd"/g)?.length, 7);
  assert.equal(week.match(/class="cal-wc"/g)?.length, 4, "the four on the 10th");
  assert.match(week, /<span class="cal-wc-t">Self-hosted alternative to Gamma\?<\/span>/);

  const list = render(createElement(CalendarView, { ...base, layout: "list", days: calendarGrid("2035-01").days }));
  assert.match(list, /<h3 class="cal-ls-h"><span>Tue 2 Jan<\/span><em>1 item<\/em><\/h3>/);
  assert.match(list, /<h3 class="cal-ls-h"><span>Wed 10 Jan<\/span><em>4 items<\/em><\/h3>/);
  assert.match(list, /<span class="cal-lt">05:00<\/span><span class="cal-ll">[^]*?<strong>Self-hosted alternative to Gamma\?<\/strong><span>Product Launch · Reddit · Presenton<\/span><\/span><span class="cal-lp" data-state="scheduled"><span>Scheduled<\/span>/);
  assert.match(list, /<span class="cal-lp" data-state="waiting"><span>Waiting<\/span>/);
  assert.match(list, /<span class="cal-lt">—<\/span>[^]*?<strong>No time yet<\/strong>/, "and the ones with no time last");
  assert.equal(calendarHref({ layout: "list", month: "2035-01", week: "2035-01-07", campaign: "launch", item: "launch/p1" }),
    "/calendar?view=list&month=2035-01&campaign=launch&item=launch%2Fp1");
});

test("opens a publication beside the days, as its platform shows it, with what the reviewer can do", () => {
  const days = calendarGrid("2035-01").days;
  const loading = render(createElement(CalendarView, { ...base, layout: "month", days, opened: { key: "launch/p1" } }));
  assert.match(loading, /<div class="cal-g" data-panel="true">/);
  assert.match(loading, /<span class="cal-st" data-state="waiting">Waiting for you<\/span>[^]*?<h2 id="[^"]+">Post p1<\/h2>/,
    "what the calendar knows shows at once");
  assert.match(loading, /aria-busy="true"><span aria-hidden="true"><\/span>Loading the preview…/);
  assert.match(loading, /class="cal-ch" data-state="waiting" aria-pressed="true"/, "its mark is ringed");

  const draft = publication("p1", "pending_approval", "Presenton turns docs into decks you can edit.");
  const open = render(createElement(CalendarView, { ...base, layout: "month", days,
    opened: { key: "launch/p1", entry: { campaignId: "launch", campaignName: "Product Launch", publication: draft } } }));
  assert.match(open, /<h2 id="[^"]+">Presenton turns docs into decks you can edit\.<\/h2>/);
  assert.match(open, /<dt>Campaign<\/dt><dd>Product Launch<\/dd><dt>Where<\/dt><dd><img[^>]*>X · Presenton<\/dd><dt>Goes live<\/dt><dd><time dateTime="2035-01-10T03:45:00\+00:00">Wed 10 Jan, 03:45<\/time><\/dd><dt>By<\/dt><dd>Writer<\/dd>/);
  assert.match(open, /<div class="ap-look"><article class="np np-mb" data-app="x" aria-label="Preview on X">/, "the post as X shows it, in its well");
  assert.match(open, /href="\/campaigns\/launch\/drafts\/p1\?from=calendar"[^>]*>[^]*?Edit<\/a>/, "and Edit comes back here");
  assert.match(open, /<div class="ap-time"><button type="button" class="qb" disabled="">Change time<\/button><\/div>/,
    "the time shows once, above, with the button to change it below");
  assert.match(open, />Ask for changes<\/button>/);
  assert.match(open, /<button type="button" class="cb pri q-cush">[^]*?Approve<\/button>/);
  assert.match(open, /Technical details<\/summary><pre>Publication p1, revision 1\nCampaign launch\nStatus pending_approval/);

  const posted = render(createElement(CalendarView, { ...base, layout: "list", days, opened: { key: "launch/p4", entry: { campaignId: "launch",
    campaignName: "Product Launch", publication: publication("p4", "published", "Issue 07", { platform: "listmonk", kind: "post",
      approval: { approvedBy: "u1", approvedAt: "2035-01-09T10:00:00+00:00", source: "human" },
      result: { providerId: "1", url: "https://example.com/issue-07", publishedAt: "2035-01-10T07:00:00+00:00" } }) } } }));
  assert.match(posted, /<span class="cal-st" data-state="posted"><svg[^]*?<\/svg>Posted<\/span>/);
  assert.match(posted, /<dt>Went live<\/dt>/);
  assert.match(posted, /<dt>By<\/dt><dd>Writer, approved by a reviewer<\/dd>/);
  assert.match(posted, /<dt>Where<\/dt><dd><img[^>]*>Newsletter · Presenton · via Listmonk<\/dd>/, "a newsletter by its channel, then its service");
  assert.match(posted, /<p class="cal-p-links"><a class="cb wh q-cush" href="https:\/\/example.com\/issue-07" target="_blank" rel="noreferrer">[^]*?View on Listmonk<\/a><a class="qb" href="\/campaigns\/launch\?view=analytics">See it in Results<\/a><\/p>/);
  assert.doesNotMatch(posted, /It went out on/, "no sentence repeats what the pill says");
  assert.doesNotMatch(posted, />Approve/, "what went out has nothing to approve");

  const held = render(createElement(CalendarView, { ...base, layout: "month", days, opened: { key: "launch/p3", entry: { campaignId: "launch",
    campaignName: "Product Launch", publication: publication("p3", "failed", "Our launch is live", {
      deliveryIssue: { error: "X signed us out.", nextStep: "reconnect" } }) } } }));
  assert.match(held, /<span class="cal-st" data-state="hold"><svg[^]*?<\/svg>On hold<\/span>/);
  assert.match(held, /<div class="hold-note" role="status"><svg[^]*?<\/svg><div><strong>[^<]+<\/strong><span>X signed us out\./,
    "the problem shows as one box under the panel's own title");
  assert.doesNotMatch(held, /class="q-h"/, "with no second title");
  assert.match(held, /placeholder="Tell the team lead what to do with it"/);

  const gone = render(createElement(CalendarView, { ...base, layout: "month", days, opened: { key: "launch/zz", error: "This publication isn’t there any more." } }));
  assert.match(gone, /<p class="ds-problem" role="alert">This publication isn’t there any more\.<\/p>/);
});

test("a video plays: the live one once it's on YouTube, else the uploaded file", async () => {
  const { youTubeId } = await import("../components/native/video");
  assert.deepEqual(["https://www.youtube.com/watch?v=dQw4w9WgXcQ", "https://youtu.be/dQw4w9WgXcQ?t=3", "https://youtube.com/shorts/dQw4w9WgXcQ",
    "https://example.com/watch?v=dQw4w9WgXcQ", "not a link", undefined].map(youTubeId), ["dQw4w9WgXcQ", "dQw4w9WgXcQ", "dQw4w9WgXcQ", "", "", ""]);
  const days = calendarGrid("2035-01").days;
  const video = (status: CampaignPublication["status"], url: string) => render(createElement(CalendarView, { ...base, layout: "month", days,
    opened: { key: "launch/v1", entry: { campaignId: "launch", campaignName: "Product Launch", publication: publication("v1", status, "Turn a deck into your brand", {
      platform: "youtube", content: { text: "Turn a deck into your brand", title: "Presenton Cloud", media: [
        { assetId: "a1", kind: "video", url: "https://files.example.com/v1.mp4", alt: "" }] },
      result: url ? { providerId: "1", url, publishedAt: "2035-01-10T07:00:00+00:00" } : null }) } } }));
  assert.match(video("published", "https://www.youtube.com/watch?v=dQw4w9WgXcQ"),
    /<div class="np-yt-player"><iframe src="https:\/\/www.youtube-nocookie.com\/embed\/dQw4w9WgXcQ" title="Presenton Cloud"/);
  assert.match(video("pending_approval", ""), /<div class="np-yt-player"><video src="https:\/\/files.example.com\/v1.mp4" controls="" preload="metadata"/);
});
