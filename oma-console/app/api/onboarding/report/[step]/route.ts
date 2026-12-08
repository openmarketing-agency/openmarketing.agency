/** Serves a finished research step's full report to the progress screen, as Markdown. */

import { getSessionUser } from "@/lib/dal";
import type { FindingStep } from "@/lib/onboarding-findings";
import { WorkspaceRequestError } from "@/lib/server/agent-workspace";
import { readOnboardingReport } from "@/lib/server/onboarding-progress";
import { readProjectSetup } from "@/lib/server/project-setup";

const headers = { "Cache-Control": "private, no-store" };
const steps = new Set<FindingStep>(["brand", "market", "search", "posts", "playbook"]);

export async function GET(_request: Request, { params }: { params: Promise<{ step: string }> }) {
  const user = await getSessionUser();
  if (!user) return Response.json({ error: "Sign in to read the report." }, { status: 401, headers });
  const { step } = await params;
  if (!steps.has(step as FindingStep) || readProjectSetup(user.id)?.setup.status !== "done") {
    return Response.json({ error: "This report was not found." }, { status: 404, headers });
  }
  try {
    const markdown = await readOnboardingReport(step as FindingStep);
    if (!markdown) return Response.json({ error: "This report isn’t ready yet." }, { status: 404, headers });
    return Response.json({ markdown }, { headers });
  } catch (error) {
    if (!(error instanceof WorkspaceRequestError)) throw error;
    return Response.json({ error: error.message }, { status: error.status >= 500 ? 503 : error.status, headers });
  }
}
