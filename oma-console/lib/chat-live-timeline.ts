import type { ChatMessage } from "./agent-chat";

/** A streamed agent reply; `key` survives a `writing` draft becoming its finished `update`. */
export type LiveReply = { key: number; phase: "writing" | "update"; message?: string };
/** Guidance accepted during a run; `after` is the key of the latest reply when it was accepted. */
export type LiveGuidance = { id: string; text: string; after?: number };
export type LiveItem = ({ kind: "reply" } & LiveReply) | ({ kind: "guidance" } & LiveGuidance);

/**
 * Place each steer where it was sent, among the run's streamed replies, rather than after all of them.
 * Hermes saves a delivered steer mid-run, so the saved copy is dropped while its bubble is shown.
 */
export function liveChatTimeline(messages: ChatMessage[], replies: LiveReply[], guidance: LiveGuidance[]) {
  const saved = new Set<string>();
  for (const { text } of guidance) {
    const copy = messages.findLast(({ id, role, text: body }) => role === "user" && !saved.has(id) && body.trim() === text.trim());
    if (copy) saved.add(copy.id);
  }
  const shown = new Set(replies.map(({ key }) => key));
  const anchoredTo = (key?: number) => guidance.filter(({ after }) => after === key)
    .map((item): LiveItem => ({ kind: "guidance", ...item }));
  // Guidance sent before any reply, or anchored to one that scrolled out of the feed, leads.
  const items: LiveItem[] = guidance.filter(({ after }) => after === undefined || !shown.has(after))
    .map((item) => ({ kind: "guidance", ...item }));
  for (const reply of replies) items.push({ kind: "reply", ...reply }, ...anchoredTo(reply.key));
  return { messages: saved.size ? messages.filter(({ id }) => !saved.has(id)) : messages, items };
}
