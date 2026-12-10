import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { GET, HEAD } from "../app/static/[...path]/route";

const id = "0123456789abcdef0123456789abcdef";
const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "oma-static-"));
const outside = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "oma-outside-"));
mkdirSync(join(root, id, "img"), { recursive: true });
writeFileSync(join(root, id, "img", "card one.png"), "0123456789");
writeFileSync(join(root, id, "page.html"), "<script>alert(1)</script>");
writeFileSync(join(outside, "secret.txt"), "secret");
symlinkSync(join(outside, "secret.txt"), join(root, id, "link.txt"));
process.env.OMA_STATIC_DIR = root;

const get = (path: string[], init?: RequestInit) =>
  GET(new Request("http://console.test/static/x", init), { params: Promise.resolve({ path }) });

test("serves a published file publicly with its media type and immutable caching", async () => {
  const response = await get([id, "img", "card one.png"]);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "0123456789");
  assert.equal(response.headers.get("content-type"), "image/png");
  assert.match(response.headers.get("cache-control") ?? "", /immutable/);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
});

test("sandboxes agent-made HTML away from the Console origin", async () => {
  const response = await get([id, "page.html"]);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-security-policy"), "sandbox");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
});

test("serves byte ranges for media players and HEAD without a body", async () => {
  const partial = await get([id, "img", "card one.png"], { headers: { range: "bytes=2-5" } });
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get("content-range"), "bytes 2-5/10");
  assert.equal(await partial.text(), "2345");
  assert.equal((await get([id, "img", "card one.png"], { headers: { range: "bytes=20-" } })).status, 416);
  const head = await HEAD(new Request("http://console.test/static/x", { method: "HEAD" }), { params: Promise.resolve({ path: [id, "page.html"] }) });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("content-length"), "25");
  assert.equal(await head.text(), "");
});

test("refuses traversal, symlinks, hidden files, directories and malformed IDs", async () => {
  for (const path of [[id, "..", "..", "etc", "passwd"], [id, "link.txt"], [id, ".hidden"], [id, "img"], ["not-an-id", "page.html"],
    [id], [id, "img\\card one.png"]]) {
    assert.equal((await get(path)).status, 404, path.join("/"));
  }
});
