import { z } from "zod";
import { externalMcpAdminHeaders, workspaceRequest, WorkspaceRequestError } from "./agent-workspace";
import { ApiError } from "./common/api-error";
import { json, readJson } from "./http";

const id = z.string().regex(/^workspace_[a-f0-9]{32}$/);
const command = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("register"), name: z.string().trim().min(1).max(120), url: z.string().min(1).max(2048),
    headers: z.record(z.string().max(64), z.string().min(1).max(1024)).optional() }),
  z.strictObject({ action: z.literal("test"), id }),
  z.strictObject({ action: z.literal("revoke"), id }),
]);
const snapshot = z.object({ available: z.boolean(), endpoints: z.array(z.object({
  id, name: z.string(), url: z.string(), has_headers: z.boolean(), status: z.enum(["not-tested", "ready", "failed"]),
  tool_count: z.number().int().positive().nullish(),
})) });
export type ExternalMcps = z.infer<typeof snapshot>;

const unavailable = "External MCP registration requires a protected native OMA installation. Operator-approved endpoints can still be used in Campaign Tools.";
const errors: Record<number, string> = {
  404: "That endpoint is no longer available. Refresh the list.",
  409: "Could not save the endpoint. The registry may be full; revoke an unused entry and retry.",
  422: "Check the External MCP name, public HTTPS URL (port 443), and optional authentication headers.",
  429: "Another connection check is running. Try again shortly.",
};

function sameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin || request.headers.get("sec-fetch-site") === "cross-site") return false;
  return origin === new URL(request.url).origin || origin === URL.parse(process.env.OMA_APP_URL ?? "")?.origin;
}

function requestWorkspace(body?: z.infer<typeof command>) {
  return workspaceRequest("/workspace/external-mcps", body, body ? "POST" : "GET", externalMcpAdminHeaders());
}

/** The current Console has one server-verified installation owner, not separate user roles. */
export async function externalMcpResponse(request: Request, getOwner: () => Promise<{ id: string } | null>,
                                         send: typeof requestWorkspace = requestWorkspace) {
  if (!await getOwner()) return json({ error: "Sign in as the installation owner to manage External MCPs." }, 401);
  const update = request.method === "POST";
  if (update && !sameOrigin(request)) return json({ error: "Submit this request from the Console." }, 403);
  try {
    let body: z.infer<typeof command> | undefined;
    if (update) {
      if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) {
        return json({ error: "Expected a JSON request." }, 415);
      }
      const parsed = command.safeParse(await readJson(request, 32 * 1024));
      if (!parsed.success) return json({ error: errors[422] }, 422);
      body = parsed.data;
    }
    return json(snapshot.parse(await send(body)));
  } catch (error) {
    if (error instanceof ApiError) return json({ error: "Invalid External MCP request." }, error.status);
    if (error instanceof WorkspaceRequestError) {
      if (error.status === 501 || (!update && [404, 405].includes(error.status))) {
        return update ? json({ error: unavailable }, 501) : json({ available: false, endpoints: [] });
      }
      if (errors[error.status]) return json({ error: errors[error.status] }, error.status);
    }
    return json({ error: "The protected External MCP registry is unavailable. Check that Console and Workspace are both up to date." }, 503);
  }
}
