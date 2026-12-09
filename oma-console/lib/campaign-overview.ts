/**
 * What a campaign's Overview shows, worked out from its publications and activity: the drafts waiting for the
 * reviewer, the brand details its directory listings asked for, and the agents' recent work as a timeline.
 */

import { agentRole } from "./onboarding-progress";
import { platformName } from "./publication-labels";
import type { CampaignPublication } from "./server/agent-publications";
import type { CampaignActivityEntry } from "./server/campaign-activity";

const submissions = new Set(["directory-listing", "product-launch"]);

/** Drafts the reviewer still has to approve, oldest first so the queue is worked in order. */
export function waitingForYou(publications: CampaignPublication[]) {
  return publications.filter(({ status, kind }) => status === "pending_approval" && !submissions.has(kind)).reverse();
}

/** Where a reply goes, in the platform's own terms: "r/selfhosted" on Reddit, "@dana" on X. */
function replyPlace({ platform, target }: CampaignPublication) {
  if (!target) return "";
  if (platform === "reddit") {
    const community = /\/r\/([A-Za-z0-9_]+)/.exec(target.url)?.[1];
    if (community) return `r/${community}`;
  }
  if (target.author) return platform === "x" || platform === "twitter" ? `@${target.author.replace(/^@/, "")}` : target.author;
  return "";
}

const kindNames: Record<string, string> = { post: "Post", reply: "Reply", comment: "Comment", email: "Email" };

/** A waiting draft's tab label and card title, such as "r/selfhosted" and "Reply in r/selfhosted". */
export function draftLabels(publication: CampaignPublication) {
  const place = replyPlace(publication);
  const platform = platformName(publication.platform);
  const kind = kindNames[publication.kind] ?? "Post";
  if (place) {
    const preposition = place.startsWith("r/") ? "in" : "to";
    return { tab: place, title: `${kind} ${preposition} ${place}` };
  }
  const title = publication.content.title?.trim();
  return { tab: title && title.length <= 24 ? title : platform, title: title || `${platform} ${kind.toLowerCase()}` };
}

export type ListingAsk = {
  /** Every question the listings asked, once each, in the order they first came up. */
  questions: string[];
  /** Each listing waiting on answers, with the questions it asked. */
  listings: { id: string; revision: number; questions: string[] }[];
  /** Every directory the campaign is listing on, with where it stands. */
  directories: { id: string; name: string; state: "done" | "you" | "queued" | "failed" }[];
  message: string;
};

/** The brand details directory listings asked for, or undefined when none is waiting on an answer. */
export function listingAsk(publications: CampaignPublication[]): ListingAsk | undefined {
  const asking = publications.filter((item) => item.needsInput && submissions.has(item.kind));
  if (!asking.length) return undefined;
  const questions = [...new Set(asking.flatMap(({ needsInput }) => needsInput!.questions))];
  const directories = publications.filter(({ kind }) => submissions.has(kind)).map((item) => ({
    id: item.id,
    name: platformName(item.platform),
    state: item.status === "published" || item.alreadyListed ? "done" as const
      : item.needsInput || item.needsPassword || item.personStep || item.status === "pending_approval" ? "you" as const
        : item.status === "failed" && !item.skipped ? "failed" as const : "queued" as const,
  }));
  return {
    questions,
    listings: asking.map(({ id, revision, needsInput }) => ({ id, revision, questions: needsInput!.questions })),
    directories,
    message: asking[0].needsInput!.message,
  };
}

/** A task on the campaign's board that stopped until someone answers it. */
export type CampaignBlocker = {
  board: string;
  id: string;
  title: string;
  /** The agent the task is assigned to, such as "demo__publisher". */
  assignee: string;
  /** Why it stopped, in the agent's words. */
  reason: string;
  /** The agent's newest word on it, from its latest comment, when that says something new. */
  latest?: string;
  /** The open blocker an answer must match, and the answers its agent offered; absent when it couldn't be read. */
  block?: { event: number; options: string[] };
};

/** A publication that can't go further without the reviewer, other than a post or reply to approve. */
export type PublicationIssue = {
  id: string;
  platform: string;
  title: string;
  detail: string;
  /** What the reviewer does about it on the publication's own page. */
  action: string;
};

/** Publications held on the reviewer: a listing to approve, a password, a step in the publisher's browser or a
 * failed delivery. Listings waiting on brand details are left out; the Overview asks for those itself. */
