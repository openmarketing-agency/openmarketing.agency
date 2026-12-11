/** Verifies publication previews and exact-revision approvals against the v0.1.20 workspace contract. */

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readPreviewToken } from "../lib/server/previews";
import { answerCampaignPublication, answerListingAccount, approveCampaignPublication, changeCampaignPublicationSchedule, deleteCampaignPublication, listCampaignPublications, postCampaignPublicationNow } from "../lib/server/agent-publications";

test("projects native drafts and submits the displayed revision with the operator ID", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "oma-publication-"));
  const socket = join(directory, "workspace.sock");
  const original = process.env.OMA_WORKSPACE_SOCKET;
  const id = "a".repeat(32);
  const base = "/workspace/campaigns/demo/publications";
  const draft = {
    id, revision: 2, approval: null, result: null, task_id: null, created_at: "test", updated_at: "test", status: "pending_approval", platform: "x", kind: "reply",
    account: { id: "test-account", name: "Fixture" },
    content: { text: "Exact text", media: [{ asset_id: "asset", kind: "image", alt_text: "Dark clouds" },
      { asset_id: "card", kind: "image", alt_text: "Hero card", preview: { name: "hero-card", version: 2, file: "img/card one.jpg" } },
      { asset_id: "escape", kind: "image", preview: { name: "hero-card", version: 2, file: "../secrets.png" } }] },
    target: { id: "response-to", author_handle: "@reader", text: "Original post" },
    scheduled_at: "2035-01-01T09:30:00+00:00", schedule_version: 3, schedule_editable: true, can_post_now: true,
  };
  const wordpress = { ...draft, id: "b".repeat(32), kind: "post", platform: "wordpress", status: "published",
    content: { title: "Launch day", text: "Exact WordPress body" },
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
      }, {
        ...draft, id: "d".repeat(32), kind: "directory-listing", platform: "curlship", status: "failed",
        content: { title: "Demo", text: "Listing copy" }, target: { id: "demo.example", url: "https://demo.example/" },
        result: { error: "Already listed on CurlShip: https://curlship.com/l/7. OMA skipped this directory and did not submit again.",
          next_step: "already_listed" },
      }, {
        ...draft, id: "e".repeat(32), kind: "directory-listing", platform: "tracxn-com", status: "failed",
        content: { title: "Demo", text: "Listing copy" }, target: { id: "demo.example", url: "https://demo.example/" },
        result: { error: "Tracxn needs the founding date.", next_step: "needs_input", questions: ["Founding date (month and year)"] },
      }, {
        ...draft, id: "f".repeat(32), kind: "directory-listing", platform: "aidirectori-es", status: "publishing",
        content: { title: "Demo", text: "Listing copy" }, target: { id: "demo.example", url: "https://demo.example/" },
        result: null, directory_captcha: "reCAPTCHA",
        person_step: { kind: "captcha", url: "https://aidirectori.es/submit", reason: "Solve the CAPTCHA, then press Done",
          asked_at: "2035-01-01T00:00:00+00:00" },
      }, {
        ...draft, id: "9".repeat(32), kind: "directory-listing", platform: "azn8", status: "failed",
        content: { title: "Demo", text: "Listing copy" }, target: { id: "demo.example", url: "https://demo.example/" },
        result: { error: "AZN8 already has an account for maker@gmail.com, and OMA doesn't know its password.",
          next_step: "account_password" },
      }, {
        ...draft, id: "8".repeat(32), kind: "directory-listing", platform: "joinly-xyz", status: "failed",
        content: { title: "Demo", text: "Listing copy" }, target: { id: "demo.example", url: "https://demo.example/" },
        result: { error: "Paid listing only on Joinly: US$6.30", next_step: "paid_only" },
      }, {
        ...draft, id: "7".repeat(32), kind: "directory-listing", platform: "aivalley-ai", status: "failed",
        content: { title: "Demo", text: "Listing copy" }, target: { id: "demo.example", url: "https://demo.example/" },
        result: { error: "AI Valley's form fails to send mail on every try", next_step: "site_broken" },
      }, {
        ...draft, id: "6".repeat(32), kind: "directory-listing", platform: "peerpush-com", status: "failed",
        content: { title: "Demo", text: "Listing copy" }, target: { id: "demo.example", url: "https://demo.example/" },
        result: { error: "PeerPush needs a person for its CAPTCHA: Cloudflare Turnstile", next_step: "captcha_only" },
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
    if (request.url?.endsWith("/delete")) {
      // An agent from before deleting existed answers any request it doesn't know like this.
      if (request.url.includes("0".repeat(32))) response.writeHead(404).end(JSON.stringify({ message: "Unknown workspace request." }));
      else response.end(JSON.stringify({ id: request.url.split("/").at(-2), revision: payload.revision, deleted: true }));
      return;
    }
    if (request.url?.endsWith("/answer")) {
      response.end(JSON.stringify({ ...draft, id: "e".repeat(32), kind: "directory-listing", platform: "tracxn-com",
        content: { title: "Demo", text: "Listing copy" }, target: { id: "demo.example", url: "https://demo.example/" },
        revision: payload.revision + 1, status: "approved", task_id: "fixture-task" }));
      return;
    }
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
  const [preview] = page.publications;
  assert.equal(preview.scheduledAt, draft.scheduled_at);
  assert.equal(preview.scheduleEditable, true);
  assert.equal(preview.canPostNow, true);
  assert.equal(preview.account.displayName, "Fixture");
  const [plain, card, escape] = preview.content.media;
  assert.deepEqual(plain, { assetId: "asset", kind: "image", url: "", alt: "Dark clouds" });
  // A preview file shows through a signed preview link for that version; a path out of the preview gets no link.
  const link = card.url.match(/^\/preview-files\/([^/]+)\/img\/card%20one\.jpg$/);
  assert.ok(link, card.url);
  assert.deepEqual(readPreviewToken(link[1]), { campaign: "demo", name: "hero-card", version: 2 });
  assert.deepEqual(escape, { assetId: "escape", kind: "image", url: "", alt: "" });
  assert.equal(preview.target?.providerId, "response-to");
  assert.equal(preview.target?.author, "@reader");
  const [, article, unsafe, duplicate, waiting] = page.publications;
  assert.equal(waiting.directoryIssue, undefined);
  assert.deepEqual(waiting.needsInput, { message: "Tracxn needs the founding date.", questions: ["Founding date (month and year)"] });
  await assert.rejects(answerCampaignPublication("demo", waiting.id, { revision: 1, approver: "operator", answers: {} }),
    /Answer every question/);
  const answered = await answerCampaignPublication("demo", waiting.id, { revision: waiting.revision, approver: "operator",
    answers: { "Founding date (month and year)": " March 2026 " } });
  assert.equal(answered.revision, waiting.revision + 1);
  assert.deepEqual(calls.at(-1), { method: "POST", path: `/workspace/campaigns/demo/publications/${waiting.id}/answer`,
    body: { revision: waiting.revision, approver: "operator", answers: { "Founding date (month and year)": "March 2026" } } });
  calls.pop();
  const locked = page.publications[6];
  assert.equal(locked.directoryIssue, undefined);
  assert.match(locked.needsPassword?.message ?? "", /doesn't know its password/);
  await assert.rejects(answerListingAccount("demo", locked.id, { revision: 2, approver: "operator", password: "x", reset: true }),
    /Enter the password, or choose a reset/);
  await answerListingAccount("demo", locked.id, { revision: 2, approver: "operator", reset: true });
  assert.deepEqual(calls.pop(), { method: "POST", path: `/workspace/campaigns/demo/publications/${locked.id}/account`,
    body: { revision: 2, approver: "operator", reset: true } });
  const paid = page.publications[7];
  assert.equal(paid.directoryIssue, undefined);
  assert.deepEqual(paid.skipped, { reason: "paid", message: "Paid listing only on Joinly: US$6.30" });
  const broken = page.publications[8];
  assert.equal(broken.directoryIssue, undefined);
  assert.deepEqual(broken.skipped, { reason: "broken", message: "AI Valley's form fails to send mail on every try" });
  const later = page.publications[9];
  assert.equal(later.directoryIssue, undefined);
  assert.deepEqual(later.skipped, { reason: "captcha", message: "PeerPush needs a person for its CAPTCHA: Cloudflare Turnstile" });
  const captcha = page.publications[5];
  assert.equal(captcha.directoryCaptcha, "reCAPTCHA");
  assert.deepEqual(captcha.personStep, { url: "https://aidirectori.es/submit", reason: "Solve the CAPTCHA, then press Done",
    askedAt: "2035-01-01T00:00:00+00:00" });
  assert.equal(duplicate.directoryIssue, undefined);
  assert.deepEqual(duplicate.alreadyListed, {
    message: "Already listed on CurlShip: https://curlship.com/l/7. OMA skipped this directory and did not submit again.",
    url: "https://curlship.com/l/7",
  });
  assert.equal(article.scheduledAt, null);
  assert.equal(article.canPostNow, false);
  assert.equal(article.content.title, "Launch day");
  assert.equal(article.target?.author, "Company Blog");
  assert.equal(article.target?.url, "http://blog.local/");
  assert.deepEqual(article.result, { providerId: "42", url: "http://blog.local/?p=42", publishedAt: "test" }, "the time it went out is kept");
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
  assert.deepEqual(await deleteCampaignPublication("demo", id, { revision: 2, approver: "operator" }), { id, revision: 2, deleted: true });
  assert.deepEqual(calls.pop(), { method: "POST", path: base + "/" + id + "/delete", body: { revision: 2, approver: "operator" } });
  await assert.rejects(deleteCampaignPublication("demo", "0".repeat(32), { revision: 2, approver: "operator" }), /Update oma-agent/);
  calls.pop();
  await assert.rejects(deleteCampaignPublication("demo", id, { revision: 0, approver: "operator" }), /Refresh/);
  assert.deepEqual(calls, [
    { method: "GET", path: base + "?before=5" },
    { method: "POST", path: base + "/" + id + "/approve", body: { revision: 1, approver: "operator" } },
    { method: "POST", path: base + "/" + id + "/approve", body: { revision: 2, schedule_version: 3, approver: "operator" } },
    { method: "POST", path: base + "/" + id + "/schedule", body: { ...expected, scheduled_at } },
    { method: "POST", path: base + "/" + id + "/post-now", body: { ...expected, approver: "operator" } },
  ]);
});
