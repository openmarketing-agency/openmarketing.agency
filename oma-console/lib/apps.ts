import { z } from "zod";

export const appId = z.string().regex(/^[a-z][a-z0-9-]{1,30}$/);
export const appResourceId = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
export const campaignId = z.string().max(64).regex(/^[a-z0-9]+(?:[-_][a-z0-9]+|__[a-z0-9]+)*$/);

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
    configurable: z.boolean().optional(),
    deployment: z.object({
      deployment_id: appResourceId,
      version: z.string(),
      state: z.string(),
      url: z.string().nullable().transform(appUrl),
    }).nullable(),
  })),
});

const target = { app_id: appId, deployment_id: appResourceId };
const routeName = z.string().regex(/^[a-z][a-z0-9-]*$/);
const hostname = z.string().max(253).regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i);
const domainRevision = z.string().regex(/^[a-f0-9]{64}$/);
const aliasAccess = z.object({
  host: hostname,
  url: z.string().max(270),
  revision: domainRevision,
  confirmed_at: z.iso.datetime().optional(),
  verified_at: z.iso.datetime().optional(),
  verification_enabled: z.boolean().optional(),
}).refine(({ host, url }) => {
  const parsed = URL.parse(url);
  return !!parsed && ["http:", "https:"].includes(parsed.protocol) && parsed.hostname === host && parsed.origin === url;
});
const domainRoute = z.object({
  name: routeName,
  host: hostname,
  domains: z.array(hostname),
  public_access: z.array(aliasAccess).optional(),
}).refine(({ domains, public_access }) => !public_access || public_access.every(({ host }) => domains.includes(host)));
export const appDomains = z.object({ routes: z.array(domainRoute), editable: z.boolean().optional() });
export type AppDomains = z.infer<typeof appDomains>;
const domainFields = {
  route: routeName,
  host: z.string().max(254).transform((host) => host.replace(/\.$/, "")).pipe(hostname.toLowerCase()),
};
export const appDomainChange = z.discriminatedUnion("action", [
  z.strictObject({ action: z.enum(["add", "remove"]), ...domainFields }),
  z.strictObject({ action: z.literal("confirm-public-access"), ...domainFields, revision: domainRevision }),
]);
export type AppDomainChange = z.input<typeof appDomainChange>;

const configName = z.string().regex(/^[A-Z][A-Z0-9_]{0,47}$/);
/** Operator app settings. A password field reports only whether it is set; its value never leaves the host. */
export const appConfig = z.object({
  deployment_id: appResourceId.nullable(),
  fields: z.array(z.object({
    name: configName,
    label: z.string().max(80),
    type: z.enum(["text", "password", "number", "email", "boolean", "select"]),
    options: z.array(z.string().max(64)).optional(),
    default: z.string().max(512).optional(),
    required: z.boolean(),
    help: z.string().max(300).optional(),
    group: z.string().max(40).optional(),
    set: z.boolean(),
    value: z.string().max(512).optional(),
  }).transform((field) => field.type === "password" ? { ...field, value: undefined } : field)).max(32),
  last_config: z.object({ ok: z.boolean(), at: z.string(), by: z.string().max(80).optional() }).nullable(),
});
export type AppConfig = z.infer<typeof appConfig>;
export const appConfigChange = z.strictObject({
  deployment_id: appResourceId,
  values: z.record(configName, z.string().max(512).regex(/^[^\p{Cc}]*$/u).nullable())
    .refine((values) => Object.keys(values).length <= 32),
});
export type AppConfigChange = z.infer<typeof appConfigChange>;

const installSettings = z.record(settingName, z.string().max(4096).regex(/^[^\p{Cc}]*$/u))
  .refine((values) => Object.keys(values).length <= 32);
export const appPlanRequest = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("init") }),
  z.strictObject({ action: z.literal("install"), app_id: appId, settings: installSettings.optional() }),
  z.strictObject({ action: z.enum(["start", "stop", "restart", "remove"]), ...target }),
]);
const stepStatus = z.enum(["running", "succeeded", "failed"]);
export const CAMOFOX_MANAGEMENT_UNSUPPORTED = "camofox_management_unsupported";
export const CAMOFOX_MANAGEMENT_GUIDANCE = "Manage Camofox from the Console on a supported native OMA installation.";
export const camofoxStatus = z.object({ enabled: z.boolean(), running: z.boolean(), healthy: z.boolean() });
export type CamofoxStatus = z.infer<typeof camofoxStatus>;
const camofoxPlan = z.strictObject({ action: z.literal("camofox"), enabled: z.boolean() });
export const hostPlanRequest = z.union([appPlanRequest, camofoxPlan]);
const appProgress = z.union([
  z.object({ stage: z.enum(["checking_host", "preparing_runtime", "creating_network", "loading_catalog", "checking_ingress", "checking_capacity", "pausing_agents", "syncing_agent_profiles", "resuming_agents"]), status: stepStatus }),
  z.object({ stage: z.enum(["configuring_app", "pulling_images", "starting_app", "setting_up_app", "verifying_app", "stopping_app", "restarting_app"]), status: stepStatus, app_id: appId }),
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
export type AppProgress = z.infer<typeof appProgress>;

const brandColorRole = z.enum(["base", "contrast", "highlight", "primary_tint", "primary", "muted", "surface", "border"]);
const hexColor = z.string().regex(/^#[0-9A-F]{6}$/);
const brandFont = z.object({ name: z.string().max(64), generic: z.string().max(16) });
/** What applying the workspace brand would set on the OMA-managed WordPress site. */
export const wordpressBrandPreview = z.object({
  brand: z.object({
    name: z.string().max(80),
    tagline: z.string().max(160).optional(),
    summary: z.string().max(400).optional(),
    website_url: z.string().max(2048).optional(),
    newsletter_url: z.string().max(2048).optional(),
    colors: z.record(brandColorRole, hexColor).optional(),
    fonts: z.object({ body: brandFont.optional(), heading: brandFont.optional() }).optional(),
  }),
  logo: z.string().max(3 * 1024 * 1024).regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/).nullable(),
  icon: z.boolean(),
  warnings: z.array(z.string().max(300)).max(20),
  deployment: z.object({ deploymentId: z.string().max(128), state: z.string().max(32), url: z.string().max(2048).nullable() }).nullable(),
});
export type WordPressBrandPreview = z.infer<typeof wordpressBrandPreview>;
export const wordpressBrandApply = z.strictObject({ deploymentId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) });
export const wordpressBrandApplied = z.object({ status: z.literal("applied"), url: z.string().max(2048).nullable() });
