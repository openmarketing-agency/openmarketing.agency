/** Serves the signed-in account's onboarding progress to the setup screens and the dashboard banner. */

import { getSessionUser } from "@/lib/dal";
import { WorkspaceRequestError } from "@/lib/server/agent-workspace";
import { readOnboardingProgress } from "@/lib/server/onboarding-progress";
import { readProjectSetup } from "@/lib/server/project-setup";

const headers = { "Cache-Control": "private, no-store" };

export async function GET() {
  const user = await getSessionUser();
  if (!user) return Response.json({ error: "Sign in to follow onboarding." }, { status: 401, headers });
  if (readProjectSetup(user.id)?.setup.status !== "done") {
    return Response.json({ error: "Project setup hasn’t started." }, { status: 404, headers });
  }
  try {
    return Response.json(await readOnboardingProgress(user.id), { headers });
  } catch (error) {
    if (!(error instanceof WorkspaceRequestError)) throw error;
    return Response.json({ error: error.message }, { status: error.status >= 500 ? 503 : error.status, headers });
  }
}
