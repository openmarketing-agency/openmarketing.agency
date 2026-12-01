/** Edits common campaign job schedules with calendar and interval presets, while keeping native expressions editable. */

"use client";

import { useId, useState, useSyncExternalStore } from "react";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import {
  isOneTimeSchedule, localScheduleInput, readScheduleDraft, scheduleFromDraft, scheduleUnits, scheduleWeekdays,
  type ScheduleDraft,
} from "@/lib/job-schedule";

const scheduleOptions: { kind: ScheduleDraft["kind"]; label: string }[] = [
  { kind: "daily", label: "Daily" },
  { kind: "weekly", label: "Weekly" },
  { kind: "monthly", label: "Monthly" },
  { kind: "interval", label: "Fixed interval" },
  { kind: "once", label: "One time at a date and time" },
  { kind: "delay", label: "One time after a delay" },
  { kind: "custom", label: "Custom schedule" },
];

const subscribe = () => () => {};
const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const serverZone = () => null;
const labelClass = "grid min-w-0 gap-1.5 text-sm font-medium";
const helpClass = "text-sm text-muted-foreground";
const localTimeError = "Choose a valid date and time.";

function changeKind(kind: ScheduleDraft["kind"], current: ScheduleDraft, schedule: string): ScheduleDraft {
  const time = "time" in current ? current.time : "09:00";
  switch (kind) {
    case "daily": return { kind, time };
    case "weekly": return { kind, time, days: [1] };
    case "monthly": return { kind, time, date: "1" };
    case "interval":
    case "delay": return { kind, amount: "amount" in current ? current.amount : "30", unit: "unit" in current ? current.unit : "m" };
    case "once": return { kind };
    case "custom": return { kind, expression: schedule };
  }
}

