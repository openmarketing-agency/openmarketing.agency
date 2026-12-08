import { z } from "zod";
import { externalMcpAdminHeaders, workspaceRequest, WorkspaceRequestError } from "./agent-workspace";
import { ApiError } from "./common/api-error";
import { json, readJson } from "./http";

export const OAUTH_CALLBACK_PATH = "/api/external-mcps/oauth/callback";
const id = z.string().regex(/^workspace_[a-f0-9]{32}$/);
const flowId = z.string().regex(/^[A-Za-z0-9_-]{32}$/);
const command = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("register"), name: z.string().trim().min(1).max(120), url: z.string().min(1).max(2048),
    headers: z.record(z.string().max(64), z.string().min(1).max(1024)).optional(),
    auth: z.enum(["headers", "oauth"]).optional() }),
  z.strictObject({ action: z.literal("test"), id }),
  z.strictObject({ action: z.literal("revoke"), id }),
  z.strictObject({ action: z.literal("authorize"), id }),
  z.strictObject({ action: z.literal("oauth-status"), id, flow_id: flowId }),
]);
type Command = z.infer<typeof command>;
const flow = z.object({
  flow_id: flowId, status: z.enum(["starting", "authorization_required", "approved", "error"]),
  authorization_url: z.string().regex(/^https:\/\/\S+$/).max(8192).nullable(),
});
const snapshot = z.object({ available: z.boolean(), endpoints: z.array(z.object({
  id, name: z.string(), url: z.string(), has_headers: z.boolean(), status: z.enum(["not-tested", "ready", "failed"]),
  tool_count: z.number().int().positive().nullish(),
  auth: z.enum(["headers", "oauth"]).default("headers"), authorized: z.boolean().default(false),
})), flow: flow.optional() });
export type ExternalMcps = z.infer<typeof snapshot>;
export type ExternalMcpFlow = z.infer<typeof flow>;

const unavailable = "External MCP registration requires a protected native OMA installation. Operator-approved endpoints can still be used in Campaign Tools.";
const errors: Record<number, string> = {
  404: "That endpoint is no longer available. Refresh the list.",
  409: "Could not save the endpoint. The registry may be full; revoke an unused entry and retry.",
  422: "Check the External MCP name, public HTTPS URL (port 443), and optional authentication headers.",
  429: "Another connection check is running. Try again shortly.",
};
// The Workspace's OAuth copy is fixed text, so it is shown as is.
const oauthActions = new Set(["authorize", "oauth-status", "oauth-callback"]);

function sameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin || request.headers.get("sec-fetch-site") === "cross-site") return false;
  return origin === new URL(request.url).origin || origin === URL.parse(process.env.OMA_APP_URL ?? "")?.origin;
}

/** The provider returns the browser to the Console's public address, never one a client names. */
function callbackUrl(request: Request) {
  const origin = URL.parse(process.env.OMA_APP_URL ?? "")?.origin ?? request.headers.get("origin");
  return origin + OAUTH_CALLBACK_PATH;
}

function requestWorkspace(body?: object) {
  return workspaceRequest("/workspace/external-mcps", body, body ? "POST" : "GET", externalMcpAdminHeaders());
}

function failure(error: unknown, action?: string) {
  if (error instanceof WorkspaceRequestError) {
    if (error.status === 501) return json({ error: unavailable }, 501);
    if (errors[error.status]) {
      return json({ error: action && oauthActions.has(action) ? error.message : errors[error.status] }, error.status);
    }
  }
  return json({ error: "The protected External MCP registry is unavailable. Check that Console and Workspace are both up to date." }, 503);
}

/** The current Console has one server-verified installation owner, not separate user roles. */
export async function externalMcpResponse(request: Request, getOwner: () => Promise<{ id: string } | null>,
                                         send: typeof requestWorkspace = requestWorkspace) {
  if (!await getOwner()) return json({ error: "Sign in as the installation owner to manage External MCPs." }, 401);
  const update = request.method === "POST";
  if (update && !sameOrigin(request)) return json({ error: "Submit this request from the Console." }, 403);
  let body: Command | undefined;
  try {
    if (update) {
      if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) {
        return json({ error: "Expected a JSON request." }, 415);
      }
      const parsed = command.safeParse(await readJson(request, 32 * 1024));
      if (!parsed.success) return json({ error: errors[422] }, 422);
      body = parsed.data;
    }
    const sent = body?.action === "authorize" ? { ...body, redirect_uri: callbackUrl(request) } : body;
    return json(snapshot.parse(await send(sent)));
  } catch (error) {
    if (error instanceof ApiError) return json({ error: "Invalid External MCP request." }, error.status);
    if (!update && error instanceof WorkspaceRequestError && [404, 405, 501].includes(error.status)) {
      return json({ available: false, endpoints: [] });
    }
    return failure(error, body?.action);
  }
}

const callback = z.object({
  state: z.string().min(1).max(2048), code: z.string().max(2048).optional(),
  error: z.string().max(2048).optional(), iss: z.string().max(2048).optional(),
});

/** The provider's redirect back to Console. It hands the code to the waiting Workspace flow, matched by state. */
export async function externalMcpCallbackResponse(request: Request, getOwner: () => Promise<{ id: string } | null>,
                                                 send: typeof requestWorkspace = requestWorkspace) {
  const url = new URL(request.url);
  const back = (result: string) => new Response(null, {
    status: 303, headers: { Location: `/external-mcps?oauth=${result}`, "Cache-Control": "private, no-store" },
  });
  if (!await getOwner()) return back("signed-out");
  const parsed = callback.safeParse(Object.fromEntries(
    ["state", "code", "error", "iss"].flatMap((key) => url.searchParams.has(key) ? [[key, url.searchParams.get(key)]] : []),
  ));
  if (!parsed.success || (!parsed.data.code && !parsed.data.error)) return back("invalid");
  try {
    await send({ action: "oauth-callback", ...parsed.data });
    return back(parsed.data.error ? "denied" : "returned");
  } catch {
    return back("expired");
  }
}
