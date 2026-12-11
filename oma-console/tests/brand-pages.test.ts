/** Verifies the rail's Brand item and the Brand pages: what they read from the saved brand, and what they show. */

import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";
import { test, type TestContext } from "node:test";
import { createElement, type ComponentType } from "react";
import { renderToReadableStream } from "react-dom/server";

import { approvalWords, brandAudience, brandDifference, brandIcon, brandLinks, brandRecords, brandSummary } from "../lib/brand-profile";
import { followingCampaigns } from "../lib/brand-words";
import { railDestinationOf } from "../lib/console-rail";
import type { AgentWorkspace, SavedBrand, SavedCampaign } from "../lib/server/agent-workspace";

const knowledge = `# Fernway brand knowledge

## Snapshot
- Coffee subscriptions for home brewers.

## Positioning & Messaging
- **Roasted to order**: beans ship within 48 hours of roasting.
- Pause or skip any month.
Sources: https://fernway.example/about

## Audience
- **Home brewers** — people who grind at home and want fresher beans.
- **Offices:** teams that want a weekly delivery.
Sources: https://fernway.example

## Open Questions
- Do they sell gift cards?
`;

const brand = {
  id: "fernway", name: "Fernway", description: "Coffee for home brewers.", revision: "a".repeat(64),
  knowledge, knowledgeRevision: "b".repeat(64), logos: {}, assets: {},
  palette: { fern: "#2F5D50", cream: "#F4EBDD", bad: "green" },
  assetFiles: [
    { id: "c".repeat(32), category: "logos", mediaType: "image/svg+xml", label: "fernway-mark", file: "logos/mark.svg", sourceUrl: "" },
    { id: "9".repeat(32), category: "logos", mediaType: "image/png", label: "mark-white", file: "logos/mark-white.png", sourceUrl: "" },
    { id: "f".repeat(32), category: "screenshots", mediaType: "image/png", label: "", file: "screens/about-desktop.png", sourceUrl: "" },
  ],
  channels: [
    { label: "Website", status: "verified", url: "https://www.fernway.example/" },
    { label: "Blog", status: "not_found", url: "https://fernway.example/blog" },
    { label: "linkedin", status: "verified", url: "https://www.linkedin.com/company/fernway" },
    { label: "x", status: "verified", url: "javascript:alert(1)" },
    { label: "instagram", status: "verified", url: "https://www.linkedin.com/company/fernway" },
  ],
  repositories: [{ label: "fernway/site", url: "https://github.com/fernway/site" }],
  competitors: [{ label: "Bean Box", url: "https://beanbox.example", sources: [] }],
} as unknown as SavedBrand;

const campaign = (id: string, name: string, extra: object) =>
  ({ id, name, description: "", playbookId: "fernway-plan", installationState: "installed", ...extra }) as unknown as SavedCampaign;
const campaigns = [
  campaign("launch", "Spring launch", { lifecycleState: "resumed", configuration: { mode: "approve", replies: "auto" } }),
  campaign("quiet", "Quiet weeks", { lifecycleState: "paused", mode: "yolo" }),
];
const playbook = {
  id: "fernway-plan", name: "Fernway strategy", description: "", brandId: "fernway", revision: "d".repeat(64),
  strategy: "Lead with freshness.\n\n## Messaging\n\nSay roasted to order.\n\n### Do\n- Name the roast date.\n\n### Don't\n- Say artisanal.\n\n## Priorities\n\n### Win back lapsed buyers\nOffer a free month.\n",
};
const workspace = { brands: [brand], playbooks: [playbook], campaigns } as unknown as AgentWorkspace;

test("the rail puts the brand and the playbook under Brand, and the assets agents made under Assets", () => {
  const at = (path: string) => railDestinationOf(path)?.label;
  assert.equal(at("/brand"), "Brand");
  assert.equal(at("/brand/playbook"), "Brand");
  assert.equal(at("/brand/assets"), "Brand");
  assert.equal(at("/workspace/brands/fernway"), "Brand");
  assert.equal(at("/workspace/playbooks/fernway-plan"), "Brand");
  assert.equal(at("/previews"), "Assets");
  assert.equal(at("/previews/launch/hero"), "Assets");
  assert.equal(at("/workspace/agents/writer"), "Campaigns");
  assert.equal(at("/campaigns/launch"), "Campaigns");
  assert.equal(at("/dashboard"), "Campaigns");
  assert.equal(at("/settings/channels"), "Settings");
  assert.equal(at("/brandnew"), undefined);
});

