/** Preview links: a signed token stands in for the session on the sandboxed origin, for one version, until it expires. */

import assert from "node:assert/strict";
import { test } from "node:test";

import { previewSandbox, previewToken, readPreviewToken, validPreviewName } from "../lib/server/previews";

test("a token opens exactly the version it was minted for", () => {
  const token = previewToken("newsletter", "issue-template", 3);
  assert.deepEqual(readPreviewToken(token), { campaign: "newsletter", name: "issue-template", version: 3 });
});

test("tampered, expired and malformed tokens are refused", () => {
  const now = Date.now();
  const token = previewToken("newsletter", "issue-template", 1, now);
  const [payload, proof] = token.split(".");
  const other = Buffer.from(JSON.stringify(["newsletter", "issue-template", 2, Math.floor(now / 1000) + 3600])).toString("base64url");
  assert.equal(readPreviewToken(`${other}.${proof}`), undefined, "the signature covers the version");
  assert.equal(readPreviewToken(`${payload}.${proof.slice(0, -2)}xx`), undefined);
  assert.equal(readPreviewToken(token, now + 13 * 60 * 60 * 1000), undefined, "links expire after 12 hours");
  for (const bad of ["", "abc", "a.b.c", `${payload}.`]) assert.equal(readPreviewToken(bad), undefined, bad);
});

test("previews run scripts but never on the Console's own origin", () => {
  assert.match(previewSandbox, /allow-scripts/);
  assert.doesNotMatch(previewSandbox, /allow-same-origin/);
  assert.ok(validPreviewName("issue-template"));
  for (const bad of ["Issue", "../x", "a/b", "", "x".repeat(65)]) assert.ok(!validPreviewName(bad), bad);
});

test("the modal opens only links to a preview in this Console", async () => {
  const { previewTarget } = await import("../lib/preview-links");
  const base = "https://console.example.test/chat?chat=1";
  assert.deepEqual(previewTarget("/previews/newsletter/issue-template", base), { campaign: "newsletter", name: "issue-template" });
  assert.deepEqual(previewTarget("https://console.example.test/previews/newsletter/issue-template?version=2", base),
    { campaign: "newsletter", name: "issue-template", version: 2 });
  for (const href of ["/previews", "/previews/newsletter", "/previews/a/b/c", "https://other.test/previews/a/b", "/tasks?task=x", "javascript:alert(1)"]) {
    assert.equal(previewTarget(href, base), undefined, href);
  }
});
