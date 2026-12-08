/** Relays model-provider catalog reads and device sign-in for the installation owner; credentials stay on the agent. */

import { providerAuthRequest, providerAuthStarted, providerAuthStatus } from "@/lib/provider-auth";
import type { ModelCatalog } from "../model-catalog";
import { loadModelCatalog, workspaceRequest, WorkspaceRequestError } from "./agent-workspace";
import { ApiError } from "./common/api-error";
import { json, readJson, sameOriginPost } from "./http";

type Owner = () => Promise<{ id: string } | null>;

const relay = (body: object) => workspaceRequest("/workspace/agents/provider-auth", body, "POST");

export async function providerAuthResponse(request: Request, getOwner: Owner,
                                           send: (body: object) => Promise<unknown> = relay) {
  if (!await getOwner()) return json({ error: "Sign in to connect a model provider." }, 401);
  if (!sameOriginPost(request)) return json({ error: "Connect model providers from the Console." }, 403);
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) {
    return json({ error: "Expected a JSON request." }, 415);
  }
  try {
    const parsed = providerAuthRequest.safeParse(await readJson(request, 1024));
    if (!parsed.success) return json({ error: "Invalid sign-in request." }, 422);
    const schema = parsed.data.action === "start" ? providerAuthStarted : providerAuthStatus;
    const result = schema.safeParse(await send(parsed.data));
    if (!result.success) return json({ error: "The agent returned an invalid sign-in response." }, 502);
    return json(result.data);
  } catch (error) {
    if (error instanceof ApiError || error instanceof WorkspaceRequestError) return json({ error: error.message }, error.status);
    return json({ error: "Provider sign-in requires an updated, running OMA Agent." }, 503);
  }
}

export async function modelCatalogResponse(
  getOwner: Owner, load: (refresh: boolean) => Promise<ModelCatalog | undefined> = loadModelCatalog, refresh = false,
) {
  if (!await getOwner()) return json({ error: "Sign in to choose a model." }, 401);
  const catalog = await load(refresh);
  return catalog ? json(catalog) : json({ error: "The agent couldn’t list its providers. Check that it’s running." }, 503);
}
