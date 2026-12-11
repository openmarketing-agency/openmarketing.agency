import { createHmac, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { z } from "zod";

import { appConfig, appConfigChange, appDomainChange, appDomains, appId, appInventory, appOperation, appResourceId, campaignId, CAMOFOX_MANAGEMENT_GUIDANCE, CAMOFOX_MANAGEMENT_UNSUPPORTED, camofoxStatus, hostPlanRequest, wordpressBrandApplied, wordpressBrandApply, wordpressBrandPreview } from "../apps";
import { workspaceRequest, WorkspaceRequestError } from "./agent-workspace";
import { ApiError } from "./common/api-error";
import { json, keepAliveJson, readJson, sameOriginPost } from "./http";

const CONFIG_ERROR = "Local apps are unavailable. Ask your operator to check the host app manager connection (OMA_APP_MANAGER_URL and OMA_APP_MANAGER_API_KEY_FILE).";
const PLAN_ERROR = "This app plan is invalid or expired. Preview the change again.";
const BINDING_ERROR = "Couldn’t verify campaign connections. Removal is blocked until the workspace can be checked.";
const CAMOFOX_PATH = "/apps/camofox";
const CONSOLE_DOMAIN_PATH = "/console/domain";
const HOSTING_PATH = "/console/hosting";
const MAINTENANCE_PATH = "/maintenance";
const maintenanceStatus = z.object({ enabled: z.boolean() });
const MAINTENANCE_ERRORS: Record<number, string> = {
  400: "The host rejected this Maintenance change.",
  404: "This host doesn’t support switching Maintenance here. Update the OMA host runtime or run oma maintenance enable|disable on the host.",
};
const hostingInputMode = z.enum(["local", "direct", "external", "tunnel", "managed-tunnel"]);
const hostingMode = z.enum([...hostingInputMode.options, "public-http"]);
const hostingFields = {
  acmeEmail: z.string().max(254).optional(),
  bindAddress: z.string().max(45).optional(),
  httpPort: z.number().int().min(1).max(65535).optional(),
  trustedProxyIps: z.array(z.string().max(64)).max(32).optional(),
};
const hostingChangeInput = z.strictObject({
  ...hostingFields, mode: hostingInputMode, action: z.enum(["plan", "apply", "resume", "connect"]), consoleUrl: z.string().max(512).optional(),
  provisioningUrl: z.string().max(2048).optional(), installationId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).optional(),
  connectorToken: z.string().min(1).max(16384).regex(/^[A-Za-z0-9_+/=-]+$/).optional(),
  enrollmentToken: z.string().min(1).max(4096).regex(/^[A-Za-z0-9._~+/-]+=*$/).optional(),
}).refine(input => {
  if (input.action === "resume") return input.mode === "managed-tunnel" && Object.keys(input).length === 2;
  if (input.action === "connect") return input.mode === "tunnel" && input.connectorToken !== undefined && Object.keys(input).length === 3;
  if (input.mode === "tunnel") return !!input.consoleUrl && Object.keys(input).length === 3;
  return input.connectorToken === undefined &&
    (input.enrollmentToken === undefined || input.mode === "managed-tunnel" && input.action === "apply") &&
    (input.mode === "managed-tunnel" || input.provisioningUrl === undefined && input.installationId === undefined);
});
const hostingConfirmationInput = z.strictObject({
  action: z.literal("confirm-public-access"), mode: hostingMode.exclude(["local"]), consoleUrl: z.string().min(1).max(512),
});
const hostingStatus = z.object({
  ...hostingFields,
  mode: hostingMode,
  consoleUrl: z.string().max(512).refine(value => {
    const url = URL.parse(value);
    return !!url && ["http:", "https:"].includes(url.protocol) && url.origin === value;
  }),
  managed: z.boolean(), applied: z.boolean(), editable: z.boolean().optional(),
  provisioningUrl: z.string().max(2048).optional(),
  origin: z.string().regex(/^http:\/\/oma-tunnel-origin:(?:80|8093)$/).optional(),
  connectorState: z.enum(["connected", "ready", "disabled", "missing", "starting", "degraded", "unavailable"]).optional(),
  canSwitchFromTunnel: z.literal(true).optional(),
  canResume: z.boolean().optional(),
  publicAccess: z.enum(["unconfirmed", "confirmed", "verified"]).optional(),
  publicVerifiedAt: z.iso.datetime().optional(),
  verificationEnabled: z.boolean().optional(),
  transition: z.object({ state: z.enum(["applying", "pending", "live", "failed"]), message: z.string().max(512).optional() }).optional(),
});
const hostingChange = hostingStatus.extend({ mode: hostingInputMode, appDomains: z.array(z.string().max(253)), dnsRequired: z.boolean(), stopsOwnConnector: z.literal(true).optional() });
const connectorChange = hostingChange.extend({ mode: hostingMode.exclude(["tunnel", "managed-tunnel"]), managed: z.literal(false) });

