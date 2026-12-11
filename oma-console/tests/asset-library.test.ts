/** The Assets page: each asset's type, series and status, the loader that reads them, and the grid and asset pages. */

import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";
import { test, type TestContext } from "node:test";
import { createElement, type ComponentType } from "react";
import { renderToReadableStream } from "react-dom/server";

import { assetStatus, assetType, docKind, imageSet, seriesNoun, seriesOf, seriesTitle } from "../lib/asset-library";
import type { AgentWorkspace } from "../lib/server/agent-workspace";

test("an asset's type comes from its entry file, its name, a recorded video, its campaign's channel, then its pictures", () => {
  const type = (entry: string, name: string, more: { files?: string[]; channel?: string } = {}) =>
    assetType({ entry, name, title: name.replaceAll("-", " "), ...more });
  assert.equal(type("index.html", "issue-2026-12-07", { channel: "listmonk" }), "email");
  assert.equal(type("index.html", "newsletter-templates", { channel: "listmonk" }), "template");
  assert.equal(assetType({ entry: "a.html", name: "launch-mail", title: "Launch email template", channel: "listmonk" }), "template");
  assert.equal(type("thumbnail.png", "first-tutorial-thumbnail", { channel: "youtube" }), "image");
  assert.equal(type("index.html", "tutorial-2-final", { channel: "youtube", files: ["index.html", "cut.mp4"] }), "video");
  assert.equal(type("index.html", "tutorial-3", { channel: "youtube", files: ["index.html"] }), "video");
  assert.equal(type("teaser.webm", "teaser"), "video");
  assert.equal(type("index.html", "self-hosted-guide", { channel: "wordpress" }), "page");
  assert.equal(type("index.html", "blogs-archive-fix-spec"), "doc");
  assert.equal(type("index.html", "launch-post", { channel: "linkedin" }), "doc");
  // A page that only shows pictures, such as a carousel's slides, is an image; one with anything else stays a doc.
  const slides = ["index.html", "preview.json", "fonts/archivo.woff2", "images/manifest.json", "slide-2.jpg", "slide-1.jpg"];
  assert.equal(type("index.html", "statcard-carousel", { channel: "instagram", files: slides }), "image");
  assert.deepEqual(imageSet("index.html", slides), ["slide-1.jpg", "slide-2.jpg"]);
  assert.equal(type("index.html", "audit", { files: ["index.html", "shot.png", "data.csv"] }), "doc");
  assert.equal(type("index.html", "issue-9", { channel: "listmonk", files: slides }), "email");
});

test("a doc's kind comes from its title", () => {
  assert.equal(docKind("Blogs archive fix spec"), "Fix spec");
  assert.equal(docKind("Ranked issues and fix brief"), "Brief");
  assert.equal(docKind("Baseline page speed 2026 12 08"), "Report");
  assert.equal(docKind("R4 legacy blog host redirect fix"), "Doc");
});

test("dated or numbered assets of one campaign stack into a series", () => {
  const assets = [
    { campaign: "newsletter", name: "issue-2026-12-07" }, { campaign: "newsletter", name: "issue-2026-12-08" },
    { campaign: "newsletter", name: "pulse-issue-1" }, { campaign: "other", name: "issue-2026-12-09" },
    { campaign: "newsletter", name: "newsletter-templates" },
  ];
  assert.deepEqual(assets.map(seriesOf(assets)), ["issue", "issue", undefined, undefined, undefined]);
  assert.equal(seriesTitle("issue", "Fernway Weekly"), "Fernway Weekly issues");
  assert.equal(seriesTitle("fernway-weekly-issue", "Fernway Weekly"), "Fernway weekly issues");
  assert.deepEqual(["issue", "daily-story", "batch", "brief"].map(seriesNoun), ["issues", "stories", "batches", "briefs"]);
});

