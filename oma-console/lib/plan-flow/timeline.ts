/**
 * Times the one-way run of a laid-out plan flow: a bead travels the rail once, pauses on each card while it wakes,
 * drops each hand-off as it passes, and stops at the goal. Times are in milliseconds.
 */

import type { PlanFlowLayout } from "./layout";

export type PlanFlowTimeline = {
  /** When the run ends. */
  total: number;
  /** When the bead reaches each card (same order as the layout's nodes) and how long it stays. */
  nodes: { arrive: number; leave: number }[];
  /** When each hand-off pill appears (same order as the layout's pills). */
  pills: number[];
  /** When each phase heading lights up (same order as the layout's lanes). */
  lanes: number[];
  /** The bead's path in keyframes: `offset` in 0..1 of `total`, `distance` along the rail in pixels. */
  bead: { offset: number; distance: number }[];
};

export type Pace = {
  /** Before the bead leaves the first card. */
  lead: number;
  /** How long the bead stays on each card. */
  dwell: number;
  /** Pixels per millisecond along the rail. */
  speed: number;
};

export const PACE: Pace = { lead: 300, dwell: 900, speed: 0.5 };

/** The longest a run takes: a plan with many cards moves faster rather than running longer. */
export const LONGEST_RUN = 18_000;

function runTime(layout: PlanFlowLayout, { lead, dwell, speed }: Pace) {
  return lead + layout.nodes.length * dwell + (layout.nodes.at(-1)?.at ?? 0) / speed;
}

export function planFlowTimeline(layout: PlanFlowLayout, pace: Partial<Pace> = {}, longest = LONGEST_RUN): PlanFlowTimeline {
  const asked = { ...PACE, ...pace };
  // Squeeze the waits and the moves alike, so a long plan keeps its rhythm.
  const squeeze = Math.max(1, (runTime(layout, asked) - asked.lead) / (longest - asked.lead));
  const { lead, dwell, speed } = { ...asked, dwell: asked.dwell / squeeze, speed: asked.speed * squeeze };
  const nodes: PlanFlowTimeline["nodes"] = [];
  let time = lead;
  layout.nodes.forEach((node, i) => {
    if (i > 0) time += (node.at - layout.nodes[i - 1].at) / speed;
    nodes.push({ arrive: Math.round(time), leave: Math.round(time + dwell) });
    time += dwell;
  });
  const total = Math.round(time);
  const timeAt = (distance: number) => {
    // The bead moves only between cards, so a point on the rail is passed during exactly one move.
    const i = layout.nodes.findIndex((node) => node.at >= distance);
    if (i <= 0) return nodes[0].arrive;
    const from = layout.nodes[i - 1];
    return Math.round(nodes[i - 1].leave + (distance - from.at) / speed);
  };
  const bead = nodes.flatMap(({ arrive, leave }, i) => [
    { offset: arrive / total, distance: layout.nodes[i].at },
    { offset: leave / total, distance: layout.nodes[i].at },
  ]);
  return {
    total, nodes, bead: [{ offset: 0, distance: 0 }, ...bead],
    pills: layout.pills.map((pill) => timeAt(pill.at)),
    lanes: layout.lanes.map((lane) => nodes[lane.first].arrive),
  };
}
