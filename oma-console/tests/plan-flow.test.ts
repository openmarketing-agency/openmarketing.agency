/** Checks the plan flow library: reading JSON/YAML, laying the overview out wide and narrow, and timing its one run. */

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
  assert.deepEqual(read.phases.map((phase) => phase.steps.length), [3, 3, 3]);
  assert.deepEqual(read.phases[1].steps[2], { title: "Merge and deploy", agent: "you", glyph: "deploy", from: [1, 11] });
  assert.equal(read.goal, "Searchers reach fast, indexed pages that lead to sign-ups.");
  assert.deepEqual(parsePlanFlow(JSON.stringify(read)), { ok: true, flow: read });
  assert.deepEqual(parsePlanFlow(read), { ok: true, flow: read });
  assert.deepEqual(parsePlanFlow({ id: "technical-seo", plans: ["…"], flow: read }), { ok: true, flow: read });
  // Dates and other YAML-only types stay text.
  const dated = parsePlanFlow(example.replace("when: Weeks 0–2", "when: 2026-12-10"));
  assert.ok(dated.ok && dated.flow.phases[0].when === "2026-12-10");
});

test("refuses a flow that would not read at a glance, saying where", () => {
  const long = parsePlanFlow(example.replace("title: Fix list", `title: ${"A very long card title".repeat(2)}`));
  assert.deepEqual(long, { ok: false, errors: ["phases.0.steps.2.title: Too big: expected string to have <=28 characters"] });
  const bare = structuredClone(flow());
  delete bare.phases[0].steps[0].tool;
  assert.deepEqual(parsePlanFlow(bare), { ok: false, errors: ["phases.0.steps.0.glyph: Give the step a tool or a glyph"] });
  // Cards carry no descriptions; the plan's own text has the details.
  const described = structuredClone(flow()) as unknown as { phases: { steps: Record<string, unknown>[] }[] };
  described.phases[0].steps[0].text = "Confirms the property.";
  assert.equal(parsePlanFlow(described).ok, false);
  assert.equal(parsePlanFlow({ ...flow(), colour: "red" }).ok, false);
  assert.match((parsePlanFlow("phases: [") as { errors: string[] }).errors[0], /^Not valid JSON or YAML: /);
  assert.deepEqual(parsePlanFlow("id: x\nplans: []"), { ok: false, errors: ["No plan flow found"] });
  assert.deepEqual(parsePlanFlow({ goal: "Grow" }), { ok: false, errors: ["phases: Invalid input: expected array, received undefined"] });
});

test("lays phases out as lanes of small cards, as many to a row as the longest phase (up to four), the rail turning down between rows, and the goal last", () => {
  const layout = layoutPlanFlow(flow());
  assert.equal(layout.columns, 3);
  assert.equal(layout.width, WIDE_WIDTH - 168 - 48);
  assert.equal(layout.nodes.length, 10);
  assert.deepEqual(layout.nodes.slice(0, 4).map(({ x, y, w, h }) => [x, y, w, h]), [
    [136, 16, 168, 112], [352, 16, 168, 112], [568, 16, 168, 112], [136, 172, 168, 112],
  ]);
  const goal = layout.nodes[9];
  assert.deepEqual([goal.kind, goal.x, goal.y, goal.w, goal.h], ["goal", 136, 484, 600, 72]);
  assert.equal(layout.height, 484 + 72 + 16);
  assert.deepEqual(layout.lanes.map(({ phase, y, h, first }) => [phase.name, y, h, first]), [
    ["Baseline", 16, 112, 0], ["Fix", 172, 112, 3], ["Keep healthy", 328, 112, 6],
  ]);
  // The rail starts on the first card, crosses the gap below the first row, and ends straight down into the goal.
  assert.match(layout.path, /^M 220 72 L 436 72 L 634 72 A 18 18 0 0 1 652 90 L 652 132 A 18 18 0 0 1 634 150 L 238 150 A 18 18 0 0 0 220 168 /);
  assert.match(layout.path, / L 652 520$/);
  // Cards are passed in order along the rail.
  assert.ok(layout.nodes.every((node, i) => i === 0 || node.at > layout.nodes[i - 1].at));
  assert.equal(layout.nodes[0].at, 0);
  assert.ok(Math.abs(layout.nodes[9].at - layout.length) < 1e-9);
});

test("stacks every card in one column on a narrow screen, each phase under its heading", () => {
  const layout = layoutPlanFlow(flow(), 390);
  assert.equal(layout.columns, 1);
  assert.equal(layout.width, 390);
  assert.ok(layout.nodes.every((node) => node.x === 16 && node.w === 358));
  assert.deepEqual(layout.lanes.map(({ y }) => y), [16, 16 + 34 + 3 * 92, 16 + 2 * (34 + 3 * 92)]);
  // One straight rail down the middle.
  assert.doesNotMatch(layout.path, / A /);
  assert.match(layout.path, /^M 195 /);
});

