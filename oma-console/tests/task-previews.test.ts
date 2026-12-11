/** A blocked task's linked previews: which links count, and a profile kit read per platform with signed files. */

import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";
import { test, type TestContext } from "node:test";

import { previewLinks } from "../lib/server/task-previews";

test("finds Console links and workspace paths to previews, versioned ones first, at most three", () => {
  assert.deepEqual(previewLinks([
    "Kit: http://localhost:3000/previews/social/profile-kit?version=2 and again /previews/social/profile-kit",
    "Slides in oma/previews/social/statcard-carousel/v3/slide-1.jpg", null,
    "/previews/social/one /previews/social/two",
  ]), [
    { campaign: "social", name: "profile-kit", version: 2 },
    { campaign: "social", name: "statcard-carousel", version: 3 },
    { campaign: "social", name: "one", version: undefined },
  ]);
  assert.deepEqual(previewLinks(["/previews/Bad/../x", "no link"]), []);
});

function stub(t: TestContext, file: string, exports: object) {
  const require = createRequire(import.meta.url);
  const previous = require.cache[file];
  const replacement = new Module(file);
  replacement.exports = exports;
  replacement.loaded = true;
  require.cache[file] = replacement;
  t.after(() => { if (previous) require.cache[file] = previous; else delete require.cache[file]; });
}

test("reads a profile kit per platform, with copyable fields and its pictures as signed downloads", async (t) => {
  const require = createRequire(import.meta.url);
  const workspace = require.resolve("../lib/server/agent-workspace");
  const real = require(workspace);
  const kit = { platforms: [
    { platform: "instagram", account: "@precertly2026", where: "Instagram app → Edit profile",
      fields: { Name: "Precertly | Prior auth", Bio: "Prior auth for 2-20 provider practices.", Link: "https://www.precertly.site/", Pronouns: " " },
      avatar: "instagram-avatar.png", banner: "missing.png" },
  ] };
  const files = ["index.html", "kit.json", "instagram-avatar.png", "extra-shot.jpg", "brand-sheet.pdf", "fonts/a.woff2"];
  stub(t, workspace, {
    ...real,
    workspaceRequest: async (path: string) => {
      const url = new URL(path, "http://agent");
      if (url.pathname === "/workspace/previews") {
        return { previews: [{ campaign: "social", name: "profile-kit", title: "Profile kit", versions: [
          { version: 2, title: "Profile kit", entry: "index.html", createdAt: "2035-01-01", files: files.length },
          { version: 1, title: "Profile kit", entry: "index.html", createdAt: "2034-12-31", files: 1 }] }] };
      }
      if (url.pathname === "/workspace/previews/social/profile-kit/2") {
        return { campaign: "social", name: "profile-kit", version: 2, title: "Profile kit", entry: "index.html", createdAt: "",
          editedBy: "", files: files.map((path) => ({ path, size: 10, editable: false })) };
      }
      if (url.pathname === "/workspace/previews/social/profile-kit/2/files/kit.json") {
        return { mediaType: "application/json", content: Buffer.from(JSON.stringify(kit)).toString("base64") };
      }
      throw new real.WorkspaceRequestError(404, "Not found.");
    },
  });
  for (const file of ["../lib/server/previews", "../lib/server/task-previews"]) delete require.cache[require.resolve(file)];
  const { readTaskPreviews } = require("../lib/server/task-previews") as typeof import("../lib/server/task-previews");

  const [preview, ...rest] = await readTaskPreviews(["See /previews/social/profile-kit", "and /previews/social/gone?version=1"]);
  assert.equal(rest.length, 0, "a preview that is gone is left out");
  assert.equal(preview.version, 2, "an unversioned link opens the newest version");
  assert.equal(preview.open, "/previews/social/profile-kit?version=2");
  const [instagram] = preview.kit ?? [];
  assert.equal(instagram.account, "@precertly2026");
  assert.deepEqual(instagram.fields.map(({ label }) => label), ["Name", "Bio", "Link"], "in the kit's order, blank fields left out");
  assert.match(instagram.avatar?.url ?? "", /^\/preview-files\/[^/]+\/instagram-avatar\.png$/);
  assert.equal(instagram.banner, undefined, "a picture the preview doesn't hold is left out");
  assert.deepEqual(preview.pictures.map(({ name }) => name), ["extra-shot.jpg"], "the kit's own pictures aren't repeated");
  assert.deepEqual(preview.files.map(({ name }) => name), ["brand-sheet.pdf"], "the page, records and fonts stay on the asset page");
});

test("draws a profile kit per platform with each field to copy and the pictures to download", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { TaskPreviews } = await import("../app/(console)/(workspace)/approvals/task-previews");
  const html = renderToStaticMarkup(createElement(TaskPreviews, { previews: [{
    campaign: "social", name: "profile-kit", title: "Profile kit", version: 2, open: "/previews/social/profile-kit?version=2",
    pictures: [], files: [{ name: "brand-sheet.pdf", url: "/preview-files/t/brand-sheet.pdf" }],
    kit: [{ platform: "instagram", account: "@precertly2026", where: "Instagram app → Edit profile",
      fields: [{ label: "Name", value: "Precertly | Prior auth" }, { label: "Bio", value: "Prior auth for 2-20 provider practices." }],
      avatar: { name: "instagram-avatar.png", url: "/preview-files/t/instagram-avatar.png" } }],
  }] }));
  assert.match(html, /<strong>Profile kit<\/strong><a href="\/previews\/social\/profile-kit\?version=2"[^>]*>Open v2/);
  assert.match(html, /aria-label="Instagram profile"/);
  assert.match(html, /<span>@precertly2026<\/span>/);
  assert.match(html, /<dt>Bio<button type="button" class="kit-copy" aria-label="Copy Instagram bio">.*<\/dt><dd>Prior auth for 2-20 provider practices\.<\/dd>/);
  assert.match(html, /<img src="\/preview-files\/t\/instagram-avatar\.png" alt="Profile picture"\/>/);
  assert.match(html, /<a href="\/preview-files\/t\/instagram-avatar\.png" download="instagram-avatar\.png">/);
  assert.match(html, /download="brand-sheet\.pdf">.*brand-sheet\.pdf<\/a>/);
});
