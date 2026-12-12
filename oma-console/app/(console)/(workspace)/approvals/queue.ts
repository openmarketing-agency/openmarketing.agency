/**
 * What Approvals lists and in what order. "To approve" holds the drafts that wait for the reviewer's yes, by when
 * they go out. "Blockers" holds what the agents can't finish without the reviewer, oldest first: tasks that stopped
 * for an answer, and publications that need a password, questions answered, a step in the publisher's browser, or a
 * look at why they didn't go out.
 */

import { goesOutAt, missedTime, shortWhen, wasDueAt } from "@/lib/campaign-overview";
import {
  answersSomeone, draftChannel, draftPlace, draftShape, draftSummary, personName, sendVerb, shapeWord,
} from "@/lib/draft-identity";
import { platformName } from "@/lib/publication-labels";
import type { CampaignPublication, CampaignPublicationGroup } from "@/lib/server/agent-publications";
import type { BlockedTask } from "@/lib/server/blocked-tasks";

export type Entry = { campaignId: string; campaignName: string; publication: CampaignPublication };
export type Tab = "approve" | "blockers";

/**
 * One row of the list. A draft waits for approval; an issue is a publication held on the reviewer; a task stopped
 * until someone answers it. A linked draft is open because its own link named it, whatever its status.
 */
export type Row =
  | { type: "draft"; key: string; campaignId: string; entry: Entry; linked?: true }
  | { type: "issue"; key: string; campaignId: string; entry: Entry }
  | { type: "task"; key: string; campaignId?: string; task: BlockedTask };

const submissions = new Set(["directory-listing", "product-launch"]);
export const isSubmission = ({ kind }: Pick<CampaignPublication, "kind">) => submissions.has(kind);

export const entryKey = (campaignId: string, publicationId: string) => `${campaignId}/${publicationId}`;
export const taskKey = ({ board, id }: { board: string; id: string }) => `task:${board}/${id}`;

/** Held on the reviewer for something other than a yes: it can't go further until they act. */
export function heldOnReviewer(item: CampaignPublication) {
  if (item.skipped || item.alreadyListed) return false;
  return Boolean(item.needsInput || item.needsPassword || item.personStep) || (item.status === "failed" && Boolean(item.deliveryIssue));
}

export const toApprove = (item: CampaignPublication) => item.status === "pending_approval" && !heldOnReviewer(item);

const time = (value: string | null | undefined) => {
  const at = value ? Date.parse(value) : NaN;
  return Number.isFinite(at) ? at : null;
};

/** Drafts that go out as soon as they're approved come first, oldest first; then the rest by when they go out. */
function byGoingOut(a: Entry, b: Entry) {
  const [first, second] = [time(a.publication.scheduledAt), time(b.publication.scheduledAt)];
  if (first === null || second === null) {
    if (first !== second) return first === null ? -1 : 1;
    return (time(a.publication.createdAt) ?? 0) - (time(b.publication.createdAt) ?? 0);
  }
  return first - second;
}

/** When a row started waiting on the reviewer, in milliseconds. */
export function waitingSince(row: Row) {
  if (row.type === "task") return (row.task.block?.at ?? row.task.createdAt ?? 0) * 1000;
  const { publication } = row.entry;
  return time(publication.personStep?.askedAt) ?? time(publication.createdAt) ?? 0;
}

