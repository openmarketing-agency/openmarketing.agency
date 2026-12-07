/** Serves the publication calendar as JSON to a signed-in Console user. */

import { getSessionUser } from "@/lib/dal";
import { loadPublicationCalendar } from "@/lib/server/agent-publications";
import { WorkspaceRequestError } from "@/lib/server/agent-workspace";

const headers = { "Cache-Control": "private, no-store" };

/** `start` and `end` are ISO-8601 times with an offset, at most 62 days apart; `campaign` narrows it to one campaign. */
export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return Response.json({ error: "Sign in to view the calendar." }, { status: 401, headers });
  const params = new URL(request.url).searchParams;
  try {
    const calendar = await loadPublicationCalendar({
      start: params.get("start") ?? "", end: params.get("end") ?? "", campaign: params.get("campaign") ?? undefined,
    });
    return Response.json(calendar, { headers });
  } catch (error) {
    if (!(error instanceof WorkspaceRequestError)) throw error;
    return Response.json({ error: error.message }, { status: error.status, headers });
  }
}
