/** Checks the team lead's replies in the Console: words and one OpenUI program, its components, and the notes that ask for it. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { createParser, type LibrarySpec } from "@openuidev/lang-core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { ReplyBlocksProvider } from "../components/reply-blocks";
import { ReplyView } from "../components/reply-view";
import { comingUp, mayMiss, periodRange, waitingForOk, wentOut, type ReplyData, type ReplyPublication } from "../lib/reply-blocks";
import { replyLibrary } from "../lib/reply-library";
import { splitReply } from "../lib/reply-program";
import { chatInstructions, replyExamples } from "../lib/server/chat-instructions";
import spec from "../lib/server/reply-library.spec.json";

const parser = createParser((spec as LibrarySpec).schema!, (spec as LibrarySpec).root);

test("A reply splits into its words and its one program", async (t) => {
  await t.test("words only", () => {
    assert.deepEqual(splitReply("Nothing went out yesterday."), { words: "Nothing went out yesterday.", program: null, open: false });
  });
  await t.test("words, then a program", () => {
    const parts = splitReply("6 things went out.\n\n```openui\nroot = Card([went])\nwent = WentOut(\"yesterday\")\n```");
    assert.deepEqual(parts, { words: "6 things went out.", program: "root = Card([went])\nwent = WentOut(\"yesterday\")", open: false });
  });
  await t.test("a program still coming in", () => {
    assert.deepEqual(splitReply("Here's the week.\n```openui\nroot = Card([a"), { words: "Here's the week.", program: "root = Card([a", open: true });
  });
  await t.test("words after the program stay, a second program doesn't", () => {
    const parts = splitReply("Before.\n```openui\nroot = Card([a])\n```\nAfter.\n```openui\nroot = Card([b])\n```");
    assert.equal(parts.words, "Before.\n\nAfter.");
    assert.equal(parts.program, "root = Card([a])");
  });
  await t.test("another code block is only words", () => {
    const text = "Run this:\n```bash\nls\n```";
    assert.deepEqual(splitReply(text), { words: text, program: null, open: false });
  });
});

test("The Console's notes ask for the reply components, and their examples parse with the library", () => {
  for (const { reply } of replyExamples) {
    const { words, program } = splitReply(reply);
    assert.ok(words, "an example starts with words");
    assert.ok(program, "an example carries a program");
    const { root, meta } = parser.parse(program);
    assert.equal(root?.typeName, "Card");
    assert.deepEqual(meta.errors, []);
    assert.deepEqual(meta.unresolved, []);
    assert.deepEqual(meta.orphaned, []);
  }
  assert.match(chatInstructions, /```openui/);
  assert.match(chatInstructions, /WentOut\(period: "today" \| "yesterday" \| "last-7-days", campaign\?: string\)/);
  assert.doesNotMatch(chatInstructions, /charts for trends|forms for input/, "only components the library has");
  assert.match(chatInstructions, /replaces the emoji status layout/);
});

test("The reply library's spec is up to date", () => {
  assert.deepEqual(spec, JSON.parse(JSON.stringify(replyLibrary.toSpec())));
});

const item = (fields: Partial<ReplyPublication> & Pick<ReplyPublication, "id" | "status">): ReplyPublication => ({
  campaignId: "buying-intent", campaignName: "Buying-Intent Listening", platform: "reddit", title: "Reply in r/selfhosted", at: null, url: null,
  ...fields,
});
// Noon on Wed 10 Jan 2035, in the test's own time zone.
const now = new Date(2035, 0, 10, 12, 0);
const at = (day: number, hour: number) => new Date(2035, 0, day, hour, 0).toISOString();
const data: ReplyData = {
  campaigns: [{ id: "buying-intent", name: "Buying-Intent Listening", state: "running" }],
  publications: [
    item({ id: "a", status: "published", at: at(9, 10), url: "https://reddit.com/r/selfhosted/1" }),
    item({ id: "b", status: "published", at: at(9, 20) }),
    item({ id: "c", status: "published", at: at(10, 9) }),
    item({ id: "d", status: "published", at: at(4, 9) }),
    item({ id: "e", status: "approved", at: at(10, 20) }),
    item({ id: "f", status: "approved", at: at(11, 9) }),
    item({ id: "g", status: "approved", at: at(10, 8) }),
    item({ id: "h", status: "pending_approval", at: null }),
    item({ id: "i", status: "pending_approval", at: at(12, 9) }),
    item({ id: "j", status: "published", at: at(9, 11), campaignId: "presentation-pulse", campaignName: "Presentation Pulse" }),
  ],
  unreadCampaigns: ["authority"],
  incomplete: false,
};
const ids = (items: ReplyPublication[]) => items.map(({ id }) => id);

test("The OMA blocks list the workspace's publications for the person's own days", () => {
  assert.deepEqual(ids(wentOut(data, "yesterday", now)), ["b", "j", "a"], "newest first");
  assert.deepEqual(ids(wentOut(data, "today", now)), ["c"]);
  assert.deepEqual(ids(wentOut(data, "last-7-days", now)), ["c", "b", "j", "a", "d"]);
  assert.deepEqual(ids(wentOut(data, "yesterday", now, "presentation-pulse")), ["j"]);
  assert.deepEqual(ids(comingUp(data, "today", now)), ["e"], "not what already went this morning");
  assert.deepEqual(ids(comingUp(data, "tomorrow", now)), ["f"]);
  assert.deepEqual(ids(comingUp(data, "next-7-days", now)), ["e", "f"]);
  assert.deepEqual(ids(waitingForOk(data)), ["i", "h"], "a draft with a time comes before one without");
  const [start, end] = periodRange("yesterday", now, false);
  assert.equal(end - start, 86_400_000);
  assert.equal(mayMiss(data), true, "a campaign couldn't be read");
  assert.equal(mayMiss(data, "authority"), true);
  assert.equal(mayMiss(data, "presentation-pulse"), false, "this one was read");
  assert.equal(mayMiss({ ...data, unreadCampaigns: [], incomplete: true }, "presentation-pulse"), true);
});

test("A reply's program draws as Harbor components, and the OMA blocks wait for the workspace", () => {
  const program = splitReply(replyExamples[1].reply).program!;
  const html = renderToStaticMarkup(createElement(ReplyBlocksProvider,
    { ask: () => {}, read: async () => ({ ok: true as const, data }), version: 1 },
    createElement(ReplyView, { source: program, streaming: false })));
  assert.match(html, /class="rb-list"[^>]*data-numbered="true"/);
  assert.match(html, /<strong>Google stopped finding the blog archive<\/strong><small>Search visits fell by a third/);
  assert.match(html, /class="rb-callout" data-tone="success"/);
  assert.match(html, /<button type="button">Approve the tutorial for tomorrow/);
  assert.match(html, /<span class="rb-eyebrow">Sources<\/span>/);
  assert.match(html, /Signups, last 14 days<em> · Google Analytics<\/em>/);

  const facts = renderToStaticMarkup(createElement(ReplyBlocksProvider,
    { read: async () => ({ ok: true as const, data }), version: 1 },
    createElement(ReplyView, { source: splitReply(replyExamples[0].reply).program!, streaming: false })));
  assert.match(facts, /aria-label="What went out yesterday" aria-busy="true"/);
  assert.match(facts, /Loading…/);
  assert.match(facts, /<h4 class="rb-eyebrow">What went out yesterday<\/h4>/, "the block says what it lists");
  assert.match(facts, /<button type="button" disabled="">Why did r\/selfhosted do best\?/, "no chips to click while the chat can't send");

  const groups = renderToStaticMarkup(createElement(ReplyView, { source: splitReply(replyExamples[2].reply).program!, streaming: false }));
  assert.match(groups, /<section class="rb-section"><h4>What works<\/h4>/, "each group has its heading");
  assert.match(groups, /<h4>What needs work<\/h4>/);
  assert.doesNotMatch(groups, /data-numbered/, "points of equal weight get dots, not numbers");
});