/** Provides schedule, timezone, and repeat form fields. Mount a fresh instance for each job being edited. */
export function CampaignJobScheduleFields({ job, disabled }: {
  job: { schedule: string; timezone?: string; repeat?: number };
  disabled?: boolean;
}) {
  const id = useId();
  const zone = useSyncExternalStore(subscribe, browserZone, serverZone);
  const [initial] = useState(() => readScheduleDraft(job.schedule, job.timezone));
  const [draft, setDraft] = useState(initial);
  const [timezone, setTimezone] = useState(job.timezone ?? "");
  const [repeat, setRepeat] = useState(job.repeat?.toString() ?? "");

  const effectiveZone = timezone.trim() || zone || "";
  const zoneChanged = timezone.trim() !== (job.timezone ?? "").trim();
  const scheduleDraft = draft.kind === "once" && zoneChanged && draft.localTime !== undefined ? { ...draft, original: undefined } : draft;
  const serialized = scheduleFromDraft(scheduleDraft, effectiveZone);
  const schedule = draft.kind === initial.kind && serialized === scheduleFromDraft(initial) ? job.schedule : serialized;
  const submittedTimezone = draft.kind === "once" && (zoneChanged || schedule !== job.schedule) ? effectiveZone : timezone;
  const oneTime = isOneTimeSchedule(draft);
  const localTime = draft.kind === "once"
    ? draft.localTime ?? (effectiveZone && draft.original ? localScheduleInput(draft.original, effectiveZone) : "") : "";
  const invalidLocalTime = !!localTime && !serialized;
  const dayError = draft.kind === "weekly" && draft.days.length === 0 ? "Choose at least one day." : "";
  const sameSchedule = schedule === job.schedule && submittedTimezone.trim() === (job.timezone ?? "").trim();
  const repeatField = oneTime ? (sameSchedule ? job.repeat?.toString() ?? "" : "") : repeat;

  return <fieldset className="grid min-w-0 gap-4" disabled={disabled}>
    <legend className="sr-only">Schedule details</legend>
    <input type="hidden" name="schedule" value={schedule} />
    <input type="hidden" name="timezone" value={submittedTimezone} />
    <input type="hidden" name="repeat" value={repeatField} />
    <label className={labelClass}>Frequency
      <NativeSelect value={draft.kind} onChange={(event) => {
        const kind = event.target.value as ScheduleDraft["kind"];
        if (kind === "custom" && draft.kind === "once") setTimezone(submittedTimezone);
        setDraft(kind === initial.kind && schedule === job.schedule ? initial : changeKind(kind, draft, schedule));
      }}>
        {scheduleOptions.map(({ kind, label }) => <NativeSelectOption key={kind} value={kind}>{label}</NativeSelectOption>)}
      </NativeSelect>
    </label>
    {"time" in draft && <label className={labelClass}>Time of day
      <Input type="time" required value={draft.time} onChange={(event) => setDraft({ ...draft, time: event.target.value })} />
    </label>}
    {draft.kind === "weekly" && <fieldset className="grid gap-1.5" aria-describedby={dayError ? `${id}-days-error` : undefined}>
      <legend className="text-sm font-medium">Days of the week</legend>
      <div className="grid grid-cols-2 gap-1 text-sm sm:grid-cols-3">
        {scheduleWeekdays.map((day, index) => <label key={day} className="flex min-h-11 items-center gap-2">
          <input type="checkbox" className="size-4 accent-primary" checked={draft.days.includes(index)}
            ref={index === 0 ? (input) => { input?.setCustomValidity(dayError); } : undefined}
            onChange={(event) => {
              const days = event.target.checked ? [...draft.days, index].sort((a, b) => a - b) : draft.days.filter((day) => day !== index);
              setDraft({ ...draft, days });
            }} />{day}
        </label>)}
      </div>
      {dayError && <p id={`${id}-days-error`} className="text-sm text-destructive">{dayError}</p>}
    </fieldset>}
    {draft.kind === "monthly" && <div className="grid gap-1.5">
      <label className={labelClass}>Day of the month
        <Input type="number" required min={1} max={31} step={1} value={draft.date} aria-describedby={Number(draft.date) > 28 ? `${id}-month` : undefined}
          onChange={(event) => setDraft({ ...draft, date: event.target.value })} />
      </label>
      {Number(draft.date) > 28 && <p id={`${id}-month`} className={helpClass}>Months without this day are skipped.</p>}
    </div>}
    {"amount" in draft && <div className="grid grid-cols-2 gap-3">
      <label className={labelClass}>{draft.kind === "delay" ? "Wait for" : "Run every"}
        <Input type="number" required min={1} step={1} max={Number.MAX_SAFE_INTEGER} value={draft.amount}
          onChange={(event) => setDraft({ ...draft, amount: event.target.value })} />
      </label>
      <label className={labelClass}>Unit
        <NativeSelect value={draft.unit} onChange={(event) => setDraft({ ...draft, unit: event.target.value as keyof typeof scheduleUnits })}>
          {Object.entries(scheduleUnits).map(([unit, label]) => <NativeSelectOption key={unit} value={unit}>{label}</NativeSelectOption>)}
        </NativeSelect>
      </label>
    </div>}
    {draft.kind === "delay" && <p className={helpClass}>The delay starts when the schedule is applied to the agent. The job can expire while the campaign is paused.</p>}
    {draft.kind === "once" && <div className="grid gap-1.5">
      <label className={labelClass}>Run date and time
        <Input type="datetime-local" step={1} required value={localTime} aria-invalid={invalidLocalTime || undefined}
          aria-describedby={`${id}-local-time${invalidLocalTime ? ` ${id}-local-error` : ""}`}
          ref={(input) => { input?.setCustomValidity(invalidLocalTime ? localTimeError : ""); }}
          onChange={(event) => setDraft({ ...draft, localTime: event.target.value })} />
      </label>
      <p id={`${id}-local-time`} className={helpClass}>If a time occurs twice when clocks change, use a UTC offset in Custom schedule.</p>
      {invalidLocalTime && <p id={`${id}-local-error`} className="text-sm text-destructive">{localTimeError}</p>}
    </div>}
    {draft.kind === "custom" && <div className="grid gap-1.5">
      <label className={labelClass}>Schedule expression
        <Input required value={draft.expression} className="font-mono" aria-describedby={`${id}-expression`}
          onChange={(event) => setDraft({ ...draft, expression: event.target.value })} />
      </label>
      <p id={`${id}-expression`} className={helpClass}>
        Examples include <code>0 9 * * MON-FRI</code>, <code>every Monday at 9am</code>, <code>every 30m</code>, <code>in 2h</code>, and an ISO date-time with a UTC offset.
      </p>
    </div>}
    {("time" in draft || draft.kind === "once" || draft.kind === "custom") && <div className="grid gap-1.5">
      <label className={labelClass}>Time zone
        <Input value={timezone} placeholder={draft.kind === "once" ? zone ?? "Use your time zone" : "Use agent time zone"}
          aria-describedby={`${id}-timezone`}
          autoCapitalize="none" autoCorrect="off" spellCheck={false}
          onChange={(event) => {
            if (draft.kind === "once") setDraft({ ...draft, localTime });
            setTimezone(event.target.value);
          }} />
      </label>
      <p id={`${id}-timezone`} className={helpClass}>
        Enter an IANA time zone such as <code>America/New_York</code> or leave blank to use {draft.kind === "once" ? "your browser’s time zone" : "the agent’s time zone"}.
      </p>
    </div>}
    {!oneTime && <div className="grid gap-1.5">
      <label className={labelClass}>Total runs
        <Input type="number" min={1} step={1} max={Number.MAX_SAFE_INTEGER} value={repeat}
          placeholder="Unlimited" aria-describedby={`${id}-repeat`} onChange={(event) => setRepeat(event.target.value)} />
      </label>
      <p id={`${id}-repeat`} className={helpClass}>Total runs for this schedule. Leave blank to repeat without a limit.</p>
    </div>}
  </fieldset>;
}
