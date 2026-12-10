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
