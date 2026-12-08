/** Verifies that model-authored OpenUI compositions render source material in the requested reading order and visual form. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { Renderer } from "@openuidev/react-lang";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { DocumentCoverTitle, documentLibrary } from "../lib/document-library";
import { comparableBarValues } from "../lib/document-visual-values";

function render(program: string) {
  return renderToStaticMarkup(createElement(Renderer, { library: documentLibrary, response: program, isStreaming: false }));
}

test("interleaves full-width content with two independently composed groups in reading order", () => {
  const html = render([
    'root = Stack([InlineHeader("Interview findings"), spread, TextContent("Next interview question")])',
    'spread = SplitRow(leads, [quote], "wide-right")',
    'leads = [InlineHeader("Delivery fee"), finding]',
    'finding = TextContent("It changes the checkout decision.")',
    'quote = PullQuote("I wanted to know the total earlier.")',
  ].join("\n"));
  const [opening, left, right] = html.split('<div class="doc-split-column">');
  assert.match(opening, /Interview findings.*<div class="doc-split-row" data-widths="wide-right"><div class="doc-split-grid">$/);
  assert.match(left, /Delivery fee.*<p>It changes the checkout decision\.<\/p>/);
  assert.match(right, /<blockquote>I wanted to know the total earlier\.<\/blockquote><\/figure><\/div><\/div><\/div>.*<p>Next interview question<\/p>/);
});

test("preserves each model-selected width and uses equal columns when it is omitted", () => {
  for (const widths of [undefined, "equal", "wide-left", "wide-right"]) {
    const widthArgument = widths ? ', "' + widths + '"' : "";
    const html = render('root = Stack([SplitRow([TextContent("Left")], [TextContent("Right")]' + widthArgument + ')])');
    assert.ok(html.includes('class="doc-split-row" data-widths="' + (widths ?? "equal") + '"'));
  }
});

test("keeps an inline section description when its heading repeats the visible record title", () => {
  const response = 'root = Stack([InlineHeader("Interview findings", "Eight participants"), InlineHeader("Shipping costs")])';
  const element = createElement(Renderer, { library: documentLibrary, response, isStreaming: false });
  const html = renderToStaticMarkup(createElement(DocumentCoverTitle.Provider, { value: "Interview findings" }, element));
  assert.doesNotMatch(html, /Interview findings/);
  assert.match(html, /Eight participants/);
  assert.match(html, /Shipping costs/);
});

test("renders figures from a model-defined composition with accessible source text", () => {
  const html = render([
    'root = Stack([voice, choices, sequence])',
    'voice = PullQuote("Credit growers by name.", "Editorial guide")',
    'choices = SideBySide("Home and gift orders", { label: "Home brewers", text: "Monthly subscription" }, { label: "Gift buyers", text: "Three-bag sampler" })',
    'sequence = PhaseTrack("Spring launch", [{ label: "Tease", detail: "Open the waitlist.", when: "Weeks 1–2" }, { label: "Preorder", detail: "Email subscribers." }])',
  ].join("\n"));
  assert.match(html, /<figure class="doc-visual-quote">.*<blockquote>Credit growers by name\.<\/blockquote><figcaption>Editorial guide<\/figcaption>/);
  assert.match(html, /<dt>Home brewers<\/dt><dd>Monthly subscription<\/dd>.*<dt>Gift buyers<\/dt><dd>Three-bag sampler<\/dd>/);
  assert.match(html, /<ol><li><small>Weeks 1–2<\/small><strong>Tease<\/strong><p>Open the waitlist\.<\/p><\/li><li><strong>Preorder<\/strong>/);
});

test("bar lengths use the exact amounts shown, including zero, and labels remain readable", () => {
  const program = 'root = Stack([ComparisonBars("Spend", [{ label: "Social", value: "$1,500" }, { label: "Samples", value: "$600" }, { label: "Print", value: "$0" }])])';
  const html = render(program);
  assert.match(html, /<figcaption[^>]*>Spend<\/figcaption>/);
  assert.match(html, /width:100%[^>]*><\/i><\/span><strong>\$1,500<\/strong>/);
  assert.match(html, /width:40%[^>]*><\/i><\/span><strong>\$600<\/strong>/);
  assert.match(html, /width:0%[^>]*><\/i><\/span><strong>\$0<\/strong>/);
  const zero = render('root = Stack([ComparisonBars("Count", [{ label: "A", value: "0" }, { label: "B", value: "0" }])])');
  assert.equal(zero.match(/width:0%/g)?.length, 2);
});

test("independent targets retain their units and qualifiers without a shared visual scale", () => {
  const html = render('root = Stack([KeyFigures("Launch targets", [{ label: "Subscribers", value: "300", detail: "by April 30" }, {label: "Discount", value: "20%", detail: "first 72 hours"}])])');
  assert.match(html, /<dt>Subscribers<\/dt><dd><strong>300<\/strong><small>by April 30<\/small><\/dd>/);
  assert.match(html, /<dt>Discount<\/dt><dd><strong>20%<\/strong><small>first 72 hours<\/small><\/dd>/);
  assert.doesNotMatch(html, /doc-visual-bar-rail/);
});

test("only comparable finite nonnegative literal amounts can share a scale", () => {
  for (const values of [["$1,500.25", "$600.50"], ["1,500.25 days", "600.50 days"], ["USD 1,500.25", "USD 600.50"]]) {
    assert.deepEqual(comparableBarValues(values), [1500.25, 600.5]);
  }
  assert.deepEqual(comparableBarValues(["12%", "8%"]), [12, 8]);
  assert.deepEqual(comparableBarValues(["1 day", "3 days"]), [1, 3]);
  assert.deepEqual(comparableBarValues(["12 participants", "1 participant"]), [12, 1]);
  assert.equal(comparableBarValues(["1M", "3m"]), undefined);
  assert.equal(comparableBarValues(["1m", "3ms"]), undefined);
  assert.equal(comparableBarValues(["1 day", "3 weeks"]), undefined);
  for (const values of [["5"], ["-4", "2"], ["$10", "€10"], ["10%", "10"], ["1,25", "1,50"], ["1M", "10K"], ["$2–4", "$10"], ["1e2", "50"]]) {
    assert.equal(comparableBarValues(values), undefined, JSON.stringify(values));
  }
  const mixed = render('root = Stack([ComparisonBars("Counts", [{ label: "Days", value: "2 days" }, { label: "Spend", value: "$40" }])])');
  assert.doesNotMatch(mixed, /doc-visual-bar-rail/);
  assert.match(mixed, /<strong>2 days<\/strong>/);
});

test("callouts carry the clay object for their tone and keep an error as an error", () => {
  const html = render([
    'root = Stack([info, failed, plain])',
    'info = Callout("info", "Goal", "Ten helpful replies a week.")',
    'failed = Callout("error", "Could not post", "Reddit asked us to **slow down**.")',
    'plain = Callout("neutral", "Note", "Drafts wait for you.")',
  ].join("\n"));
  assert.match(html, /<div class="openui-callout openui-callout-info" data-tone="info"><img class="openui-callout-object" src="\/design-system\/objects\/lighthouse\.webp"/);
  assert.match(html, /data-tone="error"><img class="openui-callout-object" src="\/design-system\/objects\/lifebuoy\.webp/);
  assert.match(html, /data-tone="neutral"><img class="openui-callout-object" src="\/design-system\/objects\/bottle\.webp/);
  assert.match(html, /<strong class="openui-callout-title">Could not post<\/strong>/);
  assert.match(html, /<strong>slow down<\/strong>/);
  assert.doesNotMatch(html, /openui-callout-drain/);
});
