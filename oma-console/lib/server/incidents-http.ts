import { readFile } from "node:fs/promises";
import { z } from "zod";
import { incidentCard, incidentCursor, incidentId, incidentList, incidentRecord, incidentState, maxIncidentPage } from "../incidents";
import { ApiError, unauthorized } from "./common/api-error";
import { apiResponse, json, readText } from "./http";

export const incidentsUnavailable = "Host incident journal unavailable. On the host, run sudo oma incidents list --output json.";
const unavailable = () => new ApiError(503, incidentsUnavailable);
const invalid = () => new ApiError(422, "Invalid incident request.");
const detailSchema = z.object({ incident: incidentRecord });
const listQuery = z.strictObject({
  limit: z.string().regex(/^[1-9]\d{0,2}$/).transform(Number).pipe(z.number().max(maxIncidentPage)).optional(),
  cursor: incidentCursor.optional(),
  state: incidentState.optional(),
});

async function hostRequest<T>(path: string, schema: z.ZodType<T>, detail = false): Promise<T> {
  const url = URL.parse(process.env.OMA_APP_MANAGER_URL?.trim() ?? "");
  const keyFile = process.env.OMA_INCIDENTS_API_KEY_FILE?.trim();
  if (!keyFile || !url || !["http:", "https:"].includes(url.protocol) || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash) throw unavailable();
  const key = await readFile(keyFile, "utf8").then((text) => text.trim(), () => "");
  if (!/^[a-f0-9]{64}$/.test(key)) throw unavailable();
  const response = await fetch(url.origin + path, {
    headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(5000),
  }).catch(() => { throw unavailable(); });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    if (detail && response.status === 404) throw new ApiError(404, "Incident not found.");
    throw unavailable();
  }
  try {
    const result = schema.parse(JSON.parse(await readText(response, detail ? 128 * 1024 : 1024 * 1024)));
    if (JSON.stringify(result).includes(key)) throw unavailable();
    return result;
  } catch {
    void response.body?.cancel().catch(() => {});
    throw unavailable();
  }
}

export async function readIncidentPage(params: URLSearchParams) {
  for (const key of params.keys()) if (params.getAll(key).length !== 1) throw invalid();
  const parsed = listQuery.safeParse(Object.fromEntries(params));
  if (!parsed.success) throw invalid();
  const { limit = 30, cursor, state } = parsed.data;
  const query = new URLSearchParams({ limit: String(limit) });
  if (cursor) query.set("cursor", cursor);
  if (state) query.set("state", state);
  const page = await hostRequest(`/incidents?${query}`, incidentList);
  if (page.incidents.length > limit || (state && page.incidents.some((row) => row.state !== state))) throw unavailable();
  return page;
}

export async function readIncident(id: string) {
  if (!incidentId.safeParse(id).success) throw invalid();
  const { incident } = await hostRequest(`/incidents/${id}`, detailSchema, true);
  if (incident.id.toLowerCase() !== id.toLowerCase()) throw unavailable();
  return incident;
}

type OperatorSession = () => Promise<{ id: string } | null>;
export async function incidentsResponse(request: Request, id: string | undefined, getOperator: OperatorSession) {
  return apiResponse(async () => {
    // Identity storage enforces one account (users.slot = 1), the installation operator.
    // Its authenticated session is bound to this Console's DB, not a caller-provided installation.
    if (!(await getOperator())) throw unauthorized();
    const { searchParams } = new URL(request.url);
    if (id !== undefined) {
      if (searchParams.size) throw invalid();
      const incident = await readIncident(id);
      return json({ incident: { ...incident, card: incidentCard(incident) } });
    }
    const page = await readIncidentPage(searchParams);
    return json({ ...page, incidents: page.incidents.map((incident) => ({ ...incident, card: incidentCard(incident) })) });
  });
}
