/** Checks the signed-in workspace for a missing AI search campaign and requests a saved model proposal. */

import { getSessionUser } from "@/lib/dal";
import { requestCampaignSuggestion, WorkspaceRequestError } from "@/lib/server/agent-workspace";
import { ApiError } from "@/lib/server/common/api-error";
import { json, readJson, sameOriginPost } from "@/lib/server/http";

export async function POST(request: Request) {
  if (!await getSessionUser()) return json({ error: "Sign in to check campaign coverage." }, 401);
  if (!sameOriginPost(request)) return json({ error: "Check campaign coverage from the Console." }, 403);
  const contentType = request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (contentType !== "application/json") return json({ error: "Campaign coverage requests require JSON." }, 415);

  try {
    return json(await requestCampaignSuggestion(await readJson(request, 1024)));
  } catch (error) {
    if (error instanceof ApiError) return json({ error: error.message }, error.status);
    if (error instanceof WorkspaceRequestError && [400, 409, 422, 429, 502].includes(error.status)) {
      return json({ error: error.message }, error.status);
    }
    return json({ error: "Couldn’t check GEO coverage. Check that the agent runtime is up to date and try again." }, 503);
  }
}
