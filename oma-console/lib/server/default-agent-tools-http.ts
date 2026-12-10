/** The default agent's own local apps and External MCPs, connected from Settings. Campaigns don't inherit them. */

import { z } from "zod";
import { externalMcpAdminHeaders, workspaceRequest, WorkspaceRequestError } from "./agent-workspace";
import { ApiError } from "./common/api-error";
import { json, readJson, sameOriginPost } from "./http";

const PATH = "/workspace/agents/default/tools";
const command = z.strictObject({
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  id: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(64),
  connect: z.boolean(),
});
const snapshot = z.object({
  revision: z.string(),
  available: z.boolean(),
  apps: z.array(z.object({
    id: z.string(), name: z.string(), connected: z.boolean(), status: z.string(),
    deployments: z.array(z.object({ state: z.string() })),
  })),
  external: z.array(z.object({ id: z.string(), name: z.string(), connected: z.boolean() })),
});
export type DefaultAgentTools = z.infer<typeof snapshot>;

/** Registered External MCPs need the protected admin header; other tools work without it. */
function adminHeaders() {
  try {
    return externalMcpAdminHeaders();
  } catch {
    return undefined;
  }
}

function requestWorkspace(body?: z.infer<typeof command>) {
  return body ? workspaceRequest(PATH, body, "POST", adminHeaders()) : workspaceRequest(PATH);
}

export async function defaultAgentToolsResponse(request: Request, getOwner: () => Promise<{ id: string } | null>,
                                               send: typeof requestWorkspace = requestWorkspace) {
  if (!await getOwner()) return json({ error: "Sign in to manage the default agent’s tools." }, 401);
  const update = request.method === "POST";
  if (update && !sameOriginPost(request)) return json({ error: "Change the default agent’s tools from Settings." }, 403);
  try {
    if (!update) return json(snapshot.parse(await send()));
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) {
      return json({ error: "Expected a JSON request." }, 415);
    }
    const parsed = command.safeParse(await readJson(request, 4 * 1024));
    if (!parsed.success) return json({ error: "Reload Settings and choose a tool to connect or disconnect." }, 422);
    const result = z.object({ tools: snapshot }).parse(await send(parsed.data));
    return json(result.tools);
  } catch (error) {
    if (error instanceof ApiError) return json({ error: "Invalid request." }, error.status);
    if (error instanceof WorkspaceRequestError && [403, 404, 409, 422, 429, 503].includes(error.status)) {
      return json({ error: error.message }, error.status);
    }
    return json({ error: "The agent workspace is unavailable. Check that Console and oma-agent are both up to date." }, 503);
  }
}