test("an asset's status is its publication's; docs and templates without one are for reference", () => {
  assert.deepEqual(assetStatus("email", { status: "published" }), { tone: "done", text: "Sent" });
  assert.deepEqual(assetStatus("video", { status: "published" }), { tone: "done", text: "Posted" });
  assert.deepEqual(assetStatus("image", { status: "pending_approval" }), { tone: "wait", text: "Waiting for you" });
  assert.deepEqual(assetStatus("page", { status: "approved", scheduledAt: "2026-12-12T09:00:00Z" }), { tone: "sch", text: "Scheduled" });
  assert.deepEqual(assetStatus("doc"), { tone: "ref", text: "For reference" });
  assert.deepEqual(assetStatus("template"), { tone: "ref", text: "For reference" });
  assert.equal(assetStatus("email"), undefined, "an email that no publication uses has no status to show");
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

const version = (number: number, entry: string, createdAt: string) => ({ version: number, title: "", entry, createdAt, files: 1 });
const previews = [
  { campaign: "newsletter", name: "issue-2026-12-08", title: "Issue 2026 12 08", versions: [version(1, "index.html", "2026-12-08T04:20:06+00:00")] },
  { campaign: "newsletter", name: "issue-2026-12-07", title: "Issue 2026 12 07", versions: [version(1, "index.html", "2026-12-07T00:24:12+00:00")] },
  { campaign: "newsletter", name: "newsletter-templates", title: "Fernway templates", versions: [version(1, "index.html", "2026-12-04T10:13:55+00:00")] },
  { campaign: "youtube-tutorials", name: "tutorial-2-final", title: "Tutorial 2 final", versions: [
    version(3, "index.html", "2026-12-10T09:00:00+00:00"), version(2, "index.html", "2026-12-09T09:00:00+00:00"),
    version(1, "index.html", "2026-12-08T09:00:00+00:00")] },
  { campaign: "youtube-tutorials", name: "tutorial-3", title: "Tutorial 3", versions: [version(1, "index.html", "2026-12-06T09:00:00+00:00")] },
  { campaign: "youtube-tutorials", name: "first-thumbnail", title: "First thumbnail", versions: [version(1, "thumb.png", "2026-12-05T09:00:00+00:00")] },
  { campaign: "youtube-tutorials", name: "teaser", title: "Teaser", versions: [version(1, "teaser.mp4", "2026-12-01T09:00:00+00:00")] },
  { campaign: "technical-seo", name: "ranked-issues-and-fix-brief", title: "Ranked issues and fix brief",
    versions: [version(1, "index.html", "2026-12-09T09:00:00+00:00")] },
  { campaign: "social", name: "statcard-carousel", title: "Statcard carousel", versions: [version(2, "index.html", "2026-12-04T09:00:00+00:00")] },
].map((item) => ({ ...item, versions: item.versions.map((entry) => ({ ...entry, title: item.title })) }));

const publications: Record<string, object[]> = {
  newsletter: [{
    id: "p1", status: "published", platform: "listmonk", created_at: "2026-12-08T05:00:00Z",
    content: { text: "<p>Hi</p>", title: "Roasts that keep", media: [{ asset_id: "a", kind: "image", preview: { name: "issue-2026-12-08", version: 1, file: "desktop.png" } }] },
    result: { provider_id: "7", published_at: "2026-12-08T14:45:00Z" },
  }],
  social: [{
    id: "p3", status: "pending_approval", platform: "instagram", created_at: "2026-12-04T10:00:00Z",
    content: { text: "Six slides", media: [{ asset_id: "c", kind: "image", preview: { name: "statcard-carousel", version: 2, file: "slide-1-cover.jpg" } }] },
  }],
  "youtube-tutorials": [{
    id: "p2", status: "pending_approval", platform: "youtube", created_at: "2026-12-10T10:00:00Z", scheduled_at: "2026-12-12T15:00:00Z",
    content: { text: "Bring your own design", title: "Bring your own design", media: [{ asset_id: "b", kind: "video", preview: { name: "tutorial-2-final", version: 3, file: "cut.mp4" } }] },
  }],
};

const files: Record<string, string[]> = {
  "youtube-tutorials/tutorial-2-final/3": ["index.html", "cut.mp4", "logo.png", "recorded-thumbnail.png", "thumbnail-final.png"],
  "youtube-tutorials/tutorial-2-final/2": ["index.html", "cut.mp4"],
  "youtube-tutorials/tutorial-3/1": ["index.html"],
  "social/statcard-carousel/2": ["index.html", "preview.json", "slide-2-study.jpg", "slide-1-cover.jpg"],
};

const records = {
  brands: [{ id: "fernway", name: "Fernway" }], playbooks: [{ id: "plan", brandId: "fernway" }],
  campaigns: [{ id: "newsletter", name: "Fernway Weekly", playbookId: "plan" }, { id: "youtube-tutorials", name: "YouTube tutorials", playbookId: "plan" }],
} as unknown as AgentWorkspace;

/** Stubs the agent: its previews, the campaigns' publications and each version's files. Returns the paths asked for. */
function stubAgent(t: TestContext) {
  const require = createRequire(import.meta.url);
  const workspace = require.resolve("../lib/server/agent-workspace");
  const real = require(workspace);
  const asked: string[] = [];
  stub(t, workspace, {
    ...real,
    loadAgentWorkspace: async () => ({ records }),
    workspaceRequest: async (path: string) => {
      asked.push(path);
      const url = new URL(path, "http://agent");
      if (url.pathname === "/workspace/previews") {
        const campaign = url.searchParams.get("campaign");
        return { previews: previews.filter((item) => !campaign || item.campaign === campaign) };
      }
      const listed = url.pathname.match(/^\/workspace\/campaigns\/([a-z-]+)\/publications$/);
      if (listed) {
        if (!publications[listed[1]]) throw new real.WorkspaceRequestError(404, "Campaign not found.");
        return { campaign_id: listed[1], publications: publications[listed[1]] };
      }
      const detail = url.pathname.match(/^\/workspace\/previews\/([a-z-]+)\/([a-z0-9-]+)\/(\d+)$/);
      const paths = detail && files[`${detail[1]}/${detail[2]}/${detail[3]}`];
      if (detail && paths) {
        return { campaign: detail[1], name: detail[2], version: Number(detail[3]), title: "", entry: "index.html", createdAt: "",
          editedBy: "", files: paths.map((file) => ({ path: file, size: 300 * 1024, editable: file.endsWith(".html") })) };
      }
      throw new real.WorkspaceRequestError(404, "Not found.");
    },
  });
  // Load the previews and the loader again, so they call the stubbed agent.
  for (const file of ["../lib/server/previews", "../lib/server/asset-library"]) delete require.cache[require.resolve(file)];
  return asked;
}

test("the library reads each asset's type, series, status and picture, and never reads a mail or page campaign's files", async (t) => {
  const asked = stubAgent(t);
  const require = createRequire(import.meta.url);
  const { loadAssetLibrary } = require("../lib/server/asset-library") as typeof import("../lib/server/asset-library");
  const { assets, campaigns, error } = await loadAssetLibrary();
  assert.equal(error, undefined);
  const by = (name: string) => assets.find((item) => item.name === name)!;

  assert.deepEqual(campaigns.map((item) => item.name), ["Fernway Weekly", "Social", "Technical Seo", "YouTube tutorials"]);
  assert.equal(by("issue-2026-12-08").type, "email");
  assert.equal(by("issue-2026-12-08").brand, "Fernway");
  assert.equal(by("issue-2026-12-08").seriesTitle, "Fernway Weekly issues");
  assert.deepEqual(by("issue-2026-12-08").status, { tone: "done", text: "Sent" });
  assert.equal(by("issue-2026-12-07").status, undefined);
  assert.deepEqual([by("newsletter-templates").type, by("newsletter-templates").status?.text], ["template", "For reference"]);

  const cut = by("tutorial-2-final");
  assert.deepEqual([cut.type, cut.recorded, cut.versions, cut.status?.text], ["video", true, 3, "Waiting for you"]);
  assert.match(cut.image ?? "", /^\/preview-files\/[^/]+\/thumbnail-final\.png$/);
  assert.deepEqual([by("tutorial-3").type, by("tutorial-3").recorded, by("tutorial-3").image], ["video", false, undefined]);
  assert.match(by("first-thumbnail").image ?? "", /^\/preview-files\/[^/]+\/thumb\.png$/);
  // Each page shows on its card as it is; a recorded video without a thumbnail shows its first frame.
  assert.match(by("issue-2026-12-08").page ?? "", /^\/preview-files\/[^/]+\/index\.html$/);
  assert.equal(by("first-thumbnail").page, undefined);
  assert.deepEqual([by("teaser").recorded, by("teaser").image], [true, undefined]);
  assert.match(by("teaser").video ?? "", /^\/preview-files\/[^/]+\/teaser\.mp4$/);
  assert.equal(cut.video, undefined, "a video with a thumbnail shows the thumbnail");
  assert.deepEqual([by("ranked-issues-and-fix-brief").type, by("ranked-issues-and-fix-brief").kind], ["doc", "Brief"]);
  // A carousel's page of slides is an image, and its card shows the first slide.
  assert.deepEqual([by("statcard-carousel").type, by("statcard-carousel").status?.text], ["image", "Waiting for you"]);
  assert.match(by("statcard-carousel").image ?? "", /^\/preview-files\/[^/]+\/slide-1-cover\.jpg$/);
  assert.equal(by("statcard-carousel").page, undefined, "a page of slides shows its first picture, not the page");

  const read = asked.filter((path) => /^\/workspace\/previews\/[^?]+\/\d+$/.test(path)).sort();
  assert.deepEqual(read, ["/workspace/previews/social/statcard-carousel/2", "/workspace/previews/technical-seo/ranked-issues-and-fix-brief/1",
    "/workspace/previews/youtube-tutorials/tutorial-2-final/3", "/workspace/previews/youtube-tutorials/tutorial-3/1"]);
});

const text = (html: string) => html.replace(/<!-- -->/g, "").replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, "&");

/** The asset each live frame on a page shows, read from its signed link: campaign, name, version and file. */
const frames = (html: string) => [...html.matchAll(/<span class="al-live" style="--frame-width:(\d+)px"><iframe src="\/preview-files\/([^."]+)\.[^/"]+\/([^"]+)"([^>]*)>/g)]
  .map(([, width, payload, file, rest]) => {
    const [campaign, name, version] = JSON.parse(Buffer.from(payload, "base64url").toString()) as [string, string, number];
    return { width: Number(width), asset: `${campaign}/${name}/${version}/${file}`, sandbox: rest.match(/sandbox="([^"]*)"/)?.[1] };
  });

