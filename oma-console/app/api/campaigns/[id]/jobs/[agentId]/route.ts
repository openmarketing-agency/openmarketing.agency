/** Saves scheduling changes for an agent job in the signed-in operator's campaign. */

import { getSessionUser } from "@/lib/dal";
import { campaignJobUpdate, saveCampaignJobSchedule, workspaceId, WorkspaceRequestError } from "@/lib/server/agent-workspace";
import { ApiError } from "@/lib/server/common/api-error";
import { json, readJson } from "@/lib/server/http";

export async function PATCH(request: Request, { params }: RouteContext<"/api/campaigns/[id]/jobs/[agentId]">) {
  if (!await getSessionUser()) return json({ error: "Sign in to edit scheduled work." }, 401);
  const { id, agentId } = await params;
  if (!workspaceId.safeParse(id).success || !workspaceId.safeParse(agentId).success) {
    return json({ error: "Campaign or agent not found." }, 404);
  }

  const url = new URL(request.url);
  const origin = request.headers.get("origin");
  const fetchSite = request.headers.get("sec-fetch-site");
  const host = request.headers.get("host");
  const publicOrigin = host && `${url.protocol}//${host}`;
  const appOrigin = URL.parse(process.env.OMA_APP_URL ?? "")?.origin;
  if ((origin && ![url.origin, publicOrigin, appOrigin].includes(origin)) ||
      (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none")) {
    return json({ error: "Edit scheduled work from the console." }, 403);
  }
  const contentType = request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (contentType !== "application/json") return json({ error: "Schedule edits require a JSON request." }, 415);

  try {
    const parsed = campaignJobUpdate.safeParse(await readJson(request));
    if (!parsed.success) return json({ error: "Check the schedule fields and try again." }, 422);
    return json(await saveCampaignJobSchedule(id, agentId, parsed.data));
  } catch (error) {
    if (error instanceof ApiError) return json({ error: error.message }, error.status);
    if (error instanceof WorkspaceRequestError && [400, 404, 409, 412, 413, 415, 422, 502].includes(error.status) &&
        !(error.status === 404 && error.message === "Unknown workspace request.")) {
      return json({ error: error.message }, error.status);
    }
    return json({ error: "Couldn’t confirm the schedule change. Refresh the campaign and check that oma-agent is up to date." }, 503);
  }
}
