/** Returns campaign tool sources and requests a model-generated tool plan for a paused campaign. */

import { getSessionUser } from "@/lib/dal";
import { readCampaignToolConnections, regenerateCampaignToolPlan, workspaceId, WorkspaceRequestError } from "@/lib/server/agent-workspace";
import { ApiError } from "@/lib/server/common/api-error";
import { json, readJson, sameOriginPost } from "@/lib/server/http";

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
  if (!await getSessionUser()) return json({ error: "Sign in to regenerate campaign tools." }, 401);
  const { id } = await params;
  if (!workspaceId.safeParse(id).success) return json({ error: "Campaign not found." }, 404);

  if (!sameOriginPost(request)) {
    return json({ error: "Regenerate the tool plan from the Console." }, 403);
  }
  const contentType = request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (contentType !== "application/json") return json({ error: "Tool plan requests require JSON." }, 415);

  try {
    return json(await regenerateCampaignToolPlan(id, await readJson(request, 1024)));
  } catch (error) {
    if (error instanceof ApiError) return json({ error: error.message }, error.status);
    if (error instanceof WorkspaceRequestError && [400, 404, 409, 422, 429, 502].includes(error.status) &&
        !(error.status === 404 && error.message === "Unknown workspace request.")) {
      return json({ error: error.message }, error.status);
    }
    return json({ error: "Couldn’t regenerate the tool plan. Check that the agent runtime is up to date and try again." }, 503);
  }
}
