/** Reads and switches whether the campaign's publisher browses with the operator's Chrome sign-ins. */

import { getSessionUser } from "@/lib/dal";
import { readDirectoryBrowser, saveDirectoryBrowser } from "@/lib/server/agent-live-browser";
import { WorkspaceRequestError } from "@/lib/server/agent-workspace";
import { sameOriginPost } from "@/lib/server/http";

const headers = { "Cache-Control": "private, no-store" };
type Context = RouteContext<"/api/campaigns/[id]/directory-browser">;

function failure(error: unknown) {
  const status = error instanceof WorkspaceRequestError ? error.status : 503;
  const message = error instanceof WorkspaceRequestError ? error.message : "Couldn’t reach oma-agent.";
  return Response.json({ error: message }, { status, headers });
}

export async function GET(_request: Request, context: Context) {
  if (!await getSessionUser()) return Response.json({ error: "Sign in first." }, { status: 401, headers });
  const { id } = await context.params;
  try {
    return Response.json({ realBrowser: await readDirectoryBrowser(id) }, { headers });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request, context: Context) {
  if (!sameOriginPost(request)) return Response.json({ error: "Change this from the Console." }, { status: 403, headers });
  if (!await getSessionUser()) return Response.json({ error: "Sign in first." }, { status: 401, headers });
  const { id } = await context.params;
  const body = await request.json().catch(() => null) as { realBrowser?: unknown } | null;
  if (typeof body?.realBrowser !== "boolean") return Response.json({ error: "Choose on or off." }, { status: 422, headers });
  try {
    return Response.json({ realBrowser: await saveDirectoryBrowser(id, body.realBrowser) }, { headers });
  } catch (error) {
    return failure(error);
  }
}
