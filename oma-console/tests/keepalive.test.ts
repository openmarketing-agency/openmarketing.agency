import assert from "node:assert/strict";
import { test } from "node:test";
import { KeepAliveCutError, unwrapKeepAlive } from "../lib/keepalive";
import { json, keepAliveJson } from "../lib/server/http";

async function readLines(response: Response, until: number) {
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let text = "";
  while (text.split("\n").filter(Boolean).length < until) {
    const { value, done } = await reader.read();
    if (done) break;
    text += value;
  }
  reader.releaseLock();
  return text.split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

test("a slow answer is kept alive with pings, then carries the exact status and body", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let finish!: (response: Response) => void;
  const response = keepAliveJson(() => new Promise((resolve) => { finish = resolve; }), "unused");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/x-ndjson");
  const pending = readLines(response, 3);
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(15_000);
  t.mock.timers.tick(15_000);
  finish(json({ error: "The app did not accept these settings." }, 409));
  assert.deepEqual(await pending, [
    { type: "ping" }, { type: "ping" },
    { type: "result", status: 409, body: { error: "The app did not accept these settings." } },
  ]);
});

test("the reader gets back the carried response, and a failure becomes a 503 with the given message", async () => {
  const carried = await unwrapKeepAlive(keepAliveJson(async () => json({ routes: [] }, 200), "unused"));
  assert.equal(carried.status, 200);
  assert.deepEqual(await carried.json(), { routes: [] });

  const failed = await unwrapKeepAlive(keepAliveJson(async () => { throw new Error("boom"); }, "Couldn’t manage local apps."));
  assert.equal(failed.status, 503);
  assert.deepEqual(await failed.json(), { error: "Couldn’t manage local apps." });
});

test("a stream cut before its result is reported, and ordinary responses pass through untouched", async () => {
  const cut = new Response('{"type":"ping"}\n{"type":"res', { headers: { "Content-Type": "application/x-ndjson" } });
  await assert.rejects(unwrapKeepAlive(cut), KeepAliveCutError);

  const plain = json({ error: "Invalid catalog app ID." }, 422);
  assert.equal(await unwrapKeepAlive(plain), plain);
});
