/**
 * The plan at a glance: one card per phase instead of one per step. Each phase card takes the phase's name and timing,
 * the tile of its first step done with a tool (else its first step), and every agent who works in the phase.
 */

import type { PlanFlow, PlanFlowPhase, PlanFlowStep } from "./spec";

export type PhaseCard = {
  phase: PlanFlowPhase;
  /** The agents who work in the phase, each once, in the order they first act. */
  agents: string[];
};

export type PlanOverview = {
  /** A flow of one unnamed phase whose steps are the phase cards, ready for `layoutPlanFlow(…, { lanes: false })`. */
  flow: PlanFlow;
  /** What each card stands for, in the same order as `flow.phases[0].steps`. */
  cards: PhaseCard[];
};

function tile(steps: PlanFlowStep[]): Pick<PlanFlowStep, "tool" | "glyph"> {
  const lead = steps.find((step) => step.tool) ?? steps[0];
  return lead.tool ? { tool: lead.tool } : { glyph: lead.glyph };
}

export function planOverview(flow: PlanFlow): PlanOverview {
  const cards = flow.phases.map((phase) => ({ phase, agents: [...new Set(phase.steps.map((step) => step.agent))] }));
  const steps = cards.map(({ phase, agents }) => ({
    title: phase.name,
    agent: agents[0],
    ...tile(phase.steps),
    from: [...new Set(phase.steps.flatMap((step) => step.from ?? []))].sort((a, b) => a - b),
  }));
  return { flow: { phases: [{ name: "Overview", steps }], goal: flow.goal }, cards };
}
