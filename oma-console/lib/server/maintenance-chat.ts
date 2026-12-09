import { z } from "zod";
import { maxChatMessageLength, type ChatMessage } from "../agent-chat";
import { incidentId } from "../incidents";
import type { MaintenanceHistory } from "../maintenance-chat";
import { AgentChatError, maintenanceGateway } from "./agent-chat";
import { ApiError, forbidden, unauthorized } from "./common/api-error";
import { apiResponse, empty, json, readJson, sameOriginPost } from "./http";
import { readMaintenance } from "./apps-http";
import { readIncident } from "./incidents-http";

const thread = { incidentId: incidentId.optional() };
const handle = z.string().max(180);
const requestBody = z.discriminatedUnion("action", [
  z.strictObject({ ...thread, action: z.literal("send"), turnId: z.uuid(), message: z.string().trim().min(1).max(maxChatMessageLength) }),
  z.strictObject({ ...thread, action: z.literal("run"), handle }),
  z.strictObject({ ...thread, action: z.literal("stop"), handle }),
]);
const historyQuery = z.strictObject({ ...thread, offset: z.string().regex(/^(0|[1-9]\d{0,5})$/).transform(Number).optional() });
const pageSize = 40;
const history = z.object({ data: z.array(z.object({
  id: z.union([z.number(), z.string().max(128)]), role: z.string(), content: z.string().nullish().catch(undefined),
  display_kind: z.string().nullish(), tool_calls: z.array(z.unknown()).nullish(),
})).max(pageSize) });

async function snapshot(userId: string, id?: string, offset = 0): Promise<MaintenanceHistory> {
  const initial: MaintenanceHistory = { connection: "disconnected", messages: [], nextOffset: null, handle: null };
  try {
    const agent = await maintenanceGateway(userId, id);
    const connection = await agent.connection();
    if (connection === "disconnected" || connection === "missing-profile") return { ...initial, connection };
    const [payload, handle] = await Promise.all([agent.messages(offset, pageSize), offset === 0 ? agent.activity() : null]);
    const rows = history.parse(payload).data;
    const messages = rows.flatMap((row): ChatMessage[] => {
      if ((row.role !== "user" && row.role !== "assistant") || !row.content || row.tool_calls?.length ||
          (row.display_kind && row.display_kind !== "message" && row.display_kind !== "visible")) return [];
      const text = agent.messageText(row.content, row.role);
      return text.trim() ? [{ id: String(row.id), role: row.role, text }] : [];
    });
    return { connection, messages, handle, nextOffset: rows.length === pageSize && offset + pageSize <= 999_999 ? offset + pageSize : null };
  } catch {
    return initial;
  }
}

export function maintenanceChatResponse(request: Request, getOperator: () => Promise<{ id: string } | null>) {
  return apiResponse(async () => {
    // As on the incident read routes, the authenticated sole account is the installation operator.
    const user = await getOperator();
    if (!user) throw unauthorized();
    const { searchParams } = new URL(request.url);
    const invalid = () => new ApiError(422, "Invalid Maintenance chat request.");
    if (request.method === "GET") {
      for (const key of searchParams.keys()) if (searchParams.getAll(key).length !== 1) throw invalid();
      const query = historyQuery.safeParse(Object.fromEntries(searchParams));
      if (!query.success) throw invalid();
      return json(await snapshot(user.id, query.data.incidentId, query.data.offset));
    }
    if (request.method !== "POST") throw new ApiError(405, "Method not allowed.");
    if (!sameOriginPost(request)) throw forbidden();
    if (searchParams.size) throw invalid();
    const parsed = requestBody.safeParse(await readJson(request, 100 * 1024));
    if (!parsed.success) throw invalid();
    const input = parsed.data;
    if (input.action === "send" && (await readMaintenance())?.enabled === false) {
      throw new ApiError(409, "Maintenance is disabled. Enable it on the Incidents page to chat with the Maintenance agent.");
    }
    try {
      const agent = await maintenanceGateway(user.id, input.incidentId);
      if (input.action === "send") {
        // Revalidate the incident against this installation. Only the projected evidence travels with the prompt.
        const record = input.incidentId ? await readIncident(input.incidentId) : undefined;
        const receipt = await agent.send(input.turnId, input.message, record && {
          incident_id: record.id, source: record.source, target: record.target, app_id: record.app_id,
          instance_id: record.instance_id, deployment_id: record.deployment_id, first_seen: record.first_seen,
          last_seen: record.last_seen, occurrences: record.occurrences, state: record.state, evidence: record.evidence,
        });
        return json(receipt);
      }
      if (input.action === "run") return json(await agent.run(input.handle));
      await agent.stop(input.handle);
      return empty();
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (error instanceof AgentChatError) {
        if (error.status === 409 && input.action === "send") throw new ApiError(409, error.message);
        if (error.status === 404 && input.action !== "send") throw new ApiError(404, "This Maintenance turn is no longer available.");
        if (input.action === "send" && [404, 501].includes(error.status)) {
          throw new ApiError(503, "The Maintenance profile or its Runs API is unavailable.");
        }
      }
      throw new ApiError(503, "Couldn’t reach Maintenance chat. Check the profile and model, then try again.");
    }
  });
}
