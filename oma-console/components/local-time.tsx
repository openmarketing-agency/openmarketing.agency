/** A time in the reader's own time zone; the server renders UTC, so this fills in after hydration. */
"use client";

import { useSyncExternalStore } from "react";

const format = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const utc = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC" });
const subscribe = () => () => {};

export function LocalTime({ at }: { at: number }) {
  const date = new Date(at * 1000);
  const text = useSyncExternalStore(subscribe, () => format.format(date), () => `${utc.format(date)} UTC`);
  return <time dateTime={date.toISOString()}>{text}</time>;
}

const day = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const utcDay = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", timeZone: "UTC" });

/** A day, such as "Dec 10", in the reader's own time zone; the server renders the UTC day. */
export function LocalDate({ at }: { at: number }) {
  const date = new Date(at * 1000);
  const text = useSyncExternalStore(subscribe, () => day.format(date), () => utcDay.format(date));
  return <time dateTime={date.toISOString()}>{text}</time>;
}