/** Renders an Assets route as the server would, with the session, the link and the server actions stubbed. */
async function renderRoute(t: TestContext, route: string, query: string, props: object = {}) {
  const require = createRequire(import.meta.url);
  stub(t, require.resolve("../lib/dal"), { requireUser: async () => ({ id: "owner" }) });
  stub(t, require.resolve("../app/actions/assets"), { removeAsset: async () => ({}) });
  stub(t, require.resolve("next/navigation"), {
    useSearchParams: () => new URLSearchParams(query), useRouter: () => ({ push() {}, refresh() {} }),
    notFound: () => { throw new Error("not found"); },
  });
  const css = require.extensions[".css"];
  require.extensions[".css"] = () => {};
  t.after(() => { if (css) require.extensions[".css"] = css; else delete require.extensions[".css"]; });
  const folder = require.resolve("../app/(console)/(workspace)/previews/asset-parts").replace(/asset-parts\.tsx$/, "");
  for (const file of Object.keys(require.cache)) if (file.startsWith(folder)) delete require.cache[file];
  const { default: Page } = require(require.resolve(route)) as { default: ComponentType<object> };
  const stream = await renderToReadableStream(createElement(Page, props));
  await stream.allReady;
  return text(await new Response(stream).text());
}

async function renderLibrary(t: TestContext, query = "") {
  stubAgent(t);
  return renderRoute(t, "../app/(console)/(workspace)/previews/page", query);
}

