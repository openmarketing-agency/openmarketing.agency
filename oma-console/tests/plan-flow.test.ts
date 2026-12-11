/** Checks the plan flow library: reading JSON/YAML, laying the campaign's loop out wide and narrow, and timing its run. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { layoutPlanFlow, LONGEST_RUN, parsePlanFlow, planFlowTimeline, readSavedPlanFlow, WIDE_WIDTH, type PlanFlow } from "../lib/plan-flow";

const example = readFileSync(new URL("../lib/plan-flow/example.yaml", import.meta.url), "utf8");

function flow(): PlanFlow {
  const result = parsePlanFlow(example);
  assert.ok(result.ok, result.ok ? "" : result.errors.join("; "));
  return result.flow;
}

test("reads the same flow from YAML, JSON, an object or a campaign config that carries it", () => {
  const read = flow();
  assert.equal(read.steps.length, 6);
  assert.deepEqual(read.steps[0], {
    title: "Search Console", text: "Connects the site's property and reads what Google indexes.", agent: "orchestrator",
    tool: "google-search-console", when: "First", handoff: "Index data", from: [4],
  });
  assert.equal(read.loop, "Next week");
  assert.deepEqual(parsePlanFlow(JSON.stringify(read)), { ok: true, flow: read });
  assert.deepEqual(parsePlanFlow(read), { ok: true, flow: read });
  assert.deepEqual(parsePlanFlow({ id: "technical-seo", plans: ["…"], flow: read }), { ok: true, flow: read });
  // A step going out on several channels names them all; their logos share its tile.
  const channels = { ...read, steps: [{ ...read.steps[0], tool: ["linkedin", "youtube", "instagram", "x"] }] };
  assert.ok(parsePlanFlow(channels).ok);
  // Dates and other YAML-only types stay text.
  const dated = parsePlanFlow(example.replace("when: Weeks 0–2", "when: 2026-12-10"));
  assert.ok(dated.ok && dated.flow.steps[1].when === "2026-12-10");
});

test("refuses a card that would not read at a glance, saying where", () => {
  const long = parsePlanFlow(example.replace("text: Checks speed, crawling, markup and canonicals on key pages.",
    "text: Checks speed, crawling, markup and canonicals on every key page of the site, then writes it all up."));
  assert.deepEqual(long, { ok: false, errors: ["steps.1.text: Too big: expected string to have <=72 characters"] });
  const bare = structuredClone(flow());
  delete bare.steps[0].tool;
  assert.deepEqual(parsePlanFlow(bare), { ok: false, errors: ["steps.0.glyph: Give the step a tool or a glyph"] });
  const unsaid = structuredClone(flow()) as unknown as { steps: Record<string, unknown>[] };
  delete unsaid.steps[0].text;
  assert.equal(parsePlanFlow(unsaid).ok, false, "every card says what it does");
  assert.equal(parsePlanFlow({ ...flow(), steps: [{ ...flow().steps[0], tool: ["a", "b", "c", "d", "e"] }] }).ok, false);
  assert.equal(parsePlanFlow({ ...flow(), colour: "red" }).ok, false);
  assert.match((parsePlanFlow("steps: [") as { errors: string[] }).errors[0], /^Not valid JSON or YAML: /);
  assert.deepEqual(parsePlanFlow("id: x\nplans: []"), { ok: false, errors: ["No plan flow found"] });
});

test("snakes the cards through rows of three, with each hand-off between two cards and the loop closing back", () => {
  const layout = layoutPlanFlow(flow());
  assert.equal(layout.columns, 3);
  assert.equal(layout.width, WIDE_WIDTH);
  // The second row runs right to left, so it starts under the card the first row ended on.
  assert.deepEqual(layout.cards.map(({ x, y }) => [x, y]), [[16, 16], [384, 16], [752, 16], [752, 306], [384, 306], [16, 306]]);
  assert.equal(layout.path, "M 152 123 L 520 123 L 888 123 L 888 413 L 520 413 L 152 413");
  assert.deepEqual(layout.pills.map(({ text, x, y }) => [text, x, y]), [
    ["Index data", 336, 123], ["Findings", 704, 123], ["Fixes", 888, 268], ["Pull request", 704, 413], ["Release", 336, 413],
    ["Next week", 152, 268],
  ]);
  // The last card sits under the first, so the loop gets its own rail between them.
  assert.equal(layout.loopPath, "M 152 413 L 152 123");
  assert.equal(layout.loopOnCard, undefined);
  assert.deepEqual(layout.goal, { x: 16, y: 548, w: 1008, h: 76, text: "Searchers reach fast, indexed pages that lead to sign-ups." });
  assert.ok(layout.cards.every((card, i) => i === 0 || card.at > layout.cards[i - 1].at));
  // Four cards sit two by two so the loop can close; five can't, so the loop shows on the last card.
  const four = layoutPlanFlow({ ...flow(), steps: flow().steps.slice(0, 4) });
  assert.equal(four.columns, 2);
  assert.ok(four.loopPath);
  const five = layoutPlanFlow({ ...flow(), steps: flow().steps.slice(0, 5) });
  assert.equal(five.loopPath, undefined);
  assert.equal(five.loopOnCard, "Next week");
  assert.equal(layoutPlanFlow({ ...flow(), loop: undefined }).pills.length, 5);
});

test("stacks the cards in one column on a narrow screen, hand-offs between them", () => {
  const layout = layoutPlanFlow(flow(), 390);
  assert.equal(layout.columns, 1);
  assert.equal(layout.width, 390);
  assert.ok(layout.cards.every((card) => card.x === 16 && card.w === 358));
  assert.deepEqual(layout.pills.map(({ x, y }) => [x, y]), [[195, 262], [195, 540], [195, 818], [195, 1096], [195, 1374]]);
  assert.equal(layout.loopOnCard, "Next week");
});

test("times one run: a stop on each card, each hand-off as the bead passes it, then the loop and the goal", () => {
  const layout = layoutPlanFlow(flow());
  const timeline = planFlowTimeline(layout);
  assert.equal(timeline.nodes[0].arrive, 300);
  assert.ok(timeline.nodes.every(({ arrive, leave }, i) => leave - arrive === 900 && (i === 0 || arrive > timeline.nodes[i - 1].leave)));
  // 368px between the first two cards at half a pixel per millisecond.
  assert.equal(timeline.nodes[1].arrive - timeline.nodes[0].leave, 736);
  timeline.pills.slice(0, -1).forEach((at, i) => assert.ok(at > timeline.nodes[i].leave && at < timeline.nodes[i + 1].arrive));
  assert.equal(timeline.pills.at(-1), timeline.total, "the loop appears as the run ends");
  assert.equal(timeline.goal, timeline.nodes.at(-1)!.arrive);
  assert.deepEqual(timeline.bead.at(-1), { offset: 1, distance: layout.length });
  assert.ok(timeline.total < LONGEST_RUN);
});

test("takes as many cards as the team lead writes, and runs a long flow faster instead of longer", () => {
  const many: PlanFlow = { ...flow(), steps: [...flow().steps, ...flow().steps, ...flow().steps] };
  const layout = layoutPlanFlow(many);
  assert.equal(layout.cards.length, 18);
  const timeline = planFlowTimeline(layout);
  assert.ok(Math.abs(timeline.total - LONGEST_RUN) <= 2, `ran ${timeline.total}ms`);
  assert.ok(timeline.nodes.every(({ arrive, leave }, i) => leave > arrive && (i === 0 || arrive >= timeline.nodes[i - 1].leave)));
});

test("still draws a flow saved in an earlier format with phases, as an overview", () => {
  // Before the overview: few steps, each with a description, kept as they are.
  const detailed = {
    scope: "Technical SEO for www.example.com.", notes: ["No search property yet."],
    phases: [{ name: "Baseline", when: "Weeks 0-2", steps: [
      { title: "Speed baseline", text: "Dated mobile lab LCP.", agent: "technical-seo-analyst", glyph: "speed", handoff: "Baseline",
        milestone: "First deliverable", from: [1] },
      { title: "Search Console", text: "Confirm the property.", agent: "orchestrator", tool: "google-search-console", repeat: "Weekly",
        chips: ["Robots"] },
    ] }],
    goal: { text: "Independent practices reach fast, indexed pages whose markup matches the facts.", measures: ["Indexed pages"] },
  };
  assert.equal(parsePlanFlow(detailed).ok, false, "writing a flow accepts only the current format");
  assert.deepEqual(readSavedPlanFlow({ id: "technical-seo", plans: ["…"], flow: detailed }), { ok: true, flow: {
    steps: [
      { title: "Speed baseline", text: "Dated mobile lab LCP.", agent: "technical-seo-analyst", glyph: "speed", handoff: "Baseline", from: [1] },
      { title: "Search Console", text: "Confirm the property.", agent: "orchestrator", tool: "google-search-console", when: "Weekly" },
    ],
    goal: "Independent practices reach fast, indexed pages whose markup matches the facts.",
  } });
  // Phases of steps without descriptions, or too many steps, become one card per phase naming its steps.
  const phased = { goal: "Grow.", phases: [
    { name: "Baseline", when: "Weeks 0-2", steps: [
      { title: "Fix the sample", agent: "analyst", glyph: "baseline", from: [1] },
      { title: "Search Console", agent: "orchestrator", tool: "google-search-console", from: [3] },
    ] },
    { name: "Every week", steps: Array.from({ length: 9 }, (_, i) => ({ title: `Weekly check number ${i + 1}`, agent: "analyst", glyph: "re-check" })) },
  ] };
  const read = readSavedPlanFlow(phased);
  assert.ok(read.ok);
  assert.deepEqual(read.flow.steps, [
    { title: "Baseline", text: "Fix the sample and Search Console.", agent: "analyst", tool: "google-search-console", when: "Weeks 0-2", from: [1, 3] },
    { title: "Every week", text: "Weekly check number 1, Weekly check number 2 and 7 more.", agent: "analyst", glyph: "re-check" },
  ]);
  // An old goal longer than a sentence now fits is cut at a word.
  const long = readSavedPlanFlow({ ...detailed, goal: { text: "Reach ".repeat(30) + "the end." } });
  assert.ok(long.ok && long.flow.goal.length <= 120 && long.flow.goal.endsWith("Reach…"));
  // A current flow reads as is, and a broken one still doesn't.
  assert.deepEqual(readSavedPlanFlow(example), parsePlanFlow(example));
  assert.equal(readSavedPlanFlow({ ...detailed, phases: "not a list" }).ok, false);
});
