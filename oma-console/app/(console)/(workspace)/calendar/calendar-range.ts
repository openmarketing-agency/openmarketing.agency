/** The month a calendar shows and the dates on its grid, independent of any time zone. */

const monthPattern = /^(\d{4})-(0[1-9]|1[0-2])$/;
const DAY = 86_400_000;

/** `YYYY-MM` from the query, or the month of `now` in UTC. */
export function monthParam(value: string | undefined, now: Date) {
  if (value && monthPattern.test(value)) return value;
  return now.toISOString().slice(0, 7);
}

/** The month before or after, as `YYYY-MM`. */
export function shiftMonth(month: string, by: number) {
  const [year, index] = month.split("-").map(Number);
  return new Date(Date.UTC(year, index - 1 + by, 1)).toISOString().slice(0, 7);
}

/**
 * Six Sunday-first weeks covering the month, as `YYYY-MM-DD` dates, and the range to read: one extra day either side
 * so every time zone's view of those dates is covered.
 */
export function calendarGrid(month: string) {
  const [year, index] = month.split("-").map(Number);
  const first = Date.UTC(year, index - 1, 1);
  const start = first - new Date(first).getUTCDay() * DAY;
  const days = Array.from({ length: 42 }, (_, offset) => new Date(start + offset * DAY).toISOString().slice(0, 10));
  return { days, start: new Date(start - DAY).toISOString(), end: new Date(start + 43 * DAY).toISOString() };
}

/** How the calendar lays out its days. */
export type CalendarLayout = "month" | "week" | "list";
export const layoutParam = (value: string | undefined): CalendarLayout => value === "week" || value === "list" ? value : "month";

const dayPattern = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/** The Sunday that starts the week holding `value` (`YYYY-MM-DD`), or the week of `now` in UTC. */
export function weekParam(value: string | undefined, now: Date) {
  const given = value && dayPattern.test(value) ? Date.parse(`${value}T00:00:00Z`) : NaN;
  // Date.parse rolls 30 February over into March; a day that doesn't exist falls back to today's week.
  const real = Number.isFinite(given) && new Date(given).toISOString().slice(0, 10) === value;
  const day = real ? given : Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return new Date(day - new Date(day).getUTCDay() * DAY).toISOString().slice(0, 10);
}

/** The week before or after, by its Sunday. */
export function shiftWeek(week: string, by: number) {
  return new Date(Date.parse(`${week}T00:00:00Z`) + by * 7 * DAY).toISOString().slice(0, 10);
}

/** A week's seven dates from its Sunday, and the range to read: one extra day either side, as for a month. */
export function weekGrid(week: string) {
  const start = Date.parse(`${week}T00:00:00Z`);
  const days = Array.from({ length: 7 }, (_, offset) => new Date(start + offset * DAY).toISOString().slice(0, 10));
  return { days, start: new Date(start - DAY).toISOString(), end: new Date(start + 8 * DAY).toISOString() };
}

/** The publication a calendar address opens beside the days: `campaign/publication`. */
export function openedParam(value: string | undefined) {
  const [campaignId, publicationId, ...rest] = value?.split("/") ?? [];
  return campaignId && publicationId && !rest.length ? { campaignId, publicationId } : undefined;
}
