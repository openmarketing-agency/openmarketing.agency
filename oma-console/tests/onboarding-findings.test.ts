import assert from "node:assert/strict";
import { test } from "node:test";

import {
  brandFinding, clip, marketFinding, marketStats, platformName, plainText, playbookFinding, postsFinding,
} from "../lib/onboarding-findings";
import { phaseHome } from "../lib/onboarding-progress";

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
  assert.deepEqual(finding.groups, [{ label: "Key facts", items: [
    "The U.S. footwear market is large, mature and growing slowly",
    "The clog category is small but fast-growing",
    "2026 demand is flat and price-led",
  ] }]);
  assert.equal(finding.summary, "a slow-growth, price-led market. Unit volumes are flat.");
});

test("bold leads become key facts, and the implications section becomes what it means", () => {
  const finding = marketFinding(`# Market

## 1. Market size and segments

- **The US is the world's largest footwear market by value.** ClickPost states the US market reached $121B.
- **Fact —** Sales held steady at about **$90 billion in 2025**. Units fell.

## 6. What this means for Acme's campaign choices

- **Lead with comfort and fair price, not fashion alone.** Fashion footwear is soft.
- Online is the primary demand engine. Social is a discovery layer.

## 7. Estimates vs facts, conflicts, and coverage limits

- **Two publishers disagree on the size of the market.** See above.
`);
  assert.deepEqual(finding?.groups, [
    { label: "Key facts", items: ["The US is the world's largest footwear market by value.", "Sales held steady at about $90 billion in 2025."] },
    { label: "What it means for you", items: ["Lead with comfort and fair price, not fashion alone.", "Online is the primary demand engine."] },
  ]);
});

test("a report without findings falls back to nothing rather than section names", () => {
  assert.equal(marketFinding("# Market\n\n## 1. Segments\n\ntext\n\n## Sources\n"), null);
  assert.equal(marketFinding("just a paragraph"), null);
});

test("social highlights count posts, list platforms with posts, and lead with notes for strategy", () => {
  const finding = postsFinding(creatives);
  assert.ok(finding);
  assert.equal(finding.summary, "Collected 7 posts across 1 platform.");
  assert.deepEqual(finding.tags, ["Instagram"]);
  assert.deepEqual(finding.groups, [{ label: "What we noticed", items: [
    "Instagram is the only channel with organic content today: 7 posts, all single-image.",
    "Two thirds of the posts are product education: the clip-in charm.",
  ] }]);
  assert.equal(postsFinding("# Nothing yet"), null);
});

test("prefixed sources, winners, bold leads, and taxonomy codes read naturally", () => {
  const finding = postsFinding(`# Creatives: Acme

- **Posts:** 7 across 1 platform  ·  **Winners:** 1

## Coverage
| Source | Status | Records | Visible | Note |
| --- | --- | --- | --- | --- |
| socials/instagram | limited | 7 | 7 | Login prompt. |
| ads/meta | not_checked | 4 | — | Deferred. |

## Notes for strategy
- **Education and feature explainers are the strongest angles:** sizing guidance (education) is the top performer, and the clip-in-charm mechanism (feature_demo) follows.
- Static image cards only so far (\`DgZqULSoUpG\`, \`DgXJhXioVSO\`) — no video.
`);
  assert.equal(finding?.summary, "Collected 7 posts across 1 platform, with 1 clear top performer.");
  assert.deepEqual(finding?.tags, ["Instagram"]);
  assert.deepEqual(finding?.groups[0]?.items, [
    "Education and feature explainers are the strongest angles",
    "Static image cards only so far — no video.",
  ]);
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
      { label: "googletagmanager", status: "observed" }, { label: "hotjar", status: "not_detected" },
      { label: "meta_pixel", status: "observed" }, { label: "segment", status: "observed" }, { label: "hubspot", status: "observed" },
    ],
  });
  assert.deepEqual(finding, {
    step: "brand", title: "What Acme does", summary: "Acme makes foam clogs.",
    tags: ["Instagram", "LinkedIn", "Blog"],
    groups: [
      { label: "Launches", items: ["Launched on Product Hunt"] },
      { label: "On your site", items: ["Uses Google Tag Manager, Meta Pixel, Segment and 1 more"] },
    ],
    report: false,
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

test("market tiles take the first row, the fastest grower, then the next, from the size table", () => {
  const stats = marketStats(`# Market

| Segment | Latest value | Forecast | CAGR | Source |
| --- | --- | --- | --- | --- |
| US footwear (total) | USD 97.16B (2025) → 99.56B (2026) | USD 121.30B (2034) | 2.50% (2026–2034) | IMARC |
| US footwear (alternate scope) | $121B (2025) | — | 2.50% | ClickPost |
| Global comfort footwear | USD 110.61B (2025) | USD 194.30B (2034) | 6.61% | Fortune |
| Global clogs | USD 8.69B (2025) | USD 15.06B (2030) | 11.6–11.9% | TBRC |
| Slip-ons | €161.7 million | — | 3.0% | FMI |
`);
  assert.deepEqual(stats, [
    { value: "$97.2B", label: "US footwear", note: "Growing 2.5% a year" },
    { value: "$8.7B", label: "Global clogs", note: "Growing 11.9% a year" },
    { value: "$111B", label: "Global comfort footwear", note: "Growing 6.61% a year" },
  ]);
  assert.deepEqual(marketStats("| a | b |\n| --- | --- |\n| x | y |"), []);
});

const strategy = `What the product is
Hilltop sells small-batch loose-leaf tea.

## Strategy
Hilltop wins on freshness.

## Priorities
### 1. Make the sampler the front door
The sampler is the lowest-risk way to try loose leaf.
- Success: sampler orders.

### 2. Turn cafés into tasting rooms
Every cup is a free tasting.

## Messaging
- Core: fresh loose-leaf tea.
`;

test("the playbook card shows its focus, its priorities, and the drafted campaigns", () => {
  const campaigns = [{ id: "c1", name: "Sampler launch", description: "Push the sampler.", team: [{ role: "Orchestrator", lead: true }], tools: [] }];
  const finding = playbookFinding({ name: "Hilltop Tea Playbook", description: "Win **home** tea drinkers.", strategy }, campaigns)!;
  assert.equal(finding.step, "playbook");
  assert.equal(finding.title, "Hilltop Tea Playbook");
  assert.equal(finding.summary, "Win home tea drinkers.");
  assert.deepEqual(finding.groups, [{ label: "Priorities", items: ["Make the sampler the front door", "Turn cafés into tasting rooms"] }]);
  assert.deepEqual(finding.campaigns, campaigns);
  assert.equal(finding.report, true);
});

test("priorities written as a list, an empty strategy, and nothing saved", () => {
  const listed = playbookFinding({ name: "", description: "", strategy: "## Priorities\n- **Own beginner search** with guides.\n- Grow cafés.\n" }, [])!;
  assert.equal(listed.title, "Your playbook");
  assert.deepEqual(listed.groups[0].items, ["Own beginner search", "Grow cafés."]);
  const empty = playbookFinding({ name: "P", description: "", strategy: " " }, [])!;
  assert.deepEqual(empty.groups, []);
  assert.equal(empty.report, false);
  assert.equal(playbookFinding(undefined, []), null);
});

test("a ready plan is reviewed on the progress screen", () => {
  assert.equal(phaseHome.review, "/onboarding/progress");
});