/** Every row of both tabs, across all campaigns. */
export function queueRows(groups: CampaignPublicationGroup[], tasks: BlockedTask[], linked?: { campaignId: string; publicationId: string }) {
  const entries: Entry[] = groups.flatMap((group) => group.items.map((publication) => ({ campaignId: group.id, campaignName: group.name, publication })));
  const drafts: Row[] = entries.filter(({ publication }) => toApprove(publication)).sort(byGoingOut)
    .map((entry) => ({ type: "draft", key: entryKey(entry.campaignId, entry.publication.id), campaignId: entry.campaignId, entry }));
  const blockers: Row[] = [
    ...entries.filter(({ publication }) => heldOnReviewer(publication))
      .map((entry): Row => ({ type: "issue", key: entryKey(entry.campaignId, entry.publication.id), campaignId: entry.campaignId, entry })),
    ...tasks.map((task): Row => ({ type: "task", key: taskKey(task), campaignId: task.campaign?.id, task })),
  ].sort((a, b) => waitingSince(a) - waitingSince(b));
  // A link to a draft that waits on nobody (it went out, or is scheduled) still opens it, at the top of "To approve".
  const named = linked && entries.find(({ campaignId, publication }) => campaignId === linked.campaignId && publication.id === linked.publicationId);
  if (named && !toApprove(named.publication) && !heldOnReviewer(named.publication)) {
    drafts.unshift({ type: "draft", key: entryKey(named.campaignId, named.publication.id), campaignId: named.campaignId, entry: named, linked: true });
  }
  return { entries, drafts, blockers };
}

/** The channel a row is filtered under; a task is on none, so only "All" shows it. */
export const rowChannel = (row: Row) => row.type === "task" ? "none" : draftChannel(row.entry.publication);

const channelNames: Record<string, string> = { email: "Email", web: "Website", directories: "Directories" };
export const channelName = (channel: string) => channelNames[channel] ?? platformName(channel);

/** The page's one line: "3 drafts to approve and 1 blocker. Nothing goes out without you." */
export function headLine(drafts: number, blockers: number) {
  if (!drafts && !blockers) return "Nothing waiting for you.";
  const parts = [drafts && `${drafts} ${drafts === 1 ? "draft" : "drafts"} to approve`,
    blockers && `${blockers} ${blockers === 1 ? "blocker" : "blockers"}`].filter(Boolean);
  return `${parts.join(" and ")}. Nothing goes out without you.`;
}

/** "5 minutes", "3 hours", "2 days". */
export function spelledWait(since: number, now: number) {
  const minutes = Math.max(1, Math.floor((now - since) / 60_000));
  if (minutes < 60) return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"}`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"}`;
}

/** "5 min", "3 h", "2 d". */
function shortWait(since: number, now: number) {
  const minutes = Math.max(1, Math.floor((now - since) / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} h` : `${Math.floor(hours / 24)} d`;
}

/** What the list says a publication is about, in one line. */
export function issueTitle(item: CampaignPublication) {
  const name = isSubmission(item) ? platformName(item.platform) : draftPlace(item);
  if (item.needsPassword) return `${name} needs its password`;
  if (item.needsInput) return `${name} has questions about your brand`;
  if (item.personStep) return `${name} needs you in the publisher’s browser`;
  return isSubmission(item) ? `Couldn’t list on ${name}` : `The ${draftShape(item) === "post" ? "post" : "draft"} for ${name} didn’t go out`;
}

/** A row's two times: short beside it in the list, and in words beside who wrote or asked it. */
export function rowTimes(row: Row, now: number): { short: string; long: string } {
  if (row.type === "task") {
    const since = waitingSince(row);
    const { stopped } = row.task;
    if (!since) return { short: "", long: stopped ? "paused" : "stuck" };
    return { short: shortWait(since, now), long: `${stopped ? "paused" : "stuck"} for ${spelledWait(since, now)}` };
  }
  const item = row.entry.publication;
  if (row.type === "issue") {
    const since = waitingSince(row);
    return since ? { short: shortWait(since, now), long: `waiting for ${spelledWait(since, now)}` } : { short: "", long: "waiting" };
  }
  const at = time(item.scheduledAt);
  if (at !== null && at > now && toApprove(item)) {
    const shape = draftShape(item);
    const verb = shape === "newsletter" ? "goes to subscribers" : shape === "video" || shape === "article" ? "goes live" : "goes out";
    return { short: shortWhen(new Date(at), new Date(now)), long: `${verb} ${goesOutAt(new Date(at), new Date(now))}` };
  }
  // Its time passed while it waited: it goes out the moment it's approved, unless the reviewer picks a new time.
  if (at !== null && toApprove(item) && missedTime(item, now) !== null) {
    return { short: `${shortWait(at, now)} late`, long: `was due ${spelledWait(at, now)} ago` };
  }
  const posted = answersSomeone(draftShape(item)) ? time(item.target?.postedAt) : null;
  if (posted !== null) {
    const them = item.target ? personName(item.platform, item.target) : "";
    const did = draftShape(item) === "reply" && item.answers === "comment" ? "commented" : item.answers === "review" ? "left the review" : "posted";
    return { short: shortWait(posted, now), long: `${them || "They"} ${did} ${spelledWait(posted, now)} ago` };
  }
  const drafted = time(item.createdAt);
  return drafted !== null ? { short: shortWait(drafted, now), long: `drafted ${spelledWait(drafted, now)} ago` } : { short: "", long: "" };
}

