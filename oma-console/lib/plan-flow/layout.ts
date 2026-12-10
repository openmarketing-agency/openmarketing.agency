/**
 * Lays a plan flow out as boxes and one rail. Pure geometry in pixels, so it can be tested and drawn by any renderer.
 *
 * Wide: one lane per phase with its name in a left gutter; steps run left to right, three to a row, and the rail
 * drops to the next row after the last card of a row. The goal is a wide card at the end.
 * Narrow (one column): cards stack top to bottom, each phase under a small heading.
 */

import type { PlanFlow, PlanFlowPhase, PlanFlowStep } from "./spec";

export type FlowBox = { x: number; y: number; w: number; h: number };

export type FlowStepNode = FlowBox & {
  kind: "step"; step: PlanFlowStep; phase: number;
  /** 0-based position among all steps. */
  index: number;
  /** Where the rail passes the card: its distance from the start of the rail. */
  at: number;
};
export type FlowGoalNode = FlowBox & { kind: "goal"; goal: PlanFlow["goal"]; at: number };
export type FlowNode = FlowStepNode | FlowGoalNode;

/** A hand-off label on the rail between a step and the next card. */
export type FlowPill = { text: string; x: number; y: number; after: number; at: number };

/** A phase's heading: beside its rows when wide, above its first card when narrow. */
export type FlowLane = FlowBox & { phase: PlanFlowPhase; index: number; first: number };

export type PlanFlowLayout = {
  columns: 1 | 3;
  width: number; height: number;
  nodes: FlowNode[]; pills: FlowPill[]; lanes: FlowLane[];
  /** The rail as an SVG path, rounded at every turn. */
  path: string;
  length: number;
};

export const WIDE = {
  pad: 16, gutter: 128, cardW: 224, colGap: 104, cardH: 212, chipsH: 58, rowGap: 72, goalH: 128, radius: 22,
} as const;
export const NARROW = { pad: 16, cardH: 212, chipsH: 58, gap: 56, laneH: 30, laneGap: 8, goalH: 150, radius: 22 } as const;

/** The width the wide layout needs; narrower containers get one column. */
export const WIDE_WIDTH = WIDE.pad * 2 + WIDE.gutter + WIDE.cardW * 3 + WIDE.colGap * 2;

type Point = { x: number; y: number };
type Rail = { points: Point[]; nodeAt: number[] };

// Cards with chips are taller; the other cards on their row match them, so the rail stays straight.
const height = (steps: PlanFlowStep[], base: number, chips: number) => (steps.some((step) => step.chips?.length) ? base + chips : base);

function wide(flow: PlanFlow) {
  const { pad, gutter, cardW, colGap, rowGap, goalH } = WIDE;
  const x0 = pad + gutter;
  const nodes: FlowNode[] = [];
  const lanes: FlowLane[] = [];
  let y = pad;
  let index = 0;
  flow.phases.forEach((phase, phaseIndex) => {
    const top = y;
    for (let row = 0; row * 3 < phase.steps.length; row++) {
      const steps = phase.steps.slice(row * 3, row * 3 + 3);
      const cardH = height(steps, WIDE.cardH, WIDE.chipsH);
      steps.forEach((step, column) => {
        nodes.push({ kind: "step", step, phase: phaseIndex, index: index++, x: x0 + column * (cardW + colGap), y, w: cardW, h: cardH, at: 0 });
      });
      y += cardH + rowGap;
    }
    lanes.push({ phase, index: phaseIndex, first: nodes.findIndex((node) => node.kind === "step" && node.phase === phaseIndex), x: pad, y: top, w: gutter - 20, h: y - rowGap - top });
  });
  nodes.push({ kind: "goal", goal: flow.goal, x: x0, y, w: cardW * 3 + colGap * 2, h: goalH, at: 0 });
  return { nodes, lanes, width: WIDE_WIDTH, height: y + goalH + pad, rowGap };
}

function narrow(flow: PlanFlow, width: number) {
  const { pad, gap, laneH, laneGap, goalH } = NARROW;
  const cardW = Math.max(width, 280) - pad * 2;
  const nodes: FlowNode[] = [];
  const lanes: FlowLane[] = [];
  let y = pad;
  let index = 0;
  flow.phases.forEach((phase, phaseIndex) => {
    lanes.push({ phase, index: phaseIndex, first: index, x: pad, y, w: cardW, h: laneH });
    y += laneH + laneGap;
    for (const step of phase.steps) {
      const cardH = height([step], NARROW.cardH, NARROW.chipsH);
      nodes.push({ kind: "step", step, phase: phaseIndex, index: index++, x: pad, y, w: cardW, h: cardH, at: 0 });
      y += cardH + gap;
    }
  });
  nodes.push({ kind: "goal", goal: flow.goal, x: pad, y, w: cardW, h: goalH, at: 0 });
  return { nodes, lanes, width: cardW + pad * 2, height: y + goalH + pad, rowGap: gap };
}

