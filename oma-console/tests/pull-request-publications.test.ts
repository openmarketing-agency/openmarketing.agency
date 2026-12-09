/** A campaign's pull request waits in Approvals like any publication and previews as a GitHub pull request. */

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { previewKind } from "../components/native-preview";
import { listCampaignPublications } from "../lib/server/agent-publications";
import { platformName } from "../lib/publication-labels";

test("lists a pending pull request with its repository and base branch", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "oma-pull-request-"));
  const socket = join(directory, "workspace.sock");
  const original = process.env.OMA_WORKSPACE_SOCKET;
  const server = createServer((_request, response) => {
    response.end(JSON.stringify({ campaign_id: "site-health", mode: "approve", next_cursor: null, publications: [{
      id: "a".repeat(32), revision: 1, approval: null, result: null, task_id: null, created_at: "test", updated_at: "test",
      status: "pending_approval", platform: "github", kind: "pull-request", account: { id: "acme/site" },
      target: { id: "main", url: "https://github.com/acme/site" },
      content: { title: "Server-render the pricing table", text: "Why it matters.\n\n```diff\n- 'use client'\n```" },
      scheduled_at: "2035-01-01T09:30:00+00:00", schedule_version: 1, schedule_editable: true,
    }] }));
  });
  t.after(async () => {
    if (original === undefined) delete process.env.OMA_WORKSPACE_SOCKET;
    else process.env.OMA_WORKSPACE_SOCKET = original;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(socket, resolve));
  process.env.OMA_WORKSPACE_SOCKET = socket;

  const { publications } = await listCampaignPublications("site-health", 5);
  assert.equal(publications.length, 1);
  const [pullRequest] = publications;
  assert.equal(pullRequest.kind, "pull-request");
  assert.equal(pullRequest.status, "pending_approval");
  assert.equal(pullRequest.account.id, "acme/site");
  assert.deepEqual([pullRequest.target?.providerId, pullRequest.target?.url], ["main", "https://github.com/acme/site"]);
  assert.equal(previewKind(pullRequest), "pull-request");
  assert.equal(platformName(pullRequest.platform), "GitHub");
});
