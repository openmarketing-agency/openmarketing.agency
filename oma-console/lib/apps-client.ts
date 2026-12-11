import { appConfig, type AppConfigChange, appDomains, CAMOFOX_MANAGEMENT_UNSUPPORTED, camofoxStatus, type AppDomainChange, type AppInventory, type AppOperation, type CamofoxStatus, type hostPlanRequest, type LocalApp, wordpressBrandApplied, wordpressBrandPreview } from "./apps";
import { KeepAliveCutError, unwrapKeepAlive } from "./keepalive";

export type AppPreview = { plan_id: string; steps: string[] };
type Campaign = { id: string; name: string };
type DomainApp = Pick<LocalApp, "app_id">;

export class AppsApiError extends Error {
  constructor(message: string, readonly campaigns?: Campaign[], readonly status?: number, readonly code?: string) { super(message); }
}

async function request<T>(path: string, body?: object, signal?: AbortSignal): Promise<T> {
  const sent = await fetch(`/api/apps${path}`, {
    method: body ? "POST" : "GET",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
    mode: "same-origin",
    redirect: "error",
    signal,
  });
  // Slow host changes are kept alive through proxies and carry their JSON answer as the last streamed line.
  const response = await unwrapKeepAlive(sent).catch((error) => {
    throw error instanceof KeepAliveCutError ? new AppsApiError(error.message) : error;
  });
  const payload = await response.json();
  if (!response.ok) throw new AppsApiError(payload.error ?? "Local apps are unavailable.", payload.campaigns, response.status, payload.code);
  return payload;
}

async function requestDomains(app: DomainApp, change?: AppDomainChange, signal?: AbortSignal) {
  return appDomains.parse(await request<unknown>(`/${encodeURIComponent(app.app_id)}/domains`, change, signal));
}

async function requestConfig(app: DomainApp, change?: AppConfigChange, signal?: AbortSignal) {
  return appConfig.parse(await request<unknown>(`/${encodeURIComponent(app.app_id)}/config`, change, signal));
}

export const appsClient = {
  config: (app: DomainApp, signal?: AbortSignal) => requestConfig(app, undefined, signal),
  changeConfig: (app: DomainApp, change: AppConfigChange) => requestConfig(app, change),
  inventory: (signal?: AbortSignal) => request<AppInventory>("", undefined, signal),
  preview: (action: import("zod").infer<typeof hostPlanRequest>, signal?: AbortSignal) => request<AppPreview>("/plan", action, signal),
  execute: (plan_id: string) => request<AppOperation>("/operations", { plan_id }),
  status: (id: string, signal: AbortSignal) => request<AppOperation>(`/operations/${encodeURIComponent(id)}`, undefined, signal),
  domains: (app: DomainApp, signal?: AbortSignal) => requestDomains(app, undefined, signal),
  changeDomain: (app: DomainApp, change: AppDomainChange) => requestDomains(app, change),
  wordpressBrand: async (signal?: AbortSignal) => wordpressBrandPreview.parse(await request<unknown>("/wordpress/brand", undefined, signal)),
  applyWordPressBrand: async (deploymentId: string) =>
    wordpressBrandApplied.parse(await request<unknown>("/wordpress/brand", { deploymentId })),
  async camofox(signal?: AbortSignal): Promise<CamofoxStatus | null> {
    try { return camofoxStatus.parse(await request<unknown>("/camofox", undefined, signal)); }
    catch (error) {
      if (error instanceof AppsApiError && error.status === 404 && error.code === CAMOFOX_MANAGEMENT_UNSUPPORTED) return null;
      throw error;
    }
  },
};

export function appsError(error: unknown, fallback: string) {
  return error instanceof AppsApiError ? error.message : fallback;
}
