/** Sign-in throttling and the password-work budget. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { ApiError } from "../lib/server/common/api-error";
import { verifyPassword } from "../lib/server/identity/password";
import {
  FAILURE_WINDOW_MS, MAX_FAILURES_PER_CLIENT, MAX_FAILURES_PUBLIC, admitLogin, clientAddress,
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
    admitLogin("203.0.113.7", now)();
    recordLoginFailure("203.0.113.7", now);
  }
  assert.throws(() => admitLogin("203.0.113.7", now)(), limited("LOGIN_RATE_LIMITED"));
  assert.doesNotThrow(() => admitLogin("198.51.100.1", now)());
  assert.doesNotThrow(() => admitLogin("203.0.113.7", now + FAILURE_WINDOW_MS)());

  recordLoginFailure("198.51.100.1", now);
  recordLoginSuccess("198.51.100.1");
  for (let i = 0; i < MAX_FAILURES_PER_CLIENT - 1; i++) recordLoginFailure("198.51.100.1", now);
  assert.doesNotThrow(() => admitLogin("198.51.100.1", now)());
});

test("distributed public failures trip the shared limit but loopback recovery keeps working", () => {
  resetLoginThrottle();
  const now = 2_000_000;
  for (let i = 0; i < MAX_FAILURES_PUBLIC; i++) recordLoginFailure(`10.0.${Math.floor(i / 250)}.${i % 250}`, now);
  assert.throws(() => admitLogin("192.0.2.200", now)(), limited("LOGIN_RATE_LIMITED"));
  assert.doesNotThrow(() => admitLogin("127.0.0.1", now)());
  assert.doesNotThrow(() => admitLogin("local", now)());
  assert.doesNotThrow(() => admitLogin("192.0.2.200", now + FAILURE_WINDOW_MS)());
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

test("attempts still in progress count toward the per-client and public limits", () => {
  resetLoginThrottle();
  const now = 3_000_000;
  const open = Array.from({ length: MAX_FAILURES_PER_CLIENT }, () => admitLogin("203.0.113.50", now));
  assert.throws(() => admitLogin("203.0.113.50", now), limited("LOGIN_RATE_LIMITED"));
  open.forEach((release) => release());
  assert.doesNotThrow(() => admitLogin("203.0.113.50", now)());

  resetLoginThrottle();
  const many = Array.from({ length: MAX_FAILURES_PUBLIC }, (_, i) => admitLogin(`10.1.${Math.floor(i / 250)}.${i % 250}`, now));
  assert.throws(() => admitLogin("192.0.2.77", now), limited("LOGIN_RATE_LIMITED"));
  assert.doesNotThrow(() => admitLogin("127.0.0.1", now)());
  many.forEach((release) => release());
  const release = admitLogin("192.0.2.77", now);
  release(); release();
  assert.doesNotThrow(() => admitLogin("192.0.2.77", now)());
  resetLoginThrottle();
});

test("loopback work is never refused and runs before queued public work", async () => {
  const releases: Array<() => void> = [], order: string[] = [];
  const block = (label: string, trusted = false) => withPasswordWork(async () => {
    order.push(label);
    await new Promise<void>((resolve) => releases.push(resolve));
  }, trusted);
  const running = [block("a"), block("b")];
  const queued = Array.from({ length: 16 }, (_, i) => block(`p${i}`));
  await assert.rejects(block("rejected"), limited("SERVER_BUSY"));
  const recovery = block("recovery", true);
  while (releases.length || order.length < 19) {
    releases.splice(0).forEach((release) => release());
    await new Promise((resolve) => setImmediate(resolve));
  }
  await Promise.all([...running, ...queued, recovery]);
  assert.equal(order[2], "recovery");
});

test("a full queue surfaces as SERVER_BUSY, not as a wrong password", async () => {
  const releases: Array<() => void> = [];
  const hold = () => withPasswordWork(() => new Promise<void>((resolve) => releases.push(resolve)));
  const held = Array.from({ length: 18 }, hold);
  const argonHash = "$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHQ$aGFzaA";
  await assert.rejects(verifyPassword("anything", argonHash), limited("SERVER_BUSY"));
  await assert.rejects(verifyPassword("anything", "$2b$04$abcdefghijklmnopqrstuuJ0Zr1qY8m1aG7b5i3n2W4cE6s8uQe"), limited("SERVER_BUSY"));
  while (releases.length) { releases.splice(0).forEach((r) => r()); await new Promise((resolve) => setImmediate(resolve)); }
  await Promise.all(held);
  assert.deepEqual(await verifyPassword("anything", "not-a-hash"), { verified: false, updatedHash: null });
});