function withoutHostingDiagnostic<T extends z.infer<typeof hostingStatus>>(status: T): T {
  return status.transition ? { ...status, transition: { state: status.transition.state } } : status;
}

const hostingErrors: Record<number, string> = {
  403: "The host operator or hosting provider does not allow this Hosting change in the Console.",
  404: "This host does not support Hosting settings. Update the OMA host runtime.",
  409: "The host could not change hosting. Check the preview, existing domains, and any operation in progress.",
  422: "Check the Console URL, mode, and required hosting settings.",
};
const connectorErrors = {
  ...hostingErrors,
  409: "The host could not connect the Cloudflare connector. Check status before retrying.",
  422: "Check the connector token and that the current hosting is applied on the OMA host.",
};
// The host emits this fixed sentence only for its typed ownership preflight failure.
const connectorOwnershipConflict = z.object({ error: z.literal("An existing Docker tunnel resource does not match this installation’s connector ownership. Nothing unowned was changed. Use private host recovery to review the old tunnel resources before retrying.") });
class ConnectorOwnershipError extends ApiError {
  constructor() { super(409, "An existing Docker tunnel resource belongs to a different connector. Ask your host operator to review it before retrying."); }
}
const CONSOLE_DOMAIN_ERRORS: Record<number, string> = {
  400: "Enter a Console URL without credentials, a path, a query, or a fragment.",
  403: "The host operator or hosting provider does not allow this Console URL change here.",
  404: "This installation doesn’t support changing the Console URL here. Use the OMA CLI or update the host runtime.",
  409: "The host couldn’t save this URL. It may be in use, overridden by the command environment, or blocked by a running operation.",
  422: "The URL isn’t valid for this installation. Check the URL, hostname, and host ingress settings.",
};
const consoleDomainInput = z.strictObject({ url: z.string().trim().min(1).max(512) });
const consoleDomainStatus = z.object({ url: z.string().max(512).refine((value) => {
  const url = URL.parse(value);
  return !!url && ["http:", "https:"].includes(url.protocol) && url.origin === value;
}), applied: z.boolean(), managed: z.boolean().optional() });
const bridgeMissing = z.object({ error: z.literal("App-manager request not found or expired.") });
const BRIDGE_ERRORS: Record<number, string> = {
  400: "The app manager rejected this request. Refresh Apps and check your settings.",
  404: "This app or operation is no longer available. Refresh Apps and try again.",
  409: "The app or plan has changed, or another operation is in progress. Refresh Apps and preview the change again.",
  422: "The app manager rejected the request. Check the app settings or refresh Apps and try again.",
  429: "The app manager is busy. Try again shortly.",
};
const CONFIG_ERRORS: Record<number, string> = {
  400: "The host rejected these settings. Reload them and try again.",
  404: "This app has no settings here. Check that it is installed and that the host app manager is up to date.",
  409: "The app was replaced or another app operation is in progress. Reload the settings and try again.",
  422: "The app did not accept these settings, so it keeps its previous ones. Check the host, port, encryption and password, then try again.",
  500: "The host could not apply these settings. Ask your operator to check the host app manager history.",
};
const DOMAIN_ERRORS: Record<number, string> = {
  400: "The host rejected this domain change. Check the hostname or refresh the domain list.",
  403: "The host did not allow this domain change. Check whether domain editing is enabled for this Console.",
  404: "Public routes are not available for this app. Check that it is still installed and the host supports domain management.",
  409: "The hostname may already be in use, or another app operation is in progress. Refresh the domain list and try again.",
  422: "The host rejected this domain change. Check the hostname and choose a public route.",
  500: "The host could not complete this domain change. Refresh the domain list and ask your operator to check the host app manager history.",
};
const DOMAIN_CONFIRMATION_ERRORS = {
  ...DOMAIN_ERRORS,
  409: "The alias or its active hosting may have changed, or the app manager is busy. Refresh Domains and check the current public address before confirming again.",
};
const bridgePlan = z.object({ plan_id: appResourceId, steps: z.array(z.string()) });
const bridgeOperation = appOperation.extend({ error_code: z.literal("ORPHANED_DATA").optional().catch(undefined) });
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

