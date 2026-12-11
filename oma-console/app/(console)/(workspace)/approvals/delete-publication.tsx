/**
 * The reviewer's no for a publication that hasn't gone out: a draft awaiting approval, one approved but not sent yet,
 * or one that failed. It is deleted with its publisher card, after the reviewer confirms, so it never goes out.
 */

"use client";

import { useTransition } from "react";
import { Trash2 } from "lucide-react";

import { updateCampaignPublicationAction } from "@/app/actions/workspace";
import type { CampaignPublication } from "@/lib/server/agent-publications";

/** Whether the reviewer can still delete it: the publisher hasn't claimed it yet. */
export function canDelete({ status }: Pick<CampaignPublication, "status">) {
  return status !== "publishing" && status !== "published";
}

const questions: Partial<Record<CampaignPublication["status"], string>> = {
  pending_approval: "Reject this draft? It is deleted and never goes out.",
  approved: "Delete this approved post? It is taken off the schedule and never goes out.",
  failed: "Delete this post? OMA stops trying to send it.",
};

export function DeletePublication({ campaignId, publication, label = "Delete", className = "cb wh q-cush", onDone, onError }: {
  campaignId: string; publication: CampaignPublication; label?: string; className?: string;
  onDone: (message: string) => void;
  /** Says why it couldn't be deleted, where the detail shows its other problems; an empty message clears it. */
  onError: (message: string) => void;
}) {
  const [busy, start] = useTransition();
  if (!canDelete(publication)) return null;

  function remove() {
    if (!window.confirm(questions[publication.status] ?? "Delete this draft? It never goes out.")) return;
    const form = new FormData();
    form.set("operation", "delete");
    form.set("revision", String(publication.revision));
    onError("");
    start(async () => {
      const outcome = await updateCampaignPublicationAction(campaignId, publication.id, {}, form)
        .catch(() => ({ error: "Couldn’t reach OMA. Try again.", message: undefined }));
      if (outcome.error) return onError(outcome.error);
      onDone(label === "Reject" ? "Rejected and deleted. It won’t go out." : outcome.message ?? "Deleted. It won’t go out.");
    });
  }

  return <button type="button" className={className} disabled={busy} onClick={remove}>
    <Trash2 size={15} aria-hidden="true" />{busy ? "Deleting…" : label}</button>;
}