test("the brand pages read who it is for, what sets it apart, and where people find it", () => {
  assert.deepEqual(brandRecords(workspace).campaigns.map(({ id }) => id), ["launch", "quiet"]);
  assert.deepEqual(brandSummary(workspace), {
    name: "Fernway", host: "fernway.example", icon: `/api/workspace/brands/fernway/assets/${"c".repeat(32)}`, campaigns: 2,
  });
  assert.equal(brandSummary({ ...workspace, brands: [] }), undefined);
  assert.equal(followingCampaigns(1), "your campaign");
  assert.equal(followingCampaigns(7), "all 7 campaigns");

  const plain = (points: ReturnType<typeof brandAudience>) => points.map(({ lead, text }) =>
    [lead, text.map((node) => ("value" in node ? node.value : "")).join("")]);
  assert.deepEqual(plain(brandAudience(brand)), [
    ["Home brewers", "people who grind at home and want fresher beans."],
    ["Offices", "teams that want a weekly delivery."],
  ]);
  assert.deepEqual(plain(brandDifference(brand)), [
    ["Roasted to order", "beans ship within 48 hours of roasting."],
    [undefined, "Pause or skip any month."],
  ]);
  assert.deepEqual(brandAudience({ ...brand, knowledge: "## Snapshot\n- Coffee." }), []);
  assert.deepEqual(plain(brandAudience({ ...brand, knowledge: "## Audience\n- Roasters\n- Sources: https://fernway.example" })), [[undefined, "Roasters"]]);

  // Only verified, safe addresses, each once; a repository reads as its host.
  assert.deepEqual(brandLinks(brand), [
    { label: "Website", href: "https://www.fernway.example/", detail: "fernway.example" },
    { label: "LinkedIn", href: "https://www.linkedin.com/company/fernway", detail: "linkedin.com/company/fernway" },
    { label: "GitHub", href: "https://github.com/fernway/site", detail: "github.com/fernway/site" },
  ]);
});

test("the brand's tile shows the company's icon: its app icon first, then other icons, its favicon, a logo mark", () => {
  const file = (id: string, category: string, path: string, mediaType: string, label = "") =>
    ({ id: id.repeat(32), category, file: path, label, mediaType, sourceUrl: "" });
  const withFiles = (assetFiles: object[], logos: Record<string, string> = {}) => ({ ...brand, assetFiles, logos }) as unknown as SavedBrand;
  const icons = [
    file("1", "icons", "icons/favicon.ico", "application/octet-stream"),
    file("2", "icons", "icons/favicon-192.png", "image/png"),
    file("3", "icons", "icons/icon-1.svg", "image/svg+xml"),
    file("4", "icons", "icons/app-icon.png", "image/png"),
  ];
  const marks = [
    file("5", "logos", "logos/white.png", "image/png", "mark-white"),
    file("6", "logos", "logos/wordmark.png", "image/png", "wordmark"),
    file("7", "logos", "logos/with-bg.png", "image/png", "mark-on-tile"),
  ];
  const at = (id: string) => `/api/workspace/brands/fernway/assets/${id.repeat(32)}`;
  assert.equal(brandIcon(withFiles([...marks, ...icons])), at("4"));
  assert.equal(brandIcon(withFiles([...marks, ...icons.slice(0, 3)])), at("3"));
  assert.equal(brandIcon(withFiles([...marks, ...icons.slice(0, 2)])), at("2"));
  assert.equal(brandIcon(withFiles([...marks, icons[0]])), at("7"), "a favicon.ico can't be shown, so a mark logo is next");
  assert.equal(brandIcon(withFiles(marks.slice(0, 2))), undefined, "a white mark or a wordmark is not an icon");
  assert.equal(brandIcon(withFiles([], { mark: "logos/mark.png" })), "/api/workspace/brands/fernway/logos/mark");
  assert.equal(brandIcon(withFiles([], { mark: "logos/mark.svg", horizontal: "logos/wide.png" })), undefined);
});

