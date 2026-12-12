import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { ChatProgress, stepWords } from "../components/chat-progress";
import type { ChatToolCall } from "../lib/agent-activity";
import type { ActiveAgentRun } from "../lib/agent-chat";

const running: ActiveAgentRun = { status: "running", phase: "running" };
const render = (props: Parameters<typeof ChatProgress>[0]) => renderToStaticMarkup(createElement(ChatProgress, props));

test("the chat says what the agent is doing in plain words, without tool names or times", () => {
  assert.match(render({ sending: true }), /Sending…/);
  assert.match(render({}), /Getting started…/);
  assert.match(render({ run: { ...running, phase: "queued" } }), /Getting started…/);
  const searching = render({ run: { ...running, tool: "web_search", updatedAt: "2023-11-14T22:13:20.000Z" } });
  assert.match(searching, /Searching the web…/);
  assert.doesNotMatch(searching, /web_search|<time|Last activity|Tool activity/);
  assert.match(render({ run: running }), /Working on it…/);
  assert.match(render({ run: { ...running, tool: "custom_tool" } }), /Working on a step…/);
});

test("the line follows the step that runs now, and thinks between steps", () => {
  const tools: ChatToolCall[] = [
    { id: "1", name: "web_search", status: "completed" },
    { id: "2", name: "browser_navigate", status: "running" },
  ];
  assert.match(render({ run: running, tools }), /Looking at a web page…/);
  const between = render({ run: running, tools: tools.map((tool) => ({ ...tool, status: "completed" as const })) });
  assert.match(between, /Thinking it through…/);
  assert.match(render({ run: running, reasoning: true }), /Thinking it through…/);
});

test("waiting and reconnecting say so, without a spinner for waiting", () => {
  const answer = render({ run: { ...running, phase: "waiting_for_answer" } });
  assert.match(answer, /Waiting for your answer/);
  assert.doesNotMatch(answer, /chat-steps-spin/);
  assert.match(render({ run: { ...running, phase: "waiting_for_approval" } }), /Waiting for your OK/);
  assert.match(render({ run: { ...running, phase: "stopping" } }), /Stopping…/);
  const reconnecting = render({ run: { ...running, tool: "web_search" }, reconnecting: true });
  assert.match(reconnecting, /Reconnecting…/);
  assert.doesNotMatch(reconnecting, /Searching the web/);
});

test("the steps fold lists each step once, counts repeats and hides helper steps", () => {
  const markup = render({ run: running, tools: [
    { id: "1", name: "tool_search", status: "completed" },
    { id: "2", name: "web_search", status: "completed" },
    { id: "3", name: "web_search", status: "completed" },
    { id: "4", name: "web_extract", status: "failed" },
    { id: "5", name: "read_file", status: "running" },
  ] });
  assert.match(markup, /<summary>.*3 steps<\/summary>/);
  assert.match(markup, /Searched the web 2 times/);
  assert.match(markup, /Read a web page, but it didn’t work/);
  assert.match(markup, /Checking your workspace…/);
  assert.doesNotMatch(markup, /tool_search|tool search|web_search/);
  assert.equal(stepWords("clarify"), null);
  assert.deepEqual(stepWords("mcp_composio_gmail"), ["Using a connected app", "Used a connected app"]);
});

test("a finished setup keeps its recorded steps without a working line", () => {
  const markup = render({ active: false, recordedTools: [{ id: "call1", name: "read_file", status: "recorded" }] });
  assert.match(markup, /1 step/);
  assert.match(markup, /Checked your workspace/);
  assert.doesNotMatch(markup, /role="status"|chat-steps-spin/);
  assert.equal(render({ active: false }), "");
});