test("times one run: the bead stops briefly on each card and ends at the goal", () => {
  const layout = layoutPlanFlow(flow());
  const timeline = planFlowTimeline(layout);
  assert.equal(timeline.nodes[0].arrive, 300);
  assert.ok(timeline.nodes.every(({ arrive, leave }, i) => leave - arrive === 500 && (i === 0 || arrive > timeline.nodes[i - 1].leave)));
  assert.equal(timeline.total, timeline.nodes[9].leave);
  // 216px between the first two cards at 0.6 pixels per millisecond.
  assert.equal(timeline.nodes[1].arrive - timeline.nodes[0].leave, 360);
  assert.deepEqual(timeline.lanes, [0, 3, 6].map((i) => timeline.nodes[i].arrive));
  assert.ok(timeline.bead.every((key, i) => i === 0 || (key.offset >= timeline.bead[i - 1].offset && key.distance >= timeline.bead[i - 1].distance)));
  assert.deepEqual(timeline.bead.at(-1), { offset: 1, distance: layout.length });
  assert.ok(timeline.total < LONGEST_RUN);
});

test("takes as many phases and cards as the plan needs, and runs a long plan faster instead of longer", () => {
  const base = flow();
  const steps = base.phases.flatMap((phase) => phase.steps);
  // Six phases of eight cards: 48 cards, each phase on two rows of four.
  const long: PlanFlow = { ...base, phases: Array.from({ length: 6 }, (_, i) => ({ name: `Phase ${i + 1}`, steps: [...steps, ...steps].slice(0, 8) })) };
  const read = parsePlanFlow(long);
  assert.ok(read.ok);
  const layout = layoutPlanFlow(read.flow);
  assert.equal(layout.nodes.length, 49);
  assert.equal(layout.width, WIDE_WIDTH);
  assert.equal(layout.lanes.length, 6);
  assert.deepEqual([...new Set(layout.nodes.slice(0, 48).map((node) => node.x))], [136, 352, 568, 784]);
  assert.ok(layout.nodes.every((node, i) => i === 0 || node.at > layout.nodes[i - 1].at));
  assert.ok(layout.lanes.every((lane, i) => i === 0 || lane.y > layout.lanes[i - 1].y + lane.h));

  const timeline = planFlowTimeline(layout);
  assert.ok(Math.abs(timeline.total - LONGEST_RUN) <= 2, `ran ${timeline.total}ms`);
  assert.ok(timeline.nodes.every(({ arrive, leave }, i) => leave > arrive && (i === 0 || arrive >= timeline.nodes[i - 1].leave)));
  // A short plan keeps its normal pace.
  assert.equal(planFlowTimeline(layoutPlanFlow(base)).nodes[0].leave - 300, 500);
});

test("still draws a flow saved in the format before the overview, as an overview", () => {
  const old = {
    scope: "Technical SEO for www.example.com.",
    notes: ["No search property yet."],
    phases: [{ name: "Baseline", when: "Weeks 0-2", steps: [
      { title: "Speed baseline", text: "Dated mobile lab LCP.", agent: "technical-seo-analyst", glyph: "speed", handoff: "Baseline",
        milestone: "First deliverable", from: [1] },
      { title: "Search Console", text: "Confirm the property.", agent: "orchestrator", tool: "google-search-console", repeat: "Weekly",
        chips: ["Robots"] },
    ] }],
    goal: { text: "Independent practices reach fast, indexed pages whose markup matches the facts.", measures: ["Indexed pages"] },
  };
  // Authoring stays strict; only a saved flow is read this way.
  assert.equal(parsePlanFlow(old).ok, false);
  assert.deepEqual(readSavedPlanFlow({ id: "technical-seo", plans: ["…"], flow: old }), { ok: true, flow: {
    phases: [{ name: "Baseline", when: "Weeks 0-2", steps: [
      { title: "Speed baseline", agent: "technical-seo-analyst", glyph: "speed", from: [1] },
      { title: "Search Console", agent: "orchestrator", tool: "google-search-console" },
    ] }],
    goal: "Independent practices reach fast, indexed pages whose markup matches the facts.",
  } });
  // An old goal longer than a sentence now fits is cut at a word.
  const long = readSavedPlanFlow({ ...old, goal: { text: "Reach ".repeat(30) + "the end." } });
  assert.ok(long.ok && long.flow.goal.length <= 120 && long.flow.goal.endsWith("Reach…"));
  // A current flow reads as is, and a broken one still doesn't.
  assert.deepEqual(readSavedPlanFlow(example), parsePlanFlow(example));
  assert.equal(readSavedPlanFlow({ ...old, phases: "not a list" }).ok, false);
});
