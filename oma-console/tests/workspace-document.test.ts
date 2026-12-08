/** Verifies that saved workspace Markdown keeps its structure, navigation, and safe rendering. */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { List } from "mdast";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { MarkdownContent, WorkspaceDocument, WorkspaceDocumentContents } from "../components/workspace-document";
import { DocumentReader } from "../components/document-reader";
import { extractPalette, listLayout, markdownText, parseWorkspaceDocument, phaseLabel } from "../lib/workspace-document";

const brand = `# Fernway Coffee

> Small-batch coffee for people who walk.

An independent roaster in Portland.

## Overview

- **Founded:** 2017
- **Category:** Specialty coffee

## Voice and tone

- Warm
- Plain-spoken
- Curious

### Do
- Name the farm

### Don’t
- Say "artisanal"

## Visual identity

| Role | Color |
| --- | --- |
| Forest | #2F4A3A |

## Plan

### Phase 1: Tease (Apr 14 – Apr 27)
1. Open a waitlist

### Phase 2: Launch (Apr 28 – May 18)
1. Email the waitlist

## Success metrics

- **Subscriptions:** 400
- **Email CTR:** 3.5%
`;

const render = (text: string, name = "Fernway Coffee") =>
  renderToStaticMarkup(createElement(WorkspaceDocument, { document: parseWorkspaceDocument(text), name, empty: "Nothing yet." }));

const firstList = (text: string) => parseWorkspaceDocument(text).intro.find((node): node is List => node.type === "list")!;

function read(text: string, name?: string) {
  const document = parseWorkspaceDocument(text);
  return renderToStaticMarkup(createElement(DocumentReader, { document, name }));
}

test("reads the RelayDesk template as labeled evidence without requiring section headings", () => {
  const markdown = [
    "# RelayDesk brand knowledge", "",
    "- Audience: The [product page](https://relaydesk.example/product) positions RelayDesk for operations leads at small agencies coordinating client onboarding.",
    "- Product: The [workflow guide](https://relaydesk.example/help/workflows) shows task owners, handoff dates, and status. It does not substantiate claims about time or money saved.",
    "- Conversion: The [pricing page](https://relaydesk.example/pricing) points to a trial signup. The signed-in onboarding path and successful first workflow were not checked.",
    "- Open questions: Confirm the first buyer segment, approved customer proof, and who can authorize read-only funnel reporting.",
  ].join("\n");
  const html = read(markdown);
  assert.match(html, /<dl class="doc-facts">/);
  for (const label of ["Audience", "Product", "Conversion", "Open questions"]) assert.ok(html.includes("<dt>" + label + "</dt>"));
  for (const path of ["product", "help/workflows", "pricing"]) assert.ok(html.includes('href="https://relaydesk.example/' + path + '"'));
  assert.match(html, /were not checked/);
  assert.doesNotMatch(html, /reader-contents/);
  assert.doesNotMatch(render(markdown), /class="doc-facts"/);
});

test("unstructured, timed, and nested source lists stay prose in Reader", () => {
  for (const markdown of [
    "- 09:30 before kickoff\n- 12:00 lunch",
    "- https://relaydesk.example/product\n- https://relaydesk.example/pricing",
    "- Product: Workflow\n- Learn about the audience.",
    "- Audience: Agencies\n  - Interview the buyer\n- Product: Software",
  ]) assert.doesNotMatch(read(markdown), /class="doc-facts"/);
});

test("research documents retain links in titles, field labels, palette attributions and phase headings", () => {
  const html = read([
    "# [Evidence](https://example.com/brief)", "",
    "Palette: Ink #112233, Terracotta #445566, [Mint](https://example.com/mint) #778899.", "",
    "## Identity", "- Forest #2F4A3A ([packaging](https://example.com/packaging))", "- Ember #D98E4A", "",
    "## Budget", "- **[Source](https://example.com/budget):** 100", "- **Total:** 200", "",
    "## Plan", "### Phase 1: [Interview](https://example.com/interview)", "Meet the buyer.", "### Phase 2", "Publish.",
  ].join("\n"), "Evidence");
  for (const path of ["brief", "mint", "packaging", "budget", "interview"]) assert.ok(html.includes('href="https://example.com/' + path + '"'));
  assert.match(html, /aria-label="On this page"/);
  assert.match(html, /href="#doc-plan"/);
  assert.match(html, /<ol class="reader-groups">/);
});

