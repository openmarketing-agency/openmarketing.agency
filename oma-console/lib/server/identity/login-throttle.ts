/**
 * Bounds what unauthenticated callers can make the Console spend on passwords.
 *
 * Each Argon2id operation deliberately uses 64 MiB of memory, so unbounded concurrent
 * sign-in requests could exhaust a small host. `withPasswordWork` caps concurrent
 * hashing and rejects excess work with 429. Failed sign-ins are also counted per client
 * address and, as a backstop against distributed guessing, across every non-loopback
 * client. Loopback callers (SSH forwarding, the private recovery URL) keep their own
 * budget, so a public attack cannot lock the operator out of private recovery.
 *
 * State is in memory: the Console is a single process, and a restart clears it.
 */

import { isIP } from "node:net";

import { ErrorCode, apiError } from "../common/api-error";

const MAX_CONCURRENT_HASHES = 2;
const MAX_QUEUED_HASHES = 16;
export const FAILURE_WINDOW_MS = 15 * 60 * 1000;
export const MAX_FAILURES_PER_CLIENT = 10;
export const MAX_FAILURES_PUBLIC = 100;
const MAX_TRACKED_CLIENTS = 10_000;

let active = 0;
const waiting: Array<() => void> = [];

/** Run password hashing or verification within the concurrency budget. */
export async function withPasswordWork<T>(work: () => Promise<T>): Promise<T> {
  if (active >= MAX_CONCURRENT_HASHES) {
    if (waiting.length >= MAX_QUEUED_HASHES) throw apiError(429, ErrorCode.SERVER_BUSY);
    await new Promise<void>((resolve) => waiting.push(resolve));
  } else {
    active++;
  }
  try {
    return await work();
  } finally {
    // Hand the slot straight to the next waiter, or release it.
    const next = waiting.shift();
    if (next) next();
    else active--;
  }
}

/**
 * The client address for throttling. Traefik replaces any client-supplied
 * X-Forwarded-For and appends the socket peer, so the rightmost entry is the one
 * address a remote caller cannot forge. Behind an external proxy or tunnel this is
 * the proxy, which makes the per-client limit shared by all public traffic.
 */
export function clientAddress(forwardedFor: string | null | undefined): string {
  const last = forwardedFor?.split(",").at(-1)?.trim();
  return last && isIP(last.replace(/^::ffff:/, "")) ? last.replace(/^::ffff:/, "") : "local";
}

function isLoopback(address: string): boolean {
  return address === "local" || address === "::1" || (isIP(address) === 4 && address.startsWith("127."));
}

const failures = new Map<string, number[]>();
let publicFailures: number[] = [];

function recent(times: number[] | undefined, now: number): number[] {
  return (times ?? []).filter((time) => now - time < FAILURE_WINDOW_MS);
}

function rateLimited(): never {
  throw apiError(429, ErrorCode.LOGIN_RATE_LIMITED);
}

/** Reject a sign-in attempt before any password work when its budget is spent. */
export function assertLoginAllowed(address: string, now = Date.now()): void {
  const own = recent(failures.get(address), now);
  if (own.length) failures.set(address, own);
  else failures.delete(address);
  if (own.length >= MAX_FAILURES_PER_CLIENT) rateLimited();
  if (!isLoopback(address)) {
    publicFailures = recent(publicFailures, now);
    if (publicFailures.length >= MAX_FAILURES_PUBLIC) rateLimited();
  }
}

export function recordLoginFailure(address: string, now = Date.now()): void {
  const own = recent(failures.get(address), now);
  own.push(now);
  failures.delete(address); // Reinsert so the map stays ordered by last failure.
  failures.set(address, own);
  if (failures.size > MAX_TRACKED_CLIENTS) failures.delete(failures.keys().next().value!);
  if (!isLoopback(address)) publicFailures.push(now);
}

export function recordLoginSuccess(address: string): void {
  failures.delete(address);
}

/** Test-only reset of the process-wide counters. */
export function resetLoginThrottle(): void {
  failures.clear();
  publicFailures = [];
}
