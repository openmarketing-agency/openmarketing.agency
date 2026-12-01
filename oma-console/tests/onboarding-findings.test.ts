import assert from "node:assert/strict";
import { test } from "node:test";

import { brandFinding, clip, marketFinding, platformName, plainText, postsFinding } from "../lib/onboarding-findings";

const market = `# Acme — market research

Compiled 2026-12-01 from public sources.

## 1. Market size and growth

### The U.S. footwear market is large, mature and growing slowly

- **Fact —** Sales held steady at about **$90 billion in 2025**.

**Read:** a slow-growth, price-led market. Unit volumes are flat.

### The clog category is small but fast-growing

## 2. Demand and trend signals

### 2026 demand is flat and price-led

### What consumers are buying into

## Sources (dated)

### Circana report
`;

const creatives = `# Creatives: Acme

- **Last collected:** 2026-12-01  ·  **Posts:** 7 across 1 platform  ·  **Ad concepts:** 0 across 0 libraries  ·  **Winners:** 0

## Coverage
| Source | Status | Records | Visible | Note |
| --- | --- | --- | --- | --- |
| Instagram | limited | 7 | 7 | A login prompt stops the feed. |
| X | checked | 0 | — | No posts. |
| Meta (ads) | not_checked | 3 | — | Deferred. |

## Winning patterns
No winners were recorded in this run.

## Notes for strategy
- Instagram is the only channel with organic content today: 7 posts, all single-image. Treat it as the priority
  organic channel until others carry content.
- Two thirds of the posts are product education: the clip-in charm (\`DgZqULSoUpG\`).
`;

test("market highlights are the report's finding headlines and its first takeaway", () => {
  const finding = marketFinding(market);
  assert.ok(finding);
  assert.deepEqual(finding.points, [
    "The U.S. footwear market is large, mature and growing slowly",
    "The clog category is small but fast-growing",
    "2026 demand is flat and price-led",
  ]);
  assert.equal(finding.summary, "a slow-growth, price-led market. Unit volumes are flat.");
});

test("a report without finding sub-headings falls back to its sections, skipping sources", () => {
  const finding = marketFinding("# Market\n\n## 1. Segments\n\ntext\n\n## 2. Geography\n\n## Sources\n");
  assert.deepEqual(finding?.points, ["Segments", "Geography"]);
  assert.equal(marketFinding("just a paragraph"), null);
});

test("social highlights count posts, list platforms with posts, and lead with notes for strategy", () => {
  const finding = postsFinding(creatives);
  assert.ok(finding);
  assert.equal(finding.summary, "Collected 7 across 1 platform.");
  assert.deepEqual(finding.tags, ["Instagram"]);
  assert.deepEqual(finding.points, [
    "Instagram is the only channel with organic content today: 7 posts, all single-image.",
    "Two thirds of the posts are product education: the clip-in charm (DgZqULSoUpG).",
  ]);
  assert.equal(postsFinding("# Nothing yet"), null);
});

test("the brand preview shows the description, verified channels, launches, and observed site tools", () => {
  const finding = brandFinding({
    name: "Acme", description: "Acme makes **foam** clogs.",
    channels: [
      { label: "instagram", status: "verified" }, { label: "linkedin", status: "verified" },
      { label: "tiktok", status: "not_found" }, { label: "Blog", status: "verified" },
    ],
    launches: [{ label: "product hunt", status: "verified" }],
    signals: [
      { label: "google_analytics", status: "observed" }, { label: "hotjar", status: "not_detected" },
      { label: "meta_pixel", status: "observed" }, { label: "segment", status: "observed" }, { label: "hubspot", status: "observed" },
    ],
  });
  assert.deepEqual(finding, {
    step: "brand", title: "What Acme does", summary: "Acme makes foam clogs.",
    tags: ["Instagram", "LinkedIn", "Blog"],
    points: ["Launched on Product Hunt", "Your site uses Google Analytics, Meta Pixel, Segment and 1 more"],
  });
  assert.equal(brandFinding({ name: "", description: "" }), null);
  assert.equal(brandFinding(undefined), null);
});

test("text helpers strip markdown and clip at sentence or word boundaries", () => {
  assert.equal(plainText("See [the site](https://a.b) and `code` with **bold** and _em_."), "See the site and code with bold and em.");
  assert.equal(plainText("snake_case_name stays"), "snake_case_name stays");
  assert.equal(clip("short", 10), "short");
  assert.equal(clip("One sentence here. Another sentence that runs long", 30), "One sentence here.");
  assert.equal(clip("words that keep going and going", 20), "words that keep…");
  assert.equal(platformName("x"), "X");
  assert.equal(platformName("google_tag_manager"), "Google Tag Manager");
});