test("what needs the owner's OK reads each campaign's own setting", () => {
  assert.equal(approvalWords(campaigns[0]).detail, "Posts wait for you. Replies go out on their own.");
  assert.equal(approvalWords(campaigns[1]).label, "Sends on its own");
  assert.equal(approvalWords(campaign("plain", "Plain", {})).detail, "Every post and reply waits for you.");
  assert.equal(approvalWords(campaign("held", "Held", { configuration: { mode: "control" } })).label, "Only what you approve");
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

/** Renders a Brand route as the server would, with the workspace, the session and server actions stubbed. */
async function renderBrandRoute(t: TestContext, route: string, records: AgentWorkspace | undefined, path: string) {
  const require = createRequire(import.meta.url);
  const workspaceModule = require.resolve("../lib/server/agent-workspace");
  stub(t, require.resolve("../lib/dal"), { requireUser: async () => ({ id: "owner" }) });
  stub(t, require.resolve("../app/actions/chat"), { sendChatMessage: async () => ({ ok: true }) });
  stub(t, require.resolve("../app/actions/workspace"), {});
  stub(t, require.resolve("next/navigation"), { usePathname: () => path, useRouter: () => ({ refresh() {} }) });
  stub(t, workspaceModule, { ...require(workspaceModule), loadAgentWorkspace: async () => (records ? { records } : { error: "oma-agent is offline." }) });
  stub(t, require.resolve("../lib/server/uploads"), {
    listUploads: async () => [{ id: "e".repeat(32), name: "press-kit.png", size: 2048, type: "image/png", createdAt: "2026-12-01T00:00:00Z" }],
  });
  stub(t, require.resolve("../lib/server/previews"), { listPreviews: async () => [{}, {}, {}] });
  // Node renders the real route and its components; Next handles these CSS imports in the app.
  const css = require.extensions[".css"];
  require.extensions[".css"] = () => {};
  t.after(() => { if (css) require.extensions[".css"] = css; else delete require.extensions[".css"]; });
  // Each route loads fresh, so it reads this test's stubs.
  const brandFolder = require.resolve("../app/(console)/(workspace)/brand/brand-page").replace(/brand-page\.tsx$/, "");
  for (const file of Object.keys(require.cache)) if (file.startsWith(brandFolder)) delete require.cache[file];
  const page = require.resolve(route);
  const { default: Page } = require(page) as { default: ComponentType };
  const stream = await renderToReadableStream(createElement(Page));
  await stream.allReady;
  return new Response(stream).text();
}

const text = (html: string) => html.replace(/<!-- -->/g, "").replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, "&");

test("Brand · Profile shows the brand, who it is for, its links, and who uses it", async (t) => {
  const html = text(await renderBrandRoute(t, "../app/(console)/(workspace)/brand/page", workspace, "/brand"));
  assert.match(html, /<h1>Fernway<\/h1>/);
  // The letter shows until the icon has loaded in the browser.
  assert.match(html, new RegExp(`<span class="brt hero" aria-hidden="true">F<img[^>]*src="/api/workspace/brands/fernway/assets/${"c".repeat(32)}"`));
  assert.match(html, /href="https:\/\/www\.fernway\.example\/"[^>]*>fernway\.example<\/a> · the brand behind all 2 campaigns/);
  assert.match(html, /<a[^>]*aria-current="page"[^>]*href="\/brand"|<a[^>]*href="\/brand"[^>]*aria-current="page"/);
  assert.ok(html.includes("Coffee for home brewers."));
  assert.match(html, /<span class="bp-chip" data-tone="mint">Home brewers<\/span>/);
  assert.ok(html.includes("<strong>Roasted to order: </strong>"));
  assert.ok(html.includes("linkedin.com/company/fernway") && !html.includes("fernway.example/blog"));
  assert.ok(html.includes(`href="/workspace/brands/fernway?edit=knowledge"`), "the knowledge cards edit the knowledge file");
  assert.match(html, /<span>Spring launch<\/span><em>Running<\/em>/);
  assert.match(html, /<span>Quiet weeks<\/span><em>Paused<\/em>/);
  assert.ok(html.includes("e.g. we don’t say AI-powered anymore"));
  assert.ok(html.includes(">Bean Box</a>"));
});

test("Brand · Playbook shows each strategy section and what each campaign asks first", async (t) => {
  const html = text(await renderBrandRoute(t, "../app/(console)/(workspace)/brand/playbook/page", workspace, "/brand/playbook"));
  assert.ok(html.includes("Lead with freshness."), "the text before the first heading stays");
  assert.match(html, /<h2 id="bp-doc-messaging">Messaging<\/h2>/);
  assert.match(html, /<div class="bp-group" data-tone="do"><h3>Do<\/h3>/);
  assert.match(html, /<div class="bp-group" data-tone="dont"><h3>Don't<\/h3>/);
  assert.match(html, /<h3>Win back lapsed buyers<\/h3>/);
  assert.ok(html.includes("What needs your OK"));
  assert.match(html, /Spring launch<\/b><small>Posts wait for you\. Replies go out on their own\.<\/small>/);
  assert.match(html, /data-tone="auto">Sends on its own<\/span>/);
  assert.ok(html.includes(`href="/campaigns/quiet?view=settings"`) || html.includes(`href="/campaigns/quiet/settings"`));
});

test("Brand · Assets shows the colours, the saved files and the owner's uploads, each with a download", async (t) => {
  const html = text(await renderBrandRoute(t, "../app/(console)/(workspace)/brand/assets/page", workspace, "/brand/assets"));
  const filters = [...(html.match(/<div class="bp-seg"[^>]*>(.*?)<\/div>/s)?.[1] ?? "").matchAll(/>([^<]+)<\/button>/g)].map(([, label]) => label);
  assert.deepEqual(filters, ["All", "Logos", "Colours", "Images", "Your files"]);
  assert.ok(html.includes(`title="Fern #2F5D50"`) && !html.includes("green"), "only real colours");
  assert.ok(html.includes(`aria-label="Download Fernway mark"`));
  const card = (name: string) => html.match(new RegExp(`<li class="bp-as"><div class="bp-pv"([^>]*)>(?:(?!</li>).)*<b title="${name}">`, "s"))?.[1];
  assert.equal(card("Fernway mark"), "", "a logo fits inside its preview");
  assert.equal(card("Mark white"), ` data-dark="true"`, "a white logo gets a dark preview");
  assert.equal(card("About desktop"), ` data-fit="top"`, "a page screenshot fills its preview from the top");
  assert.ok(html.includes(`href="/api/uploads/${"e".repeat(32)}?download=1"`));
  assert.match(html, /<small>PNG · 2(\.0)? KB<\/small>/);
  assert.match(html, /href="\/previews"[^>]*>.*Made by your agents.*3 pages, images and videos/s);
});

test("the rail's brand button shows the company's icon, or the name's first letter without one", async (t) => {
  const require = createRequire(import.meta.url);
  stub(t, require.resolve("next/navigation"), { usePathname: () => "/dashboard" });
  const css = require.extensions[".css"];
  require.extensions[".css"] = () => {};
  t.after(() => { if (css) require.extensions[".css"] = css; else delete require.extensions[".css"]; });
  const switcher = require.resolve("../components/brand-switcher");
  delete require.cache[switcher];
  t.after(() => { delete require.cache[switcher]; });
  const { BrandSwitcher } = require(switcher) as typeof import("../components/brand-switcher");
  async function render(icon?: string) {
    const stream = await renderToReadableStream(createElement(BrandSwitcher, { name: "fernway", host: "fernway.example", icon, campaigns: 2 }));
    await stream.allReady;
    return new Response(stream).text();
  }
  const withIcon = await render("/api/workspace/brands/fernway/assets/icon");
  assert.match(withIcon, /<span class="brt" aria-hidden="true">F<img[^>]*src="\/api\/workspace\/brands\/fernway\/assets\/icon"/);
  assert.match(await render(), /<span class="brt" aria-hidden="true">F<\/span>/);
});

test("the Brand pages say why there is no brand yet, or why the workspace couldn't be read", async (t) => {
  const empty = text(await renderBrandRoute(t, "../app/(console)/(workspace)/brand/page", { brands: [], playbooks: [], campaigns: [] } as unknown as AgentWorkspace, "/brand"));
  assert.ok(empty.includes("No brand is saved yet."));
  const offline = text(await renderBrandRoute(t, "../app/(console)/(workspace)/brand/playbook/page", undefined, "/brand/playbook"));
  assert.match(offline, /role="alert">oma-agent is offline\.</);
});
