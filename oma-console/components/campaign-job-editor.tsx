/** Edits a campaign agent’s schedule and reports the outcome of saving and syncing it. */

"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Pencil } from "lucide-react";

import { CampaignJobScheduleFields } from "@/components/campaign-job-schedule-fields";
import { Cushion } from "@/components/design-system";
import {
  Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle, SheetTrigger,
} from "@/components/ui/sheet";

type EditableJob = { id: string; name: string; schedule: string; timezone?: string; repeat?: number };

const saveMessages = {
  staged: "Schedule saved for first start.",
  paused: "Schedule synced. The campaign is paused.",
  resumed: "Schedule synced and campaign resumed.",
};
const unconfirmedSave = "Couldn’t confirm the schedule change. Check the campaign before retrying.";

export function CampaignJobEditor({ campaignId, agentId, agentName, job, revision, note, onRefresh }: {
  campaignId: string;
  agentId: string;
  agentName: string;
  job: EditableJob;
  revision: string;
  note?: string;
  onRefresh?: () => void;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState<{ job: EditableJob; revision: string }>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");

  function changeOpen(open: boolean) {
    if (pending) return;
    setError("");
    setEditing(open ? { job, revision } : undefined);
    if (open) setSaved("");
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing || pending) return;
    const form = new FormData(event.currentTarget);
    const schedule = String(form.get("schedule") ?? "").trim();
    const timezone = String(form.get("timezone") ?? "").trim() || null;
    const repeatValue = String(form.get("repeat") ?? "").trim();
    const repeat = repeatValue ? Number(repeatValue) : null;
    if (!schedule) {
      setError("Enter a schedule before saving.");
      return;
    }
    if (repeat !== null && (!Number.isSafeInteger(repeat) || repeat < 1)) {
      setError("Enter a whole number of runs greater than zero.");
      return;
    }
    const original = editing.job;
    if (schedule === original.schedule.trim() && timezone === (original.timezone || null) && repeat === (original.repeat ?? null)) {
      setError("Change a schedule setting before saving.");
      return;
    }
    setError("");
    setPending(true);
    try {
      const path = `/api/campaigns/${encodeURIComponent(campaignId)}/jobs/${encodeURIComponent(agentId)}`;
      const response = await fetch(path, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobId: editing.job.id, revision: editing.revision, schedule, timezone, repeat }),
      });
      const result: { error?: string; outcome?: keyof typeof saveMessages; revision?: string; job?: { id?: string } } | null =
        await response.json().catch(() => null);
      if (!response.ok || typeof result?.revision !== "string" || result.job?.id !== editing.job.id) {
        setError(typeof result?.error === "string" ? result.error : unconfirmedSave);
        return;
      }
      setEditing(undefined);
      const outcome = result?.outcome;
      setSaved(outcome && Object.hasOwn(saveMessages, outcome) ? saveMessages[outcome] : "Schedule saved.");
    } catch {
      setError(unconfirmedSave);
    } finally {
      setPending(false);
      // Even an incomplete save can change the campaign state shown in the header.
      router.refresh();
      onRefresh?.();
    }
  }

  const name = job.name || "Scheduled job";
  return <div className="campaign-job-editor">
    <Sheet open={Boolean(editing)} onOpenChange={changeOpen}>
      <SheetTrigger asChild>
        <Cushion size="xs" type="button" aria-label={`Edit schedule for ${name} (${agentName})`}>
          <Pencil aria-hidden="true" /> Edit schedule
        </Cushion>
      </SheetTrigger>
      {editing && <SheetContent className="campaign-job-sheet" showCloseButton={false}
        onEscapeKeyDown={(event) => { if (pending) event.preventDefault(); }}
        onInteractOutside={(event) => event.preventDefault()}>
        <SheetHeader>
          <SheetTitle>Edit schedule</SheetTitle>
          <SheetDescription>{name} · {agentName}</SheetDescription>
        </SheetHeader>
        <form onSubmit={save} className="campaign-job-form" aria-busy={pending}>
          <p className="campaign-job-note">{note ?? "A running campaign pauses while the schedule syncs. It resumes after sync succeeds."}</p>
          <CampaignJobScheduleFields job={editing.job} disabled={pending} />
          {error && <p className="ds-problem" role="alert">{error}</p>}
          <SheetFooter>
            <Cushion size="control" type="button" disabled={pending} onClick={() => changeOpen(false)}>Cancel</Cushion>
            <Cushion tone="navy" size="control" disabled={pending}>{pending ? "Saving…" : "Save schedule"}</Cushion>
          </SheetFooter>
        </form>
      </SheetContent>}
    </Sheet>
    {saved && <p className="campaign-job-saved" role="status">{saved}</p>}
  </div>;
}
