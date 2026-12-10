/**
 * How a reviewer talks with the campaign's agents about one draft: the words sent ahead of their own, naming the
 * draft and quoting it, and the chat thread kept for that draft across its revisions.
 */

import { draftHeadline } from "./draft-identity";
import type { CampaignPublication } from "./server/agent-publications";

/**
 * Sent ahead of the reviewer's words, so the agents know exactly which draft, and which words, they mean. `failed`
 * is the platform's error when the draft didn't go out.
 */
export function draftAboutPrefix(item: Pick<CampaignPublication, "id" | "revision" | "platform" | "kind" | "content" | "target" | "answers" | "account">,
  failed?: string) {
  const title = draftHeadline(item);
  const text = item.content.text.length > 4000 ? item.content.text.slice(0, 4000) + "…" : item.content.text;
  const where = failed ? `that didn’t go out (the platform said: ${failed.slice(0, 500)})` : "waiting for my approval";
  return `[About the draft "${title}" ${where} in this campaign `
    + `(publication ${item.id}, revision ${item.revision}). It reads:\n${text}\n${failed ? "What to do:" : "What should change:"}]`;
}

/**
 * The chat thread for one draft, the same for every revision: the publication's id written as a UUID, with the
 * version and variant a UUID must carry.
 */
export function draftThreadId(publicationId: string) {
  const hex = publicationId.toLowerCase().replace(/[^0-9a-f]/g, "").padEnd(32, "0").slice(0, 32);
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20)}`;
}
