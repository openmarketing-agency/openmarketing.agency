/** Moves a publication's release time from the calendar, in the reviewer's browser time zone. */

"use client";

import { useActionState, useId, useState } from "react";
import { updateCampaignPublicationAction } from "@/app/actions/workspace";
import { Cushion } from "@/components/design-system";
import type { CalendarPublication } from "@/lib/server/agent-publications";

function localInput(instant: Date) {
  const local = new Date(instant.getTime() - instant.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

export function CalendarSchedule({ publication, zone }: { publication: CalendarPublication; zone: string }) {
  const { campaignId, id, revision, status, scheduledAt, scheduleVersion } = publication;
  const inputId = useId();
  const [localTime, setLocalTime] = useState(() => scheduledAt ? localInput(new Date(scheduledAt)) : "");
  const [inputError, setInputError] = useState("");
  const [result, action, pending] = useActionState(updateCampaignPublicationAction.bind(null, campaignId, id), {});
  return <form className="calendar-schedule" action={(form) => {
    const date = new Date(localTime);
    if (!Number.isFinite(date.getTime()) || date.getTime() <= Date.now()) {
      setInputError("Choose a future date and time.");
      return;
    }
    setInputError("");
    form.set("scheduled_at", date.toISOString());
    action(form);
  }}>
    <input type="hidden" name="operation" value="schedule" />
    <input type="hidden" name="revision" value={revision} />
    <input type="hidden" name="schedule_version" value={scheduleVersion} />
    <input type="hidden" name="status" value={status} />
    <label htmlFor={inputId}>{scheduledAt ? "Move release time" : "Set release time"} <span>({zone})</span></label>
    <div>
      <input className="ds-input" id={inputId} type="datetime-local" value={localTime} required disabled={pending}
        onChange={(event) => setLocalTime(event.target.value)} />
      <Cushion type="submit" tone="navy" size="control" disabled={pending || !localTime}>{pending ? "Saving…" : "Save time"}</Cushion>
    </div>
    {(inputError || result.error) && <p role="alert" className="ds-problem">{inputError || result.error}</p>}
    {result.message && <p role="status">{result.message}</p>}
  </form>;
}
