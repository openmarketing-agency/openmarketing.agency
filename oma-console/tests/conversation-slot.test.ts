import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

const app = path.join(import.meta.dirname, "..", "app", "(console)");

function pages(root: string) {
  return readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((file) => path.basename(file) === "page.tsx").map((file) => path.dirname(file)).sort();
}

// A page with no entry in the chat slot keeps the slot of the page before it on a link: after Home or a campaign,
// whose slot is empty, the chat beside it would open with nothing in it.
test("every workspace page has its own entry in the chat slot", () => {
  const slot = new Set(pages(path.join(app, "@conversation")));
  const missing = pages(path.join(app, "(workspace)")).filter((page) => !slot.has(page));
  assert.deepEqual(missing, []);
});