const centre = (box: FlowBox): Point => ({ x: box.x + box.w / 2, y: box.y + box.h / 2 });

/** The rail through every card's centre; between rows it drops into the gap, crosses, then drops into the next card. */
function rail(nodes: FlowNode[]): Rail {
  const points: Point[] = [];
  const nodeAt: number[] = [];
  nodes.forEach((node, i) => {
    const here = node.kind === "goal" && i > 0 ? { x: centre(nodes[i - 1]).x, y: centre(node).y } : centre(node);
    if (i > 0) {
      const before = nodes[i - 1];
      const from = points[points.length - 1];
      if (before.y !== node.y && from.x !== here.x) {
        const middle = (before.y + before.h + node.y) / 2;
        points.push({ x: from.x, y: middle }, { x: here.x, y: middle });
      }
    }
    nodeAt.push(points.length);
    points.push(here);
  });
  return { points, nodeAt };
}

const distance = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y);

/** Draws the rail with rounded turns and measures how far along it each point sits. */
function trace({ points }: Rail, radius: number) {
  const along: number[] = [0];
  let d = `M ${points[0].x} ${points[0].y}`;
  let length = 0;
  let last = points[0];
  for (let i = 1; i < points.length; i++) {
    const here = points[i];
    const next = points[i + 1];
    const turns = next && (here.x - last.x) * (next.y - here.y) - (here.y - last.y) * (next.x - here.x) !== 0;
    if (!turns) {
      length += distance(last, here);
      d += ` L ${here.x} ${here.y}`;
      along.push(length);
      last = here;
      continue;
    }
    // Every turn is a right angle; replace its corner with a quarter circle.
    const r = Math.min(radius, distance(points[i - 1], here) / 2, distance(here, next) / 2);
    const into = { x: Math.sign(here.x - points[i - 1].x), y: Math.sign(here.y - points[i - 1].y) };
    const out = { x: Math.sign(next.x - here.x), y: Math.sign(next.y - here.y) };
    const start = { x: here.x - into.x * r, y: here.y - into.y * r };
    const end = { x: here.x + out.x * r, y: here.y + out.y * r };
    const sweep = into.x * out.y - into.y * out.x > 0 ? 1 : 0;
    length += distance(last, start);
    d += ` L ${start.x} ${start.y} A ${r} ${r} 0 0 ${sweep} ${end.x} ${end.y}`;
    // A card sitting on a turn is reached halfway round it.
    along.push(length + (Math.PI * r) / 4);
    length += (Math.PI * r) / 2;
    last = end;
  }
  return { d, length, along };
}

/** `gap` is the space right below a card, where a pill between rows sits (a phase heading may follow it). */
function pills(nodes: FlowNode[], gap: number): FlowPill[] {
  return nodes.flatMap((node, i) => {
    if (node.kind !== "step" || !node.step.handoff) return [];
    const next = nodes[i + 1];
    const from = centre(node);
    const to = next.kind === "goal" ? { x: from.x, y: centre(next).y } : centre(next);
    const at = (node.at + next.at) / 2;
    if (node.y === next.y) return [{ text: node.step.handoff, x: (node.x + node.w + next.x) / 2, y: from.y, after: i, at }];
    // Between rows the pill sits where the rail crosses the gap.
    return [{ text: node.step.handoff, x: (from.x + to.x) / 2, y: node.y + node.h + gap / 2, after: i, at }];
  });
}

/** Lays out a plan flow: wide when `width` fits three columns, else one column of that width. */
export function layoutPlanFlow(flow: PlanFlow, width: number = WIDE_WIDTH): PlanFlowLayout {
  const columns = width >= WIDE_WIDTH ? 3 : 1;
  const placed = columns === 3 ? wide(flow) : narrow(flow, width);
  const line = rail(placed.nodes);
  const traced = trace(line, columns === 3 ? WIDE.radius : NARROW.radius);
  const nodes = placed.nodes.map((node, i) => ({ ...node, at: traced.along[line.nodeAt[i]] }));
  return {
    columns, width: placed.width, height: placed.height, nodes, pills: pills(nodes, placed.rowGap), lanes: placed.lanes,
    path: traced.d, length: traced.length,
  };
}
