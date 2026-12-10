/** Reads the workspace publication calendar and moves a draft's release time. */

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  calendarGrid, layoutParam, monthParam, openedParam, shiftMonth, shiftWeek, weekGrid, weekParam,
} from "../app/(console)/(workspace)/calendar/calendar-range";
import { changeCampaignPublicationSchedule, loadPublicationCalendar } from "../lib/server/agent-publications";

test("calendar grid covers six weeks of the month plus a day either side", () => {
  const grid = calendarGrid("2035-01");
  assert.equal(grid.days.length, 42);
  assert.equal(grid.days[0], "2034-12-31");
  assert.ok(grid.days.includes("2035-01-31"));
  assert.equal(grid.start, "2034-12-30T00:00:00.000Z");
  assert.equal(grid.end, "2035-02-12T00:00:00.000Z");
  assert.equal(shiftMonth("2035-01", -1), "2034-12");
  assert.equal(shiftMonth("2035-12", 1), "2036-01");
  assert.equal(monthParam("2035-13", new Date("2035-03-04T00:00:00Z")), "2035-03");
});

test("a week runs Sunday to Saturday, and the address names the layout and the publication open", () => {
  const now = new Date("2035-01-10T23:00:00Z");
  assert.equal(weekParam("2035-01-10", now), "2035-01-07", "a day's week starts on the Sunday before it");
  assert.equal(weekParam("2035-02-30", now), "2035-01-07", "a day that doesn't exist falls back to this week");
  assert.equal(weekParam(undefined, new Date("2035-01-07T05:00:00Z")), "2035-01-07");
  assert.equal(shiftWeek("2035-01-07", 1), "2035-01-14");
  assert.equal(shiftWeek("2035-01-07", -1), "2034-12-31");
  const week = weekGrid("2035-01-07");
  assert.deepEqual([week.days[0], week.days[6], week.days.length], ["2035-01-07", "2035-01-13", 7]);
  assert.equal(week.start, "2035-01-06T00:00:00.000Z");
  assert.equal(week.end, "2035-01-15T00:00:00.000Z");
  assert.deepEqual(["week", "list", "month", "agenda", undefined].map((value) => layoutParam(value)), ["week", "list", "month", "month", "month"]);
  assert.deepEqual(openedParam("launch/abc"), { campaignId: "launch", publicationId: "abc" });
  assert.deepEqual(["launch", "launch/", "a/b/c", undefined].map(openedParam), [undefined, undefined, undefined, undefined]);
});

test("loads calendar publications and reschedules a draft", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "oma-calendar-"));
  const socket = join(directory, "workspace.sock");
  const original = process.env.OMA_WORKSPACE_SOCKET;
  const id = "a".repeat(32);
  const base = {
    campaign_id: "demo", campaign_name: "Demo", revision: 1, kind: "post", platform: "x", task_id: null,
    account: { id: "acct", name: "Demo brand" }, title: null, excerpt: "Hello", media_count: 0, approval_source: null,
    url: null, error: null, schedule_version: 1, schedule_editable: true, created_at: "t", updated_at: "t",
  };
  const calls: Array<{ method?: string; path?: string; body?: unknown }> = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    calls.push({ method: request.method, path: request.url, ...(body && { body: JSON.parse(body) }) });
    if (request.method === "GET") {
      response.end(JSON.stringify({ start: "s", end: "e", truncated: false, unavailable_campaigns: [], publications: [
        { ...base, id, status: "pending_approval", scheduled_at: "2035-01-10T03:45:00+00:00",
          calendar_at: "2035-01-10T03:45:00+00:00", calendar_basis: "scheduled" },
        { ...base, id: "b".repeat(32), status: "draft", platform: null, account: null, scheduled_at: null,
          calendar_at: null, calendar_basis: "unscheduled" },
        { ...base, id: "c".repeat(32), status: "published", url: "https://x.com/demo/1", approval_source: "human",
          scheduled_at: null, calendar_at: "2035-01-02T10:00:00.123456+00:00", calendar_basis: "published" },
        { ...base, id: "not-an-id" },
      ] }));
      return;
    }
    const payload = JSON.parse(body);
    response.end(JSON.stringify({ id: "b".repeat(32), revision: 1, status: "draft", scheduled_at: payload.scheduled_at,
      schedule_version: payload.schedule_version + 1, kind: "post", content: { text: "Hello" } }));
  });
  t.after(async () => {
    if (original === undefined) delete process.env.OMA_WORKSPACE_SOCKET;
    else process.env.OMA_WORKSPACE_SOCKET = original;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(socket, resolve));
  process.env.OMA_WORKSPACE_SOCKET = socket;

  const calendar = await loadPublicationCalendar({ start: "2034-12-29T00:00:00.000Z", end: "2035-02-11T00:00:00.000Z", campaign: "demo" });
  assert.equal(calendar.skipped, 1);
  const [scheduled, draft, published] = calendar.publications;
  assert.equal(scheduled.at, "2035-01-10T03:45:00+00:00");
  assert.equal(scheduled.account, "Demo brand");
  assert.equal(draft.basis, "unscheduled");
  assert.equal(draft.platform, "");
  assert.equal(published.url, "https://x.com/demo/1");
  assert.equal(calls[0].path, "/workspace/calendar?start=2034-12-29T00%3A00%3A00.000Z&end=2035-02-11T00%3A00%3A00.000Z&campaign=demo");
  await assert.rejects(loadPublicationCalendar({ start: "yesterday", end: "today" }), /valid calendar range/);

  const moved = await changeCampaignPublicationSchedule("demo", "b".repeat(32),
    { revision: 1, schedule_version: 1, status: "draft", scheduled_at: "2035-01-20T10:00:00Z" });
  assert.equal(moved.schedule_version, 2);
  assert.deepEqual(calls.at(-1), { method: "POST", path: `/workspace/campaigns/demo/publications/${"b".repeat(32)}/schedule`,
    body: { revision: 1, schedule_version: 1, status: "draft", scheduled_at: "2035-01-20T10:00:00Z" } });
  await assert.rejects(changeCampaignPublicationSchedule("demo", "b".repeat(32),
    { revision: 1, schedule_version: 1, status: "published", scheduled_at: "2035-01-20T10:00:00Z" }), /valid release time/);
});
