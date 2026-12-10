/**
 * Drafts the reviewer already asked the agents about, kept in this browser by revision: the list marks them until
 * a new revision arrives, so nobody asks twice for the same change.
 */

import { useMemo, useSyncExternalStore } from "react";

const storageKey = "oma-approvals-asked";
const kept = 200;
const listeners = new Set<() => void>();

function read() {
  try {
    return window.localStorage.getItem(storageKey) ?? "{}";
  } catch {
    return "{}";
  }
}

function parse(raw: string): Record<string, number> {
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, number] => Number.isInteger(entry[1])));
  } catch {
    return {};
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => { if (event.key === storageKey) listener(); };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/** Each asked-about draft's key with the revision it was asked about. Empty until the page runs in a browser. */
export function useAsked() {
  const raw = useSyncExternalStore(subscribe, read, () => "{}");
  return useMemo(() => parse(raw), [raw]);
}

/** Remembers that the reviewer asked about this revision of a draft. */
export function markAsked(key: string, revision: number) {
  const entries = Object.entries(parse(read())).filter(([name]) => name !== key).slice(-(kept - 1));
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(Object.fromEntries([...entries, [key, revision]])));
  } catch {
    return;
  }
  for (const listener of listeners) listener();
}
