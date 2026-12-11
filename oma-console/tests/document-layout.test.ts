/** Exercises raw Markdown generation, read-only OpenUI validation, cache reuse, and document rendering. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { Renderer } from "@openuidev/react-lang";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { documentLibrary, swatch } from "../lib/document-library";
import { RecordCover } from "../components/record-cover";
import { DesignedDocument, DocumentDesignFallback } from "../components/designed-document";
import { brandAgentLayoutPrompt, brandAgentMessage, DocumentLayoutValidationError, documentHash, documentLayoutPrompt, generateDocumentLayout, readDocumentLayout, validateDocumentLayout, type DesignEvent } from "../lib/server/document-layout";
import spec from "../lib/server/document-library.spec.json";

const markdown = "# Fernway\n\nPrimary #2F5D50 and cream #F4EDE1.\n\n## Voice\n\nWarm and precise. See [guide][1].\n\n[1]: https://example.com/brand\n";
const program = [
  "root = Stack([hero, colors, voice], \"column\", \"l\")",
  "hero = Card([CardHeader(\"Fernway\", \"Small-batch coffee\")])",
  "colors = Card([InlineHeader(\"Colors\"), ColorSwatches([{name: \"Fern\", hex: \"#2F5D50\", usage: \"Primary\"}, {name: \"Cream\", hex: \"#f4ede1\"}])])",
  "voice = Card([InlineHeader(\"Voice\"), ContextCardBlock([ContextCardItem(\"warm\", \"Warm\", \"Talk like a neighbor.\", \"gray\"), ContextCardItem(\"precise\", \"Precise\", \"Name the origin.\", \"gray\")], \"grid\", true)])",
].join("\n");

const reader = 'root = ReadingGuide([ReadingSection(1, "flow")])';
const composedProgram = [
  'root = Stack([palette, voicePair], "column", "l")',
  'palette = ColorSwatches([{name: "Primary", hex: "#2F5D50"}, {name: "Cream", hex: "#F4EDE1"}])',
  'voicePair = SplitRow([voice], [guide], "wide-left")',
  'voice = PullQuote("Warm and precise.")',
  'guide = MarkDownRenderer("[guide](https://example.com/brand)")',
].join("\n");

test("covers a record with its saved artwork, else its object, beside its mark and palette", () => {
  const render = (props: Partial<ComponentProps<typeof RecordCover>>) => renderToStaticMarkup(createElement(RecordCover, {
    kind: "brand", name: "Fernway", description: "Coffee subscriptions", ...props,
  }));
  assert.match(render({}), /src="\/design-system\/objects\/brand.webp"/);
  assert.match(render({ kind: "playbook" }), /src="\/design-system\/objects\/playbook.webp"/);
  assert.doesNotMatch(render({}), /record-cover-tile/, "no mark, no tile: the object already says what this is");
  const brand = { mark: "/api/workspace/brands/fernway/logos/mark", assetsHref: "/workspace/brands/fernway?view=assets",
    palette: [["Forest", "#2F5D50"]] as [string, string][] };
  const marked = render(brand);
  assert.match(marked, /class="record-cover-tile"[^>]*><img[^>]*src="\/api\/workspace\/brands\/fernway\/logos\/mark"/);
  assert.match(marked, /aria-label="View brand palette: Forest #2F5D50"/);
  assert.match(marked, /href="\/workspace\/brands\/fernway\?view=assets#brand-palette"/);
  const cover = render({ ...brand, artwork: "/api/workspace/brands/fernway/assets/cover" });
  assert.match(cover, /src="\/api\/workspace\/brands\/fernway\/assets\/cover"/);
  assert.doesNotMatch(cover, /objects\/brand.webp/);
  const board = render({ ...brand, board: { color: "#142a99", font: { url: "/api/workspace/brands/fernway/assets/font", name: "Archivo" } } });
  assert.match(board, /class="record-board" data-dark="" style="--board:#142a99"/, "no picture: the brand's own board on its colour");
  assert.match(board, /class="record-board-lockup"><img[^>]*src="\/api\/workspace\/brands\/fernway\/logos\/mark"[^>]*\/><span>Fernway<\/span>/);
  assert.match(board, /<b>Aa<\/b>Archivo/);
  assert.doesNotMatch(render({ ...brand, artwork: "/a", board: { color: "#142a99" } }), /record-board/, "a brand picture wins");
  assert.doesNotMatch(render({ kind: "playbook", board: { color: "#142a99" } }), /record-board/, "a playbook keeps its object");
});

test("accepts distinct model compositions using the same component schema as the browser", () => {
  const reference = 'root = Stack([voice, guide])\nvoice = TextContent("Warm and precise.", "large-heavy")\nguide = MarkDownRenderer("[guide](https://example.com/brand)")';
  for (const source of [program, reference]) {
    assert.equal(validateDocumentLayout("```openui\n" + source + "\n```", markdown), source);
    const html = renderToStaticMarkup(createElement(Renderer, { response: source, library: documentLibrary, isStreaming: false }));
    assert.match(html, source === reference ? /href="https:\/\/example.com\/brand"/ : /class="openui-doc-swatches"/);
  }
  assert.deepEqual(spec, JSON.parse(JSON.stringify(documentLibrary.toSpec())));
  assert.ok(documentLayoutPrompt.length < 32_000);
  assert.ok(brandAgentLayoutPrompt.length < 32_000);
  assert.match(brandAgentLayoutPrompt, /read_brand_file/);
  assert.match(documentLayoutPrompt, /ColorSwatches\(colors:/);
  assert.match(documentLayoutPrompt, /Steps\(items:/);
  assert.match(documentLayoutPrompt, /ComparisonBars\(title:/);
  assert.match(documentLayoutPrompt, /PhaseTrack\(title:/);
  assert.match(documentLayoutPrompt, /SideBySide\(title:/);
  assert.match(documentLayoutPrompt, /PullQuote\(quote:/);
  assert.match(documentLayoutPrompt, /SplitRow\(left:.*right:.*wide-left.*wide-right/);
  assert.doesNotMatch(documentLayoutPrompt, /ReadingSection|ReadingGuide|Fernway|ContextCardBlock\(|@ToAssistant\(/);
});

test("validates the full-width sections and both resolved columns in a model-composed page", () => {
  assert.equal(validateDocumentLayout(composedProgram, markdown), composedProgram);
  const empty = composedProgram.replace("[voice], [guide]", "leftContent, [voice, guide]") + "\nleftContent = []";
  assert.throws(() => validateDocumentLayout(empty, markdown), /Fill both SplitRow columns/);
  assert.throws(() => validateDocumentLayout(composedProgram.replace("wide-left", "extra-wide"), markdown), /expects one of/);
  assert.throws(() => validateDocumentLayout(composedProgram.replace("Warm and precise.", "An invented quotation."), markdown), /exact passage/);
  const splitMarkdown = 'root = Stack([SplitRow([MarkDownRenderer("Voice")], [MarkDownRenderer("Warm and precise.")])])';
  assert.throws(() => validateDocumentLayout(splitMarkdown, markdown), /beyond Markdown text blocks/);
});

test("places a section referenced twice in its chosen column while preserving other full-width siblings", () => {
  const sections = '[guide, palette, voicePair, anotherQuote, TextContent("guide, voice]"), voice, guide]';
  const expected = '[palette, voicePair, anotherQuote, TextContent("guide, voice]")]';
  const shared = composedProgram.replace("[palette, voicePair]", sections) + '\nanotherQuote = PullQuote("Warm and precise.")';
  for (const mode of ["generate", "read"] as const) {
    assert.equal(validateDocumentLayout(shared, markdown, mode), shared.replace(sections, expected));
    const named = shared.replace(sections, "bands") + "\nbands = " + sections;
    assert.equal(validateDocumentLayout(named, markdown, mode), named.replace(sections, expected));
  }
  const restored = validateDocumentLayout(shared, markdown);
  assert.equal(validateDocumentLayout(restored, markdown), restored);
});

test("grounds visual quotes and numerical comparisons in their source even through named data references", () => {
  const text = '## Interviews\n\n“Keep it simple,” said **Robin**.\n\n| Reason | Interviewees |\n| --- | ---: |\n| Timing | 15 |\n| Shipping cost | 5 |';
  const bars = (first: string, second: string) => 'root = Stack([ComparisonBars("Why they paused", reasons)])\nreasons = ['
    + `{label: "Timing", value: "${first}"}, {label: "Shipping cost", value: "${second}"}]`;
  assert.equal(validateDocumentLayout(bars("15 interviewees", "5 interviewees"), text), bars("15 interviewees", "5 interviewees"));
  assert.throws(() => validateDocumentLayout(bars("5 interviewees", "15 interviewees"), text), /source row/);
  assert.throws(() => validateDocumentLayout(bars("5", "5"), text), /source row/);
  assert.throws(() => validateDocumentLayout(bars("15", "5%"), text), /same unit/);
  const quote = (line: string, name: string) => `root = Stack([PullQuote("${line}", "${name}")])`;
  assert.equal(validateDocumentLayout(quote("Keep it simple,", "Robin"), text), quote("Keep it simple,", "Robin"));
  assert.throws(() => validateDocumentLayout(quote("Keep things simple.", "Robin"), text), /exact passage/);
  assert.throws(() => validateDocumentLayout(quote("Keep it simple,", "Jordan"), text), /attribution/);
});

test("reports every incompatible chart in a single repair response, including mixed goals and their aggregate", () => {
  const raw = "- Social: $1,500\n- Samples: $600\n- Total: $2,100";
  const items = '[{label:"Social",value:"$1,500"},{label:"Samples",value:"$600"}]';
  const peerComparison = `root = Stack([ComparisonBars("Spending", ${items})])`;
  const withCaption = `root = Stack([ComparisonBars("Spending", ${items}), TextContent("Total: $2,100")])`;
  assert.equal(validateDocumentLayout(withCaption, raw), withCaption);
  assert.throws(() => validateDocumentLayout(peerComparison, raw), /total of \$2,100/);
  assert.equal(validateDocumentLayout(peerComparison, raw, "read"), peerComparison);
  const unrelatedTotal = "- Social: $1,500\n- Samples: $600\n\n## Other budget\n\n- Total: $12,000";
  assert.equal(validateDocumentLayout(peerComparison, unrelatedTotal), peerComparison);
  const table = "| Channel | Cost |\n| --- | --- |\n| Social | $1,500 |\n| Samples | $600 |\n| Total | $2,100 |";
  assert.throws(() => validateDocumentLayout(peerComparison, table), /total of \$2,100/);
  const mixed = 'ComparisonBars("Goals", [{label:"Members",value:"300 by April 30"},{label:"Sales",value:"500 by week 3"}])';
  const withTotal = `ComparisonBars("Budget", ${items.slice(0, -1)}, {label:"Total",value:"$2,100"}])`;
  assert.throws(() => validateDocumentLayout(`root = Stack([${mixed}, ${withTotal}])`, raw), (error: Error) => {
    assert.match(error.message, /aggregate total/);
    assert.match(error.message, /KeyFigures/);
    return true;
  });
});

test("rejects incomplete, interactive, or ungrounded layouts and allows source reference links", () => {
  const page = (body: string) => "root = Stack([" + body + "])";
  for (const source of [
    reader, page(""), page('TextContent("]]>openui:")'), page("Form(\"f\", Buttons([]))"), page('TextContent($profile)'),
    page('TextContent("Hello")') + "\n$hidden = true", page("missing"), program + '\nunused = TextContent("orphan")',
    page('ContextCardItem("id", "title", "body", "gray", "https://example.com/image")'),
    page('TextContent("Warm", "no-such-size")'), page('TextContent("<img src=remote>")'),
    page('MarkDownRenderer("![image][one]\\n\\n[one]: https://example.com/brand")'),
    page('MarkDownRenderer("[Guide](javascript:confirm)")'), page('Steps([StepsItem("Warm", "[Invented](https://example.com/other)")])'),
    page('{typeName: "Form", type: "element", props: {}, partial: false}'), program.slice(0, -1),
  ]) assert.throws(() => validateDocumentLayout(source, markdown), Error, source);
  // An invented color never reaches a swatch, but it no longer costs the reader the whole page.
  assert.equal(validateDocumentLayout(page('ColorSwatches([{name: "Blue", hex: "#0000FF"}])'), markdown),
    'root = Stack([TextContent("- **Blue**")])');
});

test("matches source links through harmless rewrites and names a link that is not in the source", () => {
  const source = "# Presenton\n\nSite: https://presenton.ai/ · [repo](https://github.com/presenton/presenton)\n\n- **Book a Demo** → `cal.com/presenton/30min`. Presenton.ai is the brand.\n";
  const page = (text: string) => `root = Stack([intro, links], "column", "l")\nintro = TextContent("Presenton", "large-heavy")\nlinks = MarkDownRenderer(${JSON.stringify(text)})`;
  for (const text of [
    "[Site](https://presenton.ai)", "https://www.presenton.ai/", "www.presenton.ai", "[Repo](https://github.com/presenton/presenton/)",
    "[Book a Demo](https://cal.com/presenton/30min)",
  ]) assert.doesNotThrow(() => validateDocumentLayout(page(text), source), text);
  for (const text of ["[Pricing](https://presenton.ai/pricing)", "[Site](https://presenton.ai.example/)", "[Book](https://cal.com/presenton)", "[x](ftp://presenton.ai/)"]) {
    assert.throws(() => validateDocumentLayout(page(text), source), (error: DocumentLayoutValidationError) => {
      assert.equal(error.retryHint, "evidence");
      assert.match(error.message, /is not one of them/);
      return true;
    }, text);
  }
  assert.throws(() => validateDocumentLayout(page("[Pricing](https://presenton.ai/pricing)"), source), /"https:\/\/presenton\.ai\/pricing"/);
});

test("restores an unambiguous omitted Card variant without changing nesting, source text, or explicit variants", () => {
  const firstTry = 'root = Stack([Card([Card([TextContent("The writer said Card([x], \\"row\\").")], "row", "m")], "column", "s")])';
  const expected = firstTry.replace('], "row", "m")', '], "card", "row", "m")').replace('], "column", "s")', '], "card", "column", "s")');
  assert.equal(validateDocumentLayout(firstTry, markdown), expected);
  assert.equal(validateDocumentLayout(expected, markdown), expected);
  assert.throws(() => validateDocumentLayout('root = Stack([Card([TextContent("Hi")], "wide")])', markdown), /expects one of/);
});

test("asks for a new composition when the model wraps the source in Markdown renderers", () => {
  const copied = `root = Stack([Card([InlineHeader("Introduction"), MarkDownRenderer(${JSON.stringify(markdown)})])])`;
  assert.throws(() => validateDocumentLayout(copied, markdown), /whole Markdown/);
  const split = 'root = Stack([Card([MarkDownRenderer("## Voice")]), Card([MarkDownRenderer("Warm and precise.")])])';
  assert.throws(() => validateDocumentLayout(split, markdown), /visual OpenUI composition/);
});

test("rejects blank or oversized source before contacting the workspace agent", async () => {
  await assert.rejects(generateDocumentLayout("owner", " \n "), { status: 422 });
  await assert.rejects(generateDocumentLayout("owner", "a".repeat(48_001)), { status: 422 });
});

test("renders swatches only for literal hex colors through the OpenUI library", () => {
  assert.equal(swatch(" #2f5d50 "), "#2f5d50");
  assert.equal(swatch("red; background: url(x)"), undefined);
  const html = renderToStaticMarkup(createElement(Renderer, { response: program, library: documentLibrary, isStreaming: false }));
  assert.match(html, /class="openui-doc-swatches"/);
  assert.match(html, /style="background:#2F5D50"/);
  assert.match(html, /Talk like a neighbor\./);
});

test("trims surplus arguments in older dashboard components without splitting quoted commas", async () => {
  const { trimArguments } = await import("../lib/server/openui-repair");
  assert.equal(trimArguments(`k = Kpis([Kpi("A, (b)", x.y, "number", null, null, "hint, with comma"), Kpi("B", 1)])`, { Kpi: 3 }),
    `k = Kpis([Kpi("A, (b)", x.y, "number"), Kpi("B", 1)])`);
});

test("all documents serve formatted Markdown during generation and render cached OpenUI immediately", () => {
  const layout = { source: program, generatedAt: 1, generation: { systemPrompt: "SYSTEM PROMPT", userMessage: markdown } };
  for (const kind of ["brand", "playbook", "research"] as const) {
    const target = { kind, id: "fernway", ...(kind === "research" && { documentId: "0123456789abcdef" }) };
    const props = { target, markdown, contentHash: documentHash(markdown), name: "Fernway", empty: "Nothing saved yet." };
    for (const generating of [false, true]) {
      const loading = renderToStaticMarkup(createElement(DesignedDocument, { ...props, generating }));
      assert.equal(loading.match(/role="status"/g)?.length, 1);
      assert.match(loading, /Preparing visual layout/);
      assert.match(loading, /class="document-reader"/);
      assert.match(loading, /id="doc-voice-heading">Voice</);
      assert.match(loading, /Warm and precise\. See <a href="https:\/\/example.com\/brand"/);
      assert.doesNotMatch(loading, /document-design-pending|document-design-skeleton|role="alert"|>Retry design<|>Redesign<|class="openui-document"/);
    }

    const cached = renderToStaticMarkup(createElement(DesignedDocument, { ...props, layout }));
    assert.match(cached, /class="openui-document"/);
    assert.match(cached, /class="openui-doc-swatches"/);
    assert.match(cached, /Talk like a neighbor\./);
    assert.match(cached, />Small-batch coffee</);
    assert.match(cached, />Redesign</);
    assert.doesNotMatch(cached, />Fernway<|role="status"|class="document-reader"/);
    if (kind === "research") {
      assert.match(cached, />Reader</);
      assert.match(cached, /<summary>Generation details<\/summary>/);
      assert.match(cached, /<code>SYSTEM PROMPT<\/code>/);
      assert.match(cached, /aria-label="Agent-generated OpenUI source"><code>root = Stack/);
    } else {
      assert.doesNotMatch(cached, /Document view|Warm and precise|SYSTEM PROMPT|Generation details|root = Stack/);
    }

    const refreshing = renderToStaticMarkup(createElement(DesignedDocument, { ...props, layout, generating: true }));
    assert.match(refreshing, /role="status"/);
    assert.match(refreshing, /Redesigning layout/);
    assert.match(refreshing, /class="openui-document"/);
    assert.doesNotMatch(refreshing, /class="document-reader"/);
    assert.match(refreshing, /<button[^>]+\sdisabled=""[^>]*>[\s\S]*?Redesign<\/button>/);
  }
});

test("failed designs show the saved Markdown and keep it readable during a retry", () => {
  const source = "## Evidence\nSee [interviews](https://example.com/notes).\n\n| Channel | Count |\n|---|---|\n| Email | 12 |";
  for (const pending of [false, true]) {
    const fallback = renderToStaticMarkup(createElement(DocumentDesignFallback, {
      markdown: source, name: "Launch", error: "The agent could not finish this design.", retry: () => {}, pending,
    }));
    assert.match(fallback, /id="doc-evidence-heading">Evidence</);
    assert.match(fallback, /href="https:\/\/example.com\/notes"/);
    assert.match(fallback, /<td>Email<\/td>/);
    if (pending) {
      assert.doesNotMatch(fallback, /role="alert"|The agent could not finish this design|>Retry design</);
    } else {
      assert.match(fallback, /role="alert"/);
      assert.match(fallback, /The agent could not finish this design/);
      assert.match(fallback, />Retry design</);
      assert.doesNotMatch(fallback, /<button[^>]+\sdisabled=""/);
    }
  }
});

test("streams the page as the agent writes it, retries one invalid draft, and saves the exact prompts", async (t) => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { createServer } = await import("node:http");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { DatabaseSync } = await import("node:sqlite");
  const dir = await mkdtemp(join(tmpdir(), "oma-layout-"));
  const env = { OMA_DATA_DIR: dir, OMA_WORKSPACE_SOCKET: join(dir, "ws") };
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  // An installation from before the prompt columns upgrades in place.
  const old = new DatabaseSync(join(dir, "oma.sqlite"));
  old.exec(`CREATE TABLE users (id TEXT PRIMARY KEY, onboarding_state TEXT); INSERT INTO users VALUES ('owner', NULL);
    CREATE TABLE document_layouts (user_id TEXT NOT NULL, content_hash TEXT NOT NULL, source TEXT, generated_at INTEGER, attempt TEXT, lease_until INTEGER, PRIMARY KEY (user_id, content_hash));
    PRAGMA user_version = 9;`);
  old.close();

  const requests: { prompt: string; message: string; previous?: string; brand?: string }[] = [];
  let agentUnavailable = false;
  let endEarly = false;
  let olderAgent = false;
  let rejectBrand = false;
  const brandReads: { path: string; text: string }[] = [];
  const redesignDrafts: string[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    requests.push(JSON.parse(body));
    if ((olderAgent && requests.at(-1)?.previous) || (rejectBrand && requests.at(-1)?.brand)) {
      response.writeHead(422, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ message: "Check the document layout request." }));
      return;
    }
    response.writeHead(200, { "Content-Type": "application/x-ndjson" });
    if (agentUnavailable) {
      response.end(JSON.stringify({ type: "error", status: 503, message: "The model is unavailable." }) + "\n");
      return;
    }
    if (requests.at(-1)?.brand) for (const read of brandReads) response.write(JSON.stringify({ type: "read", ...read }) + "\n");
    const isRepair = requests.at(-1)?.prompt.includes("Correct the following validation issue");
    const draft = redesignDrafts.shift() ?? (olderAgent && isRepair ? composedProgram : requests.length === 2 || endEarly ? program : reader);
    const half = Math.floor(draft.length / 2);
    for (const text of [draft.slice(0, half), draft.slice(half)]) response.write(JSON.stringify({ type: "delta", text }) + "\n");
    response.end(endEarly ? "" : JSON.stringify({ type: "done" }) + "\n");
  });
  await new Promise<void>((resolve) => server.listen(env.OMA_WORKSPACE_SOCKET, resolve));
  const { getDb } = await import("../lib/db");
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    getDb().close();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(dir, { recursive: true, force: true });
  });

  const hash = documentHash(markdown);
  getDb().prepare("INSERT INTO document_layouts (user_id, content_hash, source, generated_at, system_prompt) VALUES (?, ?, ?, ?, ?)")
    .run("owner", hash, program, 1, "OLD SYSTEM");
  const legacy = readDocumentLayout("owner", markdown).layout;
  assert.equal(legacy?.source, program);
  assert.equal(legacy?.generation?.userMessage, "Make this Markdown visually better, easy to read, and fun to read. Keep all of its content.\n\n" + markdown);
  assert.deepEqual(await generateDocumentLayout("owner", markdown, undefined, true), legacy);
  assert.equal(requests.length, 0);

  const update = getDb().prepare("UPDATE document_layouts SET source = ?, lease_until = ? WHERE user_id = ? AND content_hash = ?");
  update.run(reader, Date.now() + 60_000, "owner", hash);
  assert.deepEqual(readDocumentLayout("owner", markdown), { contentHash: hash, generating: true, layout: undefined });
  await assert.rejects(generateDocumentLayout("owner", markdown, undefined, true), { status: 409 });
  update.run(reader, null, "owner", hash);
  assert.equal(readDocumentLayout("owner", markdown).layout, undefined);

  const events: { type: string }[] = [];
  const layout = await generateDocumentLayout("owner", markdown, (event) => events.push(event), true);
  assert.deepEqual(events.map(({ type }) => type), ["delta", "delta", "retry", "delta", "delta"]);
  assert.deepEqual(requests.map(({ message }) => message), [markdown, markdown]);
  assert.deepEqual(Object.keys(requests[0]).sort(), ["message", "prompt"]);
  assert.equal(requests[0].prompt, documentLayoutPrompt);
  assert.equal(requests[1].previous, reader);
  assert.match(requests[1].prompt, /Correct the following validation issue/);
  const saved = readDocumentLayout("owner", markdown).layout;
  assert.equal(layout.source, program);
  assert.deepEqual(saved, layout);
  assert.equal(saved?.generation?.userMessage, markdown);
  assert.equal(saved?.generation?.systemPrompt, requests[1].prompt);
  assert.equal(readDocumentLayout("owner", markdown + "edited").layout, undefined);
  assert.equal(readDocumentLayout("different-owner", markdown).layout, undefined);
  assert.deepEqual(await generateDocumentLayout("owner", markdown, undefined, true), saved);
  assert.equal(requests.length, 2);
  await assert.rejects(generateDocumentLayout("owner", markdown), { status: 502, retryHint: "structure", message: /Both model drafts.*rooted in a Stack/ });
  assert.match(requests[2].prompt, /reader chose Redesign.*1\. Full width: Card\(column: CardHeader@L1\).*3\. Full width: Card/s);
  assert.equal(requests[2].message, markdown);
  endEarly = true;
  await assert.rejects(generateDocumentLayout("owner", markdown), /stream ended before/);
  agentUnavailable = true;
  const priorRequests = requests.length;
  await assert.rejects(generateDocumentLayout("owner", markdown), { status: 503, message: "The model is unavailable." });
  assert.equal(requests.length, priorRequests + 1, "agent failures do not retry as invalid layouts");
  assert.deepEqual(readDocumentLayout("owner", markdown), { contentHash: documentHash(markdown), layout: saved, generating: false });
  olderAgent = true;
  agentUnavailable = false;
  endEarly = false;
  const beforeLegacy = requests.length;
  assert.equal((await generateDocumentLayout("owner", markdown)).source, composedProgram);
  assert.deepEqual(requests.slice(beforeLegacy).map(({ message, previous }) => [message, previous]), [
    [markdown, undefined], [markdown, reader], [markdown, undefined],
  ]);

  // A cosmetic rewrite of the same two bands should be repaired before replacing the saved design.
  olderAgent = false;
  const restyled = composedProgram.replace('"column", "l"', '"column", "xl"').replaceAll("voicePair", "spread");
  const rearranged = composedProgram.replace("[palette, voicePair]", "[voicePair, voice]").replace("[voice], [guide]", "[guide], [palette]").replace("wide-left", "wide-right");
  redesignDrafts.push(restyled, rearranged);
  const beforeRedesign = requests.length;
  const redesigned = await generateDocumentLayout("owner", markdown);
  assert.equal(redesigned.source, rearranged);
  assert.equal(readDocumentLayout("owner", markdown).layout?.source, rearranged);
  const [original, repair] = requests.slice(beforeRedesign);
  assert.match(original.prompt, /1\. Full width: ColorSwatches@L3\n2\. SplitRow\(wide-left; left: PullQuote@L7 \| right: MarkDownRenderer\)/);
  assert.match(repair.prompt, /Redesign repeated the saved page arrangement/);
  assert.equal(repair.previous, restyled);
  assert.equal(original.message, markdown);
  assert.equal(repair.message, markdown);

  await t.test("manual retry remembers the failed check, bypasses saved layouts and makes a distinct model request on each click", async () => {
    const source = markdown + "\n";
    const inventedQuote = 'root = Stack([PullQuote("A quote the source never made.")])';
    const before = requests.length;
    redesignDrafts.push(inventedQuote, inventedQuote, program, composedProgram);
    await assert.rejects(generateDocumentLayout("owner", source, undefined, true), (error: unknown) => {
      assert.ok(error instanceof DocumentLayoutValidationError);
      assert.equal(error.retryHint, "evidence");
      assert.match(error.message, /Both model drafts failed the layout check.*exact passage/);
      return true;
    });
    assert.equal(requests.length - before, 2);
    assert.equal(readDocumentLayout("owner", source).layout, undefined);
    const firstRetry = await generateDocumentLayout("owner", source, undefined, true, "evidence");
    assert.equal(firstRetry.source, program);
    const secondRetry = await generateDocumentLayout("owner", source, undefined, true, "evidence");
    assert.equal(secondRetry.source, composedProgram);
    const calls = requests.slice(before);
    assert.equal(calls.length, 4);
    assert.ok(calls.every((call) => call.message === source));
    assert.equal(calls[1].previous, inventedQuote);
    const references = calls.slice(2).map(({ prompt, previous }) => {
      assert.match(prompt, /Check every quotation, link, color, and measurement/);
      assert.equal(previous, undefined);
      return /fresh draft \(request ([a-f0-9]{12})\)/.exec(prompt)?.[1];
    });
    assert.ok(references.every(Boolean));
    assert.notEqual(references[0], references[1]);
  });

  await t.test("a brand page is designed from the files the agent reads, and saved layouts stay grounded in them", async () => {
    const source = markdown + "\n\n";
    const accent = composedProgram.replace('{name: "Cream", hex: "#F4EDE1"}', '{name: "Cream", hex: "#F4EDE1"}, {name: "Accent", hex: "#C8553D"}');
    const config = "id: fernway\nknowledge_base_file: knowledge-base.md\npalette:\n  accent: \"#C8553D\"\n";
    assert.doesNotMatch(validateDocumentLayout(accent, source), /#C8553D/, "a color only in config.yaml is dropped without its evidence");
    brandReads.push({ path: "config.yaml", text: config });
    redesignDrafts.push(accent);
    const before = requests.length;
    const events: DesignEvent[] = [];
    const layout = await generateDocumentLayout("owner", source, (event) => events.push(event), true, undefined, "brand", "fernway");
    brandReads.length = 0;
    assert.equal(layout.source, accent);
    const [call] = requests.slice(before);
    assert.equal(requests.length - before, 1);
    assert.equal(call.brand, "fernway");
    assert.equal(call.message, brandAgentMessage);
    assert.ok(call.prompt.startsWith(brandAgentLayoutPrompt));
    assert.doesNotMatch(call.prompt, /Warm and precise/, "the Markdown is read by the agent, not sent in the prompt");
    assert.deepEqual(events.map(({ type }) => type).filter((type) => type !== "delta"), [], "file reads stay server-side");
    assert.equal(layout.generation?.userMessage, brandAgentMessage);
    // The saved design is re-validated on every read against the Markdown plus the files the agent read.
    assert.equal(readDocumentLayout("owner", source).layout?.source, accent);
    const saved = getDb().prepare("SELECT evidence FROM document_layouts WHERE user_id = ? AND content_hash = ?").get("owner", documentHash(source));
    assert.deepEqual(JSON.parse(String(saved?.evidence)), [{ path: "config.yaml", text: config }]);
  });

  await t.test("an agent without brand tools designs the brand page from its Markdown", async () => {
    const source = markdown + "\n\n\n";
    rejectBrand = true;
    try {
      redesignDrafts.push(composedProgram);
      const before = requests.length;
      const layout = await generateDocumentLayout("owner", source, undefined, true, undefined, "brand", "fernway");
      assert.equal(layout.source, composedProgram);
      const calls = requests.slice(before);
      assert.deepEqual(calls.map(({ brand, message }) => [brand, message]), [["fernway", brandAgentMessage], [undefined, source]]);
      assert.ok(calls[1].prompt.startsWith(documentLayoutPrompt));
      assert.equal(layout.generation?.userMessage, source);
    } finally {
      rejectBrand = false;
    }
  });

  await t.test("a save failure preserves the prior layout and never asks the model to repair a valid draft", async () => {
    const before = requests.length;
    getDb().exec(`CREATE TEMP TRIGGER fail_save BEFORE UPDATE OF source ON document_layouts
      BEGIN SELECT RAISE(ABORT, 'fixture save failure'); END;`);
    try {
      redesignDrafts.push(program);
      await assert.rejects(generateDocumentLayout("owner", markdown), { status: 500, message: /passed validation.*couldn’t save/ });
      assert.equal(requests.length - before, 1);
      const state = readDocumentLayout("owner", markdown);
      assert.equal(state.generating, false);
      assert.equal(state.layout?.source, rearranged);
    } finally {
      getDb().exec("DROP TRIGGER fail_save");
    }
  });
});
