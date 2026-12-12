import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatMessageText, markdownPreview } from "../components/chat-message-text";

const render = (text: string) => renderToStaticMarkup(createElement(ChatMessageText, { text }));

test("short messages render in full without a disclosure button", () => {
  assert.doesNotMatch(render("Quick reply"), /Show more/);
  assert.match(render("Quick reply"), /Quick reply/);
});

test("long or multiline chat messages start with a bounded preview", () => {
  for (const text of ["First paragraph. ".repeat(60), "A short line\n".repeat(10)]) {
    const markup = render(text + "Hidden ending");
    assert.match(markup, /aria-expanded="false"/);
    assert.match(markup, /Show more/);
    assert.doesNotMatch(markup, /Hidden ending/);
  }
});

test("agent replies render Markdown while people's messages stay plain", () => {
  const agent = renderToStaticMarkup(createElement(ChatMessageText, { text: "Done: **3 drafts** ready", markdown: true }));
  assert.match(agent, /class="doc-prose doc-chat"/);
  assert.match(agent, /<strong>3 drafts<\/strong>/);
  assert.equal(render("Use **bold**"), "<p>Use **bold**</p>");
});

test("a long reply's preview keeps its links, lists and bold whole", () => {
  const reply = [
    "Two tutorials are live. Watch them: [tutorial 1](https://example.com/one) · [tutorial 2](https://example.com/two).",
    "",
    ...Array.from({ length: 9 }, (_, index) => `- **Step ${index + 1}**: upload the file and check the page.`),
  ].join("\n");
  const preview = markdownPreview(reply);
  assert.match(preview, /\[tutorial 2\]\(https:\/\/example\.com\/two\)\.$/m, "the link stays whole");
  assert.equal(preview.split("\n").filter((line) => line.trim()).length, 8, "eight lines with words");
  assert.doesNotMatch(preview, /Step 8/);
  const markup = renderToStaticMarkup(createElement(ChatMessageText, { text: reply, markdown: true }));
  assert.match(markup, /Show more/);
  assert.doesNotMatch(markup, /\]\(https/, "no Markdown shows as text");
});

test("one long paragraph is cut after a sentence, before a link that wouldn't fit", () => {
  const long = "The blog fix is ready. ".repeat(24) + "Read it in [the plan](https://example.com/plan) when you can.";
  const preview = markdownPreview(long);
  assert.ok(preview.length <= 600);
  assert.match(preview, /ready\.$/);
  const cutLink = markdownPreview("Word ".repeat(115) + "[a link with a long name](https://example.com/" + "x".repeat(80) + ")");
  assert.doesNotMatch(cutLink, /\[/);
  assert.equal(markdownPreview("A short reply with [a link](https://example.com)."), "A short reply with [a link](https://example.com).");
});

test("a preview never ends inside a code block", () => {
  const reply = ["Here is the file:", "", "```", ...Array.from({ length: 12 }, (_, index) => `line ${index}`), "```", "Done."].join("\n");
  assert.equal(markdownPreview(reply), "Here is the file:");
});
