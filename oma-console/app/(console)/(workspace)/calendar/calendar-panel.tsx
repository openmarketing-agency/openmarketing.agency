/**
 * One publication open beside the calendar: where it stands, where and when it goes, how its platform will show it,
 * and what the reviewer can do now. The full publication comes with the page; until it does, the panel shows what
 * the calendar already knows.
 */

"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { Check, CircleCheck, ExternalLink, PauseCircle, X } from "lucide-react";

import { PlatformMark } from "@/components/native-preview";
import { useNow } from "@/components/use-now";
import { agentDisplayName } from "@/lib/agent-name";
import { campaignPath } from "@/lib/console-links";
import { draftPlace, draftSummary } from "@/lib/draft-identity";
import { platformName } from "@/lib/publication-labels";
import type { CalendarPublication } from "@/lib/server/agent-publications";

import { useAsked } from "../approvals/asked";
import { PublicationBlocker } from "../approvals/blockers";
import { Technical } from "../approvals/detail-parts";
import { DraftReview, standing } from "../approvals/draft-review";
import { entryKey, heldOnReviewer, type Entry } from "../approvals/queue";
import { calendarState, itemHeadline, itemWhere, statusTag } from "./calendar-items";

/** The publication the calendar's address opens, read in full, or why it couldn't be. */
export type Opened = { key: string; entry?: Entry; error?: string };

const whenWords = (zone: string) => new Intl.DateTimeFormat("en-GB", {
  timeZone: zone, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

export function CalendarPanel({ item, opened, zone, onClose }: {
  /** What the calendar knows about it, shown while the full publication loads. */
  item?: CalendarPublication;
  opened?: Opened;
  zone: string;
  onClose: () => void;
}) {
  const router = useRouter();
  const asked = useAsked();
  const now = useNow();
  const titleId = useId();
  const [note, setNote] = useState("");
  const entry = opened?.entry;
  const publication = entry?.publication;
  const status = publication?.status ?? item?.status ?? "draft";
  // When it goes or went live; a publication opened from outside the days shown has only its own times.
  const at = item?.at ?? publication?.result?.publishedAt ?? publication?.scheduledAt ?? null;
  const went = status === "published";
  const state = calendarState({ status });
  const campaignId = entry?.campaignId ?? item?.campaignId ?? "";
  const platform = publication?.platform ?? item?.platform ?? "";
  const name = platformName(platform);
  const kind = publication?.kind ?? item?.kind;
  const where = kind ? itemWhere({ platform, kind, account: publication ? draftPlace(publication) : item?.account ?? "" }) : "";
  // The panel already says when it goes live; a sentence on where it stands only says what that doesn't.
  const later = publication?.status === "approved" && now !== null && Date.parse(publication.scheduledAt ?? "") > now;
  const line = publication && now !== null && status !== "pending_approval" && !went && !later ? standing(publication, now) : "";
  const author = publication?.author ? agentDisplayName({ id: publication.author, name: publication.author }) : "";
  const source = publication?.approval?.source ?? item?.approvalSource;
  const by = [author, source === "automatic" ? "approved automatically" : source === "human" ? "approved by a reviewer" : ""]
    .filter(Boolean).join(", ");

  function done(message: string) {
    setNote(message);
    router.refresh();
  }

  return <aside className="cal-p" aria-labelledby={titleId}>
    <div className="cal-p-h">
      <span className="cal-st" data-state={state}>
        {state === "hold" && <PauseCircle size={15} strokeWidth={2.4} aria-hidden="true" />}
        {state === "posted" && <Check size={15} strokeWidth={2.8} aria-hidden="true" />}
        {statusTag({ status, at })}
      </span>
      <button type="button" className="cal-p-x" aria-label="Close" onClick={onClose}><X size={18} strokeWidth={2.4} aria-hidden="true" /></button>
    </div>
    <h2 id={titleId}>{publication ? draftSummary(publication) : item ? itemHeadline(item) : "Publication"}</h2>
    <dl className="cal-p-dl">
      <dt>Campaign</dt><dd>{entry?.campaignName ?? item?.campaignName ?? campaignId}</dd>
      <dt>Where</dt><dd><PlatformMark platform={platform} size={16} />{where}</dd>
      <dt>{went ? "Went live" : "Goes live"}</dt>
      <dd>{at ? <time dateTime={at}>{whenWords(zone).format(new Date(at))}</time> : went ? "Not recorded"
        : status === "approved" || status === "publishing" ? "As soon as the publisher sends it" : "As soon as it’s approved"}</dd>
      {by && <><dt>By</dt><dd>{by}</dd></>}
    </dl>
    {line && <p className="ap-standing" role="status">{line}</p>}
    {note && <p className="cal-ok" role="status"><CircleCheck size={16} strokeWidth={2.4} aria-hidden="true" />{note}</p>}
    {opened?.error ? <p className="ds-problem" role="alert">{opened.error}</p>
      : !entry ? <div className="cal-p-wait" role="status" aria-busy="true"><span aria-hidden="true" />Loading the preview…</div>
        : heldOnReviewer(entry.publication) ? <PublicationBlocker entry={entry} head={null} notice onDone={done} />
          : <>
            <DraftReview from="calendar" entry={entry} head={null} onDone={done}
              asked={asked[entryKey(entry.campaignId, entry.publication.id)] === entry.publication.revision} />
            {went && <p className="cal-p-links">
              {entry.publication.result?.url && <a className="cb wh q-cush" href={entry.publication.result.url} target="_blank" rel="noreferrer">
                <ExternalLink size={15} aria-hidden="true" />View on {name}</a>}
              <Link className="qb" href={campaignPath(campaignId, "analytics")}>See it in Results</Link>
            </p>}
            <Technical lines={[`Publication ${entry.publication.id}, revision ${entry.publication.revision}`, `Campaign ${campaignId}`,
              `Status ${status}`, entry.publication.scheduledAt ? `Release time ${entry.publication.scheduledAt}` : "",
              entry.publication.result?.url ? `Live at ${entry.publication.result.url}` : ""]} />
          </>}
  </aside>;
}
