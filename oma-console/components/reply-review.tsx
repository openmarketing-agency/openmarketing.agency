"use client";

/**
 * The Approvals cards in a team-lead reply: a draft with Approve, Ask for changes, Edit and Reject, a publication held
 * on the person (a password, a question, a step in the browser, a post that failed), and a task that stopped on a
 * question, with the answers its agent offered. They are Approvals' own parts, so the chat acts exactly as Approvals
 * does. The chat loads this file only when one opens: the parts reach server-only code that plain Node can't load.
 */

import { CircleAlert } from "lucide-react";
import { useEffect, useState } from "react";

import { useAsked } from "@/app/(console)/(workspace)/approvals/asked";
import { PublicationBlocker, TaskBlocker } from "@/app/(console)/(workspace)/approvals/blockers";
import { DetailHead, type Pager } from "@/app/(console)/(workspace)/approvals/detail-parts";
import { DraftReview } from "@/app/(console)/(workspace)/approvals/draft-review";
import { entryKey, isSubmission } from "@/app/(console)/(workspace)/approvals/queue";
import { PlatformMark } from "@/components/native-preview";
import type { Item } from "@/components/native/parts";
import { draftPlace, shapeLabel } from "@/lib/draft-identity";
import { platformName } from "@/lib/publication-labels";
import { reviewKind } from "@/lib/reply-blocks";
import type { BlockedTask } from "@/lib/server/blocked-tasks";

type Result<T> = { ok: true; data: T } | { ok: false; message: string };

/** One item at a time, so the chat's card has no pager. */
const alone: Pager = { index: 0, total: 0, move: () => {} };

/** A publication that waits for the person, as Approvals draws it. Only a draft for an OK or one held on them has a card. */
export function PublicationReview({ campaign, campaignName, item, onDone }: {
  campaign: string; campaignName: string; item: Item; onDone: (message: string) => void;
}) {
  const asked = useAsked();
  const kind = reviewKind(item);
  if (kind === "look") return null;
  const entry = { campaignId: campaign, campaignName, publication: item };
  const head = <DetailHead mark={<PlatformMark platform={item.platform} size={22} />} pager={alone} campaign={campaignName}
    place={isSubmission(item) ? platformName(item.platform) : draftPlace(item)} kind={kind === "blocker" ? "Blocked" : shapeLabel(item)} />;
  return <section className="ap-d rb-review" aria-label={kind === "blocker" ? "Held on you" : "Waiting for your OK"}>
    {kind === "blocker"
      ? <PublicationBlocker entry={entry} head={head} onDone={onDone} />
      : <DraftReview key={item.revision} entry={entry} head={head} asked={asked[entryKey(campaign, item.id)] === item.revision} onDone={onDone} />}
  </section>;
}

/** A publication read for its card, by its campaign and ID. */
export function PublicationReviewSlot({ campaign, campaignName, id, read, onDone }: {
  campaign: string; campaignName: string; id: string;
  read: (campaign: string, id: string) => Promise<Result<Item>>;
  onDone: (message: string) => void;
}) {
  const [result, setResult] = useState<Result<Item>>();
  useEffect(() => {
    let current = true;
    read(campaign, id).then((answer) => { if (current) setResult(answer); })
      .catch(() => { if (current) setResult({ ok: false, message: "Couldn’t read this item. Try again." }); });
    return () => { current = false; };
  }, [read, campaign, id]);
  if (!result) return <p className="rb-note" aria-busy="true">Loading…</p>;
  if (!result.ok) return <p className="rb-note" role="alert">{result.message}</p>;
  if (reviewKind(result.data) === "look") return <p className="rb-note">This doesn’t wait for you any more.</p>;
  return <PublicationReview campaign={campaign} campaignName={campaignName} item={result.data} onDone={onDone} />;
}

/** A task that stopped on a question, read when it opens, with the answers its agent offered. */
export function TaskReviewSlot({ board, id, read, onDone }: {
  board: string; id: string;
  read: (board: string, id: string) => Promise<Result<BlockedTask>>;
  onDone: (message: string) => void;
}) {
  const [result, setResult] = useState<Result<BlockedTask>>();
  useEffect(() => {
    let current = true;
    read(board, id).then((answer) => { if (current) setResult(answer); })
      .catch(() => { if (current) setResult({ ok: false, message: "Couldn’t read this task. Try again." }); });
    return () => { current = false; };
  }, [read, board, id]);
  if (!result) return <p className="rb-note" aria-busy="true">Loading…</p>;
  if (!result.ok) return <p className="rb-note" role="alert">{result.message}</p>;
  const task = result.data;
  return <section className="ap-d rb-review" data-type="task" aria-label={task.title}>
    <TaskBlocker task={task} onDone={onDone} head={<DetailHead pager={alone} campaign={task.campaign?.name ?? task.boardName}
      mark={<CircleAlert size={18} strokeWidth={2.4} aria-hidden="true" className="ap-alert" />} place={task.stopped ? "Paused by OMA" : "Blocked"} />} />
  </section>;
}
