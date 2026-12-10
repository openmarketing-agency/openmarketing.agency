/** What the calendar says about each publication: its state, its words, where it goes, and how the list groups days. */

import { draftChannel } from "@/lib/draft-identity";
import { platformName } from "@/lib/publication-labels";
import type { CalendarPublication } from "@/lib/server/agent-publications";

/** The four states the calendar colours. */
export type CalendarState = "scheduled" | "waiting" | "hold" | "posted";

export function calendarState({ status }: Pick<CalendarPublication, "status">): CalendarState {
  if (status === "published") return "posted";
  if (status === "failed") return "hold";
  if (status === "pending_approval") return "waiting";
  return "scheduled";
}

/** The legend's words for each state, and the shorter ones on a list row's tag. */
export const stateWords: Record<CalendarState, { long: string; short: string }> = {
  scheduled: { long: "Scheduled", short: "Scheduled" },
  waiting: { long: "Waiting for you", short: "Waiting" },
  hold: { long: "On hold", short: "On hold" },
  posted: { long: "Posted", short: "Posted" },
};

/** The open publication's tag: its state, or what a draft or a post on its way is doing. */
export function statusTag(item: Pick<CalendarPublication, "status"> & { at: string | null }) {
  if (item.status === "draft") return "Draft";
  if (item.status === "publishing") return "Going out";
  if (item.status === "approved" && !item.at) return "Approved";
  return stateWords[calendarState(item)].long;
}

const kindWords: Record<CalendarPublication["kind"], string> = {
  post: "Post", reply: "Reply", "directory-listing": "Directory listing", "product-launch": "Product launch",
  "pull-request": "Pull request",
};

/** A publication's title, or its first line, short enough for a calendar cell. */
export function itemHeadline(item: Pick<CalendarPublication, "title" | "excerpt" | "kind">) {
  const line = item.title.trim() || item.excerpt.split("\n").map((part) => part.trim()).find(Boolean) || "";
  if (!line) return kindWords[item.kind];
  return line.length > 90 ? line.slice(0, 89).trimEnd() + "…" : line;
}

/** Where it goes: "Reddit · r/selfhosted", or a newsletter or blog by its channel and then its service, "Newsletter · Pulse · via Listmonk". */
export function itemWhere({ platform, kind, account }: Pick<CalendarPublication, "platform" | "kind" | "account">, place = account) {
  if (!platform) return "No destination yet";
  const name = platformName(platform);
  const channel = draftChannel({ platform, kind });
  const label = channel === "email" || channel === "web" ? channelLabel(channel) : name;
  return [label, place !== name && place !== label ? place : "", label !== name ? `via ${name}` : ""].filter(Boolean).join(" · ");
}

/** The key the calendar's address opens a publication by: `campaign/publication`. */
export const itemKey = (item: Pick<CalendarPublication, "campaignId" | "id">) => `${item.campaignId}/${item.id}`;

const channelWords: Record<string, string> = { email: "Newsletter", web: "Blog", directories: "Directories" };
export const channelLabel = (channel: string) => channelWords[channel] ?? platformName(channel);

/** The channels the publications fall under, most first, each with how many and a platform to draw its logo. */
export function calendarChannels(items: CalendarPublication[]) {
  const counts = new Map<string, { count: number; platform: string }>();
  for (const item of items) {
    if (!item.platform && item.kind !== "directory-listing" && item.kind !== "product-launch") continue;
    const channel = draftChannel(item);
    const known = counts.get(channel);
    counts.set(channel, { count: (known?.count ?? 0) + 1, platform: known?.platform ?? item.platform });
  }
  return [...counts].sort(([, a], [, b]) => b.count - a.count);
}

const DAY = 86_400_000;
const dayWords = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });

/** "Today · Thu 10 Dec", "Tomorrow · Fri 11 Dec", or "Sat 12 Dec", for a `YYYY-MM-DD` day. */
export function dayHeading(day: string, today: string | null) {
  const at = Date.parse(`${day}T12:00:00Z`);
  const words = dayWords.format(at);
  if (today === day) return `Today · ${words}`;
  if (today && new Date(Date.parse(`${today}T12:00:00Z`) + DAY).toISOString().slice(0, 10) === day) return `Tomorrow · ${words}`;
  return words;
}

/**
 * The list's days: the month's dated publications by day, in time order. In the month that holds today, the days
 * before it fold into one group, so the list opens on what comes next.
 */
export function listDays(items: CalendarPublication[], dayOf: (at: string) => string, month: string, today: string | null) {
  const byDay = new Map<string, CalendarPublication[]>();
  for (const item of [...items].sort((a, b) => Date.parse(a.at ?? "") - Date.parse(b.at ?? ""))) {
    if (!item.at) continue;
    const day = dayOf(item.at);
    if (!day.startsWith(month)) continue;
    byDay.set(day, [...(byDay.get(day) ?? []), item]);
  }
  const days = [...byDay.keys()].sort();
  const fold = today !== null && today.startsWith(month);
  return {
    earlier: fold ? days.filter((day) => day < today).flatMap((day) => byDay.get(day) ?? []) : [],
    days: days.filter((day) => !fold || day >= today).map((day) => ({ day, items: byDay.get(day) ?? [] })),
  };
}

/** "8 posted" when everything before today went out, otherwise "8 items". */
export function earlierCount(items: CalendarPublication[]) {
  return items.every(({ status }) => status === "published") ? `${items.length} posted`
    : `${items.length} ${items.length === 1 ? "item" : "items"}`;
}