test("splits a brand file into an opening, sections, and paired guidance", () => {
  const document = parseWorkspaceDocument(brand);
  assert.equal(document.title, "Fernway Coffee");
  assert.equal(document.tagline?.type, "blockquote");
  assert.equal(document.lede.length, 1);
  assert.deepEqual(document.sections.map(({ title }) => title), ["Overview", "Voice and tone", "Visual identity", "Plan", "Success metrics"]);
  const voice = document.sections[1];
  assert.equal(voice.guidance?.dos.title, "Do");
  assert.equal(voice.guidance?.donts.title, "Don't");
  assert.equal(voice.groups.length, 0);
  assert.equal(document.sections[3].timeline, true);
});

test("gives repeated section titles unique anchors", () => {
  const { sections } = parseWorkspaceDocument("## Notes\nA\n\n## Notes\nB");
  assert.deepEqual(sections.map(({ id }) => id), ["doc-notes", "doc-notes-2"]);
});

test("keeps card anchors and heading IDs distinct when titles overlap generated IDs", () => {
  const markup = render("## Notes\nA\n\n## Notes 2\nB\n\n## Notes\nC\n\n## Notes Heading\nD");
  const ids = Array.from(markup.matchAll(/\bid="([^"]+)"/g), ([, id]) => id);
  assert.equal(ids.length, 8);
  assert.equal(new Set(ids).size, ids.length);
});

test("chooses a list layout from the items' shape", () => {
  assert.equal(listLayout(firstList("- **Founded:** 2017\n- **Category:** Specialty coffee")), "facts");
  assert.equal(listLayout(firstList("- **Budget:** $6,000\n- **CTR**: 3.5%")), "stats");
  assert.equal(listLayout(firstList("- Warm\n- Plain-spoken\n- Curious")), "chips");
  assert.equal(listLayout(firstList("- Warm\n- Plain-spoken")), "points");
  assert.equal(listLayout(firstList("- **Important** read the guide first\n- Then the second")), "points");
  assert.equal(listLayout(firstList("1. First\n2. Second")), "steps");
  assert.equal(listLayout(firstList("- [x] Done\n- [ ] Not yet")), "tasks");
  assert.equal(listLayout(firstList("- Never discount by more than 20%.\n- Get written permission.\n- Use the inbox.")), "points");
});

test("reads phase headings with optional date ranges", () => {
  assert.deepEqual(phaseLabel("Phase 1: Tease (Apr 14 – Apr 27)"), { name: "Phase 1: Tease", when: "Apr 14 – Apr 27" });
  assert.deepEqual(phaseLabel("Week 2"), { name: "Week 2" });
});

