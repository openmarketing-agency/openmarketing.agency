/**
 * Bounds what unauthenticated callers can make the Console spend on passwords.
 *
 * Each bcrypt check deliberately costs a few hundred milliseconds of CPU, so unbounded
 * concurrent sign-in requests could saturate a small host. `withPasswordWork` caps concurrent
 * hashing and rejects excess work with 429. Failed sign-ins are also counted per client
 * address and, as a backstop against distributed guessing, across every non-loopback
 * client. Loopback callers (SSH forwarding, the private recovery URL) keep their own
 * failure budget, and their password work goes ahead of queued public work and is never
 * refused, so a public attack cannot lock the operator out of private recovery.
 * Attempts still in progress count toward both limits, so concurrent requests cannot
 * slip past them.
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
const waiting: Array<{ resume: () => void; trusted: boolean }> = [];

/**
 * Run password hashing or verification within the concurrency budget. Trusted
 * (loopback) work queues ahead of public work and is never rejected; public work
 * beyond the queue limit gets 429 SERVER_BUSY.
 */
export async function withPasswordWork<T>(work: () => Promise<T>, trusted = false): Promise<T> {
  if (active >= MAX_CONCURRENT_HASHES) {
    if (!trusted && waiting.filter((w) => !w.trusted).length >= MAX_QUEUED_HASHES) throw apiError(429, ErrorCode.SERVER_BUSY);
    await new Promise<void>((resume) => {
      const entry = { resume, trusted };
      if (trusted) {
        const firstPublic = waiting.findIndex((w) => !w.trusted);
        waiting.splice(firstPublic === -1 ? waiting.length : firstPublic, 0, entry);
      } else waiting.push(entry);
    });
  } else {
    active++;
  }
  try {
    return await work();
  } finally {
    // Hand the slot straight to the next waiter, or release it.
    const next = waiting.shift();
    if (next) next.resume();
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

export function isLoopback(address: string): boolean {
  return address === "local" || address === "::1" || (isIP(address) === 4 && address.startsWith("127."));
}

const failures = new Map<string, number[]>();
let publicFailures: number[] = [];
const inFlight = new Map<string, number>();
let publicInFlight = 0;

function recent(times: number[] | undefined, now: number): number[] {
  return (times ?? []).filter((time) => now - time < FAILURE_WINDOW_MS);
}

function rateLimited(): never {
  throw apiError(429, ErrorCode.LOGIN_RATE_LIMITED);
}

/**
 * Admit a sign-in attempt before any password work, or reject it when recent failures
 * plus attempts still in progress would exceed its budget. Call the returned function
 * once the attempt has finished and any failure has been recorded.
 */
export function admitLogin(address: string, now = Date.now()): () => void {
  const own = recent(failures.get(address), now);
  if (own.length) failures.set(address, own);
  else failures.delete(address);
  if (own.length + (inFlight.get(address) ?? 0) >= MAX_FAILURES_PER_CLIENT) rateLimited();
  const pub = !isLoopback(address);
  if (pub) {
    publicFailures = recent(publicFailures, now);
    if (publicFailures.length + publicInFlight >= MAX_FAILURES_PUBLIC) rateLimited();
    publicInFlight++;
  }
  inFlight.set(address, (inFlight.get(address) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (inFlight.get(address) ?? 1) - 1;
    if (left > 0) inFlight.set(address, left);
    else inFlight.delete(address);
    if (pub) publicInFlight--;
  };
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
  inFlight.clear();
  publicInFlight = 0;
}
