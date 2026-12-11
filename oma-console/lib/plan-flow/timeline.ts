/**
 * Times the one run of a laid-out plan flow: a bead travels the rail once, stopping on each card while it lights
 * up, each hand-off appearing as the bead passes it; then the loop and the goal light up. Times are in milliseconds.
 */

import type { PlanFlowLayout } from "./layout";

export type PlanFlowTimeline = {
  /** When the run ends. */
  total: number;
  /** When the bead reaches each card (same order as the layout's cards) and how long it stays. */
  nodes: { arrive: number; leave: number }[];
  /** When each hand-off appears (same order as the layout's pills). */
  pills: number[];
  /** When the goal lights up. */
  goal: number;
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
export const LONGEST_RUN = 12_000;

function runTime(layout: PlanFlowLayout, { lead, dwell, speed }: Pace) {
  return lead + layout.cards.length * dwell + layout.length / speed;
}

export function planFlowTimeline(layout: PlanFlowLayout, pace: Partial<Pace> = {}, longest = LONGEST_RUN): PlanFlowTimeline {
  const asked = { ...PACE, ...pace };
  // Squeeze the waits and the moves alike, so a long plan keeps its rhythm.
  const squeeze = Math.max(1, (runTime(layout, asked) - asked.lead) / (longest - asked.lead));
  const { lead, dwell, speed } = { ...asked, dwell: asked.dwell / squeeze, speed: asked.speed * squeeze };
  const nodes: PlanFlowTimeline["nodes"] = [];
  let time = lead;
  layout.cards.forEach((card, i) => {
    if (i > 0) time += (card.at - layout.cards[i - 1].at) / speed;
    nodes.push({ arrive: Math.round(time), leave: Math.round(time + dwell) });
    time += dwell;
  });
  const total = Math.round(time);
  // A hand-off appears halfway between the cards it joins; the loop's, as the run ends.
  const pills = layout.pills.map((pill) => pill.loop ? nodes.at(-1)!.leave
    : Math.round((nodes[pill.after].leave + nodes[pill.after + 1].arrive) / 2));
  const bead = nodes.flatMap(({ arrive, leave }, i) => [
    { offset: arrive / total, distance: layout.cards[i].at },
    { offset: leave / total, distance: layout.cards[i].at },
  ]);
  return { total, nodes, pills, goal: nodes.at(-1)!.arrive, bead: [{ offset: 0, distance: 0 }, ...bead] };
}
