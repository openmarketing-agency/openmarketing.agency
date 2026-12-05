/** Verifies publication previews and exact-revision approvals against the v0.1.20 workspace contract. */

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { approveCampaignPublication, changeCampaignPublicationSchedule, listCampaignPublications, postCampaignPublicationNow } from "../lib/server/agent-publications";
import { readPreviewToken } from "../lib/server/previews";

test("projects native drafts and submits the displayed revision with the operator ID", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "oma-publication-"));
  const socket = join(directory, "workspace.sock");
  const original = process.env.OMA_WORKSPACE_SOCKET;
  const id = "a".repeat(32);
  const base = "/workspace/campaigns/demo/publications";
  const draft = {
    id, revision: 2, approval: null, result: null, task_id: null, created_at: "test", updated_at: "test", status: "pending_approval", platform: "x", kind: "reply",
    account: { id: "test-account", name: "Fixture" },
    content: { text: "Exact text", media: [{ asset_id: "asset", kind: "image", alt_text: "Dark clouds" }] },
    target: { id: "response-to", author_handle: "@reader", text: "Original post" },
    scheduled_at: "2035-01-01T09:30:00+00:00", schedule_version: 3, schedule_editable: true, can_post_now: true,
  };
  const wordpress = { ...draft, id: "b".repeat(32), kind: "post", platform: "wordpress", status: "published",
    content: { title: "Launch day", text: "Exact WordPress body" }, preview: { name: "launch-post", version: 2 },
    target: { id: "site", url: "http://blog.local", author_name: "Company Blog" },
    result: { provider_id: "42", url: "http://blog.local/?p=42", published_at: "test" },
    scheduled_at: undefined, schedule_version: undefined, schedule_editable: undefined, can_post_now: undefined,
  };
  const calls: Array<{ method?: string; path?: string; body?: unknown }> = [];
  const server = createServer(async (request, response) => {
    if (request.method === "GET") {
      calls.push({ method: request.method, path: request.url });
      response.end(JSON.stringify({ campaign_id: "demo", mode: "approve", publications: [draft, wordpress, {
        ...wordpress, id: "c".repeat(32), target: { id: "site", url: "http://user:secret@blog.local" },
        result: { ...wordpress.result, url: "javascript:alert(0)" },
      }], next_cursor: 1 }));
      return;
    }
    let body = "";
    for await (const chunk of request) body += chunk;
    calls.push({ method: request.method, path: request.url, body: JSON.parse(body) });
    if (JSON.parse(body).revision !== draft.revision) {
      response.writeHead(409).end(JSON.stringify({ message: "This publication changed. Review the new revision." }));
      return;
    }
    const payload = JSON.parse(body);
    const schedule = request.url?.endsWith("/schedule");
    const immediate = request.url?.endsWith("/post-now");
    response.end(JSON.stringify({ ...draft, status: schedule ? draft.status : "approved", task_id: schedule ? null : "fixture-task",
      scheduled_at: schedule ? payload.scheduled_at : immediate ? null : draft.scheduled_at,
      schedule_version: schedule || immediate ? payload.schedule_version + 1 : draft.schedule_version }));
  });
  t.after(async () => {
    if (original === undefined) delete process.env.OMA_WORKSPACE_SOCKET;
    else process.env.OMA_WORKSPACE_SOCKET = original;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(socket, resolve));
  process.env.OMA_WORKSPACE_SOCKET = socket;

  const page = await listCampaignPublications("demo", 5);
  assert.equal(page.skipped, 0);
  assert.equal(page.nextCursor, 1);
  const [preview, rendered] = page.publications;
  assert.equal(preview.preview, null, "a draft without an asset shows none");
  assert.equal(rendered.preview?.name, "launch-post");
  assert.equal(rendered.preview?.version, 2);
  const token = rendered.preview?.src.match(/^\/preview-files\/([^/]+)\/$/)?.[1] ?? "";
  assert.deepEqual(readPreviewToken(token), { campaign: "demo", name: "launch-post", version: 2 }, "the frame opens exactly the named version");
  assert.equal(preview.scheduledAt, draft.scheduled_at);
  assert.equal(preview.scheduleEditable, true);
  assert.equal(preview.canPostNow, true);
  assert.equal(preview.account.displayName, "Fixture");
  assert.deepEqual(preview.content.media, [{ assetId: "asset", kind: "image", url: "", alt: "Dark clouds" }]);
  assert.equal(preview.target?.providerId, "response-to");
  assert.equal(preview.target?.author, "@reader");
  const [, article, unsafe] = page.publications;
  assert.equal(article.scheduledAt, null);
  assert.equal(article.canPostNow, false);
  assert.equal(article.content.title, "Launch day");
  assert.equal(article.target?.author, "Company Blog");
  assert.equal(article.target?.url, "http://blog.local/");
  assert.deepEqual(article.result, { providerId: "42", url: "http://blog.local/?p=42" });
  assert.equal(unsafe.target?.url, "");
  assert.equal(unsafe.result?.url, "");
  await assert.rejects(approveCampaignPublication("demo", id, { revision: 1, approver: "operator" }),
    /Review the new revision/);
  await approveCampaignPublication("demo", preview.id, { revision: preview.revision, schedule_version: preview.scheduleVersion, approver: "operator" });
  const expected = { revision: preview.revision, schedule_version: preview.scheduleVersion, status: "pending_approval" };
  const scheduled_at = "2035-01-01T17:00:00Z";
  assert.equal((await changeCampaignPublicationSchedule("demo", id, { ...expected, scheduled_at })).schedule_version, 4);
  assert.equal((await postCampaignPublicationNow("demo", id, { ...expected, approver: "operator" })).scheduled_at, null);
  await assert.rejects(postCampaignPublicationNow("demo", id, { ...expected, status: "publishing", approver: "operator" }), /Refresh/);
  assert.deepEqual(calls, [
    { method: "GET", path: base + "?before=5" },
    { method: "POST", path: base + "/" + id + "/approve", body: { revision: 1, approver: "operator" } },
    { method: "POST", path: base + "/" + id + "/approve", body: { revision: 2, schedule_version: 3, approver: "operator" } },
    { method: "POST", path: base + "/" + id + "/schedule", body: { ...expected, scheduled_at } },
    { method: "POST", path: base + "/" + id + "/post-now", body: { ...expected, approver: "operator" } },
  ]);
});