export function publicationIssues(publications: CampaignPublication[]): PublicationIssue[] {
  return publications.flatMap((item): PublicationIssue[] => {
    const listing = submissions.has(item.kind);
    const name = listing ? platformName(item.platform) : draftLabels(item).title;
    const base = { id: item.id, platform: item.platform };
    if (item.needsInput || item.skipped || item.alreadyListed) return [];
    if (item.needsPassword) {
      return [{ ...base, title: `${name} needs its password`, detail: item.needsPassword.message, action: "Add password" }];
    }
    if (item.personStep) {
      return [{ ...base, title: `${name} needs you in the publisher’s browser`, detail: item.personStep.reason, action: "Open browser" }];
    }
    if (listing && item.status === "pending_approval") {
      const what = item.kind === "product-launch" ? "launch" : "listing";
      return [{ ...base, title: `The ${name} ${what} is ready for approval`,
        detail: `Check it before Publisher submits it.`, action: "Review" }];
    }
    if (item.status === "failed" && item.deliveryIssue) {
      return [{ ...base, title: listing ? `Couldn’t list on ${name}` : `${name} didn’t go out`,
        detail: item.deliveryIssue.error, action: "See why" }];
    }
    return [];
  }).reverse();
}

export type ActivityRow = {
  entry: CampaignActivityEntry;
  /** The agent's role, which picks its face. */
  role: string;
  who: string;
  /** "Now" while the session is still open; otherwise its time of day. */
  time: string;
  live: boolean;
  stuck: boolean;
  what: string;
};

export type ActivityDay = { label: string; rows: ActivityRow[] };

const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const day = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "short", day: "numeric" });
const stuckReasons = /error|fail|timeout|timed out|crash|killed|interrupt/i;
/** The work a person follows: an agent's own sessions, its Kanban tasks and its scheduled runs. */
const workCategories = new Set(["agent", "worker", "cron"]);
/** What an untitled session was doing, in words, while it runs and once it's done. */
const untitled: Record<string, [string, string]> = {
  agent: ["Working on the campaign", "Worked on the campaign"],
  worker: ["Working on a task", "Worked on a task"],
  cron: ["Running a scheduled check", "Ran a scheduled check"],
};
const fileName = /^[\w.-]+\.(?:log|md|json|txt|ya?ml|py|ts|sh)(?:\.\d+)?$/i;

/**
 * Whether an activity entry is work a person would follow. Log files, campaign chats (they're the chat panel) and
 * sessions an agent handed off to a helper (they show inside the session that started them) are left out.
 */
export function isWork(entry: CampaignActivityEntry) {
  return entry.kind === "session" && workCategories.has(entry.category) && !fileName.test(entry.title.trim());
}

/**
 * A session's title as a person reads it. A scheduled command such as "oma:campaign-review · Dec 09 11:39" becomes
 * "Campaign review" (the time is beside it already), and task IDs drop out: "Follow up on completed task t_6e20d499"
 * reads "Follow up on completed task".
 */
export function activityText(entry: CampaignActivityEntry, live: boolean) {
  const title = entry.title.trim().replace(/\s+/g, " ").replace(/ · [A-Z][a-z]{2} \d{1,2} \d{1,2}:\d{2}$/, "")
    .replace(/\s*\bt_[0-9a-f]{6,}\b/g, "").trim();
  const command = /^\/?[a-z0-9_-]+(?::[a-z0-9_-]+)+$/i.exec(title);
  const words = command ? title.split(":").at(-1)!.replace(/[-_]+/g, " ") : title;
  if (words) return words[0].toUpperCase() + words.slice(1);
  const [running, done] = untitled[entry.category] ?? untitled.agent;
  return live ? running : done;
}

/** The agents' work as a timeline grouped by day, newest first. */
export function activityDays(entries: CampaignActivityEntry[], agents: Record<string, string>, now = new Date()): ActivityDay[] {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const days = new Map<string, ActivityRow[]>();
  const sorted = entries.filter(isWork).sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  for (const entry of sorted) {
    const at = entry.at === null ? null : new Date(entry.at * 1000);
    const start = at && new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();
    const label = start === null ? "Earlier" : start === today ? "Today" : start === today - 86_400_000 ? "Yesterday" : day.format(at!);
    // A session without an end is running only while it's still active; one silent for half an hour has stopped.
    const live = !entry.status && at !== null && now.getTime() - at.getTime() < 30 * 60_000;
    const role = entry.profile && entry.profile !== "default" ? agentRole(entry.profile) : "Team lead";
    const row: ActivityRow = {
      entry, role, who: (entry.profile && agents[entry.profile]) || role,
      time: live ? "Now" : at ? clock.format(at) : "",
      live, stuck: stuckReasons.test(entry.status),
      what: activityText(entry, live),
    };
    days.set(label, [...(days.get(label) ?? []), row]);
  }
  return [...days].map(([label, rows]) => ({ label, rows }));
}