test("renders sections as cards with structured parts", () => {
  const markup = render(brand);
  assert.doesNotMatch(markup, /doc-hero-title/, "a title matching the record name is not repeated");
  assert.match(markup, /class="doc-hero"/);
  assert.match(markup, /class="doc-facts"/);
  assert.match(markup, /class="doc-chips"/);
  assert.match(markup, /class="doc-guidance-do"/);
  assert.match(markup, /class="doc-timeline"/);
  assert.match(markup, /<span>Apr 14 – Apr 27<\/span>/);
  assert.match(markup, /class="doc-stats"/);
  assert.match(markup, /<i style="background:#2F4A3A" aria-hidden="true"><\/i>#2F4A3A/);
  assert.match(markup, /id="doc-success-metrics"/);
});

test("shows the empty message and a title that differs from the record name", () => {
  assert.equal(render("  \n"), '<p class="doc-empty">Nothing yet.</p>');
  assert.match(render("# Spring launch\n\nIntro."), /class="doc-hero-title">Spring launch</);
});

test("keeps raw HTML as text and drops images and unsafe links", () => {
  const markup = render(`<script>alert(1)</script>

## Links

[ok](https://example.com) [bad](javascript:alert(1)) <img src=x onerror=alert(1)> ![logo](https://example.com/a.png)`);
  assert.doesNotMatch(markup, /<script|<img/);
  assert.match(markup, /&lt;script&gt;/);
  assert.match(markup, /<a href="https:\/\/example.com" target="_blank" rel="noopener noreferrer nofollow">ok<\/a>/);
  assert.doesNotMatch(markup, /javascript:/);
  assert.match(markup, /logo/);
});

test("renders reference links with the first matching definition and the same URL restrictions", () => {
  const markup = render([
    "[Read the guide][guide] [Unsafe reference][unsafe]", "",
    '> [guide]: https://example.com/first "Guide title"', "",
    "[guide]: https://example.com/second", "[unsafe]: javascript:alert(1)",
  ].join("\n"));
  assert.match(markup, /<a href="https:\/\/example.com\/first" title="Guide title"[^>]*>Read the guide<\/a>/);
  assert.doesNotMatch(markup, /example\.com\/second|javascript:/);
  assert.match(markup, /Unsafe reference/);
});

test("lists contents only when there are at least two sections", () => {
  const toc = (text: string) => renderToStaticMarkup(createElement(WorkspaceDocumentContents, { document: parseWorkspaceDocument(text) }));
  assert.equal(toc("## Only\nOne"), "");
  assert.match(toc(brand), /href="#doc-voice-and-tone"/);
});

test("lists sections above documents shown without a side column", () => {
  const markup = renderToStaticMarkup(createElement(WorkspaceDocument, {
    document: parseWorkspaceDocument("## Pricing\nA\n\n## Reviews\nB\n\n## Gaps\nC"), empty: "", contents: true,
  }));
  assert.match(markup, /<nav class="doc-inline-contents" aria-label="Document sections">/);
  assert.match(markup, /href="#doc-gaps"/);
});

test("renders short Markdown as prose without section cards", () => {
  const markup = renderToStaticMarkup(createElement(MarkdownContent, {
    text: "## Summary\n\nPosted **3** drafts:\n\n- **Reach:** 1,200\n- **Clicks:** 48\n\n<b>raw</b>", className: "doc-chat",
  }));
  assert.match(markup, /^<div class="doc-prose doc-chat">/);
  assert.doesNotMatch(markup, /doc-card/);
  assert.match(markup, /<h3 class="doc-subheading">Summary<\/h3>/);
  assert.match(markup, /<strong>3<\/strong>/);
  assert.match(markup, /class="doc-stats"/);
  assert.match(markup, /&lt;b&gt;raw&lt;\/b&gt;/);
});

test("reduces Markdown to one readable line for previews", () => {
  assert.equal(markdownText("## Done\n\nPosted **3** drafts:\n\n- [Blog](https://example.com)\n- Email  \nnewsletter"), "Done Posted 3 drafts: Blog Email newsletter");
  assert.equal(markdownText("![chart](https://example.com/a.png) ready"), "chart ready");
});

test("reads a run of named colors as a palette and leaves prose alone", () => {
  const palette = extractPalette("Palette (observed from storefront CSS): ink #171717, accent lime #c6ef53, sage #B5C6B0 and oat #E6D6B9.");
  assert.deepEqual(palette, {
    label: "Palette (observed from storefront CSS)",
    colors: [
      { name: "ink", hex: "#171717" }, { name: "accent lime", hex: "#C6EF53" },
      { name: "sage", hex: "#B5C6B0" }, { name: "oat", hex: "#E6D6B9" },
    ],
  });
  assert.deepEqual(extractPalette("Forest: #2F4A3A (packaging, headers); Ember #D98E4A, Paper #F3EEE4")?.colors[0],
    { name: "Forest", hex: "#2F4A3A", note: "packaging, headers" });
  assert.equal(extractPalette("We tried #111111 then #222222 and finally #333333 because it looked better"), undefined);
  assert.equal(extractPalette("Ink #171717 and paper #FAF8F2"), undefined, "two colors stay inline");
});

test("renders palettes as color cards and single codes as inline swatches", () => {
  const markup = render(`## Visual identity

- Palette: ink #171717, lime #C6EF53, rose #EAD6D1.
- CTA uses #C6EF53 on dark text.
- Links use \`#276392\`, and \`npm run dev\` stays code.

## Colors

- **Forest:** #2F4A3A
- **Ember:** #D98E4A
`);
  assert.match(markup, /<p class="doc-palette-label">Palette<\/p>/);
  assert.match(markup, /<span class="doc-palette-tile" style="background:#C6EF53" aria-hidden="true"><\/span><span class="doc-palette-text"><span class="doc-palette-name">lime<\/span><code>#C6EF53<\/code>/);
  assert.match(markup, /CTA uses <span class="doc-swatch"><i style="background:#C6EF53"/);
  assert.match(markup, /Links use <span class="doc-swatch"><i style="background:#276392" aria-hidden="true"><\/i>#276392<\/span>/);
  assert.match(markup, /<code>npm run dev<\/code>/);
  assert.match(markup, /<span class="doc-palette-name">Forest<\/span><code>#2F4A3A<\/code>/);
  assert.doesNotMatch(markup, /doc-facts/);
});

test("keeps authored copy as ordinary lists and quotes in plain mode", () => {
  const text = "- **Sunrise**: bright\n- **Midnight**: rich\n\n> Great taste";
  const html = renderToStaticMarkup(createElement(MarkdownContent, { text, plain: true }));
  assert.match(html, /<ul class="doc-plain-list"><li><strong>Sunrise<\/strong>: bright<\/li>/);
  assert.match(html, /<blockquote class="doc-quote">/);
  assert.doesNotMatch(html, /doc-facts|doc-callout/);
});

test("trailing citations become source chips and bare addresses drop their scheme", () => {
  const markup = render("## Snapshot\n\n- Tagline: \"Comfort looks good.\" — https://clozva.shop/ , https://clozva.shop/about\n- Website: https://www.clozva.shop/\n- Price is $39 - not $49.\n");
  assert.match(markup, /&quot;Comfort looks good\.&quot;<span class="doc-sources"><a class="doc-source" href="https:\/\/clozva\.shop\/" title="https:\/\/clozva\.shop\/"[^>]*>clozva\.shop<\/a><a class="doc-source" href="https:\/\/clozva\.shop\/about"[^>]*>clozva\.shop\/about<\/a><\/span>/);
  assert.match(markup, />clozva\.shop<\/a>/);
  // A dash in ordinary prose is not a citation.
  assert.match(markup, /Price is \$39 - not \$49\./);
  assert.doesNotMatch(markup, /— https|&gt;https:/);
});

test("a plain line standing for a section title becomes that section, and a colon line labels its list", () => {
  const strategy = [
    "What the product is", "Precertly is prior-auth software. It files with payers.", "",
    "Who we market to", "- Practice managers", "- Coordinators", "",
    "Short sentence, not a title.", "And its next line.", "",
    "## Priorities", "Pilot offers:", "", "- A free pilot", "- Design partners",
  ].join("\n");
  const document = parseWorkspaceDocument(strategy);
  assert.deepEqual(document.sections.map(({ title }) => title), ["What the product is", "Who we market to", "Priorities"]);
  assert.equal(document.lede.length, 0, "the title line no longer runs into an opening paragraph");
  const html = renderToStaticMarkup(createElement(DocumentReader, { document, name: "Precertly" }));
  assert.match(html, /<h3[^>]*>What the product is<\/h3>/);
  assert.match(html, /<p>Precertly is prior-auth software\. It files with payers\.<\/p>/);
  assert.match(html, /<p>Short sentence, not a title\.\nAnd its next line\.<\/p>/, "a sentence with punctuation stays prose");
  assert.match(html, /<p class="doc-lead-in">Pilot offers:<\/p>/);
  assert.doesNotMatch(renderToStaticMarkup(createElement(DocumentReader, { document: parseWorkspaceDocument("## A\n\nPilot offers: a free month.\n") })),
    /doc-lead-in/, "a colon sentence with no list after it stays a paragraph");
});
