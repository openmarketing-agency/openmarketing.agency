/** Checks the plan flow library: reading JSON/YAML, laying the flow out wide and narrow, and timing its one run. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { layoutPlanFlow, LONGEST_RUN, parsePlanFlow, planFlowTimeline, WIDE_WIDTH, type PlanFlow } from "../lib/plan-flow";

const example = readFileSync(new URL("../lib/plan-flow/example.yaml", import.meta.url), "utf8");

function flow(): PlanFlow {
  const result = parsePlanFlow(example);
  assert.ok(result.ok, result.ok ? "" : result.errors.join("; "));
  return result.flow;
}

test("reads the same flow from YAML, JSON, an object or a campaign config that carries it", () => {
  const read = flow();
  assert.equal(read.phases.length, 3);
  assert.deepEqual(read.phases.map((phase) => phase.steps.length), [3, 3, 3]);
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
  assert.equal(parsePlanFlow({ ...flow(), colour: "red" }).ok, false);
  assert.match((parsePlanFlow("phases: [") as { errors: string[] }).errors[0], /^Not valid JSON or YAML: /);
  assert.deepEqual(parsePlanFlow("id: x\nplans: []"), { ok: false, errors: ["No plan flow found"] });
  assert.deepEqual(parsePlanFlow({ goal: { text: "Grow" } }), { ok: false, errors: ["phases: Invalid input: expected array, received undefined"] });
});

test("lays phases out as lanes of up to three cards, the rail turning down between rows, and the goal last", () => {
  const layout = layoutPlanFlow(flow());
  assert.equal(layout.columns, 3);
  assert.equal(layout.width, WIDE_WIDTH);
  // Nine steps and the goal; a step with chips makes its row taller, so the cards on it line up.
  assert.equal(layout.nodes.length, 10);
  assert.deepEqual(layout.nodes.slice(0, 4).map(({ x, y, w, h }) => [x, y, w, h]), [
    [144, 16, 224, 212], [472, 16, 224, 212], [800, 16, 224, 212], [144, 300, 224, 270],
  ]);
  const goal = layout.nodes[9];
  assert.deepEqual([goal.kind, goal.x, goal.y, goal.w, goal.h], ["goal", 144, 926, 880, 128]);
  assert.equal(layout.height, 926 + 128 + 16);
  assert.deepEqual(layout.lanes.map(({ phase, y, h, first }) => [phase.name, y, h, first]), [
    ["Baseline", 16, 212, 0], ["Fix", 300, 270, 3], ["Keep healthy", 642, 212, 6],
  ]);
  // The rail starts on the first card, crosses the gap below the first row, and ends straight down into the goal.
  assert.match(layout.path, /^M 256 122 L 584 122 L 890 122 A 22 22 0 0 1 912 144 L 912 242 A 22 22 0 0 1 890 264 L 278 264 A 22 22 0 0 0 256 286 /);
  assert.match(layout.path, / L 912 990$/);
  // Cards are passed in order along the rail.
  assert.ok(layout.nodes.every((node, i) => i === 0 || node.at > layout.nodes[i - 1].at));
  assert.equal(layout.nodes[0].at, 0);
  assert.ok(Math.abs(layout.nodes[9].at - layout.length) < 1e-9);
  // Hand-offs sit between cards on a row, and where the rail crosses the gap between rows.
  assert.deepEqual(layout.pills.slice(0, 3).map(({ text, x, y }) => [text, x, y]), [
    ["Index data", 420, 122], ["Findings", 748, 122], ["Approved fix", 584, 264],
  ]);
  // The last step has no hand-off; the one before the goal drops onto the rail into it.
  assert.deepEqual(layout.pills.map((pill) => pill.after), [0, 1, 2, 3, 4, 5, 6, 7]);
});

test("stacks every card in one column on a narrow screen, each phase under its heading", () => {
  const layout = layoutPlanFlow(flow(), 390);
  assert.equal(layout.columns, 1);
  assert.equal(layout.width, 390);
  assert.ok(layout.nodes.every((node) => node.x === 16 && node.w === 358));
  assert.deepEqual(layout.lanes.map(({ y }) => y), [16, 16 + 38 + 3 * (212 + 56), 16 + 38 + 3 * (212 + 56) + 38 + (270 + 56) + 2 * (212 + 56)]);
  // One straight rail down the middle.
  assert.doesNotMatch(layout.path, / A /);
  assert.match(layout.path, /^M 195 /);
  // A pill between phases sits in the gap under the card, above the next heading.
  const between = layout.pills[2];
  assert.equal(between.y, layout.nodes[2].y + 212 + 28);
  assert.ok(between.y < layout.lanes[1].y);
});

test("times one run: the bead waits on each card, drops each hand-off on the way and stops at the goal", () => {
  const layout = layoutPlanFlow(flow());
  const timeline = planFlowTimeline(layout);
  assert.equal(timeline.nodes[0].arrive, 300);
  assert.ok(timeline.nodes.every(({ arrive, leave }, i) => leave - arrive === 900 && (i === 0 || arrive > timeline.nodes[i - 1].leave)));
  assert.equal(timeline.total, timeline.nodes[9].leave);
  // 328px between the first two cards at half a pixel per millisecond.
  assert.equal(timeline.nodes[1].arrive - timeline.nodes[0].leave, 656);
  timeline.pills.forEach((at, i) => {
    const after = layout.pills[i].after;
    assert.ok(at > timeline.nodes[after].leave && at < timeline.nodes[after + 1].arrive, `pill ${i} appears on its move`);
  });
  assert.deepEqual(timeline.lanes, [0, 3, 6].map((i) => timeline.nodes[i].arrive));
  assert.ok(timeline.bead.every((key, i) => i === 0 || (key.offset >= timeline.bead[i - 1].offset && key.distance >= timeline.bead[i - 1].distance)));
  assert.deepEqual(timeline.bead.at(-1), { offset: 1, distance: layout.length });
  // A faster pace shortens the run.
  assert.ok(planFlowTimeline(layout, { speed: 1, dwell: 500 }).total < timeline.total);
});

test("takes as many phases and cards as the plan needs, and runs a long plan faster instead of longer", () => {
  const base = flow();
  const steps = base.phases.flatMap((phase) => phase.steps);
  // Six phases of eight cards: 48 cards, each phase wrapping onto three rows.
  const long: PlanFlow = { ...base, phases: Array.from({ length: 6 }, (_, i) => ({ name: `Phase ${i + 1}`, steps: [...steps, ...steps].slice(0, 8) })) };
  const read = parsePlanFlow(long);
  assert.ok(read.ok);
  const layout = layoutPlanFlow(read.flow);
  assert.equal(layout.nodes.length, 49);
  assert.equal(layout.lanes.length, 6);
  // Rows of three, then two, then three: every card sits in one of the three columns, in order along the rail.
  assert.deepEqual([...new Set(layout.nodes.slice(0, 48).map((node) => node.x))], [144, 472, 800]);
  assert.ok(layout.nodes.every((node, i) => i === 0 || node.at > layout.nodes[i - 1].at));
  assert.ok(layout.lanes.every((lane, i) => i === 0 || lane.y > layout.lanes[i - 1].y + lane.h));

  const timeline = planFlowTimeline(layout);
  assert.ok(Math.abs(timeline.total - LONGEST_RUN) <= 2, `ran ${timeline.total}ms`);
  assert.ok(timeline.nodes.every(({ arrive, leave }, i) => leave > arrive && (i === 0 || arrive >= timeline.nodes[i - 1].leave)));
  // A short plan keeps its normal pace.
  assert.equal(planFlowTimeline(layoutPlanFlow(base)).nodes[0].leave - 300, 900);
});
