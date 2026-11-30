import { z } from "zod";

export const appId = z.string().regex(/^[a-z][a-z0-9-]{1,30}$/);
export const appResourceId = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
export const campaignId = z.string().max(64).regex(/^[a-z0-9]+(?:[-_][a-z0-9]+|__[a-z0-9]+)*$/);
export const DEPLOYMENT_NAME_MAX = 80;
export const deploymentName = z.string().regex(/^[^\p{Cc}\p{Cf}]+$/u).trim().min(1).max(DEPLOYMENT_NAME_MAX);
const settingName = z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/);
const appSetting = z.object({
  name: settingName,
  required: z.boolean(),
  description: z.string().optional(),
  default: z.string().optional(),
  secret: z.boolean().optional(),
}).transform(({ default: value, ...setting }) => ({ ...setting, default: setting.secret ? undefined : value }));

/** App links are presentation-only. Never expose embedded credentials or access tokens. */
function appUrl(value: string | null) {
  const url = value && URL.parse(value);
  return url && ["http:", "https:"].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash
    ? url.href : null;
}

export const appInventory = z.object({
  instance_id: z.string().nullable(),
  initialized: z.boolean(),
  apps: z.array(z.object({
    app_id: appId,
    name: z.string(),
    description: z.string(),
    version: z.string(),
    installable: z.boolean(),
    settings: z.array(appSetting),
    deployment: z.object({
      deployment_id: appResourceId,
      deployment_name: z.string(),
      version: z.string(),
      state: z.string(),
      url: z.string().nullable().transform(appUrl),
    }).nullable(),
  })),
});

const target = { app_id: appId, deployment_id: appResourceId };
const installSettings = z.record(settingName, z.string().max(4096).regex(/^[^\p{Cc}]*$/u))
  .refine((values) => Object.keys(values).length <= 32);
export const appPlanRequest = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("init") }),
  z.strictObject({ action: z.literal("install"), app_id: appId, settings: installSettings.optional() }),
  z.strictObject({ action: z.enum(["start", "stop", "restart", "remove"]), ...target }),
  z.strictObject({ action: z.literal("rename"), ...target, deployment_name: deploymentName }),
]);
const stepStatus = z.enum(["running", "succeeded", "failed"]);
export const camofoxStatus = z.object({ enabled: z.boolean(), running: z.boolean(), healthy: z.boolean() });
export type CamofoxStatus = z.infer<typeof camofoxStatus>;
const camofoxPlan = z.strictObject({ action: z.literal("camofox"), enabled: z.boolean() });
export const hostPlanRequest = z.union([appPlanRequest, camofoxPlan]);
const appProgress = z.union([
  z.object({ stage: z.enum(["pausing_agents", "syncing_agent_profiles", "resuming_agents"]), status: stepStatus }),
  z.object({ stage: z.enum(["pulling_images", "starting_app", "stopping_app"]), status: stepStatus, app_id: z.literal("camofox") }),
]);
export const appOperation = z.object({
  operation_id: appResourceId,
  status: z.enum(["queued", "running", "succeeded", "failed"]),
  error: z.string().optional(),
  progress: z.array(z.unknown()).transform((steps) => steps.slice(-64).flatMap((step) => {
    const parsed = appProgress.safeParse(step);
    return parsed.success ? [parsed.data] : [];
  })).optional(),
});
export type AppInventory = z.infer<typeof appInventory>;
export type LocalApp = AppInventory["apps"][number];
export type AppPlanRequest = z.infer<typeof appPlanRequest>;
export type AppAction = AppPlanRequest["action"];
export type AppOperation = z.infer<typeof appOperation>;
