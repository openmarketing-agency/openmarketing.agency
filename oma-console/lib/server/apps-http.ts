import { createHmac, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { z } from "zod";

import { appInventory, appOperation, appResourceId, campaignId, camofoxStatus, hostPlanRequest } from "../apps";
import { workspaceRequest } from "./agent-workspace";
import { ApiError } from "./common/api-error";
import { json, readJson } from "./http";

const CONFIG_ERROR = "Local apps are unavailable. Ask your operator to check the host app manager connection (OMA_APP_MANAGER_URL and OMA_APP_MANAGER_API_KEY_FILE).";
const PLAN_ERROR = "This app plan is invalid or expired. Preview the change again.";
const BINDING_ERROR = "Couldn’t verify campaign connections. Removal is blocked until the workspace can be checked.";
const BRIDGE_ERRORS: Record<number, string> = {
  400: "The app manager rejected this request. Refresh Apps and check your settings.",
  404: "This app or operation is no longer available. Refresh Apps and try again.",
  409: "The app or plan has changed, or another operation is in progress. Refresh Apps and preview the change again.",
  422: "The app manager rejected these settings. Check the deployment name or install settings and try again.",
  429: "The app manager is busy. Try again shortly.",
};
const bridgePlan = z.object({ plan_id: appResourceId, steps: z.array(z.string()) });
const signedPlan = z.object({ id: appResourceId, expires: z.number().int(), remove: appResourceId.optional() });
const confirmRequest = z.strictObject({ plan_id: z.string().max(1024).regex(/^[\w-]+\.[\w-]{43}$/) });
const deploymentUsage = z.object({ campaigns: z.array(z.object({ id: campaignId, name: z.string() })) });
type SignedPlan = z.infer<typeof signedPlan>;
type Bridge = Awaited<ReturnType<typeof appManager>>;

async function appManager() {
  const url = URL.parse(process.env.OMA_APP_MANAGER_URL?.trim() ?? "");
  const keyFile = process.env.OMA_APP_MANAGER_API_KEY_FILE?.trim();
  if (!keyFile || !url || !["http:", "https:"].includes(url.protocol) || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash) throw new ApiError(503, CONFIG_ERROR);
  const key = await readFile(keyFile, "utf8").then((text) => text.trim(), () => "");
  if (!/^[a-f0-9]{64}$/.test(key)) throw new ApiError(503, CONFIG_ERROR);
  return { origin: url.origin, key };
}

async function managerRequest<T>(bridge: Bridge, path: string, schema: z.ZodType<T>, body?: object): Promise<T> {
  const response = await fetch(bridge.origin + path, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${bridge.key}`, Accept: "application/json", ...(body && { "Content-Type": "application/json" }) },
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  }).catch(() => { throw new ApiError(503, CONFIG_ERROR); });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    const safe = BRIDGE_ERRORS[response.status];
    throw safe ? new ApiError(response.status, safe) : new ApiError(503, CONFIG_ERROR);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new ApiError(503, CONFIG_ERROR);
  try {
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      bytes += part.value.byteLength;
      if (bytes > 1024 * 1024) {
        void reader.cancel().catch(() => {});
        throw new Error("Response too large");
      }
      chunks.push(part.value);
    }
    return schema.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  } catch {
    throw new ApiError(503, CONFIG_ERROR);
  } finally {
    reader.releaseLock();
  }
}

async function requireUnused(deploymentId: string) {
  try {
    const usage = deploymentUsage.safeParse(await workspaceRequest(`/workspace/app-deployments/${deploymentId}/usage`));
    if (usage.success) return usage.data.campaigns;
  } catch { /* A missing, unavailable or older workspace cannot establish safety. */ }
  throw new ApiError(503, BINDING_ERROR);
}

function signature(bridge: Bridge, userId: string, payload: string) {
  return createHmac("sha256", bridge.key)
    .update(JSON.stringify(["oma-console-app-plan-v1", bridge.origin, userId, payload])).digest();
}

// This stateless envelope carries the removal target from preview to confirmation.
// Accepting an unsigned bridge ID would bypass the workspace check at execution time.
function issuePlan(bridge: Bridge, userId: string, plan: SignedPlan) {
  const payload = Buffer.from(JSON.stringify(plan)).toString("base64url");
  return `${payload}.${signature(bridge, userId, payload).toString("base64url")}`;
}

function readPlan(bridge: Bridge, userId: string, token: string) {
  const [payload, mac] = token.split(".");
  const actual = Buffer.from(mac, "base64url");
  if (actual.length !== 32 || !timingSafeEqual(actual, signature(bridge, userId, payload))) throw new ApiError(422, PLAN_ERROR);
  try {
    const plan = signedPlan.parse(JSON.parse(Buffer.from(payload, "base64url").toString("utf8")));
    if (plan.expires > Date.now()) return plan;
  } catch { /* Invalid input is never sent upstream. */ }
  throw new ApiError(422, PLAN_ERROR);
}

function originAllowed(request: Request, url: URL) {
  const origin = request.headers.get("origin");
  const fetchSite = request.headers.get("sec-fetch-site");
  const host = request.headers.get("host");
  const publicOrigin = host && `${url.protocol}//${host}`;
  const appOrigin = URL.parse(process.env.OMA_APP_URL ?? "")?.origin;
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") return false;
  return origin ? [url.origin, publicOrigin, appOrigin].includes(origin) : request.method !== "POST";
}

function publicOperation({ operation_id, status, error, progress }: z.infer<typeof appOperation>) {
  const receipt = { operation_id, status, ...(progress?.length && { progress }) };
  // Host errors may include command output, paths, and settings. Use a correlation ID instead.
  if (status !== "failed") return receipt;
  switch (error) {
    case "Camofox could not be changed. Check the OMA supervisor log.":
      return { ...receipt, error };
    case "App manager is busy. Try again shortly.":
      return { ...receipt, error };
    case "The app plan is stale. Review a new plan.":
      return { ...receipt, error: "The app changed while this action was queued. Refresh and preview the change again." };
    case "Disconnect this deployment from campaigns before removing it.":
      return { ...receipt, error: "A campaign is still connected. Disconnect or switch it before removing this app." };
    case "Could not verify campaign bindings. The deployment was not removed.":
      return { ...receipt, error: BINDING_ERROR };
    default:
      return { ...receipt, error: "The host app manager could not complete this change. Check the host logs for this operation." };
  }
}

export async function appsResponse(request: Request, path: string[], session: () => Promise<{ id: string } | null>) {
  try {
    const user = await session();
    if (!user) return json({ error: "Sign in to manage local apps." }, 401);
    const url = new URL(request.url);
    if (!originAllowed(request, url)) return json({ error: "Manage local apps from the Console." }, 403);
    if (url.search) return json({ error: "This Apps API does not take query parameters." }, 422);
    const [route, operationId] = path;
    if (request.method === "GET" || request.method === "HEAD") {
      if (!path.length) return json(await managerRequest(await appManager(), "/apps", appInventory));
      if (route === "camofox" && path.length === 1) {
        try { return json(await managerRequest(await appManager(), "/apps/camofox", camofoxStatus)); }
        catch (error) {
          if (error instanceof ApiError && error.status === 404) {
            return json({ error: "Camofox management isn’t available on this host." }, 404);
          }
          throw error;
        }
      }
      if (route === "operations" && path.length === 2 && appResourceId.safeParse(operationId).success) {
        const operation = await managerRequest(await appManager(), `/apps/operations/${operationId}`, appOperation);
        if (operation.operation_id !== operationId) throw new ApiError(503, CONFIG_ERROR);
        return json(publicOperation(operation));
      }
    } else if (request.method === "POST" && path.length === 1 && (route === "plan" || route === "operations")) {
      if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
        return json({ error: "Send an application/json request." }, 415);
      }
      const body = await readJson(request, 16 * 1024);
      if (route === "plan") {
        const parsed = hostPlanRequest.safeParse(body);
        if (!parsed.success) return json({ error: "Invalid app action, settings or deployment name." }, 422);
        const removed = parsed.data.action === "remove" ? parsed.data.deployment_id : undefined;
        if (removed) {
          const campaigns = await requireUnused(removed);
          if (campaigns.length) return json({ error: "Disconnect or switch these campaigns before removing the app.", campaigns }, 409);
        }
        const bridge = await appManager();
        const plan = await managerRequest(bridge, "/apps/plan", bridgePlan, parsed.data);
        // Only descriptions belong in a plan. In particular, omit any step echoing input values.
        const values = parsed.data.action === "install" ? Object.values(parsed.data.settings ?? {}).filter(Boolean) : [];
        const sensitive = [bridge.key, ...values].flatMap((value) => [value, JSON.stringify(value).slice(1, -1)]);
        return json({
          plan_id: issuePlan(bridge, user.id, { id: plan.plan_id, expires: Date.now() + 5 * 60_000, remove: removed }),
          steps: plan.steps.map((step) => sensitive.some((value) => step.includes(value)) ? "Apply app settings (values hidden)." : step),
        });
      }
      const parsed = confirmRequest.safeParse(body);
      if (!parsed.success) return json({ error: PLAN_ERROR }, 422);
      const bridge = await appManager();
      const plan = readPlan(bridge, user.id, parsed.data.plan_id);
      if (plan.remove) {
        const campaigns = await requireUnused(plan.remove);
        if (campaigns.length) return json({ error: "Disconnect or switch these campaigns before removing the app.", campaigns }, 409);
      }
      return json(publicOperation(await managerRequest(bridge, "/apps/operations", appOperation, { plan_id: plan.id })), 202);
    }
    return json({ error: "Apps route not found." }, 404);
  } catch (error) {
    if (error instanceof ApiError) return json({ error: error.detail }, error.status);
    return json({ error: "Couldn’t manage local apps. Try again or contact your operator." }, 503);
  }
}
