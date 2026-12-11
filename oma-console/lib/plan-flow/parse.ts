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

/** The flow inside a campaign config, or the value itself when it is a flow. */
function flowOf(value: unknown) {
  return isRecord(value) && !("steps" in value) && !("phases" in value) && ("flow" in value || "plans" in value) ? value.flow : value;
}

/** Parses and checks a plan flow. A campaign config is accepted as is: its `flow` is read. */
export function parsePlanFlow(input: unknown): PlanFlowResult {
  const parsed = read(input);
  if ("error" in parsed) return { ok: false, errors: [parsed.error] };
  const value = flowOf(parsed.value);
  if (value === undefined || value === null) return { ok: false, errors: ["No plan flow found"] };
  const result = planFlowSchema.safeParse(value);
  if (result.success) return { ok: true, flow: result.data };
  return {
    ok: false,
    errors: result.error.issues.map((issue) => (issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message)),
  };
}

/** A legacy flow this short, with step descriptions, shows its own steps. */
const SHOWN_AS_IS = 6;

/** Cut a line at a word so it fits, ending with an ellipsis. */
function fit(text: string, max: number) {
  return text.length <= max ? text : text.slice(0, max - 1).replace(/\s+\S*$/, "").replace(/[,;:]$/, "") + "…";
}

/** "A, B and C.", or as many as fit and how many more. Titles keep their own capitals; some are names. */
function listOf(titles: string[], max: number) {
  for (let shown = titles.length; shown > 0; shown--) {
    const named = titles.slice(0, shown);
    const rest = titles.length - shown;
    const text = rest ? `${named.join(", ")} and ${rest} more.`
      : named.length > 1 ? `${named.slice(0, -1).join(", ")} and ${named.at(-1)}.` : `${named[0]}.`;
    if (text.length <= max) return text;
  }
  return fit(titles.join(", "), max);
}

type LegacyStep = Record<string, unknown>;
type LegacyPhase = { name?: unknown; when?: unknown; steps: LegacyStep[] };

/**
 * A flow saved in a format with phases (both earlier ones). A short one that kept step descriptions shows its steps;
 * anything else becomes one card per phase naming its steps, so it stays an overview.
 */
function fromPhases(flow: Record<string, unknown>) {
  const phases = (Array.isArray(flow.phases) ? flow.phases : []).filter((phase): phase is LegacyPhase =>
    isRecord(phase) && Array.isArray(phase.steps) && phase.steps.length > 0 && phase.steps.every(isRecord));
  const steps = phases.flatMap((phase) => phase.steps);
  const goal = isRecord(flow.goal) ? flow.goal.text : flow.goal;
  const tile = (step: LegacyStep) => (typeof step.tool === "string" ? { tool: step.tool } : { glyph: step.glyph });
  const short = (value: unknown) => typeof value === "string" && value.length <= 16;
  const cards = steps.length <= SHOWN_AS_IS && steps.every((step) => typeof step.text === "string")
    ? steps.map((step) => ({
      title: step.title, text: fit(String(step.text), 72), agent: step.agent, ...tile(step),
      ...(short(step.repeat) && { when: step.repeat }),
      ...(short(step.handoff) && { handoff: step.handoff }),
      ...(Array.isArray(step.from) && { from: step.from }),
    }))
    : phases.map((phase) => {
      const from = [...new Set(phase.steps.flatMap((step) => (Array.isArray(step.from) ? step.from : [])))].sort((a, b) => a - b);
      return {
        title: phase.name,
        text: listOf(phase.steps.map((step) => String(step.title)), 72),
        agent: phase.steps[0].agent,
        ...tile(phase.steps.find((step) => typeof step.tool === "string") ?? phase.steps[0]),
        ...(short(phase.when) && { when: phase.when }),
        ...(from.length > 0 && { from: from.slice(0, 12) }),
      };
    });
  return { steps: cards, goal: typeof goal === "string" ? fit(goal, 120) : goal };
}

/**
 * Reads a flow already saved on a campaign. One in an earlier format, with phases, still draws as an overview while
 * the team lead is asked for a new one. Authoring goes through `parsePlanFlow`, which accepts only the current format.
 */
export function readSavedPlanFlow(input: unknown): PlanFlowResult {
  const current = parsePlanFlow(input);
  if (current.ok) return current;
  const parsed = read(input);
  if ("error" in parsed) return current;
  const flow = flowOf(parsed.value);
  if (!isRecord(flow) || !("phases" in flow)) return current;
  const upgraded = parsePlanFlow(fromPhases(flow));
  return upgraded.ok ? upgraded : current;
}
