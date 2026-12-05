import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { KanbanBody } from "../components/kanban-body";
import { readCampaignTaskActivity } from "../lib/server/campaign-progress";
import { readWorkspaceTask } from "../lib/server/workspace-tasks";

const body = "**Original task instructions**";
const userSummary = "Please check the draft.";
const comment = { id: 1, author: "writer", body: "Original comment", userSummary: "The draft is ready.", at: null };

test("task APIs carry both texts and accept responses from older Workspace versions", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "oma-task-summary-"));
  const socket = join(directory, "workspace.sock");
  let includeSummaries = true;
  const server = createServer((request, response) => {
    const content = { body, ...(includeSummaries ? { userSummary } : {}) };
    if (request.url === "/workspace/tasks/default/t_fixture") {
      const { userSummary: summary, ...originalComment } = comment;
      return response.end(JSON.stringify({ ...content, blockReason: "",
        task: { id: "t_fixture", title: "Check draft", status: "ready", assignee: "writer", createdAt: null, summary: "Latest update", failure: "" },
        ...(includeSummaries ? { commentsOmitted: 42 } : {}),
        comments: [includeSummaries ? { ...originalComment, userSummary: summary } : originalComment],
      }));
    }
    if (request.url === "/workspace/campaigns/example/tasks/t_fixture") {
      return response.end(JSON.stringify({ ...content, result: "", blockReason: "", events: [], runs: [] }));
    }
    response.writeHead(404).end();
  });
  const env = { OMA_WORKSPACE_SOCKET: socket, OMA_WORKSPACE_URL: undefined, OMA_WORKSPACE_API_KEY_FILE: undefined };
  t.after(async () => {
    await new Promise<void>((done) => server.close(() => done()));
    await rm(directory, { recursive: true, force: true });
  });
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(socket, resolve));

  const detail = await readWorkspaceTask("default", "t_fixture");
  assert.equal(detail.userSummary, userSummary);
  assert.equal(detail.body, body);
  assert.equal(detail.task.summary, "Latest update");
  assert.equal(detail.commentsOmitted, 42);
  assert.deepEqual(detail.comments, [comment]);
  const activity = await readCampaignTaskActivity("example", "t_fixture");
  assert.equal(activity.userSummary, userSummary);
  assert.equal(activity.body, body);
  includeSummaries = false;
  const legacyDetail = await readWorkspaceTask("default", "t_fixture");
  assert.equal(legacyDetail.userSummary, undefined);
  assert.equal(legacyDetail.commentsOmitted, 0);
  assert.equal((await readCampaignTaskActivity("example", "t_fixture")).userSummary, undefined);
});

test("shows the summary first with original text in a closed disclosure", () => {
  const task = renderToStaticMarkup(createElement(KanbanBody, { body, userSummary, originalLabel: "Original task description" }));
  assert.match(task, /Please check the draft\.<\/p><details><summary[^>]*>Original task description<\/summary>.*<strong>Original task instructions<\/strong>.*<\/details>/);
  const reply = renderToStaticMarkup(createElement(KanbanBody, { ...comment, originalLabel: "Read original comment", plain: true }));
  assert.match(reply, /The draft is ready\.<\/p><details><summary[^>]*>Read original comment<\/summary>.*<p>Original comment<\/p>.*<\/details>/);
});

test("renders the existing body directly when there is no usable summary", () => {
  for (const summary of [undefined, null, "", "  "]) {
    const html = renderToStaticMarkup(createElement(KanbanBody, { body, userSummary: summary, originalLabel: "Original task description" }));
    assert.match(html, /<strong>Original task instructions<\/strong>/);
    assert.doesNotMatch(html, /<details/);
  }
  const html = renderToStaticMarkup(createElement(KanbanBody, { body: "", userSummary, originalLabel: "Original task description" }));
  assert.match(html, /Please check the draft/);
  assert.doesNotMatch(html, /<details/);
});
