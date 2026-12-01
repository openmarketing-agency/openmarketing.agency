/** Describes agent job schedules and maps simple schedules to editable presets without losing their saved syntax. */

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MONTH_NAMES = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

export const scheduleWeekdays = DAYS;
export const scheduleUnits = { m: "Minutes", h: "Hours", d: "Days" } as const;

type ScheduleUnit = keyof typeof scheduleUnits;
export type ScheduleDraft =
  | { kind: "daily"; time: string }
  | { kind: "weekly"; time: string; days: number[] }
  | { kind: "monthly"; time: string; date: string }
  | { kind: "interval" | "delay"; amount: string; unit: ScheduleUnit }
  | { kind: "once"; original?: string; localTime?: string }
  | { kind: "custom"; expression: string };

const durationPattern = /^(?:(every|in)\s+)?(\d*)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)$/i;
const wallTimePattern = "\\d{4}-\\d{2}-\\d{2}[T ]\\d{2}:\\d{2}(?::\\d{2}(?:\\.0{1,6})?)?";
const wallTimestampPattern = new RegExp(`^${wallTimePattern}$`);
const explicitInstantPattern = new RegExp(`^${wallTimePattern}(?:Z|[+-]\\d{2}:?\\d{2})$`);

/** Reads simple schedules into preset fields; advanced or legacy expressions stay editable verbatim. */
export function readScheduleDraft(schedule: string, timezone?: string): ScheduleDraft {
  const trimmed = schedule.trim();
  const duration = durationPattern.exec(trimmed);
  if (duration && Number.isSafeInteger(Number(duration[2] || 1)) && Number(duration[2] || 1) > 0) {
    return {
      kind: duration[1]?.toLowerCase() === "in" ? "delay" : "interval",
      amount: String(Number(duration[2] || 1)), unit: duration[3][0].toLowerCase() as ScheduleUnit,
    };
  }
  if ((explicitInstantPattern.test(trimmed) && Number.isFinite(Date.parse(trimmed)))
    || (timezone && wallTimestampPattern.test(trimmed) && canonicalWallTime(trimmed))) {
    return { kind: "once", original: trimmed };
  }

  const fields = trimmed.split(/\s+/);
  if (fields.length === 5) {
    const [minute, hour, date, month, day] = fields;
    if (/^\d{1,2}$/.test(minute) && Number(minute) < 60 && /^\d{1,2}$/.test(hour) && Number(hour) < 24 && month === "*") {
      const time = `${pad(Number(hour))}:${pad(Number(minute))}`;
      if (date === "*" && day === "*") return { kind: "daily", time };
      if (date === "*") {
        const days = values(day, 0, 7, DAY_NAMES);
        if (days) return { kind: "weekly", time, days: [...new Set(days.map((value) => value % 7))].sort((a, b) => a - b) };
      }
      if (day === "*" && /^\d{1,2}$/.test(date) && Number(date) >= 1 && Number(date) <= 31) {
        return { kind: "monthly", time, date: String(Number(date)) };
      }
    }
  }
  return { kind: "custom", expression: schedule };
}

/** Returns true for one-shot presets and legacy one-shot expressions. */
export function isOneTimeSchedule(draft: ScheduleDraft): boolean {
  return draft.kind === "once" || draft.kind === "delay" || (draft.kind === "custom"
    && /^(?:in\s|\d{4}-\d{2}-\d{2})/i.test(draft.expression.trim()));
}

function canonicalWallTime(entered: string): string {
  if (!wallTimestampPattern.test(entered)) return "";
  const wall = entered.replace(" ", "T").replace(/\.0+$/, "");
  const normalized = wall.length === 16 ? `${wall}:00` : wall;
  const time = new Date(`${normalized}Z`);
  return Number.isFinite(time.getTime()) && time.toISOString().slice(0, 19) === normalized ? normalized : "";
}

/** Formats a stored one-time schedule for a wall-clock picker in its selected IANA zone. */
export function localScheduleInput(schedule: string, timezone: string): string {
  if (wallTimestampPattern.test(schedule)) return canonicalWallTime(schedule);
  if (!explicitInstantPattern.test(schedule)) return "";
  const date = new Date(schedule);
  if (!Number.isFinite(date.getTime())) return "";
  try {
    const formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone: timezone, calendar: "iso8601", numberingSystem: "latn", hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
    const { year, month, day, hour, minute, second } = Object.fromEntries(formatter.formatToParts(date).map(({ type, value }) => [type, value]));
    return `${year.padStart(4, "0")}-${month}-${day}T${hour}:${minute}:${second}`;
  } catch (error) {
    if (error instanceof RangeError) return "";
    throw error;
  }
}

/** Serializes presets. The scheduler resolves wall times with its IANA data and checks DST transitions. */
export function scheduleFromDraft(draft: ScheduleDraft, timezone = "UTC"): string {
  switch (draft.kind) {
    case "custom": return draft.expression;
    case "interval":
    case "delay": {
      const amount = Number(draft.amount);
      if (!Number.isSafeInteger(amount) || amount < 1) return "";
      return `${draft.kind === "interval" ? "every" : "in"} ${amount}${draft.unit}`;
    }
    case "once": {
      if (draft.localTime === undefined) return draft.original ?? "";
      const entered = canonicalWallTime(draft.localTime);
      // Keep an existing offset even when the picker shows the same wall clock in a repeated hour.
      if (entered && draft.original && localScheduleInput(draft.original, timezone) === entered) return draft.original;
      return entered;
    }
    case "daily":
    case "weekly":
    case "monthly": {
      if (!draft.time || (draft.kind === "weekly" && !draft.days.length) || (draft.kind === "monthly" && !draft.date)) return "";
      const [hour, minute] = draft.time.split(":").map(Number);
      return `${minute} ${hour} ${draft.kind === "monthly" ? Number(draft.date) : "*"} * ${draft.kind === "weekly" ? draft.days.join(",") : "*"}`;
    }
  }
}

