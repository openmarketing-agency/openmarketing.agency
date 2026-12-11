/** Reads a plan flow from JSON or YAML text, a parsed object, or a whole campaign config that carries one. */

import { JSON_SCHEMA, load } from "js-yaml";

import { planFlowSchema, type PlanFlow } from "./spec";

export type PlanFlowResult = { ok: true; flow: PlanFlow } | { ok: false; errors: string[] };

function read(input: unknown): { value: unknown } | { error: string } {
  if (typeof input !== "string") return { value: input };
  try {
    // JSON is YAML too; the JSON schema keeps dates and other YAML types as plain strings.
    return { value: load(input, { schema: JSON_SCHEMA }) };
  } catch (error) {
    return { error: `Not valid JSON or YAML: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}` };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Parses and checks a plan flow. A campaign config is accepted as is: its `flow` is read. */
export function parsePlanFlow(input: unknown): PlanFlowResult {
  const parsed = read(input);
  if ("error" in parsed) return { ok: false, errors: [parsed.error] };
  // A campaign config carries its flow under `flow`; one without it has none yet.
  const value = isRecord(parsed.value) && !("phases" in parsed.value) && ("flow" in parsed.value || "plans" in parsed.value)
    ? parsed.value.flow : parsed.value;
  if (value === undefined || value === null) return { ok: false, errors: ["No plan flow found"] };
  const result = planFlowSchema.safeParse(value);
  if (result.success) return { ok: true, flow: result.data };
  return {
    ok: false,
    errors: result.error.issues.map((issue) => (issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message)),
  };
}

const retiredFlowKeys = ["scope", "notes"];
const retiredStepKeys = ["text", "handoff", "repeat", "milestone", "chips"];
const goalLength = 120;

/** A flow saved before the overview format, with step text, hand-offs, badges, a scope, notes and a goal with measures. */
function overview(flow: Record<string, unknown>) {
  const { goal, phases, ...rest } = flow;
  let sentence = isRecord(goal) ? goal.text : goal;
  if (typeof sentence === "string" && sentence.length > goalLength) {
    sentence = sentence.slice(0, goalLength - 1).replace(/\s+\S*$/, "") + "…";
  }
  return {
    ...Object.fromEntries(Object.entries(rest).filter(([key]) => !retiredFlowKeys.includes(key))),
    goal: sentence,
    phases: Array.isArray(phases) ? phases.map((phase) => !isRecord(phase) || !Array.isArray(phase.steps) ? phase : {
      ...phase,
      steps: phase.steps.map((step) => isRecord(step)
        ? Object.fromEntries(Object.entries(step).filter(([key]) => !retiredStepKeys.includes(key))) : step),
    }) : phases,
  };
}

/**
 * Reads a flow already saved on a campaign. One in the format before the overview still draws: its cards keep their
 * title, agent and tool or icon, and the goal its sentence. The team lead is asked for a new flow meanwhile.
 * Authoring goes through `parsePlanFlow`, which accepts only the current format.
 */
export function readSavedPlanFlow(input: unknown): PlanFlowResult {
  const current = parsePlanFlow(input);
  if (current.ok) return current;
  const parsed = read(input);
  if ("error" in parsed || !isRecord(parsed.value)) return current;
  const flow = "phases" in parsed.value ? parsed.value : parsed.value.flow;
  if (!isRecord(flow)) return current;
  const upgraded = parsePlanFlow(overview(flow));
  return upgraded.ok ? upgraded : current;
}
