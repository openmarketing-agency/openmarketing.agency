/**
 * Lays a plan flow out as cards on one rail. Pure geometry in pixels, so it can be tested and drawn by any renderer.
 *
 * Wide: cards snake through rows of up to three, left to right and then right to left, so each row continues from
 * the card above. Each hand-off sits on the rail between two cards. When the last card lands right under the first,
 * the loop closes with a rail of its own; otherwise the loop shows on the last card. The goal is a strip below.
 * Narrow (one column): cards stack top to bottom with the hand-offs between them.
 */

import type { PlanFlow, PlanFlowStep } from "./spec";

export type FlowBox = { x: number; y: number; w: number; h: number };
type Point = { x: number; y: number };

export type FlowCard = FlowBox & {
  step: PlanFlowStep;
  /** 0-based position along the rail. */
  index: number;
  /** Where the rail passes the card: its distance from the start of the rail. */
  at: number;
};

/** A hand-off label on the rail: after card `after`, or on the loop back to the first card. */
export type FlowPill = Point & { text: string; after: number; loop?: true };

export type PlanFlowLayout = {
  /** Cards to a row: 1 when narrow, else up to three. */
  columns: number;
  width: number; height: number;
  cards: FlowCard[];
  pills: FlowPill[];
  /** The loop back to the first card, drawn as its own rail when the last card sits right under the first. */
  loopPath?: string;
  /** The loop's label when it can't be drawn as a rail: shown on the last card. */
  loopOnCard?: string;
  goal: FlowBox & { text: string };
  /** The rail through every card, as an SVG path. */
  path: string;
  length: number;
};

export const WIDE = { columns: 3, pad: 16, cardW: 272, cardH: 214, colGap: 96, rowGap: 76, goalGap: 28, goalH: 76 } as const;
export const NARROW = { pad: 16, cardH: 214, gap: 64, goalGap: 28, goalH: 116 } as const;

/** The width the wide layout needs at three columns; narrower containers get one column. */
export const WIDE_WIDTH = WIDE.pad * 2 + WIDE.cardW * WIDE.columns + WIDE.colGap * (WIDE.columns - 1);

const centre = (box: FlowBox): Point => ({ x: box.x + box.w / 2, y: box.y + box.h / 2 });
const middle = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/** Two cards a row for four, so the loop can close; otherwise up to three. */
function columnsFor(count: number) {
  return count === 4 ? 2 : Math.min(WIDE.columns, count);
}

function wide(flow: PlanFlow) {
  const { pad, cardW, cardH, colGap, rowGap, goalGap, goalH } = WIDE;
  const columns = columnsFor(flow.steps.length);
  const rows = Math.ceil(flow.steps.length / columns);
  const width = pad * 2 + cardW * columns + colGap * (columns - 1);
  const cards = flow.steps.map((step, index) => {
    const row = Math.floor(index / columns);
    const place = index % columns;
    const column = row % 2 === 0 ? place : columns - 1 - place;
    return { step, index, at: 0, x: pad + column * (cardW + colGap), y: pad + row * (cardH + rowGap), w: cardW, h: cardH };
  });
  const goalY = pad + rows * cardH + (rows - 1) * rowGap + goalGap;
  return { columns, width, cards, goal: { x: pad, y: goalY, w: width - pad * 2, h: goalH }, height: goalY + goalH + pad };
}

function narrow(flow: PlanFlow, width: number) {
  const { pad, cardH, gap, goalGap, goalH } = NARROW;
  const cardW = Math.max(width, 280) - pad * 2;
  const cards = flow.steps.map((step, index) => ({ step, index, at: 0, x: pad, y: pad + index * (cardH + gap), w: cardW, h: cardH }));
  const goalY = pad + cards.length * cardH + (cards.length - 1) * gap + goalGap;
  return { columns: 1, width: cardW + pad * 2, cards, goal: { x: pad, y: goalY, w: cardW, h: goalH }, height: goalY + goalH + pad };
}

/** Lays out a plan flow: wide when `width` fits three columns, else one column of that width. */
export function layoutPlanFlow(flow: PlanFlow, width: number = WIDE_WIDTH): PlanFlowLayout {
  const placed = width >= WIDE_WIDTH ? wide(flow) : narrow(flow, width);
  const points = placed.cards.map(centre);
  // Consecutive cards are always in line, so the rail is straight from centre to centre; it turns under a card.
  let length = 0;
  const cards = placed.cards.map((card, i) => {
    if (i > 0) length += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    return { ...card, at: length };
  });
  const pills: FlowPill[] = cards.slice(0, -1).flatMap((card, i) =>
    card.step.handoff ? [{ text: card.step.handoff, after: i, ...middle(points[i], points[i + 1]) }] : []);
  const first = cards[0];
  const last = cards.at(-1)!;
  const closes = cards.length > 2 && last.x === first.x && last.y === first.y + first.h + WIDE.rowGap && placed.columns > 1;
  if (flow.loop && closes) pills.push({ text: flow.loop, after: cards.length - 1, loop: true, ...middle(points.at(-1)!, points[0]) });
  return {
    columns: placed.columns, width: placed.width, height: placed.height, cards, pills,
    ...(flow.loop && closes && { loopPath: `M ${points.at(-1)!.x} ${points.at(-1)!.y} L ${points[0].x} ${points[0].y}` }),
    ...(flow.loop && !closes && { loopOnCard: flow.loop }),
    goal: { ...placed.goal, text: flow.goal },
    path: points.map((point, i) => `${i ? "L" : "M"} ${point.x} ${point.y}`).join(" "),
    length,
  };
}
