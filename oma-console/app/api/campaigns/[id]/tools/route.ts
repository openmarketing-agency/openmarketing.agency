/** Reads campaign tool sources and refreshes their connections. */

import { getSessionUser } from "@/lib/dal";
import {
  readCampaignToolConnections, refreshCampaignToolConnections, workspaceId, WorkspaceRequestError,
} from "@/lib/server/agent-workspace";
import { ApiError } from "@/lib/server/common/api-error";
import { json, readText, sameOriginPost } from "@/lib/server/http";

const headers = { "Cache-Control": "private, no-store" };

export async function GET(_request: Request, context: RouteContext<"/api/campaigns/[id]/tools">) {
  if (!await getSessionUser()) return Response.json({ error: "Sign in to view campaign tools." }, { status: 401, headers });
  const { id } = await context.params;
  if (!workspaceId.safeParse(id).success) return Response.json({ error: "Campaign not found." }, { status: 404, headers });
  try {
    return Response.json(await readCampaignToolConnections(id), { headers });
  } catch (error) {
    const known = error instanceof WorkspaceRequestError && [404, 405, 429, 501, 502].includes(error.status);
    return Response.json({ error: known ? error.message
      : "Couldn’t check tool connections. Check that oma-agent is running with the updated workspace service." },
    { status: known ? error.status : 503, headers });
  }
}

export async function POST(request: Request, { params }: RouteContext<"/api/campaigns/[id]/tools">) {
  if (!await getSessionUser()) return json({ error: "Sign in to update campaign tools." }, 401);
  const { id } = await params;
  if (!workspaceId.safeParse(id).success) return json({ error: "Campaign not found." }, 404);

  if (!sameOriginPost(request)) {
    return json({ error: "Update campaign tools from the Console." }, 403);
  }
  const contentType = request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (contentType !== "application/json") return json({ error: "Campaign tool requests require JSON." }, 415);

  try {
    const body = await readText(request, 1024);
    let input: unknown;
    try {
      input = JSON.parse(body);
    } catch {
      return json({ error: "Malformed JSON." }, 400);
    }
    const fresh = input !== null && typeof input === "object" && !Array.isArray(input)
      && Object.keys(input).length === 1 && "fresh" in input && input.fresh === true;
    if (!fresh && (input === null || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length !== 0)) {
      return json({ error: "Refresh campaign tools without supplying connection settings." }, 422);
    }
    return json(await refreshCampaignToolConnections(id, fresh));
  } catch (error) {
    if (error instanceof ApiError) return json({ error: error.message }, error.status);
    if (error instanceof WorkspaceRequestError && [400, 404, 409, 422, 429, 502].includes(error.status) &&
        !(error.status === 404 && error.message === "Unknown workspace request.")) {
      return json({ error: error.message }, error.status);
    }
    return json({ error: "Couldn’t update campaign tools. Check that the agent runtime is up to date and try again." }, 503);
  }
}