/** The list's second line for a row. */
export function rowSummary(row: Row) {
  if (row.type === "task") return row.task.title;
  if (row.type === "issue") return issueTitle(row.entry.publication);
  const item = row.entry.publication;
  return isSubmission(item) ? (item.content.title || draftSummary(item)) : draftSummary(item);
}

/** What the Approve button says: what happens, and when. A time that has passed doesn't wait, so it says "now". */
export function approveLabel(item: CampaignPublication, now: number) {
  const shape = draftShape(item);
  if (shape === "listing" || shape === "launch") return "Approve and submit";
  if (shape === "pull-request") return "Approve and open it";
  const at = time(item.scheduledAt);
  if (at === null) return "Approve";
  return `Approve and ${sendVerb(shape)} ${at <= now ? "now" : shortWhen(new Date(at), new Date(now))}`;
}

/**
 * What a draft whose time has passed says above its buttons, or "" while its time is ahead: when it was due, and the
 * two ways on. Sending it now can make two of a kind in one day, so it also names another of the campaign's that went
 * out today or is set for later today: "It was due yesterday at 8:30 PM. Send it now, or pick a new time. Another
 * newsletter from this campaign is set for today at 8:30 PM."
 */
export function missedTimeLine(item: CampaignPublication, others: CampaignPublication[], now: number) {
  const at = missedTime(item, now);
  if (at === null) return "";
  const shape = draftShape(item);
  const verb = sendVerb(shape);
  const line = `It was due ${wasDueAt(new Date(at), new Date(now))}. ${verb[0].toUpperCase()}${verb.slice(1)} it now, or pick a new time.`;
  // Replies answer someone, so several in a day are normal.
  if (answersSomeone(shape)) return line;
  const today = new Date(now).toDateString();
  const onToday = (when: number | null): when is number => when !== null && new Date(when).toDateString() === today;
  const alike = others.filter((other) => other.id !== item.id && draftShape(other) === shape && draftChannel(other) === draftChannel(item));
  const went = alike.map((other) => other.status === "published" ? time(other.result?.publishedAt) : null).filter(onToday);
  const set = alike.map((other) => other.status === "approved" || other.status === "pending_approval" ? time(other.scheduledAt) : null)
    .filter((when): when is number => onToday(when) && when > now);
  const another = `Another ${shapeWord(item)} from this campaign`;
  if (went.length) return `${line} ${another} went out today ${goesOutAt(new Date(Math.min(...went)), new Date(now))}.`;
  if (set.length) return `${line} ${another} is set for today ${goesOutAt(new Date(Math.min(...set)), new Date(now))}.`;
  return line;
}

/** A passed time's own time of day, on the first day it is still ahead: where picking a new time starts. */
export function sameTimeAhead(at: Date, now: number) {
  const next = new Date(at);
  while (next.getTime() <= now) next.setDate(next.getDate() + 1);
  return next;
}

/** What the page says once a draft is approved. */
export function approvedLine(item: CampaignPublication, now: number) {
  const shape = draftShape(item);
  const at = time(item.scheduledAt);
  if (at !== null && at > now) return `Approved. It goes out ${goesOutAt(new Date(at), new Date(now))}.`;
  if (shape === "listing" || shape === "launch") return "Approved. The publisher submits it in a few minutes.";
  if (shape === "pull-request") return "Approved. The publisher opens the pull request in a few minutes.";
  return `Approved. The publisher ${shape === "newsletter" ? "sends" : "posts"} it in a few minutes.`;
}
