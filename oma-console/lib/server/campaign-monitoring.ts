/** Reads a campaign's monitoring plan, or asks oma-agent to write a new one in the background and hand it to the analyst. */

import { z } from "zod";

import { workspaceRequest, WorkspaceRequestError } from "./agent-workspace";
import { measurementFieldId, type MeasurementField } from "./campaign-observations";

const measure = z.object({
  id: z.string(), label: z.string(), question: z.string(), description: z.string().optional(), source: z.string(), metric: z.string(),
  unit: z.string(), window: z.string(), how: z.string(), headline: z.boolean(),
});
export const monitoringPlan = z.object({
  summary: z.string(),
  measures: z.array(measure),
  gaps: z.array(z.object({ label: z.string(), reason: z.string() })),
  created_at: z.string(),
});
const planView = z.object({ plan: monitoringPlan.nullable(), planning: z.boolean(), error: z.string().optional() });
const started = z.object({ planning: z.literal(true) });

export type MonitoringPlan = z.infer<typeof monitoringPlan>;
export type MonitoringPlanView = z.infer<typeof planView>;

function parsed<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new WorkspaceRequestError(502, "oma-agent returned an invalid monitoring plan.");
  return result.data;
}

export async function readMonitoringPlan(id: string): Promise<MonitoringPlanView> {
  return parsed(planView, await workspaceRequest(`/workspace/campaigns/${id}/monitoring`));
}

export async function planMonitoring(id: string) {
  return parsed(started, await workspaceRequest(`/workspace/campaigns/${id}/monitoring`, undefined, "POST"));
}

/** Keep only the observations and fields a plan names, matched by source and metric. */
/**
 * The plan's measures as dashboard fields, so a dashboard can be designed before any data is saved. Collectors
 * save every row under the campaign's ID as its account, with one number as its value, so these IDs are the
 * ones their rows will bind to.
 */
export function plannedFields(plan: MonitoringPlan, campaignId: string): (MeasurementField & { label: string; periods: number; active: boolean })[] {
  // Plans written before measures had a description explain each one by the question it answers.
  return plan.measures.map(({ source, metric, unit, label, description, question }) => ({
    id: measurementFieldId(source, campaignId, metric, unit, []), source, account: campaignId, metric, unit, path: [],
    numeric: true, label, description: description ?? question, periods: 0, active: false,
  }));
}

export function planScope<T extends { source: string; metric: string }>(plan: MonitoringPlan, items: T[]) {
  const wanted = new Set(plan.measures.map(({ source, metric }) => JSON.stringify([source, metric])));
  return items.filter(({ source, metric }) => wanted.has(JSON.stringify([source, metric])));
}