async function managerRequest<T>(bridge: Bridge, path: string, schema: z.ZodType<T>, body?: object, options?: {
  errors: Record<number, string>;
  reason?: RegExp;
  timeoutMs?: number;
  connectorSetup?: boolean;
}): Promise<T> {
  const response = await fetch(bridge.origin + path, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${bridge.key}`, Accept: "application/json", ...(body && { "Content-Type": "application/json" }) },
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(options?.timeoutMs ?? 20_000),
  }).catch(() => { throw new ApiError(503, CONFIG_ERROR); });
  if (!response.ok) {
    if (path === CAMOFOX_PATH && response.status === 404) {
      // Older app managers use the same reply for a missing route or absent Camofox controller.
      await readManagerResponse(response, bridgeMissing, 1024);
    } else if (options?.connectorSetup && response.status === 409) {
      if (await readManagerResponse(response, connectorOwnershipConflict, 1024).catch(() => null)) throw new ConnectorOwnershipError();
    } else if (options?.reason && response.status === 422) {
      // The host's app configurator explains a refused setting; show only that checked sentence.
      const reply = await readManagerResponse(response, z.object({ error: z.string().max(400) }), 2048).catch(() => null);
      if (reply && options.reason.test(reply.error)) throw new ApiError(422, reply.error);
    } else void response.body?.cancel().catch(() => {});
    const safe = options?.errors[response.status] ?? BRIDGE_ERRORS[response.status];
    throw safe ? new ApiError(response.status, safe) : new ApiError(503, CONFIG_ERROR);
  }
  return readManagerResponse(response, schema);
}

async function readManagerResponse<T>(response: Response, schema: z.ZodType<T>, maxBytes = 1024 * 1024): Promise<T> {
  const reader = response.body?.getReader();
  if (!reader) throw new ApiError(503, CONFIG_ERROR);
  try {
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      bytes += part.value.byteLength;
      if (bytes > maxBytes) {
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

function publicOperation({ operation_id, status, error, error_code, progress }: z.infer<typeof bridgeOperation>) {
  // Never forward raw host diagnostics. Translate only known failures.
  const receipt = { operation_id, status, ...(progress?.length && { progress }) };
  if (status !== "failed") return receipt;
  if (error_code === "ORPHANED_DATA") {
    return { ...receipt, error: "Existing app data was found without its saved configuration and credentials. Ask your host operator to restore the matching app manager backup before retrying. Do not delete the Docker volumes." };
  }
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
      return { ...receipt, error: "The host app manager could not complete this change. Check the host app manager history for details." };
  }
}

export async function hostingResponse(request: Request, session: () => Promise<{ id: string } | null>) {
  try {
    if (!await session()) return json({ error: "Sign in to manage hosting." }, 401);
    if (new URL(request.url).search) return json({ error: "This endpoint doesn’t take query parameters." }, 422);
    if (request.method === "POST") {
      if (!sameOriginPost(request)) return json({ error: "Change hosting from Settings." }, 403);
      if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
        return json({ error: "Send an application/json request." }, 415);
      }
      const body = await readJson(request, 20 * 1024);
      const confirmation = hostingConfirmationInput.safeParse(body);
      if (confirmation.success) return json(await managerRequest(await appManager(), HOSTING_PATH, hostingStatus, confirmation.data, {
        errors: { ...hostingErrors, 409: "The active Console address or hosting readiness changed. Check status and try again." }, timeoutMs: 30_000,
      }));
      const input = hostingChangeInput.safeParse(body);
      if (!input.success) return json({ error: hostingErrors[422] }, 422);
      if (input.data.connectorToken || input.data.enrollmentToken) {
        const origin = URL.parse(request.headers.get("origin") ?? "");
        if (!origin || origin.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname)) {
          return json({ error: "Use the private loopback Console or the host CLI to enter a tunnel credential." }, 403);
        }
      }
      const host = await appManager();
      if (input.data.action === "connect") {
        // The first connection can pull local Docker images before checking the Cloudflare edge.
        const result = await managerRequest(host, HOSTING_PATH, connectorChange, input.data,
          { errors: connectorErrors, timeoutMs: 180_000, connectorSetup: true });
        return json(withoutHostingDiagnostic(result));
      }
      return json(await managerRequest(host, HOSTING_PATH, hostingChange, input.data, { errors: hostingErrors, timeoutMs: 30_000 }));
    }
    if (request.method !== "GET" && request.method !== "HEAD") return json({ error: "Method not allowed." }, 405);
    const status = await managerRequest(await appManager(), HOSTING_PATH, hostingStatus, undefined, { errors: hostingErrors });
    return json(status.mode === "local" && status.connectorState ? withoutHostingDiagnostic(status) : status);
  } catch (error) {
    if (error instanceof ConnectorOwnershipError) return json({ code: "CONNECTOR_OWNERSHIP_CONFLICT", error: error.detail }, 409);
    if (error instanceof ApiError && error.status !== 503) return json({ error: error.detail }, error.status);
    return json({ error: "Hosting settings are unavailable. Check that the OMA host app manager is running." }, 503);
  }
}

/** Whether the Maintenance agent receives incidents; null when the host can’t say. */
export async function readMaintenance(): Promise<{ enabled: boolean } | null> {
  try { return await managerRequest(await appManager(), MAINTENANCE_PATH, maintenanceStatus, undefined, { errors: MAINTENANCE_ERRORS, timeoutMs: 5_000 }); }
  catch { return null; }
}

export async function maintenanceResponse(request: Request, session: () => Promise<{ id: string } | null>) {
  try {
    if (!await session()) return json({ error: "Sign in to manage Maintenance." }, 401);
    if (new URL(request.url).search) return json({ error: "This endpoint doesn’t take query parameters." }, 422);
    if (request.method === "POST") {
      if (!sameOriginPost(request)) return json({ error: "Change Maintenance from Incidents." }, 403);
      if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
        return json({ error: "Send an application/json request." }, 415);
      }
      const input = z.strictObject({ enabled: z.boolean() }).safeParse(await readJson(request, 256));
      if (!input.success) return json({ error: "Choose whether Maintenance is enabled." }, 422);
      return json(await managerRequest(await appManager(), MAINTENANCE_PATH, maintenanceStatus, input.data, { errors: MAINTENANCE_ERRORS }));
    }
    if (request.method !== "GET" && request.method !== "HEAD") return json({ error: "Method not allowed." }, 405);
    return json(await managerRequest(await appManager(), MAINTENANCE_PATH, maintenanceStatus, undefined, { errors: MAINTENANCE_ERRORS }));
  } catch (error) {
    if (error instanceof ApiError && error.status !== 503) return json({ error: error.detail }, error.status);
    return json({ error: "Maintenance settings are unavailable. Check that the OMA host app manager is running." }, 503);
  }
}

export async function consoleDomainResponse(request: Request, session: () => Promise<{ id: string } | null>) {
  try {
    if (!await session()) return json({ error: "Sign in to manage the Console URL." }, 401);
    if (new URL(request.url).search) return json({ error: "This endpoint doesn’t take query parameters." }, 422);
    if (request.method === "POST") {
      if (!sameOriginPost(request)) return json({ error: "Change the Console URL from Settings." }, 403);
      if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
        return json({ error: "Send an application/json request." }, 415);
      }
      const input = consoleDomainInput.safeParse(await readJson(request, 1024));
      if (!input.success) return json({ error: "Enter a Console URL." }, 422);
      return json(await managerRequest(await appManager(), CONSOLE_DOMAIN_PATH, consoleDomainStatus, input.data, { errors: CONSOLE_DOMAIN_ERRORS }));
    }
    if (request.method !== "GET" && request.method !== "HEAD") return json({ error: "Method not allowed." }, 405);
    return json(await managerRequest(await appManager(), CONSOLE_DOMAIN_PATH, consoleDomainStatus, undefined, { errors: CONSOLE_DOMAIN_ERRORS }));
  } catch (error) {
    if (error instanceof ApiError) return json({ error: error.status === 503
      ? "Console URL settings are unavailable. Check that the OMA host app manager is running." : error.detail }, error.status);
    return json({ error: "Couldn’t manage the Console URL. Try again or contact your operator." }, 503);
  }
}

/** The workspace brand, previewed or applied to the OMA-managed WordPress site by oma-agent. */
async function wordpressBrand(request: Request) {
  const path = "/workspace/apps/wordpress/brand";
  const failure = (error: unknown) => error instanceof WorkspaceRequestError
    ? json({ error: error.message }, [404, 409, 422, 429].includes(error.status) ? error.status : 503)
    : appsFailure(error);
  try {
    if (request.method !== "POST") {
      const preview = wordpressBrandPreview.safeParse(await workspaceRequest(path));
      return preview.success ? json(preview.data) : json({ error: "The agent workspace returned an invalid brand preview." }, 503);
    }
    if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
      return json({ error: "Send an application/json request." }, 415);
    }
    const change = wordpressBrandApply.safeParse(await readJson(request, 1024));
    if (!change.success) return json({ error: "Choose the WordPress deployment to update." }, 422);
    // Rebuilding the theme can take minutes; keep the response alive through proxies.
    return keepAliveJson(async () => {
      try {
        const applied = wordpressBrandApplied.safeParse(await workspaceRequest(path, change.data, "POST"));
        return applied.success ? json(applied.data) : json({ error: "The agent workspace returned an invalid result." }, 503);
      } catch (error) {
        return failure(error);
      }
    }, APPS_FAILURE);
  } catch (error) {
    if (error instanceof WorkspaceRequestError) return failure(error);
    throw error;
  }
}

const APPS_FAILURE = "Couldn’t manage local apps. Try again or contact your operator.";

function appsFailure(error: unknown) {
  if (error instanceof ApiError) return json({ error: error.detail }, error.status);
  return json({ error: APPS_FAILURE }, 503);
}

/** A host change that may take minutes: the same JSON answer, kept alive through proxies while it runs. */
function slowManagerChange(work: () => Promise<unknown>) {
  return keepAliveJson(async () => {
    try {
      return json(await work());
    } catch (error) {
      return appsFailure(error);
    }
  }, APPS_FAILURE);
}

export async function appsResponse(request: Request, path: string[], session: () => Promise<{ id: string } | null>) {
  try {
    const user = await session();
    if (!user) return json({ error: "Sign in to manage local apps." }, 401);
    const url = new URL(request.url);
    if (!originAllowed(request, url)) return json({ error: "Manage local apps from the Console." }, 403);
    if (url.search) return json({ error: "This Apps API does not take query parameters." }, 422);
    const [route, operationId] = path;
    const { method } = request;
    if (path.length === 2 && operationId === "config" && ["GET", "HEAD", "POST"].includes(method)) {
      if (!appId.safeParse(route).success) return json({ error: "Invalid catalog app ID." }, 422);
      const configPath = `/apps/${route}/config`;
      if (method !== "POST") return json(await managerRequest(await appManager(), configPath, appConfig, undefined, { errors: CONFIG_ERRORS }));
      if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
        return json({ error: "Send an application/json request." }, 415);
      }
      const change = appConfigChange.safeParse(await readJson(request, 32 * 1024));
      if (!change.success) return json({ error: "Check the settings: each value must be at most 512 characters, on one line." }, 422);
      // The host signs in to the app, saves the settings and reads them back; allow it to finish.
      return slowManagerChange(async () => managerRequest(await appManager(), configPath, appConfig, change.data, {
        errors: CONFIG_ERRORS, timeoutMs: 155_000, reason: /^The app did not accept these settings, so it keeps its previous ones\. [\w .,:;'()/@<>=+-]{1,300}$/,
      }));
    }
    if (path.length === 2 && route === "wordpress" && operationId === "brand" && ["GET", "HEAD", "POST"].includes(method)) {
      return await wordpressBrand(request);
    }
    if (path.length === 2 && operationId === "domains" && ["GET", "HEAD", "POST"].includes(method)) {
      if (!appId.safeParse(route).success) return json({ error: "Invalid catalog app ID." }, 422);
      const domainPath = `/apps/${route}/domains`;
      if (method !== "POST") return json(await managerRequest(await appManager(), domainPath, appDomains, undefined, { errors: DOMAIN_ERRORS }));
      if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
        return json({ error: "Send an application/json request." }, 415);
      }
      const change = appDomainChange.safeParse(await readJson(request, 1024));
      if (!change.success) return json({ error: "Choose a public route and enter a DNS hostname without a scheme, port, path, or wildcard." }, 422);
      // Only alias edits can apply or restore routes; a receipt is a metadata write.
      const confirmation = change.data.action === "confirm-public-access";
      if (confirmation) {
        return json(await managerRequest(await appManager(), domainPath, appDomains, change.data, { errors: DOMAIN_CONFIRMATION_ERRORS }));
      }
      return slowManagerChange(async () => managerRequest(await appManager(), domainPath, appDomains, change.data,
        { errors: DOMAIN_ERRORS, timeoutMs: 125_000 }));
    }
    if (request.method === "GET" || request.method === "HEAD") {
      if (!path.length) return json(await managerRequest(await appManager(), "/apps", appInventory));
      if (route === "camofox" && path.length === 1) {
        try { return json(await managerRequest(await appManager(), CAMOFOX_PATH, camofoxStatus)); }
        catch (error) {
          if (error instanceof ApiError && error.status === 404) {
            return json({ code: CAMOFOX_MANAGEMENT_UNSUPPORTED, error: CAMOFOX_MANAGEMENT_GUIDANCE }, 404);
          }
          throw error;
        }
      }
      if (route === "operations" && path.length === 2 && appResourceId.safeParse(operationId).success) {
        const operation = await managerRequest(await appManager(), `/apps/operations/${operationId}`, bridgeOperation);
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
        if (!parsed.success) return json({ error: "Invalid app action, target or settings." }, 422);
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
    return appsFailure(error);
  }
}