test("the grid counts each type, stacks a series into one card and links each asset to its page", async (t) => {
  const html = await renderLibrary(t);
  assert.match(html, /<h1>Assets<\/h1>/);
  assert.match(html, /href="\/brand\/assets">Brand<\/a>/);
  assert.match(html, /aria-pressed="true"[^>]*>(?:<svg.*?<\/svg>)All<em>9<\/em>/);
  for (const [label, count] of [["Emails", 2], ["Videos", 3], ["Images", 2], ["Pages", 0], ["Docs", 1], ["Templates", 1]] as const) {
    assert.match(html, new RegExp(`</svg>${label}<em>${count}</em>`), label);
  }
  assert.match(html, /<option value=""[^>]*>All campaigns<\/option><option value="newsletter">Fernway Weekly<\/option>/);
  // The two issues are one card that opens the series; neither issue has a card of its own.
  assert.match(html, /<button type="button" class="al-card" data-stack="">.*?<span class="al-count">2 issues<\/span>.*?<strong>Fernway Weekly issues<\/strong>/);
  assert.ok(!html.includes("/previews/newsletter/issue-2026-12-08"));
  assert.match(html, /<a class="al-card" data-preview-page="" href="\/previews\/youtube-tutorials\/tutorial-2-final">/);
  assert.match(html, /<span class="al-status" data-tone="wait">Waiting for you<\/span><em>v3<\/em>/);
  assert.ok(html.includes("Script ready, not recorded yet"));
  // Each card shows its asset as it is: the newest issue on the series' card, the doc and the script on paper. Its
  // scripts run, but it can't open a window, a form or a dialog.
  assert.deepEqual(frames(html), [
    { width: 760, asset: "technical-seo/ranked-issues-and-fix-brief/1/index.html", sandbox: "allow-scripts" },
    { width: 600, asset: "newsletter/issue-2026-12-08/1/index.html", sandbox: "allow-scripts" },
    { width: 760, asset: "youtube-tutorials/tutorial-3/1/index.html", sandbox: "allow-scripts" },
    { width: 600, asset: "newsletter/newsletter-templates/1/index.html", sandbox: "allow-scripts" },
  ]);
  assert.match(html, /<video src="\/preview-files\/[^/"]+\/teaser\.mp4#t=0\.5" preload="metadata"/);
  assert.match(html, /<span class="al-type">.*?<\/svg>Brief<\/span>/);
  // Newest first: the recorded tutorial (Dec 10) comes before the doc (Dec 9).
  assert.ok(html.indexOf("tutorial-2-final") < html.indexOf("ranked-issues-and-fix-brief"));
});

