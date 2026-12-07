/** The sign-in OMA keeps for a directory listing, shown to the signed-in reviewer so they can save it. */

import { getSessionUser } from "@/lib/dal";
import { readListingAccount } from "@/lib/server/agent-publications";
import { WorkspaceRequestError } from "@/lib/server/agent-workspace";

const headers = { "Cache-Control": "private, no-store" };
type Context = RouteContext<"/api/campaigns/[id]/publications/[publicationId]/account">;

export async function GET(_request: Request, context: Context) {
  if (!await getSessionUser()) return Response.json({ error: "Sign in to see the account." }, { status: 401, headers });
  const { id, publicationId } = await context.params;
  try {
    return Response.json(await readListingAccount(id, publicationId), { headers });
  } catch (error) {
    const status = error instanceof WorkspaceRequestError ? error.status : 503;
    const message = error instanceof WorkspaceRequestError ? error.message : "Couldn’t read the listing account.";
    return Response.json({ error: message }, { status, headers });
  }
}
