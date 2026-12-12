/**
 * What the team lead's OMA blocks show: the workspace's campaigns and its publications from a week back to a week
 * ahead, read once for the chat, and which of them each block lists. Days are the person's own: the chat filters in
 * the browser, where "yesterday" means their yesterday.
 */

export type ReplyCampaign = { id: string; name: string; state: "setting-up" | "ready" | "running" | "stopping" };

export type ReplyPublication = {
  id: string; campaignId: string; campaignName: string;
  status: "draft" | "pending_approval" | "approved" | "publishing" | "published" | "failed";
  platform: string; title: string;
  /** When it goes or went live; null for a draft with no time yet. */
  at: string | null;
  /** The live post, once there is one. */
  url: string | null;
};

export type ReplyData = {
  campaigns: ReplyCampaign[];
  publications: ReplyPublication[];
  /** Campaigns whose publications couldn't be read. */
  unreadCampaigns: string[];
  /** The calendar was cut short or had items it couldn't read, so any list may miss some. */
  incomplete: boolean;
};

/** How far back and ahead the chat reads publications, in days: the longest period a block names, and a day more. */
export const replyWindowDays = 8;

export const pastPeriods = ["today", "yesterday", "last-7-days"] as const;
export const nextPeriods = ["today", "tomorrow", "next-7-days"] as const;
export type PastPeriod = (typeof pastPeriods)[number];
export type NextPeriod = (typeof nextPeriods)[number];

function midnight(now: Date, days: number) {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + days).getTime();
}

/** The start and end of a period, in milliseconds, in the browser's time zone. */
export function periodRange(period: PastPeriod | NextPeriod, now: Date, ahead: boolean): [number, number] {
  const time = now.getTime();
  if (ahead) {
    if (period === "tomorrow") return [midnight(now, 1), midnight(now, 2)];
    return [time, period === "next-7-days" ? midnight(now, 7) : midnight(now, 1)];
  }
  if (period === "yesterday") return [midnight(now, -1), midnight(now, 0)];
  return [period === "last-7-days" ? midnight(now, -6) : midnight(now, 0), midnight(now, 1)];
}

const inCampaign = (campaign?: string) => (item: ReplyPublication) => !campaign || item.campaignId === campaign;

function within(items: ReplyPublication[], [start, end]: [number, number]) {
  return items.filter(({ at }) => {
    const time = at ? Date.parse(at) : NaN;
    return time >= start && time < end;
  });
}

const byTime = (a: ReplyPublication, b: ReplyPublication) => Date.parse(a.at ?? "") - Date.parse(b.at ?? "");

/** What went out in the period, newest first. */
export function wentOut(data: ReplyData, period: PastPeriod, now: Date, campaign?: string) {
  const sent = data.publications.filter((item) => item.status === "published" && inCampaign(campaign)(item));
  return within(sent, periodRange(period, now, false)).sort((a, b) => byTime(b, a));
}

/** What is approved and goes out in the period, soonest first. */
export function comingUp(data: ReplyData, period: NextPeriod, now: Date, campaign?: string) {
  const going = data.publications.filter((item) => (item.status === "approved" || item.status === "publishing") && inCampaign(campaign)(item));
  return within(going, periodRange(period, now, true)).sort(byTime);
}

/** Drafts waiting for the person's OK: those with a time first, soonest first, then those without one. */
/** Whether a list of publications, for one campaign or all of them, may miss some. */
export function mayMiss(data: ReplyData, campaign?: string) {
  return data.incomplete || (campaign ? data.unreadCampaigns.includes(campaign) : data.unreadCampaigns.length > 0);
}

export function waitingForOk(data: ReplyData, campaign?: string) {
  return data.publications.filter((item) => item.status === "pending_approval" && inCampaign(campaign)(item))
    .sort((a, b) => (a.at ? 0 : 1) - (b.at ? 0 : 1) || byTime(a, b));
}
