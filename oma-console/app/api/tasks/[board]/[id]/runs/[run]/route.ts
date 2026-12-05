/** One run's thinking trace for the signed-in owner, polled by the run page while the run is live. */
import { getSessionUser } from "@/lib/dal";
import { WorkspaceRequestError } from "@/lib/server/agent-workspace";
import { readTaskRun } from "@/lib/server/workspace-tasks";

const json = (status: number, body: object) =>
  Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

export async function GET(_request: Request, { params }: { params: Promise<{ board: string; id: string; run: string }> }) {
  if (!await getSessionUser()) return json(401, { error: "Sign in to see this run." });
  const { board, id, run } = await params;
  try {
    return json(200, await readTaskRun(board, id, /^[1-9][0-9]{0,11}$/.test(run) ? Number(run) : 0));
  } catch (error) {
    if (!(error instanceof WorkspaceRequestError)) throw error;
    return json(error.status === 404 ? 404 : error.status === 503 ? 503 : 502, { error: error.message });
  }
}
