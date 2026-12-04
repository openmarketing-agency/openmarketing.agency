import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { pollPublicAccess } from "../lib/public-access-polling";

function pollClock(t: TestContext) {
  let next = 0;
  const timers = new Map<number, () => void>();
  t.mock.method(globalThis, "setTimeout", (callback: () => void, delay: number) => {
    assert.ok(delay > 0, "Read polls must be spaced out");
    timers.set(++next, callback);
    return next;
  });
  t.mock.method(globalThis, "clearTimeout", (id: number) => { timers.delete(id); });
  return {
    timers,
    async tick() {
      const timer = timers.entries().next().value;
      assert.ok(timer, "Expected one scheduled read");
      timers.delete(timer[0]);
      timer[1]();
      await Promise.resolve();
    },
  };
}

test("polling retries a failed read and stops after the last pending target resolves", async (t) => {
  const clock = pollClock(t);
  const statuses = ["error", "pending", "verified"] as const;
  const accepted: string[] = [];
  let reads = 0;
  const stop = pollPublicAccess(async () => {
    const status = statuses[reads++];
    if (status === "error") throw new Error("Temporary failure");
    return status;
  }, (status) => {
    accepted.push(status);
    return status === "pending";
  });
  assert.equal(reads, 0);
  await clock.tick();
  await clock.tick();
  await clock.tick();
  assert.equal(reads, 3);
  assert.deepEqual(accepted, ["pending", "verified"]);
  assert.equal(clock.timers.size, 0);
  stop();
});

test("cancelling an in-flight read before a mutation ignores its stale response", async (t) => {
  const clock = pollClock(t);
  const pending = Promise.withResolvers<string>();
  let signal: AbortSignal | undefined;
  let reads = 0;
  const accepted: string[] = [];
  const stop = pollPublicAccess((abortSignal) => {
    signal = abortSignal;
    reads++;
    return pending.promise;
  }, (status) => { accepted.push(status); return true; });
  await clock.tick();
  assert.equal(reads, 1);
  assert.equal(clock.timers.size, 0, "Don't overlap reads while a response is pending");
  assert.equal(signal?.aborted, false);
  stop();
  assert.equal(signal?.aborted, true);
  pending.resolve("stale");
  await pending.promise;
  assert.deepEqual(accepted, []);
  assert.equal(clock.timers.size, 0);
});

test("closing the UI before the next read cancels the scheduled poll", (t) => {
  const clock = pollClock(t);
  const stop = pollPublicAccess(() => assert.fail("a closed UI should not poll"), () => true);
  assert.equal(clock.timers.size, 1);
  stop();
  assert.equal(clock.timers.size, 0);
});
