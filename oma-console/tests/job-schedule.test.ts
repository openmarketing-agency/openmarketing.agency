/** Verifies schedule descriptions and the editor's handling of presets, native expressions, and local times. */

import assert from "node:assert/strict";
import { test } from "node:test";

import { describeSchedule, isOneTimeSchedule, localScheduleInput, readScheduleDraft, scheduleFromDraft } from "../lib/job-schedule";

test("describes common cron schedules", () => {
  const cases: [string, string][] = [
    ["41 15 * * 4", "Every Thursday at 15:41"],
    ["0 9 * * 1-5", "Weekdays at 09:00"],
    ["30 10 * * sat,SUN", "Weekends at 10:30"],
    ["0 9 * * 1,4", "Mondays and Thursdays at 09:00"],
    ["0 9 * * 0-7", "Every day at 09:00"],
    ["0 9 * * 7", "Every Sunday at 09:00"],
    ["5 8 * * *", "Every day at 08:05"],
    ["0 9,17 * * *", "Every day at 09:00 and 17:00"],
    ["0 9 1 * *", "Monthly on the 1st at 09:00"],
    ["0 9 1,15 * *", "Monthly on the 1st and 15th at 09:00"],
    ["0 9 22 jan *", "On the 22nd in January at 09:00"],
    ["0 9 * 3-4 1", "Every Monday in March and April at 09:00"],
    ["*/15 * * * *", "Every 15 minutes"],
    ["* * * * *", "Every minute"],
    ["0 * * * *", "Every hour"],
    ["41 * * * *", "Every hour at :41"],
    ["0 */6 * * *", "Every 6 hours"],
    ["15 */2 * * 1-5", "Every 2 hours at :15, weekdays"],
  ];
  for (const [schedule, expected] of cases) assert.equal(describeSchedule(schedule), expected, schedule);
});

test("keeps schedules it cannot describe exactly", () => {
  for (const schedule of [
    "every 30m", "2026-12-01T09:00:00Z", "0 9 1 * 1", "*/15 9 * * *", "5/15 * * * *",
    "0 9 * * 8", "61 9 * * *", "0 9 * * mon-fri/2", "0 9 * * * *", "",
  ]) assert.equal(describeSchedule(schedule), schedule, schedule);
});

test("maps calendar times and elapsed durations to presets", () => {
  const examples = [
    ["05 9 * * *", "daily", "5 9 * * *"],
    ["30 14 * * MON-FRI,SUN,7", "weekly", "30 14 * * 0,1,2,3,4,5"],
    ["0 9 31 * *", "monthly", "0 9 31 * *"],
    ["2 hours", "interval", "every 2h"],
    ["EVERY DAY", "interval", "every 1d"],
    ["In 5 minutes", "delay", "in 5m"],
    ["2027-12-01T11:30:45+05:45", "once", "2027-12-01T11:30:45+05:45"],
    ["2027-12-01T05:45:45.000Z", "once", "2027-12-01T05:45:45.000Z"],
  ];
  for (const [stored, kind, expression] of examples) {
    const draft = readScheduleDraft(stored);
    assert.equal(draft.kind, kind, stored);
    assert.equal(scheduleFromDraft(draft), expression, stored);
  }
  assert.equal(scheduleFromDraft({ kind: "weekly", time: "09:00", days: [] }), "");
  assert.equal(scheduleFromDraft({ kind: "interval", amount: "0", unit: "m" }), "");
  assert.equal(scheduleFromDraft({ kind: "interval", amount: "1e2", unit: "m" }), "every 100m");
  assert.deepEqual(readScheduleDraft("2027-12-01T11:30:45", "Asia/Kathmandu"), { kind: "once", original: "2027-12-01T11:30:45" });
});

test("preserves expressions that the preset fields cannot represent", () => {
  for (const stored of ["0 9 1 * 1", "0 9 * NOV MON 30 2027", "weekdays at noon", "2027-11-07T01:30:00", "2027-11-07T05:30:00.01Z"]) {
    const draft = readScheduleDraft(stored);
    assert.equal(draft.kind, "custom", stored);
    assert.equal(scheduleFromDraft(draft), stored);
  }
  for (const schedule of ["in 2h", "2027-11-07T01:30:00", "2027-11-07T05:30:00.01Z"]) {
    assert.equal(isOneTimeSchedule(readScheduleDraft(schedule)), true, schedule);
  }
  assert.equal(isOneTimeSchedule(readScheduleDraft("every 2h")), false);
});

test("preserves an existing instant in a repeated hour and submits new wall times for runtime DST validation", () => {
  const zone = "America/New_York";
  const original = "2027-11-07T01:30:00-05:00";
  assert.equal(localScheduleInput(original, zone), "2027-11-07T01:30:00");
  assert.equal(localScheduleInput(original, "Asia/Kathmandu"), "2027-11-07T12:15:00");
  assert.equal(scheduleFromDraft({ kind: "once", original, localTime: "2027-11-07T01:30" }, zone), original);
  assert.equal(scheduleFromDraft({ kind: "once", original, localTime: "2027-11-07T02:01:30" }, zone), "2027-11-07T02:01:30");
  assert.equal(scheduleFromDraft({ kind: "once", localTime: "2027-03-14T02:30" }, zone), "2027-03-14T02:30:00");
  assert.equal(scheduleFromDraft({ kind: "once", localTime: "2027-02-30T02:30" }, zone), "");
});