/** Returns a readable description of a five-field cron expression, or the schedule as saved. */
export function describeSchedule(schedule: string): string {
  const fields = schedule.trim().split(/\s+/);
  if (fields.length !== 5) return schedule;
  const [minute, hour, dayOfMonth, month, dayOfWeek] = fields;
  const time = describeTime(minute, hour);
  const days = describeDays(dayOfMonth, month, dayOfWeek);
  if (!time || !days) return schedule;
  return time.recurring
    ? days === "Every day" ? time.text : `${time.text}, ${lowerFirst(days)}`
    : `${days} at ${time.text}`;
}

function describeTime(minute: string, hour: string): { text: string; recurring: boolean } | undefined {
  const minutes = values(minute, 0, 59);
  const minuteStep = step(minute, 0, 59);
  const hourStep = step(hour, 0, 23);

  if (hour === "*") {
    if (minute === "*") return { text: "Every minute", recurring: true };
    if (minuteStep) return { text: `Every ${minuteStep} minutes`, recurring: true };
    if (minutes?.length === 1) {
      return { text: minutes[0] === 0 ? "Every hour" : `Every hour at :${pad(minutes[0])}`, recurring: true };
    }
    return undefined;
  }
  if (hourStep && minutes?.length === 1) {
    const every = hourStep === 1 ? "Every hour" : `Every ${hourStep} hours`;
    return { text: minutes[0] === 0 ? every : `${every} at :${pad(minutes[0])}`, recurring: true };
  }
  const hours = values(hour, 0, 23);
  if (!hours || minutes?.length !== 1 || hours.length > 4) return undefined;
  return { text: list(hours.map((value) => `${pad(value)}:${pad(minutes[0])}`)), recurring: false };
}

function describeDays(dayOfMonth: string, month: string, dayOfWeek: string): string | undefined {
  const months = month === "*" ? [] : values(month, 1, 12, MONTH_NAMES, 1);
  if (!months) return undefined;
  const inMonths = months.length ? ` in ${list(months.map((value) => MONTHS[value - 1]))}` : "";

  if (dayOfMonth === "*" && dayOfWeek === "*") return "Every day" + inMonths;
  if (dayOfMonth === "*") {
    const weekdays = values(dayOfWeek, 0, 7, DAY_NAMES);
    if (!weekdays) return undefined;
    const days = [...new Set(weekdays.map((value) => value % 7))].sort((a, b) => a - b);
    const label = days.join() === "1,2,3,4,5" ? "Weekdays"
      : days.join() === "0,6" ? "Weekends"
        : days.length === 7 ? "Every day"
          : days.length === 1 ? `Every ${DAYS[days[0]]}` : list(days.map((value) => DAYS[value] + "s"));
    return label + inMonths;
  }
  // Cron runs when either day field matches, which a short sentence would misstate.
  if (dayOfWeek !== "*") return undefined;
  const dates = values(dayOfMonth, 1, 31);
  if (!dates) return undefined;
  const on = list(dates.map(ordinal));
  return months.length ? `On the ${on}${inMonths}` : `Monthly on the ${on}`;
}

/** Expands numbers, names, ranges, and comma lists; returns undefined for anything else. */
function values(field: string, min: number, max: number, names: string[] = [], nameOffset = 0): number[] | undefined {
  const result: number[] = [];
  for (const part of field.split(",")) {
    const range = part.split("-");
    if (range.length > 2) return undefined;
    const start = parse(range[0], names, nameOffset);
    const end = range.length === 2 ? parse(range[1], names, nameOffset) : start;
    if (start === undefined || end === undefined || start < min || end > max || start > end) return undefined;
    for (let value = start; value <= end; value++) result.push(value);
  }
  return [...new Set(result)];
}

function parse(value: string, names: string[], offset: number): number | undefined {
  if (/^\d+$/.test(value)) return Number(value);
  const index = names.indexOf(value.toLowerCase());
  return index === -1 ? undefined : index + offset;
}

/** Reads a whole-range step such as every 15 minutes; offsets and partial ranges are not described. */
function step(field: string, min: number, max: number): number | undefined {
  const match = /^(?:\*|(\d+)-(\d+))\/(\d+)$/.exec(field);
  if (!match) return undefined;
  if (match[1] !== undefined && (Number(match[1]) !== min || Number(match[2]) !== max)) return undefined;
  const size = Number(match[3]);
  return size > 0 && size <= max ? size : undefined;
}

function list(items: string[]): string {
  return items.length < 3 ? items.join(" and ") : `${items.slice(0, -1).join(", ")}, and ${items.at(-1)}`;
}

function ordinal(value: number): string {
  const suffix = value % 100 >= 11 && value % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][value % 10] ?? "th";
  return value + suffix;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function lowerFirst(text: string): string {
  return /^(Every|Weekdays|Weekends|On|Monthly)/.test(text) ? text.charAt(0).toLowerCase() + text.slice(1) : text;
}
