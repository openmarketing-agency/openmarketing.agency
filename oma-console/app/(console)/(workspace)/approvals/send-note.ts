/** Sends the reviewer's note about one draft to the campaign's agents, in that draft's own chat thread. */

import { sendChatMessage } from "@/app/actions/chat";
import { draftAboutPrefix, draftThreadId } from "@/lib/draft-chat";
import type { CampaignPublication } from "@/lib/server/agent-publications";

/** Starts the agents' run on the note; resolves to an error to show, or nothing when it went. */
export async function sendDraftNote(campaignId: string, item: CampaignPublication, note: string, failed?: string) {
  const message = `${draftAboutPrefix(item, failed)}\n\n${note}`;
  const sent = await sendChatMessage(draftThreadId(item.id), crypto.randomUUID(), message, campaignId)
    .catch(() => ({ ok: false as const, message: "Couldn’t reach OMA. Try again." }));
  return sent.ok ? undefined : sent.message || "Couldn’t send it. Try again.";
}
