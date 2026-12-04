/** Sign-in throttling and the password-work budget. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { ApiError } from "../lib/server/common/api-error";
import {
  FAILURE_WINDOW_MS, MAX_FAILURES_PER_CLIENT, MAX_FAILURES_PUBLIC, assertLoginAllowed, clientAddress,
  recordLoginFailure, recordLoginSuccess, resetLoginThrottle, withPasswordWork,
} from "../lib/server/identity/login-throttle";

const limited = (detail: string) => (error: unknown) => error instanceof ApiError && error.status === 429 && error.detail === detail;

test("the client address is the rightmost forwarded entry, never a spoofable leftmost one", () => {
  assert.equal(clientAddress("6.6.6.6, 203.0.113.7"), "203.0.113.7");
  assert.equal(clientAddress("203.0.113.7"), "203.0.113.7");
  assert.equal(clientAddress("::ffff:127.0.0.1"), "127.0.0.1");
  assert.equal(clientAddress("not-an-address"), "local");
  assert.equal(clientAddress(null), "local");
});

test("failures lock one client out for the window while others and success stay unaffected", () => {
  resetLoginThrottle();
  const now = 1_000_000;
  for (let i = 0; i < MAX_FAILURES_PER_CLIENT; i++) {
    assertLoginAllowed("203.0.113.7", now);
    recordLoginFailure("203.0.113.7", now);
  }
  assert.throws(() => assertLoginAllowed("203.0.113.7", now), limited("LOGIN_RATE_LIMITED"));
  assert.doesNotThrow(() => assertLoginAllowed("198.51.100.1", now));
  assert.doesNotThrow(() => assertLoginAllowed("203.0.113.7", now + FAILURE_WINDOW_MS));

  recordLoginFailure("198.51.100.1", now);
  recordLoginSuccess("198.51.100.1");
  for (let i = 0; i < MAX_FAILURES_PER_CLIENT - 1; i++) recordLoginFailure("198.51.100.1", now);
  assert.doesNotThrow(() => assertLoginAllowed("198.51.100.1", now));
});

test("distributed public failures trip the shared limit but loopback recovery keeps working", () => {
  resetLoginThrottle();
  const now = 2_000_000;
  for (let i = 0; i < MAX_FAILURES_PUBLIC; i++) recordLoginFailure(`10.0.${Math.floor(i / 250)}.${i % 250}`, now);
  assert.throws(() => assertLoginAllowed("192.0.2.200", now), limited("LOGIN_RATE_LIMITED"));
  assert.doesNotThrow(() => assertLoginAllowed("127.0.0.1", now));
  assert.doesNotThrow(() => assertLoginAllowed("local", now));
  assert.doesNotThrow(() => assertLoginAllowed("192.0.2.200", now + FAILURE_WINDOW_MS));
});

test("password work runs at most two at a time and rejects a flood instead of queuing it", async () => {
  let running = 0, peak = 0;
  const releases: Array<() => void> = [];
  const work = () => withPasswordWork(async () => {
    peak = Math.max(peak, ++running);
    await new Promise<void>((resolve) => releases.push(resolve));
    running--;
  });
  const accepted = Array.from({ length: 18 }, work);
  await assert.rejects(work(), limited("SERVER_BUSY"));
  while (releases.length || running) {
    releases.splice(0).forEach((release) => release());
    await new Promise((resolve) => setImmediate(resolve));
  }
  await Promise.all(accepted);
  assert.equal(peak, 2);
  await assert.doesNotReject(withPasswordWork(async () => {}));
});
