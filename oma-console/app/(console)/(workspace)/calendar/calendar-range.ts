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
