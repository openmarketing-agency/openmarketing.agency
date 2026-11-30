/** Verifies that each brand section renders the same saved identity and artwork above its own content. */

import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";
import { test } from "node:test";
import { createElement } from "react";
import { renderToReadableStream } from "react-dom/server";

test("the four brand tab links open their own section beneath an identical cover", async (t) => {
  const require = createRequire(import.meta.url);
  const workspace = require.resolve("../lib/server/agent-workspace");
  const artwork = "b".repeat(32);
  const brand = {
    id: "fernway", name: "Fernway", description: "Coffee for home brewers.", revision: "a".repeat(64),
    knowledge: "", logos: {}, palette: { Fern: "#2F5D50" }, assets: {},
    assetFiles: [{ id: artwork, category: "backgrounds", mediaType: "image/webp", label: "Roastery", file: "roastery.webp", sourceUrl: "" }],
  };
  const dependencies = [
    [require.resolve("../lib/dal"), { requireUser: async () => ({ id: "owner" }) }],
    [require.resolve("../app/actions/workspace"), {}],
    [workspace, { ...require(workspace), loadAgentWorkspace: async () => ({ records: { brands: [brand], campaigns: [], playbooks: [] } }) }],
  ] as const;
  for (const [file, exports] of dependencies) {
    const previous = require.cache[file];
    const stub = new Module(file);
    stub.exports = exports;
    stub.loaded = true;
    require.cache[file] = stub;
    t.after(() => { if (previous) require.cache[file] = previous; else delete require.cache[file]; });
  }
  // Node renders the real route and its components; Next handles these CSS imports in the app.
  const css = require.extensions[".css"];
  require.extensions[".css"] = () => {};
  t.after(() => { if (css) require.extensions[".css"] = css; else delete require.extensions[".css"]; });
  const page = require.resolve("../app/(console)/(workspace)/workspace/[collection]/[id]/page");
  t.after(() => { delete require.cache[page]; });
  const { default: Page } = require(page) as typeof import("../app/(console)/(workspace)/workspace/[collection]/[id]/page");
  async function open(href: string) {
    const url = new URL(href, "http://console.test");
    const stream = await renderToReadableStream(createElement(Page, {
      params: Promise.resolve({ collection: "brands", id: brand.id }), searchParams: Promise.resolve(Object.fromEntries(url.searchParams)),
    }));
    await stream.allReady;
    return new Response(stream).text();
  }
  const overview = await open("/workspace/brands/fernway");
  const nav = overview.match(/<nav[^>]*aria-label="Brand sections"[^>]*>(.*?)<\/nav>/s)?.[1] ?? "";
  const tabs = [...nav.matchAll(/<a[^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/g)];
  assert.deepEqual(tabs.map(([, , label]) => label), ["Overview", "Channels", "Research", "Assets"]);
  const coverPattern = /<header class="record-cover"[^>]*>.*?<\/header>/s;
  const cover = overview.match(coverPattern)?.[0] ?? "";
  assert.ok(cover.includes(`src="/api/workspace/brands/fernway/assets/${artwork}"`));
  assert.ok(cover.includes("<h1>Fernway</h1>") && cover.includes(brand.description));
  for (const [, href, label] of tabs) {
    const html = label === "Overview" ? overview : await open(href);
    assert.equal(html.match(coverPattern)?.[0], cover, label + " must keep the brand cover");
    assert.ok(html.includes(`id="brand-${label === "Overview" ? "knowledge" : label.toLowerCase()}"`), label);
  }
});
