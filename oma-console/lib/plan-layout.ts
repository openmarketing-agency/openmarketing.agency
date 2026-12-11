/**
 * The campaign plan page's text sides: the message the design model reads (goals and plan items, numbered) and the
 * layout drawn without a model, used until a designed one is saved and whenever a design fails.
 */

import { planStep } from "./campaign-plan";

export type PlanSource = { name: string; goals: string[]; plans: string[] };

/** What the model lays out. The numbers are how a layout refers to each goal and plan item. */
export function planLayoutMessage({ name, goals, plans }: PlanSource) {
  return [
    `Campaign: ${name}`,
    `${count(goals.length, "goal")} and ${count(plans.length, "plan item")}. Place each one exactly once, by its number.`,
    "",
    ...goals.map((goal, index) => `Goal ${index + 1}: ${goal}`),
    "",
    ...plans.map((plan, index) => `Plan item ${index + 1}: ${plan}`),
  ].join("\n");
}

/** How many goals and plan items a message holds, read back from its own numbering. */
export function planCounts(message: string) {
  const highest = (label: string) => Math.max(0, ...[...message.matchAll(new RegExp(`^${label} (\\d+): `, "gm"))].map((match) => Number(match[1])));
  return { goals: highest("Goal"), items: highest("Plan item") };
}

function count(value: number, noun: string) {
  return `${value} ${noun}${value === 1 ? "" : "s"}`;
}

const text = (value: string) => JSON.stringify(value);

/**
 * A plain layout from the plan's own structure: the goals, then one phase for each run of items with the same timing,
 * then any items with no timing as notes. Always valid, so the plan reads well before and without a design.
 */
export function fallbackPlanProgram({ goals, plans }: Pick<PlanSource, "goals" | "plans">, agentIds: string[], orchestrator?: string) {
  const sections: string[] = [];
  const statements: string[] = [];
  if (goals.length) {
    sections.push("goals");
    statements.push(`goals = PlanGoals(${text(goals.length === 1 ? "Goal" : "Goals")}, [${goals.map((_, index) => index + 1).join(", ")}])`);
  }
  const phases: { when: string; items: number[] }[] = [];
  const notes: number[] = [];
  plans.forEach((plan, index) => {
    const when = planStep(plan, agentIds, orchestrator).times[0];
    if (!when) notes.push(index + 1);
    else if (phases.at(-1)?.when === when) phases.at(-1)!.items.push(index + 1);
    else phases.push({ when, items: [index + 1] });
  });
  // A plan that gives no timings at all is still a list of steps, in order.
  if (!phases.length && notes.length) phases.push({ when: "Steps", items: notes.splice(0) });
  phases.forEach((phase, index) => {
    sections.push(`phase${index + 1}`);
    const name = phase.when.length > 32 ? phase.when.slice(0, 31).trimEnd() + "…" : phase.when;
    statements.push(`phase${index + 1} = PlanPhase(${text(name)}, "", [${phase.items.join(", ")}])`);
  });
  if (notes.length) {
    sections.push("notes");
    statements.push(`notes = PlanNotes("Also in the plan", [${notes.join(", ")}], "neutral")`);
  }
  return [`root = PlanPage([${sections.join(", ")}])`, ...statements].join("\n");
}