test("a series opens on its own, newest first, and a type filter shows only that type", async (t) => {
  const series = await renderLibrary(t, "series=newsletter%2Fissue");
  assert.match(series, /<b>Fernway Weekly issues<\/b><span>· 2 issues, newest first<\/span>/);
  const first = series.indexOf("/previews/newsletter/issue-2026-12-08");
  assert.ok(first > 0 && first < series.indexOf("/previews/newsletter/issue-2026-12-07"));
  assert.ok(!series.includes("tutorial-2-final"));

  const docs = await renderLibrary(t, "type=doc");
  assert.ok(docs.includes("/previews/technical-seo/ranked-issues-and-fix-brief"));
  assert.ok(!docs.includes("/previews/youtube-tutorials/") && !docs.includes("data-stack"));
});

test("an asset's page shows it at the version asked for, with its pieces, publication, versions, edit and download", async (t) => {
  stubAgent(t);
  const html = await renderRoute(t, "../app/(console)/(workspace)/previews/[campaign]/[name]/page", "", {
    params: Promise.resolve({ campaign: "youtube-tutorials", name: "tutorial-2-final" }),
    searchParams: Promise.resolve({ version: "2" }),
  });
  assert.match(html, /<a class="ad-back" data-preview-page="" href="\/previews">.*?All assets<\/a>/);
  assert.match(html, /<h1>Tutorial 2 final<\/h1>/);
  assert.match(html, /<span class="al-status" data-tone="wait">Waiting for you<\/span>/);
  assert.ok(html.includes('href="/previews/youtube-tutorials/tutorial-2-final?version=2&chat=new&asset=youtube-tutorials%2Ftutorial-2-final%2F2"'));
  assert.match(html, /href="\/preview-files\/[^/"]+\/cut\.mp4" download="cut\.mp4"/);
  assert.match(html, /You’re looking at v2, an older version\..*?Back to the latest/);
  assert.match(html, /<video class="ad-player" src="\/preview-files\/[^/"]+\/cut\.mp4"/);
  // Version 2 has no thumbnail, so its pieces are the video and its page.
  assert.match(html, /In this video.*?>Video<small>MP4 · 300 KB<\/small>.*?>Script and details<small>HTML · 300 KB<\/small>/);
  assert.ok(!html.includes(">Thumbnail<"));
  assert.match(html, /<dt>Goes to<\/dt><dd>YouTube<\/dd>/);
  assert.match(html, /<a class="ad-next" href="\/approvals">Open in Approvals/);
  assert.match(html, /<h3>Used in<\/h3><p class="ad-use"><b>Bring your own design<\/b><small>YouTube · Waiting for you<\/small>/);
  assert.match(html, /aria-current="page" href="[^"]*\?version=2"><span class="ad-vn">v2<\/span>/);
  assert.match(html, /<span class="ad-vn">v3<\/span><b><time[^>]*>[^<]*<\/time><i>Latest<\/i><\/b>/);
  assert.ok(html.includes(">Delete v2<") && html.includes(">Delete this asset<"));
});

test("an issue's page leads back to its series", async (t) => {
  stubAgent(t);
  const html = await renderRoute(t, "../app/(console)/(workspace)/previews/[campaign]/[name]/page", "", {
    params: Promise.resolve({ campaign: "newsletter", name: "issue-2026-12-07" }), searchParams: Promise.resolve({}),
  });
  assert.match(html, /<a class="ad-back" data-preview-page="" href="\/previews\?series=newsletter%2Fissue">.*?Fernway Weekly issues<\/a>/);
  assert.match(html, /<div class="ad-mail">/);
  assert.ok(!html.includes("ad-old") && !html.includes(">Delete v1<"));
});

test("a set of pictures shows on its own page, not as one broken picture", async (t) => {
  stubAgent(t);
  const html = await renderRoute(t, "../app/(console)/(workspace)/previews/[campaign]/[name]/page", "", {
    params: Promise.resolve({ campaign: "social", name: "statcard-carousel" }), searchParams: Promise.resolve({}),
  });
  assert.match(html, /<section class="ad-stage" aria-label="Images">.*?<iframe src="\/preview-files\/[^/"]+\/index\.html"/);
  assert.ok(!html.includes('class="ad-picture"'));
});
