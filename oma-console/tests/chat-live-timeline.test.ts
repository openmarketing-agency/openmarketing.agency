import assert from "node:assert/strict";
import { test } from "node:test";

import type { ChatMessage } from "../lib/agent-chat";
import { liveChatTimeline, type LiveReply } from "../lib/chat-live-timeline";

const reply = (key: number, message: string): LiveReply => ({ key, phase: "update", message });
const order = (items: ReturnType<typeof liveChatTimeline>["items"]) =>
  items.map((item) => item.kind === "guidance" ? "you: " + item.text : "agent: " + item.message);

test("guidance stays below the reply on screen when it was sent, above later replies", () => {
  const { items } = liveChatTimeline([], [reply(0, "Checking the site"), reply(1, "Saving the brand")],
    [{ id: "g", text: "skip the blog", after: 0 }]);
  assert.deepEqual(order(items), ["agent: Checking the site", "you: skip the blog", "agent: Saving the brand"]);
});

test("guidance sent before any reply, or anchored to one that left the feed, leads the live replies", () => {
  const { items } = liveChatTimeline([], [reply(5, "Later")],
    [{ id: "a", text: "first" }, { id: "b", text: "old", after: 2 }]);
  assert.deepEqual(order(items), ["you: first", "you: old", "agent: Later"]);
});

test("the steer Hermes saved mid-run is hidden while its bubble is shown", () => {
  const messages: ChatMessage[] = [
    { id: "s:1", role: "user", text: "make a brand" },
    { id: "s:9", role: "user", text: "skip the blog" },
  ];
  const timeline = liveChatTimeline(messages, [reply(0, "Checking")], [{ id: "g", text: "skip the blog\n", after: 0 }]);
  assert.deepEqual(timeline.messages.map(({ id }) => id), ["s:1"]);
  assert.equal(liveChatTimeline(messages, [], []).messages, messages);
});
