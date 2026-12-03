/** Reads a campaign's monitoring plan, or asks oma-agent to plan again and queue the analyst's task. */

import { getSessionUser } from "@/lib/dal";
import { workspaceId, WorkspaceRequestError } from "@/lib/server/agent-workspace";
import { planMonitoring, readMonitoringPlan } from "@/lib/server/campaign-monitoring";

type Context = RouteContext<"/api/campaigns/[id]/monitoring">;
const headers = { "Cache-Control": "private, no-store" };

async function monitoring(request: Request, { params }: Context) {
  if (!await getSessionUser()) return Response.json({ error: "Sign in to view the monitoring plan." }, { status: 401, headers });
  const { id } = await params;
  if (!workspaceId.safeParse(id).success) return Response.json({ error: "Campaign not found." }, { status: 404, headers });
  const plan = request.method === "POST";
  // A JSON request cannot be submitted by a cross-origin HTML form.
  if (plan && request.headers.get("content-type") !== "application/json") {
    return Response.json({ error: "Planning requires a JSON request." }, { status: 415, headers });
  }
  try {
    return Response.json(plan ? await planMonitoring(id) : await readMonitoringPlan(id), { headers });
  } catch (error) {
    if (error instanceof WorkspaceRequestError) return Response.json({ error: error.message }, { status: error.status, headers });
    return Response.json({ error: "The monitoring plan is unavailable. Check that oma-agent is running." }, { status: 503, headers });
  }
}

export async function GET(request: Request, context: Context) {
  return monitoring(request, context);
}

export async function POST(request: Request, context: Context) {
  return monitoring(request, context);
}
