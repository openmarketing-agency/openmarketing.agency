import { z } from "zod";
import { taskKey } from "./tasks";

export const maintenanceBoard = "maintenance";
export const incidentId = z.uuid();
export const incidentState = z.enum(["open", "recovered"]);
export const incidentCursor = z.string().max(53).refine((value) => {
  const parts = /^(\d{1,16})\.([0-9a-f-]{36})$/.exec(value);
  return parts !== null && Number.isSafeInteger(Number(parts[1])) && incidentId.safeParse(parts[2]).success;
});
export const maxIncidentPage = 50;
const text = z.string().min(1).max(256).regex(/^[^\p{Cc}]+$/u);
const count = z.number().int().nonnegative();
const epochMs = count.max(253402300799999);

// Project only the host journal's sanitized fields; discard any extra upstream data.
export const incidentRecord = z.object({
  id: incidentId,
  source: z.enum(["catalog", "core", "infrastructure"]),
  target: text,
  app_id: text.nullable(),
  instance_id: text.nullable(),
  deployment_id: text.nullable(),
  first_seen: epochMs,
  last_seen: epochMs,
  occurrences: count.positive(),
  state: incidentState,
  evidence: z.object({
    reason: text,
    services: z.array(z.object({
      service: text,
      state: text,
      health: text.optional(),
      exit_code: z.number().int().optional(),
      oom_killed: z.boolean().optional(),
      restarts: count.optional(),
    })).max(128).optional(),
  }),
  delivery: z.enum(["pending", "delivered", "skipped"]),
  task_id: taskKey.nullable(),
}).refine((incident) => incident.last_seen >= incident.first_seen);

export const incidentList = z.object({
  incidents: z.array(incidentRecord).max(maxIncidentPage),
  next_cursor: incidentCursor.nullable(),
});
export type Incident = z.infer<typeof incidentRecord>;
export type IncidentState = z.infer<typeof incidentState>;

export function incidentCard(incident: Pick<Incident, "task_id">) {
  // The journal's task IDs belong only to the managed board. Never infer a link by title or assignee.
  return incident.task_id ? { board: maintenanceBoard, task_id: incident.task_id } : null;
}
