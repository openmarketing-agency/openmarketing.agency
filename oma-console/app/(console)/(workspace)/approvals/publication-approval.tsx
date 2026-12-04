/** Reviews and edits a release time in the operator's browser time zone. */

"use client";

import { startTransition, useActionState, useId, useState, useSyncExternalStore } from "react";
import { updateCampaignPublicationAction } from "@/app/actions/workspace";
import { Button } from "@/components/ui/button";
import type { CampaignPublication } from "@/lib/server/agent-publications";

const subscribe = () => () => {};
const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const serverZone = () => null;

function localInput(instant: Date) {
  const local = new Date(instant.getTime() - instant.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 19);
}

export function PublicationApproval({ campaignId, publication }: {
  campaignId: string;
  publication: CampaignPublication;
}) {
  const { id, revision, status, scheduledAt, scheduleVersion, scheduleEditable, canPostNow, accountOptions } = publication;
  const awaitingApproval = status === "pending_approval";
  const choosingAccount = awaitingApproval && publication.accountChoice === "choose";
  const accountFieldId = useId();
  const zone = useSyncExternalStore(subscribe, browserZone, serverZone);
  const inputId = useId();
  const [editing, setEditing] = useState(false);
  const [localTime, setLocalTime] = useState("");
  const [inputError, setInputError] = useState("");
  const [result, action, pending] = useActionState(
    updateCampaignPublicationAction.bind(null, campaignId, id), {},
  );
  const instant = scheduledAt ? new Date(scheduledAt) : null;
  const displayTime = instant && zone && new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium", timeStyle: "long", timeZone: zone,
  }).format(instant);
  const reviewed = <>
    <input type="hidden" name="revision" value={revision} />
    <input type="hidden" name="schedule_version" value={scheduleVersion} />
    <input type="hidden" name="status" value={status} />
  </>;
  return <div className="publication-approval">
    {instant
      ? <p>Release time ({zone ? `your local time · ${zone}` : "UTC"}): {" "}
        <time dateTime={scheduledAt ?? undefined}>{displayTime || instant.toISOString()}</time></p>
      : awaitingApproval && <p>No release time set.</p>}
    {scheduleEditable && !editing && <Button type="button" variant="outline" disabled={!zone || pending} onClick={() => {
      setLocalTime(instant ? localInput(instant) : "");
      setInputError("");
      setEditing(true);
    }}>{instant ? "Change time" : "Set release time"}</Button>}
    {editing && <form action={(form) => {
      const entered = localTime.length === 16 ? `${localTime}:00` : localTime;
      const date = new Date(entered);
      if (!Number.isFinite(date.getTime()) || localInput(date) !== entered) {
        setInputError("Choose a valid date and time in your local time zone.");
        return;
      }
      form.set("scheduled_at", instant && scheduledAt && entered === localInput(instant) ? scheduledAt : date.toISOString());
      setInputError("");
      action(form);
    }}>
      {reviewed}
      <input type="hidden" name="operation" value="schedule" />
      <label htmlFor={inputId}>Release time (your local time · {zone})</label>{" "}
      <input id={inputId} type="datetime-local" step={1} value={localTime} required
        disabled={pending} onChange={(event) => setLocalTime(event.target.value)} />{" "}
      <Button type="submit" disabled={pending}>Save time</Button>{" "}
      <Button type="button" variant="ghost" disabled={pending} onClick={() => { setEditing(false); setInputError(""); }}>Cancel</Button>
    </form>}
    {awaitingApproval && <form action={action}>
      {reviewed}
      <input type="hidden" name="operation" value="approve" />
      {choosingAccount && <p>
        <label htmlFor={accountFieldId}>Post from</label>{" "}
        <select id={accountFieldId} name="account_id" required defaultValue="" disabled={pending}>
          <option value="" disabled>Choose a connected account</option>
          {accountOptions.map((option) => <option key={option.id} value={option.id}>
            {[option.displayName, option.handle && `@${option.handle.replace(/^@/, "")}`].filter(Boolean).join(" · ") || option.id}
          </option>)}
        </select>
        <span> None of the connected accounts matches the brand name, so choose the one this goes out from.</span>
      </p>}
      <Button type="submit" disabled={pending || editing}>{instant ? "Approve and schedule" : "Approve and queue"}</Button>
    </form>}
    {canPostNow && <Button type="button" variant="outline" disabled={pending || editing} onClick={() => {
      const message = awaitingApproval
        ? "Approve this revision and queue it for immediate publishing? Campaign pause and publishing checks still apply."
        : "Release this approved publication for immediate publishing? Campaign pause and publishing checks still apply.";
      if (!window.confirm(message)) return;
      const form = new FormData();
      for (const [key, value] of Object.entries({ revision, status, schedule_version: scheduleVersion, operation: "post-now" })) {
        form.set(key, String(value));
      }
      startTransition(() => action(form));
    }}>Post now</Button>}
    {(inputError || result.error) && <p role="alert" className="form-error">{inputError || result.error}</p>}
    {result.message && <p role="status">{result.message}</p>}
  </div>;
}
