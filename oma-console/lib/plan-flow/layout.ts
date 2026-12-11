/**
 * Lays a plan flow out as boxes and one rail. Pure geometry in pixels, so it can be tested and drawn by any renderer.
 *
 * Wide: one lane per phase with its name in a left gutter; small cards run left to right, up to four to a row (as
 * many as the longest phase has), and the rail drops to the next row after the last card of a row. The goal is a wide card at the end.
 * Narrow (one column): cards stack top to bottom, each phase under a small heading.
 * Without lanes (the phase overview, where each card is a phase) there is no gutter and no headings.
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
export type FlowGoalNode = FlowBox & { kind: "goal"; goal: string; at: number };
export type FlowNode = FlowStepNode | FlowGoalNode;

/** A phase's heading: beside its rows when wide, above its first card when narrow. */
export type FlowLane = FlowBox & { phase: PlanFlowPhase; index: number; first: number };

export type PlanFlowLayout = {
  /** Cards to a row: 1 when narrow, else up to four. */
  columns: number;
  width: number; height: number;
  nodes: FlowNode[]; lanes: FlowLane[];
  /** The rail as an SVG path, rounded at every turn. */
  path: string;
  length: number;
};

export const WIDE = { columns: 4, pad: 16, gutter: 120, cardW: 168, colGap: 48, cardH: 128, rowGap: 44, goalH: 72, radius: 18 } as const;
export const NARROW = { pad: 16, cardH: 64, gap: 28, laneH: 28, laneGap: 6, goalH: 72, radius: 18 } as const;

/** The width the wide layout needs at four columns; narrower containers get one column. */
export const WIDE_WIDTH = WIDE.pad * 2 + WIDE.gutter + WIDE.cardW * WIDE.columns + WIDE.colGap * (WIDE.columns - 1);
/** The same without the phase gutter, for a flow drawn without lanes. */
export const OVERVIEW_WIDTH = WIDE_WIDTH - WIDE.gutter;

export type LayoutOptions = { lanes?: boolean };

type Point = { x: number; y: number };
type Rail = { points: Point[]; nodeAt: number[] };

function wide(flow: PlanFlow, withLanes: boolean) {
  const { pad, cardW, colGap, cardH, rowGap, goalH } = WIDE;
  const gutter = withLanes ? WIDE.gutter : 0;
  const columns = Math.min(WIDE.columns, Math.max(...flow.phases.map((phase) => phase.steps.length)));
  const width = pad * 2 + gutter + cardW * columns + colGap * (columns - 1);
  const x0 = pad + gutter;
  const nodes: FlowNode[] = [];
  const lanes: FlowLane[] = [];
  let y = pad;
  let index = 0;
  flow.phases.forEach((phase, phaseIndex) => {
    const top = y;
    const first = nodes.length;
    phase.steps.forEach((step, i) => {
      if (i > 0 && i % columns === 0) y += cardH + rowGap;
      nodes.push({ kind: "step", step, phase: phaseIndex, index: index++, x: x0 + (i % columns) * (cardW + colGap), y, w: cardW, h: cardH, at: 0 });
    });
    y += cardH + rowGap;
    if (withLanes) lanes.push({ phase, index: phaseIndex, first, x: pad, y: top, w: gutter - 16, h: y - rowGap - top });
  });
  nodes.push({ kind: "goal", goal: flow.goal, x: x0, y, w: cardW * columns + colGap * (columns - 1), h: goalH, at: 0 });
  return { columns, nodes, lanes, width, height: y + goalH + pad };
}

function narrow(flow: PlanFlow, width: number, withLanes: boolean) {
  const { pad, cardH, gap, laneH, laneGap, goalH } = NARROW;
  const cardW = Math.max(width, 280) - pad * 2;
  const nodes: FlowNode[] = [];
  const lanes: FlowLane[] = [];
  let y = pad;
  let index = 0;
  flow.phases.forEach((phase, phaseIndex) => {
    if (withLanes) {
      lanes.push({ phase, index: phaseIndex, first: index, x: pad, y, w: cardW, h: laneH });
      y += laneH + laneGap;
    }
    for (const step of phase.steps) {
      nodes.push({ kind: "step", step, phase: phaseIndex, index: index++, x: pad, y, w: cardW, h: cardH, at: 0 });
      y += cardH + gap;
    }
  });
  nodes.push({ kind: "goal", goal: flow.goal, x: pad, y, w: cardW, h: goalH, at: 0 });
  return { columns: 1, nodes, lanes, width: cardW + pad * 2, height: y + goalH + pad };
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

/** Lays out a plan flow: wide when `width` fits four columns, else one column of that width. */
export function layoutPlanFlow(flow: PlanFlow, width: number = WIDE_WIDTH, { lanes = true }: LayoutOptions = {}): PlanFlowLayout {
  const placed = width >= (lanes ? WIDE_WIDTH : OVERVIEW_WIDTH) ? wide(flow, lanes) : narrow(flow, width, lanes);
  const columns = placed.columns;
  const line = rail(placed.nodes);
  const traced = trace(line, columns === 1 ? NARROW.radius : WIDE.radius);
  const nodes = placed.nodes.map((node, i) => ({ ...node, at: traced.along[line.nodeAt[i]] }));
  return { columns, width: placed.width, height: placed.height, nodes, lanes: placed.lanes, path: traced.d, length: traced.length };
}
