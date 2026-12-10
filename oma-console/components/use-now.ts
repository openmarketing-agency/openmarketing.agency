/** The reader's clock, to the minute, for "2 h ago" and "Tue 09:00": null while the server renders, so both agree. */

"use client";

import { useSyncExternalStore } from "react";

const minute = 60_000;

function subscribe(notify: () => void) {
  const timer = window.setInterval(notify, minute / 2);
  return () => window.clearInterval(timer);
}

const browserMinute = () => Math.floor(Date.now() / minute) * minute;
const serverMinute = () => null;

export function useNow() {
  return useSyncExternalStore(subscribe, browserMinute, serverMinute);
}
