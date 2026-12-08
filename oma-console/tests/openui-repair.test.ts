/** Exercises the syntax repairs and design guidance shared by generated documents and dashboards. */

import assert from "node:assert/strict";
import { test } from "node:test";

import { observationDashboard } from "../lib/observation-dashboard";
import { dashboardSystemPrompt, validateAnalyticsProgram } from "../lib/server/analytics-program";
import { documentLayoutPrompt, validateDocumentLayout } from "../lib/server/document-layout";
import { designSystemRules, documentBriefs, exampleMarkdown, exampleProgram } from "../lib/server/document-layout-guide";
import { extractProgram, positionalArguments, repairStrings, sourceColors } from "../lib/server/openui-repair";
import documentSpec from "../lib/server/document-library.spec.json";

const markdown = "# Brand\n\n## Voice\n\nWe speak plainly.\n";
const program = 'root = Stack([h, t], "column", "xl")\nh = InlineHeader("Voice")\nt = TextContent("We speak plainly.")';

test("finds the program inside fences, introductions, and closing remarks", () => {
  assert.equal(extractProgram("Here is the page:\n\n```openui\n" + program + "\n```\nLet me know!"), program);
  assert.equal(extractProgram("Sure, here it is.\n" + program), program);
  assert.equal(extractProgram("\uFEFF" + program.replace(/\n/g, "\r\n")), program);
  // A fence without root still yields its content, so the validator can name what is missing.
  assert.equal(extractProgram("```\nh = InlineHeader(\"Voice\")\n```"), 'h = InlineHeader("Voice")');
});

test("repairs curly delimiters and unescaped inner quotes without changing valid strings", () => {
  assert.equal(repairStrings('h = InlineHeader(\u201CVoice\u201D)'), 'h = InlineHeader("Voice")');
  assert.equal(repairStrings('t = TextContent("We say "plainly" here.")'), 't = TextContent("We say \\"plainly\\" here.")');
  assert.equal(repairStrings('t = TextContent("He said \u201Chi\u201D today.")'), 't = TextContent("He said \u201Chi\u201D today.")');
  for (const valid of [program, exampleProgram, observationDashboard, 'x = Stack([\n  "a",\n  "b"\n])', 'e = TextContent("")']) {
    assert.equal(repairStrings(valid), valid);
  }
});

test("converts labelled arguments to the component's positional order", () => {
  const schema = documentSpec.schema as Parameters<typeof positionalArguments>[1];
  assert.equal(positionalArguments('c = Card(variant: "sunk", children: [Stack(gap: "m", children: [a])])', schema),
    'c = Card([Stack([a], null, "m")], "sunk")');
  // Object literals and unknown labels are left for the validator to report.
  assert.equal(positionalArguments('s = ColorSwatches([{name: "A", hex: "#000000"}])', schema), 's = ColorSwatches([{name: "A", hex: "#000000"}])');
  assert.equal(positionalArguments('s = Stack(colour: "red")', schema), 's = Stack(colour: "red")');
});

test("documents with common model slips validate after repair", () => {
  const slips = [
    "```openui\n" + program + "\n```",
    program.replace('InlineHeader("Voice")', "InlineHeader(\u201CVoice\u201D)"),
    program.replace('Stack([h, t], "column", "xl")', 'Stack(children: [h, t], direction: "column", gap: "xl")'),
    program.replace('"We speak plainly."', '"We speak "plainly"."'),
  ];
  for (const slip of slips) assert.match(validateDocumentLayout(slip, markdown), /^root = Stack\(/);
});

test("parse errors name the statement and component a model must change", () => {
  assert.throws(() => validateDocumentLayout('root = Stack([t], "column", "xl")\nt = TextContent(42)', markdown),
    { message: /In statement t, TextContent/ });
});

test("the design guidance and worked example reach the prompt and pass the validator", () => {
  assert.doesNotThrow(() => validateDocumentLayout(exampleProgram, exampleMarkdown));
  assert.ok(documentLayoutPrompt.includes(exampleProgram));
  for (const rule of designSystemRules) assert.ok(documentLayoutPrompt.includes(rule));
  assert.ok(documentLayoutPrompt.length < 32_000);
  assert.deepEqual(Object.keys(documentBriefs).sort(), ["brand", "playbook", "research"]);
  assert.match(dashboardSystemPrompt, /Row heights are 240, 320, 400, 480, 560, or 640/);
  assert.ok(dashboardSystemPrompt.length < 32_000);
});

test("dashboards with labelled arguments or a fence validate after repair", () => {
  const labelled = observationDashboard.replace('Card("Saved observations", [', 'Card(title: "Saved observations", content: [');
  assert.doesNotThrow(() => validateAnalyticsProgram("```openui\n" + labelled + "\n```"));
});

const brand = [
  "# Fernway",
  "",
  "- Forest `#2F5D50`: primary",
  "- Cream #FFF: backgrounds",
  "- Terracotta rgb(217, 142, 74): accents",
  "- Hex code for Moss: 6b8f71",
  "- Ink #171717CC: body text",
  "- Sky blue for links",
].join("\n");

test("reads document colors in every common notation", () => {
  assert.deepEqual([...sourceColors(brand)].sort(), ["#171717", "#2f5d50", "#6b8f71", "#d98e4a", "#ffffff"]);
  // A bare number is not a color unless its line says it is a hex code.
  assert.equal(sourceColors("Revenue grew 123456 dollars.").size, 0);
});

test("keeps grounded swatches, drops invented ones, and never fails the page over a color", () => {
  const swatches = (colors: string) => 'root = Stack([palette], "column", "xl")\npalette = ColorSwatches([' + colors + "])";
  const mixed = validateDocumentLayout(swatches(
    '{name: "Forest", hex: "#2f5d50"}, {name: "Cream", hex: "#FFF"}, {name: "Terracotta", hex: "D98E4A"}, {name: "Sky", hex: "#87CEEB", usage: "Links"}'), brand);
  assert.match(mixed, /\{name: "Forest", hex: "#2f5d50"\}, \{name: "Cream", hex: "#FFFFFF"\}, \{name: "Terracotta", hex: "#D98E4A"\}\]\)/);
  assert.doesNotMatch(mixed, /Sky|87CEEB/);

  // With no stated code left, the palette becomes a text list of the named colors.
  const invented = validateDocumentLayout(swatches('{name: "Sky", hex: "#87CEEB", usage: "Links"}'), brand);
  assert.match(invented, /palette = TextContent\("- \*\*Sky\*\*: Links"\)/);

  // A named colors array that is no longer used is removed with the call.
  const named = validateDocumentLayout('root = Stack([palette], "column", "xl")\npalette = ColorSwatches(colors)\ncolors = [{name: "Sky", hex: "#87CEEB"}]', brand);
  assert.doesNotMatch(named, /colors =|87CEEB/);
});

test("the longest document brief keeps the prompt within the agent's limit", () => {
  for (const brief of Object.values(documentBriefs)) assert.ok(documentLayoutPrompt.length + brief.length + 3_000 < 32_768);
});
