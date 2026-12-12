/** Validates and transports console requests to oma-agent's private workspace API. */

import { readFileSync } from "node:fs";
import { request } from "node:http";
import { request as httpsRequest } from "node:https";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
// Relative: the owner bootstrap compiles this file for plain Node, without the `@/` alias.
import { catalogError, modelCatalog, takesApiKey, type ModelCatalog } from "../model-catalog";

import { unconnectedTools } from "../campaign-tools-view";

export const workspaceId = z.string().max(64).regex(/^[a-z0-9]+(?:[-_][a-z0-9]+|__[a-z0-9]+)*$/);
const revision = z.string().regex(/^[a-f0-9]{64}$/);
export const campaignMode = z.enum(["approve", "control", "yolo"]);
/** In approve mode, whether replies wait for review or go out once saved. */
export const replyApproval = z.enum(["approve", "auto"]);
/** A CAPTCHA the publisher can't clear: show its live tab in Approvals (ask), or wait until the other listings are done (skip). */
export const captchaHandling = z.enum(["ask", "skip"]);
const publicationCampaignId = z.string().max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
export const publicationId = z.string().regex(/^[a-f0-9]{32}$/);
export const publicationRevision = z.number().int().positive();
export const publicationScheduleVersion = z.number().int().nonnegative();
export const publicationScheduleTimestamp = z.iso.datetime({ offset: true });
const publicationAccount = z.object({
  id: z.string(), name: z.string().optional(), handle: z.string().optional(), avatar_url: z.string().optional(),
});
const targetCount = z.number().int().nonnegative().optional();
/** Counts on the post a reply answers, as the platform showed them when the agent read it. */
const targetStats = z.object({ score: targetCount, comments: targetCount, shares: targetCount, views: targetCount });
export const nativeCampaignPublication = z.object({
  id: publicationId, revision: publicationRevision,
  status: z.enum(["pending_approval", "approved", "publishing", "published", "failed"]),
  platform: z.string(), kind: z.enum(["post", "reply", "directory-listing", "product-launch", "pull-request"]),
  directory_terms_url: z.literal("https://shapelessai.com/ai-tools/terms").optional(),
  directory_state: z.enum(["prepared", "submitting", "awaiting-verification", "verifying", "ready-to-publish",
    "publishing-listing", "queued", "live",
    "blocked", "failed", "unknown"]).optional(),
  directory_detail: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/).optional(),
  directory_sent_at: z.iso.datetime({ offset: true }).optional(),
  directory_next_check_at: z.iso.datetime({ offset: true }).optional(),
  // A product launch's page and day, kept once the launch board scheduled it.
  launch_url: z.string().optional(), launch_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  account: publicationAccount.optional(),
  account_options: z.array(publicationAccount).optional(),
  account_choice: z.enum(["only", "brand", "choose", "chosen"]).optional(),
  delivery_waits: z.number().int().positive().optional(), wait_reason: z.string().nullish(),
  directory_captcha: z.string().optional(),
  person_step: z.object({ kind: z.literal("captcha"), url: z.string(), reason: z.string(), asked_at: z.string(),
    done_at: z.string().optional(), done_by: z.string().optional() }).optional(),
  content: z.object({ text: z.string(), title: z.string().optional(), media: z.array(z.object({
    asset_id: z.string(), kind: z.enum(["image", "video", "document"]), url: z.string().optional(), alt_text: z.string().optional(),
    preview: z.object({ name: z.string(), version: z.number().int().positive(), file: z.string() }).optional(),
  })).optional() }),
  target: z.object({ id: z.string(), url: z.string().optional(), name: z.string().optional(), author_name: z.string().optional(),
    author_handle: z.string().optional(), author_avatar_url: z.string().optional(), text: z.string().optional(),
    // What the reply answers, and where: kept as plain strings, so a type a newer oma-agent adds never hides the draft.
    type: z.string().optional(), title: z.string().optional(), community: z.string().optional(), posted_at: z.string().optional(),
    stats: targetStats.optional(),
    parent: z.object({ id: z.string().optional(), url: z.string().optional(), title: z.string().optional(),
      author_name: z.string().optional(), author_handle: z.string().optional(), text: z.string().optional(),
      posted_at: z.string().optional(), stats: targetStats.optional() }).optional() }).optional(),
  target_type: z.string().optional(), rationale: z.string().optional(), checks: z.array(z.string()).optional(),
  author: z.string().optional(),
  approval: z.object({ revision: publicationRevision, source: z.enum(["human", "automatic"]), by: z.string().nullable(), at: z.string() }).nullable(),
  result: z.object({ provider_id: z.string(), url: z.string().optional(), published_at: z.string() })
    .or(z.object({ error: z.string(), next_step: z.enum(["manual", "wait_for_message", "revise", "reconnect", "already_listed",
      "needs_input", "account_password", "paid_only", "sign_in_only", "site_broken", "captcha_only"]).optional(), questions: z.array(z.string()).optional() }))
    .nullable(),
  task_id: z.string().nullable(), created_at: z.string(), updated_at: z.string(),
  scheduled_at: publicationScheduleTimestamp.nullish(), schedule_version: publicationScheduleVersion.optional(),
  schedule_editable: z.boolean().optional(), scheduled_hold: z.boolean().optional(), can_post_now: z.boolean().optional(),
});
const publicationsPage = z.object({
  campaign_id: publicationCampaignId, mode: campaignMode, publications: z.array(nativeCampaignPublication), next_cursor: z.number().int().positive().nullable(),
});
export type CampaignPublication = z.infer<typeof nativeCampaignPublication>;
const strings = z.array(z.string());
const stringMap = z.record(z.string(), z.string());
const record = z.object({ id: workspaceId, name: z.string(), description: z.string() });
const discovery = z.object({
  label: z.string(), status: z.enum(["not_checked", "not_found", "verified"]),
  url: z.string(), feedUrl: z.string(), signupUrl: z.string(),
});
const documentId = z.string().regex(/^[a-f0-9]{16}$/);
const logoId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const assetId = z.string().regex(/^[a-f0-9]{32}$/);
const assetMediaType = z.enum([
  "image/png", "image/jpeg", "image/webp", "image/gif", "image/avif", "image/svg+xml",
  "font/woff", "font/woff2", "font/ttf", "font/otf", "application/octet-stream",
]);
const brandAsset = z.object({
  id: assetId, category: z.enum(["screenshots", "logos", "fonts", "illustrations", "icons", "backgrounds", "images"]),
  label: z.string(), file: z.string(), sourceUrl: z.string(), mediaType: assetMediaType,
});
export type BrandAsset = z.infer<typeof brandAsset>;
const document = z.object({ id: documentId, title: z.string(), path: z.string() });
const brand = record.extend({
  revision, knowledge: z.string(), knowledgeFile: z.string().optional(), knowledgeRevision: revision.optional(),
  palette: stringMap, logos: stringMap, assets: z.record(z.string(), strings),
  assetFiles: z.array(brandAsset).optional(),
  channels: z.array(discovery).optional(),
  launches: z.array(discovery).optional(),
  signals: z.array(z.object({
    label: z.string(), status: z.enum(["observed", "not_checked", "not_detected"]), signal: z.string(), evidence: z.string().optional(),
  })).optional(),
  repositories: z.array(z.object({ label: z.string(), url: z.string(), commit: z.string(), notes: z.string().optional() })).optional(),
  competitors: z.array(z.object({ id: workspaceId.optional(), label: z.string(), url: z.string(), sources: strings, report: z.string().optional() })).optional(),
  designSource: z.string().optional(),
  internalDocumentation: z.object({ index: z.string(), mode: z.enum(["summarized", "mirrored"]) }).optional(),
  documents: z.array(document).max(64).optional(),
});
const playbook = record.extend({ revision, brandId: z.string(), strategy: z.string() });
export type CampaignMode = z.infer<typeof campaignMode>;
const campaignConfiguration = z.object({
  revision, provider: z.string(), modelId: z.string(), baseUrl: z.string(),
  hasModelKey: z.boolean(), mode: campaignMode.optional(), replies: replyApproval.optional(),
  captchas: captchaHandling.optional(),
});
// Composio prefixes some digit-led toolkit slugs, such as _1password, with an underscore.
const toolkitSlug = z.string().regex(/^(?=[a-z0-9]|_[0-9])[a-z0-9_-]{1,128}$/);
// Integrations with a Composio toolkit are connected in Composio; the others need a custom MCP endpoint.
const campaignIntegration = z.object({ id: workspaceId, name: z.string(), slug: toolkitSlug.nullable() });

const campaign = record.extend({
  playbookId: z.string(), version: z.string(), orchestrator: z.string(), agentIds: strings,
  goals: strings, plans: strings, board: z.string(),
  /** The plan's short flow, as the team lead saved it; read with `readSavedPlanFlow`, which refuses a malformed one. */
  flow: z.unknown().optional(),
  /** What the team lead learned running the campaign: its `learnings.md`, as Markdown. */
  learnings: z.string().optional(),
  /** The team lead's revisions, newest first: when, why, and the goals and plan each one replaced. */
  planChanges: z.array(z.object({ at: z.string(), reason: z.string(), goals: strings, plans: strings })).optional(),
  integrationConfigInvalid: z.boolean().optional(),
  requiredIntegrations: z.array(campaignIntegration).optional(),
  integrationCategories: strings.optional(),

  installationState: z.string().optional(), model: z.string().optional(),
  lifecycleState: z.string().optional(), mode: campaignMode.optional(),
  configuration: campaignConfiguration.optional(),
});
const savedAgentJob = z.object({
  name: z.string(), schedule: z.string(), timezone: z.string().optional(), repeat: z.number().int().positive().optional(),
});
const agent = record.extend({
  campaignId: z.string(), toolsets: strings, skills: strings.optional(), model: z.string().optional(),
  revision: revision.optional(), jobs: z.array(savedAgentJob.extend({ id: z.string().optional() })),
});
const reasoningEffort = z.enum(["", "none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"]);
const standaloneSelection = z.object({
  provider: z.string(), modelId: z.string(), baseUrl: z.string(), reasoningEffort: reasoningEffort.default(""),
});
const standaloneModels = z.object({
  revision, default: standaloneSelection, maintenance: standaloneSelection,
  // The default agent's Composio MCP server. Older VMs omit these fields.
  composioUrl: z.string().default(""), hasComposioKey: z.boolean().default(false),
});
export type StandaloneModels = z.infer<typeof standaloneModels>;
export type StandaloneModelResult = { models?: StandaloneModels; error?: string };

/** This installation's Hermes providers and models; undefined when the agent predates the catalog.
 *  `refresh` has the agent rediscover models live instead of serving its cache. */
export async function loadModelCatalog(refresh = false): Promise<ModelCatalog | undefined> {
  try {
    const path = "/workspace/agents/model-catalog" + (refresh ? "?refresh=1" : "");
    const parsed = modelCatalog.safeParse(await workspaceRequest(path));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

const inventory = z.object({
  brands: z.array(brand), playbooks: z.array(playbook), campaigns: z.array(campaign), agents: z.array(agent),
  skipped: z.number().int().nonnegative(),
  standaloneModels: standaloneModels.optional(),
});

export type AgentWorkspace = z.infer<typeof inventory>;
export type SavedBrand = z.infer<typeof brand>;
const documentBody = z.object({ content: z.string() });
const brandDocument = document.extend(documentBody.shape);
const logoResponse = z.object({
  mediaType: z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"]),
  content: z.base64().max(360_000),
});
const assetResponse = z.object({
  filename: z.string().min(1).max(512), mediaType: assetMediaType,
  content: z.base64().max(4 * Math.ceil(10 * 1024 * 1024 / 3)),
});
export type SavedBrandDocument = z.infer<typeof brandDocument>;
export type WorkspaceEdit = "brands" | "playbooks" | "brand-knowledge";
export type SavedPlaybook = z.infer<typeof playbook>;
export type CampaignConfiguration = z.infer<typeof campaignConfiguration>;
export type SavedCampaign = z.infer<typeof campaign>;
export type RequiredIntegration = NonNullable<SavedCampaign["requiredIntegrations"]>[number];

export type SavedAgent = z.infer<typeof agent>;

export const brandUpdate = z.object({
  revision,
  name: z.string().trim().min(1).max(120),
  description: z.string().max(4000),
  knowledge_base: z.string().max(48_000).optional(),
});
export const knowledgeUpdate = z.object({ revision, knowledge_base: z.string().max(48_000) });
export const playbookUpdate = z.object({ revision, strategy: z.string().max(48_000) });
const scheduleJobId = z.string().regex(/\S/).refine((id) => id.isWellFormed());
export const campaignJobUpdate = z.strictObject({
  jobId: scheduleJobId, revision, schedule: z.string().max(1000).regex(/\S/),
  timezone: z.string().max(128).regex(/\S/).nullable(), repeat: z.number().int().positive().nullable(),
});
const savedCampaignJob = z.object({ revision, job: savedAgentJob.extend({ id: scheduleJobId }) });

export class WorkspaceRequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const unavailable = () => new WorkspaceRequestError(503, "Couldn’t reach the agent workspace. Check that oma-agent is running.");

export function workspaceConfigured() {
  return Boolean(process.env.OMA_WORKSPACE_URL?.trim() || process.env.OMA_WORKSPACE_SOCKET);
}

export function externalMcpAdminHeaders(): Record<string, string> {
  const path = process.env.OMA_EXTERNAL_MCP_ADMIN_KEY_FILE;
  const url = URL.parse(process.env.OMA_WORKSPACE_URL?.trim() ?? "");
  // The native supervisor opts in only when Console reaches the host over Docker's macOS bridge.
  const dockerBridge = process.env.OMA_WORKSPACE_DOCKER_BRIDGE === "1" && url?.hostname === "host.docker.internal";
  if (!path || url?.protocol !== "http:" || (url.hostname !== "127.0.0.1" && !dockerBridge)
    || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new WorkspaceRequestError(501, "External MCP registration requires a protected native Workspace.");
  }
  let key: string;
  try { key = readFileSync(path, "utf8"); }
  catch { throw new WorkspaceRequestError(503, "The protected External MCP registry is unavailable."); }
  if (!/^[a-f0-9]{64}$/.test(key)) throw unavailable();
  return { "X-OMA-External-MCP-Admin": key };
}

function workspaceTransport() {
  const raw = process.env.OMA_WORKSPACE_URL?.trim();
  if (!raw) {
    // Compatibility for explicitly configured older agent deployments, never a fallback from HTTP.
    const socketPath = process.env.OMA_WORKSPACE_SOCKET;
    if (!socketPath) throw unavailable();
    return { send: request, address: { socketPath }, authorization: {} };
  }
  let token: string | undefined;
  try {
    const file = process.env.OMA_WORKSPACE_API_KEY_FILE;
    token = file ? readFileSync(file, "utf8").trim() : process.env.OMA_WORKSPACE_API_KEY?.trim();
  } catch { throw unavailable(); }
  const url = URL.parse(raw);
  if (!token || !/^[a-f0-9]{64}$/.test(token) || !url || !["http:", "https:"].includes(url.protocol)
    || url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw unavailable();
  return {
    send: url.protocol === "https:" ? httpsRequest : request,
    address: { hostname: url.hostname.replace(/^\[|\]$/g, ""), port: url.port, protocol: url.protocol },
    authorization: { Authorization: `Bearer ${token}` },
  };
}

/** Send a JSON request and pass each newline-delimited JSON event the workspace streams back to `onEvent`. */
export async function workspaceStream(path: string, body: object, onEvent: (event: unknown) => void, timeout = 110_000): Promise<void> {
  const { send, address, authorization } = workspaceTransport();
  const payload = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = send({
      ...address, path, method: "POST", signal: AbortSignal.timeout(timeout),
      headers: { ...authorization, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) },
    }, (response) => {
      const status = response.statusCode ?? 503;
      let buffered = "";
      let size = 0;
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => {
        size += chunk.length;
        if (size > 4 * 1024 * 1024) {
          reject(unavailable());
          req.destroy();
          return;
        }
        buffered += chunk;
        if (status !== 200) return;
        const lines = buffered.split("\n");
        buffered = lines.pop() ?? "";
        try {
          for (const line of lines) if (line.trim()) onEvent(JSON.parse(line));
        } catch (error) {
          // An error event and the response end can arrive together. Settle before closing the socket.
          reject(error instanceof WorkspaceRequestError ? error : unavailable());
          req.destroy();
        }
      });
      response.on("error", () => reject(unavailable()));
      response.on("end", () => {
        if (status === 200) {
          try {
            if (buffered.trim()) onEvent(JSON.parse(buffered));
            resolve();
          } catch (error) {
            reject(error instanceof WorkspaceRequestError ? error : unavailable());
          }
          return;
        }
        const parsed = z.object({ message: z.string() }).safeParse((() => { try { return JSON.parse(buffered); } catch { return null; } })());
        reject(new WorkspaceRequestError(status, parsed.success ? parsed.data.message : "The agent workspace request failed."));
      });
    });
    req.on("error", (error) => reject(error instanceof WorkspaceRequestError ? error : unavailable()));
    req.end(payload);
  });
}

export async function workspaceRequest(
  path: string, body?: object, method = body ? "PUT" : "GET", headers?: Record<string, string>,
): Promise<unknown> {
  // Applying a brand rebuilds the WordPress theme and imports its logo through the host app manager.
  const timeout = path === "/workspace/apps/wordpress/brand" && method === "POST" ? 320_000
    : path.endsWith("/deploy") ? 130_000 : method === "POST" || path.endsWith("/lifecycle") ? 70_000
    : path === "/workspace/agents/model-catalog?refresh=1" ? 60_000
    : path.endsWith("/tool-connections") || path === "/workspace/agents/model-catalog" ? 25_000 : 6_000;
  return exchange(path, method, timeout, body && { type: "application/json", content: JSON.stringify(body) }, headers);
}

/** PUT raw bytes, such as one part of a big chat file, with the time a POST gets; the reply reads as `workspaceRequest`'s. */
export async function workspaceUpload(path: string, content: Uint8Array): Promise<unknown> {
  return exchange(path, "PUT", 70_000, { type: "application/octet-stream", content });
}

/** Send one request and parse its JSON reply; any status but 200 or 202 rejects with the reply's message. */
function exchange(
  path: string, method: string, timeout: number, body?: { type: string; content: string | Uint8Array }, headers?: Record<string, string>,
): Promise<unknown> {
  const { send, address, authorization } = workspaceTransport();
  return new Promise((resolve, reject) => {
    const req = send({
      ...address, path, method,
      signal: AbortSignal.timeout(timeout),
      headers: { ...headers, ...authorization, ...(body && { "Content-Type": body.type, "Content-Length": Buffer.byteLength(body.content) }) },
    }, (response) => {
      const chunks: Buffer[] = [];
      let size = 0;
      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > 16 * 1024 * 1024) {
          req.destroy(unavailable());
          return;
        }
        chunks.push(chunk);
      });
      response.on("error", () => reject(unavailable()));
      response.on("end", () => {
        try {
          const result: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          const status = response.statusCode ?? 503;
          if (status === 200 || status === 202) {
            resolve(result);
            return;
          }
          const parsed = z.object({ message: z.string() }).safeParse(result);
          reject(new WorkspaceRequestError(status, parsed.success ? parsed.data.message : "The agent workspace request failed."));
        } catch {
          reject(unavailable());
        }
      });
    });
    req.on("error", () => reject(unavailable()));
    req.end(body?.content);
  });
}

/** Read uncached workspace data when the console is connected to an agent. */
export async function loadAgentWorkspace(): Promise<{ records?: AgentWorkspace; error?: string }> {
  if (!workspaceConfigured()) return {};
  try {
    const result = inventory.safeParse(await workspaceRequest("/workspace"));
    return result.success ? { records: result.data } : { error: "The agent workspace returned invalid records." };
  } catch (error) {
    if (error instanceof WorkspaceRequestError) return { error: error.message };
    throw error;
  }
}

const campaignKanban = z.discriminatedUnion("state", [
  z.object({ state: z.literal("ready"), counts: z.record(z.string(), z.number().int().nonnegative()) }),
  z.object({ state: z.enum(["unconfigured", "missing", "ambiguous", "unavailable"]) }),
]);

export type CampaignKanbanStatus = z.infer<typeof campaignKanban>;

/** Read task counts using the campaign’s current saved board, independently of the workspace inventory. */
export async function readCampaignKanbanStatus(campaign: Pick<SavedCampaign, "id" | "board">): Promise<CampaignKanbanStatus> {
  if (!campaign.board.trim()) return { state: "unconfigured" };
  if (!workspaceId.safeParse(campaign.id).success) return { state: "unavailable" };
  try {
    const result = campaignKanban.safeParse(await workspaceRequest("/workspace/campaigns/" + campaign.id + "/kanban"));
    return result.success ? result.data : { state: "unavailable" };
  } catch (error) {
    if (error instanceof WorkspaceRequestError) return { state: "unavailable" };
    throw error;
  }
}

export async function loadBrandDocument(id: string, docId: string) {
  if (!workspaceId.safeParse(id).success || !documentId.safeParse(docId).success) {
    return { error: "This brand document was not found.", status: 404 };
  }
  try {
    const parsed = brandDocument.safeParse(await workspaceRequest("/workspace/brands/" + id + "/documents/" + docId));
    return parsed.success ? { document: parsed.data } : { error: "The agent workspace returned an invalid document.", status: 502 };
  } catch (error) {
    if (error instanceof WorkspaceRequestError) return { error: error.message, status: error.status };
    throw error;
  }
}

export async function loadAgentProfile(id: string) {
  if (!workspaceId.safeParse(id).success) return { error: "This agent profile was not found." };
  try {
    const parsed = documentBody.safeParse(await workspaceRequest("/workspace/agents/" + id + "/profile"));
    return parsed.success ? { profile: parsed.data } : { error: "The agent workspace returned an invalid profile." };
  } catch (error) {
    if (error instanceof WorkspaceRequestError) return error.status === 404 ? {} : { error: error.message };
    throw error;
  }
}

export async function loadBrandLogo(id: string, logo: string) {
  if (!workspaceId.safeParse(id).success || !logoId.safeParse(logo).success) return;
  try {
    const parsed = logoResponse.safeParse(await workspaceRequest("/workspace/brands/" + id + "/logos/" + logo));
    return parsed.success ? parsed.data : undefined;
  } catch (error) {
    if (error instanceof WorkspaceRequestError && [404, 422].includes(error.status)) return;
    throw error;
  }
}

export async function loadBrandAsset(id: string, asset: string) {
  if (!workspaceId.safeParse(id).success || !assetId.safeParse(asset).success) return;
  try {
    const parsed = assetResponse.safeParse(await workspaceRequest("/workspace/brands/" + id + "/assets/" + asset));
    if (!parsed.success) throw new WorkspaceRequestError(502, "The agent workspace returned an invalid asset.");
    return parsed.data;
  } catch (error) {
    if (error instanceof WorkspaceRequestError && error.status === 404) return;
    throw error;
  }
}

export async function saveWorkspaceRecord(collection: WorkspaceEdit, id: string, update: object) {
  if (!workspaceId.safeParse(id).success) throw new WorkspaceRequestError(404, "This workspace record was not found.");
  const path = collection === "brand-knowledge" ? "brands/" + id + "/knowledge" : collection + "/" + id;
  await workspaceRequest("/workspace/" + path, update);
}

const requiredModelBaseUrl = z.string().max(2048).refine((value) => {
  const url = URL.parse(value);
  return url?.protocol === "https:" && !url.username && !url.password && !/[?#\s\\]/.test(value);
});
const modelBaseUrl = z.union([z.literal(""), requiredModelBaseUrl]);
const keyValue = z.string().max(4096).regex(/^[\x20-\x7e]*$/);
const modelProvider = z.string().trim().max(80).regex(/^(?:[A-Za-z0-9_.-]+(?:[:@][A-Za-z0-9_.-]+)?)?$/);
const modelIdentifier = z.string().trim().max(200).regex(/^[^\s$]*$/);

const standaloneModelUpdate = z.object({
  revision,
  provider: modelProvider.transform((value) => value.toLowerCase()).refine(Boolean),
  modelId: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}$/),
  // Named providers default to their standard endpoint; custom endpoints need one.
  baseUrl: modelBaseUrl.default(""),
  modelKey: keyValue.transform((value) => value.trim()).default(""),
  reasoningEffort,
  composioUrl: modelBaseUrl.default(""),
  composioKey: keyValue.transform((value) => value.trim()).default(""),
  /** Hosted installs whose gateway keys have no Composio prefix name the header; the setup form never sends it. */
  composioHeader: z.enum(["x-api-key", "x-consumer-api-key"]).optional(),
}).refine((value) => value.provider !== "custom" || Boolean(value.baseUrl), { path: ["baseUrl"] });
const standaloneIds = ["default", "maintenance"] as const;
/** Composio project keys (ak_) authenticate with x-api-key and consumer keys (ck_) with x-consumer-api-key. */
function composioHeader(key: string) {
  return key.startsWith("ak_") ? "x-api-key" : key.startsWith("ck_") ? "x-consumer-api-key" : undefined;
}
const standaloneRevisions = z.object({ revisions: z.object({ default: revision, maintenance: revision }) });
const agentSync = z.object({ id: z.enum(standaloneIds), revision });

/** Validate a model update without touching the agents; an error is always the owner's input to fix. */
export function checkStandaloneModel(input: unknown, { requireKey = false } = {}):
  { update: z.infer<typeof standaloneModelUpdate>; error?: undefined } | { update?: undefined; error: string } {
  const parsed = standaloneModelUpdate.safeParse(input);
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0];
    return { error: field === "baseUrl" ? "Enter a valid HTTPS provider base URL."
      : field === "composioUrl" ? "Enter your Composio MCP URL. Use HTTPS without a query string."
      : "Check the provider, model ID, reasoning effort, and API keys." };
  }
  const { composioHeader: namedHeader, ...update } = parsed.data;
  // Hosted bootstrap always sends an API-key provider; Console checks sign-in providers against the catalog.
  if (requireKey && !update.modelKey) return { error: "Enter your provider API key to set up both agents." };
  if (update.composioKey && !update.composioUrl) return { error: "Enter the Composio MCP URL with its API key." };
  const header = update.composioKey ? namedHeader ?? composioHeader(update.composioKey) : undefined;
  if (update.composioKey && !header) return { error: "Enter a Composio API key that starts with ak_ or ck_." };
  return { update: { ...update, ...(header ? { composioHeader: header } : {}) } };
}

/** Save the shared model, pass the key only to the two sync calls, and confirm both profiles. */
export async function saveStandaloneModel(input: unknown, options: { requireKey?: boolean } = {}): Promise<StandaloneModelResult> {
  const checked = checkStandaloneModel(input);
  if (!checked.update) return { error: checked.error };
  const catalog = await loadModelCatalog();
  const invalid = catalogError(catalog, checked.update.provider, checked.update.modelKey);
  if (invalid) return { error: invalid };
  if (options.requireKey && !checked.update.modelKey && takesApiKey(catalog, checked.update.provider)) {
    return { error: "Enter your provider API key to set up both agents." };
  }
  const { modelKey, composioKey, composioUrl, composioHeader: header, ...settings } = checked.update;
  try {
    const { revisions } = standaloneRevisions.parse(await workspaceRequest("/workspace/agents/model", {
      ...settings, ...(composioUrl ? { composioUrl } : {}),
      ...(modelKey ? { setModelKey: true } : {}), ...(header ? { setComposioKey: header } : {}),
    }, "POST"));
    for (const id of standaloneIds) {
      // Only the default agent gets the Composio MCP server and its key.
      const env = {
        ...(modelKey ? { HERMES_MODEL_API_KEY: modelKey } : {}),
        ...(composioKey && id === "default" ? { COMPOSIO_API_KEY: composioKey } : {}),
      };
      const result = agentSync.parse(await workspaceRequest("/workspace/agents/" + id + "/sync", {
        revision: revisions[id],
        ...(Object.keys(env).length ? { env } : {}),
      }, "POST"));
      if (result.id !== id) {
        throw new WorkspaceRequestError(502, "Couldn’t confirm both agent syncs. Reload their settings and retry.");
      }
    }
    const workspace = await loadAgentWorkspace();
    const models = workspace.records?.standaloneModels;
    const { provider, modelId, baseUrl, reasoningEffort } = settings;
    if (!models || (composioUrl && models.composioUrl !== composioUrl) || standaloneIds.some((id) =>
      models[id].provider !== provider || models[id].modelId !== modelId || models[id].baseUrl !== baseUrl
      || models[id].reasoningEffort !== reasoningEffort)) {
      return { models, error: "Couldn’t confirm the saved settings on both agents. Reload their settings and retry." };
    }
    return { models };
  } catch (error) {
    const { records } = await loadAgentWorkspace();
    return {
      models: records?.standaloneModels,
      error: error instanceof WorkspaceRequestError ? error.message
        : "Couldn’t confirm both agent syncs. Reload their settings and retry.",
    };
  }
}

const campaignUpdate = z.object({
  revision,
  provider: modelProvider,
  modelId: modelIdentifier,
  baseUrl: modelBaseUrl,
  modelKey: keyValue.transform((value) => value.trim()),
}).refine((input) =>
  // Named providers take their key without a base URL; custom endpoints need one.
  (!(input.provider || input.baseUrl || input.modelKey) || input.modelId)
  && (input.provider.toLowerCase() !== "custom" || input.baseUrl)
  && (!input.modelKey || input.baseUrl || input.provider),
);

export type CampaignConfigurationResult = {

  staged?: boolean;
  configuration?: CampaignConfiguration;
  error?: string;
  synced?: boolean;
  deployed?: boolean;
  state?: "paused" | "pausing" | "resumed";
};

const pendingCampaignEdits = new Map<string, Promise<void>>();

async function withCampaignEdit<T>(id: string, edit: () => Promise<T>) {
  const before = pendingCampaignEdits.get(id) ?? Promise.resolve();
  let release!: () => void;
  const complete = new Promise<void>((resolve) => { release = resolve; });
  const queued = before.then(() => complete);
  pendingCampaignEdits.set(id, queued);
  await before;
  try {
    return await edit();
  } finally {
    release();
    if (pendingCampaignEdits.get(id) === queued) pendingCampaignEdits.delete(id);
  }
}

async function editableCampaign(id: string, expectedRevision?: string) {
  if (!workspaceId.safeParse(id).success) throw new WorkspaceRequestError(404, "Campaign not found.");
  const workspace = await loadAgentWorkspace();
  if (workspace.error) throw new WorkspaceRequestError(503, workspace.error);
  const campaign = workspace.records?.campaigns.find((item) => item.id === id);
  if (!campaign?.configuration) throw new WorkspaceRequestError(404, "Campaign settings were not found.");
  if (expectedRevision && campaign.configuration.revision !== expectedRevision) {
    throw new WorkspaceRequestError(409, "This campaign changed. Reload it and try again.");
  }
  return { campaign, configuration: campaign.configuration, agents: workspace.records?.agents ?? [] };
}

const connectionId = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/);
const localIdentity = z.object({ instance_id: connectionId, app_id: workspaceId, deployment_id: connectionId });
const integrationBinding = z.discriminatedUnion("source", [
  localIdentity.extend({ source: z.literal("oma-managed") }),
  z.object({ source: z.literal("composio") }),
  z.object({ source: z.literal("external-mcp"), endpoint_id: connectionId }),
]);
export type IntegrationBinding = z.infer<typeof integrationBinding>;
const deployment = localIdentity.extend({
  state: z.string(),
  url: z.string().nullish().transform((value) => {
    if (!value) return value;
    const url = URL.parse(value);
    return url && ["http:", "https:"].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash ? value : null;
  }),
});
const toolIntegration = z.object({
  id: workspaceId, name: z.string(), composio: toolkitSlug.nullable(), local: z.boolean(),
  binding: integrationBinding.nullable(), deployments: z.array(deployment), local_status: z.string().nullish(),
  external_endpoints: z.array(z.object({ id: connectionId, name: z.string() })), applied: z.boolean(),
  explicit: z.boolean().optional(), effective_source: z.enum(["oma-managed", "composio", "external-mcp"]).nullish(),
  composio_status: z.string().optional(),
  // Instant toolkits run on the Composio balance; they don't need a connected account.
  composio_instant: z.boolean().optional(),
  // False when Composio has no managed sign-in for the toolkit and OMA no local app: it needs the person's own credentials.
  connectable: z.boolean().optional(),
}).transform((row) => row.id === "wordpress" && row.name.toLowerCase() === "wordpress" ? { ...row, name: "WordPress" } : row);
export type ToolIntegration = z.infer<typeof toolIntegration>;
const toolConnections = z.object({
  configured: z.boolean(), connections: z.record(toolkitSlug, z.boolean().nullable()),
  instant: z.record(toolkitSlug, z.boolean()).optional(),
  revision: revision.optional(),
  // Old Agents included undeclared recommendations; do not render them or treat them as required for start.
  integrations: z.preprocess(
    (rows) => Array.isArray(rows)
      ? rows.filter((row: unknown) => !(row && typeof row === "object" && "suggested" in row && row.suggested === true))
      : rows,
    z.array(toolIntegration).optional(),
  ),
});
export type CampaignToolConnections = z.infer<typeof toolConnections>;

/** Read saved source and per-source readiness; older agents return only the Composio check. */
export async function readCampaignToolConnections(id: string): Promise<CampaignToolConnections> {
  if (!workspaceId.safeParse(id).success) throw new WorkspaceRequestError(404, "Campaign not found.");
  return parseCampaignToolConnections(await workspaceRequest(`/workspace/campaigns/${id}/tool-connections`));
}

/**
 * Refresh source status and let the agent save eligible connection defaults. The agent reuses a recent Composio answer;
 * `fresh` asks Composio again, for Check again and coming back from signing in.
 */
export async function refreshCampaignToolConnections(id: string, fresh = false): Promise<CampaignToolConnections> {
  if (!workspaceId.safeParse(id).success) throw new WorkspaceRequestError(404, "Campaign not found.");
  try {
    return parseCampaignToolConnections(await workspaceRequest(`/workspace/campaigns/${id}/tool-connections`, fresh ? { fresh } : {}, "POST"));
  } catch (error) {
    // An agent from before the cache always asks Composio, and turns down the fresh flag.
    if (fresh && error instanceof WorkspaceRequestError && error.status === 422) return refreshCampaignToolConnections(id);
    if (error instanceof WorkspaceRequestError &&
        (error.status === 405 || (error.status === 404 && error.message === "Unknown workspace request."))) {
      return readCampaignToolConnections(id);
    }
    throw error;
  }
}

function parseCampaignToolConnections(value: unknown): CampaignToolConnections {
  const result = toolConnections.safeParse(value);
  if (!result.success) throw new WorkspaceRequestError(502, "The agent workspace returned invalid tool connections.");
  return result.data;
}

/**
 * Check saved connections before a start or resume. Every tool the campaign keeps must be connected; a tool the person
 * doesn't want is removed from the campaign instead.
 */
async function campaignToolReadiness(campaign: SavedCampaign, start: boolean): Promise<{ error?: string }> {
  if (!start) return {};
  let tools: CampaignToolConnections | undefined;
  try {
    tools = await readCampaignToolConnections(campaign.id);
  } catch (error) {
    // Older agents may not implement this read or may fail it when Composio is unavailable.
    if (!(error instanceof WorkspaceRequestError)) throw error;
  }
  const selected = tools?.integrations;
  if (!selected || !tools) return { error: "Couldn’t verify the campaign’s tool connections. Open the campaign and try again." };
  for (const { name, binding, deployments, local_status, composio, composio_instant, external_endpoints } of selected) {
    if (binding?.source === "oma-managed" && !deployments.some((deployment) =>
      deployment.instance_id === binding.instance_id && deployment.app_id === binding.app_id
      && deployment.deployment_id === binding.deployment_id && deployment.state === "running" && deployment.url
      && (!local_status || ["ready", "running", "connected"].includes(local_status)))) {
      return { error: `${name}: Start or reconnect the saved local deployment in Tools before starting the campaign.` };
    }
    if (binding?.source === "composio" && (!composio || !tools.configured
      || (tools.connections[composio] !== true && !composio_instant))) {
      return { error: `${name}: Check the saved Composio connection in Tools before starting the campaign.` };
    }
    if (binding?.source === "external-mcp" && !external_endpoints.some(({ id }) => id === binding.endpoint_id)) {
      return { error: `${name}: Select an approved external endpoint in Tools before starting the campaign.` };
    }
  }
  const missing = unconnectedTools(tools);
  if (!missing.length) return {};
  const names = new Intl.ListFormat("en-GB", { type: "conjunction" }).format(missing.map(({ name }) => name));
  return {
    error: `Connect ${names} before starting, or remove ${missing.length === 1 ? "it" : "them"} from the campaign’s tools.`,
  };
}

const catalogTool = z.object({
  id: workspaceId, slug: toolkitSlug.nullable(), name: z.string(), instant: z.boolean().default(false),
  local: z.boolean().optional(),
  // Older agents don't report it; treat their tools as connectable.
  connectable: z.boolean().default(true),
  logo: z.string().nullish().transform((value) => {
    const url = URL.parse(value ?? "");
    return url?.protocol === "https:" && !url.username && !url.password ? url.href : null;
  }),
});
export type CatalogTool = z.infer<typeof catalogTool>;
const catalogSearch = z.object({ results: z.array(catalogTool).max(100), total: z.number().int().nonnegative() });
export type CatalogSearch = z.infer<typeof catalogSearch>;

/** Search the agent's integration catalog: Composio toolkits (with Composio Instant support marked) and OMA's local apps. */
export async function searchCampaignIntegrations(query: string, instantOnly = false): Promise<CatalogSearch> {
  const params = new URLSearchParams({ q: query.trim().slice(0, 100), limit: "40", ...(instantOnly ? { instant: "1" } : {}) });
  const result = catalogSearch.safeParse(await workspaceRequest(`/workspace/campaign-integrations?${params}`));
  if (!result.success) throw new WorkspaceRequestError(502, "The agent workspace returned an invalid tool catalog.");
  return result.data;
}

const campaignIntegrationsUpdate = z.strictObject({
  revision, integration_id: workspaceId, action: z.enum(["add", "remove"]),
});

/** Add a Composio toolkit to the campaign's tools, or remove a tool and its saved source. */
export async function updateCampaignIntegrations(id: string, input: unknown): Promise<CampaignConfigurationResult> {
  const parsed = campaignIntegrationsUpdate.safeParse(input);
  if (!workspaceId.safeParse(id).success || !parsed.success) {
    throw new WorkspaceRequestError(422, "Reload the campaign and choose a tool to add or remove.");
  }
  return withCampaignEdit(id, async () => {
    try {
      z.object({ revision }).parse(await workspaceRequest(`/workspace/campaigns/${id}/integrations`, parsed.data, "POST"));
      return { staged: true };
    } catch (error) {
      const status = error instanceof WorkspaceRequestError ? error.status : 502;
      const message = status === 409 || status === 422
        ? (error as WorkspaceRequestError).message
        : [404, 405, 501].includes(status) ? "Update oma-agent to add or remove campaign tools."
        : "Couldn’t confirm the tool change. Refresh before retrying.";
      throw new WorkspaceRequestError(status, message);
    }
  });
}

const integrationConnectionUpdate = z.strictObject({
  revision, integration_id: workspaceId, binding: integrationBinding.nullable(),
});

/** Stage the desired connection only. The agent verifies the target and the expected revision. */
export async function saveCampaignIntegrationConnection(id: string, input: unknown): Promise<CampaignConfigurationResult> {
  const parsed = integrationConnectionUpdate.safeParse(input);
  if (!workspaceId.safeParse(id).success || !parsed.success) {
    throw new WorkspaceRequestError(422, "Choose a valid source and check the connection fields.");
  }
  return withCampaignEdit(id, async () => {
    try {
      const binding = parsed.data.binding;
      const admin = binding?.source === "external-mcp" && /^workspace_[a-f0-9]{32}$/.test(binding.endpoint_id)
        ? externalMcpAdminHeaders() : undefined;
      z.object({ revision }).parse(await workspaceRequest(`/workspace/campaigns/${id}/integration-connection`, parsed.data, "POST", admin));
      return { staged: true };
    } catch (error) {
      // Show approved operator guidance, not raw upstream error bodies.
      const status = error instanceof WorkspaceRequestError ? error.status : 502;
      if (status === 422 && error instanceof WorkspaceRequestError && parsed.data.binding?.source === "oma-managed"
        && parsed.data.binding.app_id === "ghost" && error.message === "Open Ghost Admin and complete owner setup before retrying Connect.") {
        throw new WorkspaceRequestError(status, error.message);
      }
      const message = status === 409 ? "This campaign changed. Reload it and try again."
        : status === 429 ? "Another connection check is running. Try again in a moment."
        : [404, 405, 501].includes(status) ? "This connection couldn’t be found or is no longer supported. Refresh the list and retry."
        : [400, 401, 403, 412, 422].includes(status) ? "Couldn’t verify the selected connection. Check its setup and status, then retry."
        : "Couldn’t confirm the connection change. Refresh before retrying.";
      throw new WorkspaceRequestError(status, message);
    }
  });
}


async function syncStoppedCampaign(id: string, campaignRevision: string) {
  return campaignConfiguration.parse(await workspaceRequest(
    `/workspace/campaigns/${id}/sync`, { revision: campaignRevision }, "POST",
  ));
}

async function syncCampaignRecord(
  id: string, expectedRevision: string, write?: (revision: string) => Promise<string>, expectedMode?: CampaignMode,
): Promise<CampaignConfigurationResult & { configuration: CampaignConfiguration }> {
  const { campaign, configuration } = await editableCampaign(id, expectedRevision);
  const stopped = await pauseCampaignForSync(id, campaign.lifecycleState, configuration.revision);
  let synced: CampaignConfiguration;
  try {
    const latest = write ? await write(stopped.revision) : stopped.revision;
    synced = await syncStoppedCampaign(id, latest);
    if (expectedMode && synced.mode !== expectedMode) throw new Error("Unexpected synced mode");
  } catch {
    throw new WorkspaceRequestError(502, stopped.resume
      ? "Campaign stopped. The changes could not be confirmed. Review them and retry syncing before resuming."
      : "Couldn’t confirm the campaign changes. Review the saved record and retry syncing.");
  }
  if (stopped.resume) {
    return { configuration: { ...synced, revision: await resumeCampaignAfterSync(id, synced.revision) },
      synced: true, state: "resumed" as const };
  }
  return campaign.installationState === "" || campaign.installationState === "draft"
    ? { configuration: synced, staged: true }
    : { configuration: synced, synced: true, state: "paused" as const };
}

/** Save publishing mode and sync its revision without passing credentials. */
export async function saveCampaignMode(id: string, input: unknown) {
  const parsed = z.object({
    revision, mode: campaignMode, replies: replyApproval.optional(), captchas: captchaHandling.optional(),
  }).safeParse(input);
  if (!workspaceId.safeParse(id).success || !parsed.success) {
    throw new WorkspaceRequestError(422, "Choose an available campaign mode.");
  }
  return withCampaignEdit(id, async () => {
    await syncCampaignRecord(id, parsed.data.revision, async (currentRevision) => {
      const saved = campaignConfiguration.parse(await workspaceRequest("/workspace/campaigns/" + id + "/mode", {
        mode: parsed.data.mode, revision: currentRevision, ...(parsed.data.replies && { replies: parsed.data.replies }),
        ...(parsed.data.captchas && { captchas: parsed.data.captchas }),
      }));
      if (saved.mode !== parsed.data.mode || (parsed.data.replies && saved.replies !== parsed.data.replies)
        || (parsed.data.captchas && saved.captchas !== parsed.data.captchas)) {
        throw new Error("Unexpected saved mode");
      }
      return saved.revision;
    }, parsed.data.mode);
    return parsed.data.mode;
  });
}

const campaignPlan = z.object({
  revision,
  name: z.string().trim().min(1).max(120),
  description: z.string().max(4000),
  goals: z.array(z.string().trim().min(1).max(2000)).max(32),
  plans: z.array(z.string().trim().min(1).max(2000)).max(32),
});

export async function saveCampaignPlan(id: string, input: unknown): Promise<CampaignConfigurationResult> {
  const parsed = campaignPlan.safeParse(input);
  if (!workspaceId.safeParse(id).success || !parsed.success) {
    throw new WorkspaceRequestError(422, "Check the plan fields. Use up to 32 goals and 32 steps.");
  }
  return withCampaignEdit(id, () => syncCampaignRecord(id, parsed.data.revision, async (currentRevision) => {
    const saved = z.object({ revision }).parse(await workspaceRequest("/workspace/campaigns/" + id + "/plan", {
      ...parsed.data, revision: currentRevision,
    }));
    return saved.revision;
  }));
}

const campaignLifecycle = z.object({
  id: workspaceId, state: z.enum(["paused", "pausing", "resumed"]), revision,
});

export async function setCampaignLifecycle(id: string, state: "paused" | "resumed", expectedRevision?: string) {
  if (!workspaceId.safeParse(id).success) throw new WorkspaceRequestError(404, "Campaign not found.");
  const result = campaignLifecycle.safeParse(await workspaceRequest("/workspace/campaigns/" + id + "/lifecycle", {
    state, ...(expectedRevision ? { revision: expectedRevision } : {}),
  }));
  if (!result.success || result.data.id !== id) {
    throw new WorkspaceRequestError(502, "Couldn’t confirm the campaign state. Reload its status before retrying.");
  }
  return result.data;
}

async function pauseCampaignForSync(id: string, state: string | undefined, currentRevision: string) {
  if (state !== "resumed" && state !== "pausing") return { revision: currentRevision, resume: false };
  const deadline = Date.now() + 25_000;
  let lifecycle = await setCampaignLifecycle(id, "paused", currentRevision);
  while (lifecycle.state === "pausing" && Date.now() < deadline) {
    await delay(400);
    lifecycle = await setCampaignLifecycle(id, "paused", lifecycle.revision);
  }
  if (lifecycle.state !== "paused") {
    throw new WorkspaceRequestError(409, "The campaign is still stopping. Wait until it is stopped and retry.");
  }
  return { revision: lifecycle.revision, resume: state === "resumed" };
}

async function resumeCampaignAfterSync(id: string, currentRevision: string) {
  let lifecycle;
  try {
    lifecycle = await setCampaignLifecycle(id, "resumed", currentRevision);
  } catch {
    throw new WorkspaceRequestError(502, "Campaign synced, but restarting could not be confirmed. Reload its status.");
  }
  if (lifecycle.state !== "resumed") {
    throw new WorkspaceRequestError(412, "Campaign synced and is still stopped. Check the saved campaign settings before restarting.");
  }
  return lifecycle.revision;
}

/** Save draft job edits for first start, or sync installed jobs while the campaign is stopped. */
export async function saveCampaignJobSchedule(id: string, agentId: string, update: z.infer<typeof campaignJobUpdate>):
  Promise<z.infer<typeof savedCampaignJob> & { outcome?: "staged" | "paused" | "resumed" }> {
  return withCampaignEdit(id, async () => {
    const { campaign, configuration, agents } = await editableCampaign(id);
    const { jobId, ...schedule } = update;
    const agent = agents.find((item) => item.id === agentId && item.campaignId === id);
    if (!agent || !campaign.agentIds.includes(agentId) || agentId === `${id}__analyst`) {
      throw new WorkspaceRequestError(404, "This campaign job was not found.");
    }
    if (!agent.revision) throw new WorkspaceRequestError(412, "Update the agent runtime to edit saved schedules.");
    if (agent.revision !== update.revision) {
      throw new WorkspaceRequestError(409, "This agent’s schedules changed. Close and reopen the editor to load the latest schedule.");
    }
    const job = agent.jobs.find((item) => item.id === jobId);
    if (!job) throw new WorkspaceRequestError(404, "This campaign job was not found.");
    if (job.schedule === schedule.schedule && (job.timezone ?? null) === schedule.timezone && (job.repeat ?? null) === schedule.repeat) {
      return { revision: agent.revision, job: { ...job, id: jobId } };
    }
    if (campaign.installationState === "installing" || campaign.installationState === "incomplete") {
      throw new WorkspaceRequestError(412, "Wait for the campaign to finish setup before editing schedules.");
    }

    const state = campaign.lifecycleState || (campaign.installationState === "installed" ? "resumed" : "paused");
    const installed = campaign.installationState === "installed" || state === "resumed" || state === "pausing";
    const stopped = await pauseCampaignForSync(id, state, configuration.revision);
    let saved: z.infer<typeof savedCampaignJob>;
    try {
      const path = `/workspace/campaigns/${id}/jobs/${agentId}/${encodeURIComponent(jobId)}`;
      saved = savedCampaignJob.parse(await workspaceRequest(path, schedule, "PATCH"));
      if (saved.job.id !== jobId) throw new WorkspaceRequestError(503, "The agent returned a different scheduled job.");
    } catch (error) {
      if (!stopped.resume) throw error;
      if (error instanceof WorkspaceRequestError && [400, 404, 409, 412, 413, 415, 422].includes(error.status)) {
        throw new WorkspaceRequestError(error.status, `${error.message} The campaign remains paused.`);
      }
      throw new WorkspaceRequestError(502, "The campaign is paused. Couldn’t confirm the schedule was saved. Review the schedule before resuming.");
    }
    if (!installed) return { ...saved, outcome: "staged" as const };

    let synced: CampaignConfiguration;
    try {
      synced = await syncStoppedCampaign(id, stopped.revision);
    } catch {
      throw new WorkspaceRequestError(502, "Schedule saved, but campaign sync failed. The campaign is paused. Retry syncing from Agents before resuming.");
    }
    if (!stopped.resume) return { ...saved, outcome: "paused" as const };
    await resumeCampaignAfterSync(id, synced.revision);
    return { ...saved, outcome: "resumed" as const };
  });
}

/** Save the campaign’s model settings, then sync the YAML and the campaign’s keys. */
export async function saveCampaignConfiguration(
  id: string, input: unknown, start = false,
): Promise<CampaignConfigurationResult> {
  if (!workspaceId.safeParse(id).success) return { error: "Campaign not found." };
  return withCampaignEdit(id, () => applyCampaignConfiguration(id, input, { start }));
}

async function applyCampaignConfiguration(
  id: string, input: unknown,
  { start = false }: { start?: boolean } = {},
): Promise<CampaignConfigurationResult> {
  const parsed = campaignUpdate.safeParse(input);
  if (!workspaceId.safeParse(id).success || !parsed.success) {
    return { error: "Check the model fields and use HTTPS for the model base URL." };
  }
  const { modelKey, ...settings } = parsed.data;
  // A base URL without a provider is a custom endpoint; check every other choice against the agent's catalog.
  if (settings.provider && settings.provider !== "litellm-proxy") {
    const invalid = catalogError(await loadModelCatalog(), settings.provider, modelKey);
    if (invalid) return { error: invalid };
  }
  const workspace = await loadAgentWorkspace();
  if (workspace.error) return { error: workspace.error };
  const campaign = workspace.records?.campaigns.find((item) => item.id === id);
  const current = campaign?.configuration;
  if (!campaign || !current) return { error: "Couldn’t load this campaign’s settings. Check that oma-agent is running." };
  if (current.revision !== settings.revision) return { error: "This campaign changed. Reload its settings and try again." };

  const install = start && campaign.installationState !== "installed";
  if (start && campaign.lifecycleState === "resumed") {
    return { configuration: current, state: "resumed" };
  }
  if (campaign.integrationConfigInvalid) {
    return { error: "Use a list of unique campaign integration IDs such as discord or facebook in config.yaml." };
  }
  const { error: toolsError } = await campaignToolReadiness(campaign, start);
  if (toolsError) return { error: toolsError };
  const path = "/workspace/campaigns/" + id;
  let stopped;
  try {
    stopped = await pauseCampaignForSync(id, campaign?.lifecycleState, settings.revision);
  } catch (error) {
    return { error: error instanceof WorkspaceRequestError ? error.message : "Couldn’t stop the campaign before syncing." };
  }
  let saved: CampaignConfiguration;
  try {
    saved = campaignConfiguration.parse(await workspaceRequest(path + "/config", {
      ...settings, revision: stopped.revision, setModelKey: Boolean(modelKey),
    }));
  } catch (error) {
    const message = error instanceof WorkspaceRequestError && [404, 409, 422].includes(error.status)
      ? error.message : "Couldn’t save the campaign settings. Check that oma-agent is running.";
    return stopped.resume
      ? { configuration: { ...current, revision: stopped.revision }, error: "Campaign stopped. " + message }
      : { error: message };
  }
  const env = modelKey ? { HERMES_MODEL_API_KEY: modelKey } : {};
  try {
    saved = campaignConfiguration.parse(await workspaceRequest(path + "/sync", {
      revision: saved.revision, env, ...(install ? { prepareDeployment: true } : {}),
    }, "POST"));
  } catch (error) {
    const recovery = error instanceof WorkspaceRequestError && error.status === 412
      ? "Check that the campaign has a board and its profiles are linked to it."
      : modelKey ? "Reload campaign settings and re-enter the new model API key before retrying."
      : "Reload campaign settings and try again.";
    return {
      configuration: saved,
      error: (stopped.resume ? "Campaign stopped. " : "") + "Settings were saved, but oma-agent could not sync the campaign. " + recovery,
    };
  }
  if (!start) {
    if (!stopped.resume) return { configuration: saved, synced: true };
    try {
      const latest = await resumeCampaignAfterSync(id, saved.revision);
      return { configuration: { ...saved, revision: latest }, synced: true, state: "resumed" };
    } catch (error) {
      return { configuration: saved, error: error instanceof WorkspaceRequestError
        ? error.message : "Campaign synced, but restarting could not be confirmed." };
    }
  }
  if (install) {
    try {
      saved = campaignConfiguration.parse(await workspaceRequest(path + "/deploy", { revision: saved.revision, env }, "POST"));
    } catch (error) {
      const detail = error instanceof WorkspaceRequestError && error.status === 412
        ? " Check the saved agent records and board before retrying." : " Reload its settings and try again.";
      return { configuration: saved, error: "Campaign settings passed sync, but deployment could not be confirmed." + detail };
    }
  }
  try {
    const lifecycle = await setCampaignLifecycle(id, "resumed", saved.revision);
    const configuration = { ...saved, revision: lifecycle.revision };
    const deployed = install ? { deployed: true } : {};
    if (lifecycle.state !== "resumed") {
      return {
        configuration, ...deployed, state: lifecycle.state,
        error: lifecycle.state === "pausing" ? "Wait for the campaign to finish stopping, then retry."
          : "The campaign is still paused. Check its run settings before retrying.",
      };
    }
    return { configuration, ...deployed, synced: true, state: lifecycle.state };
  } catch (error) {
    const detail = error instanceof WorkspaceRequestError && [409, 412].includes(error.status) ? " " + error.message : "";
    return { configuration: saved, ...(install ? { deployed: true } : {}),
      error: "Couldn’t start the campaign." + (detail || " Reload its status and retry.") };
  }
}

function savedModelInput(configuration: CampaignConfiguration) {
  return { revision: configuration.revision, provider: configuration.provider, modelId: configuration.modelId,
    baseUrl: configuration.baseUrl, modelKey: "" };
}

export async function changeCampaignRunState(id: string, input: unknown) {
  const parsed = z.object({ revision, state: z.enum(["paused", "resumed"]) }).safeParse(input);
  if (!workspaceId.safeParse(id).success || !parsed.success) {
    throw new WorkspaceRequestError(422, "Choose whether to pause or start the campaign.");
  }
  return withCampaignEdit(id, async (): Promise<CampaignConfigurationResult> => {
    const { campaign, configuration } = await editableCampaign(id, parsed.data.revision);
    if (parsed.data.state === "resumed") {
      if (campaign.lifecycleState === "pausing") throw new WorkspaceRequestError(409, "Wait for the campaign to finish stopping.");
      return applyCampaignConfiguration(id, savedModelInput(configuration), { start: true });
    }
    if (campaign.installationState !== "installed" && campaign.lifecycleState !== "resumed") {
      throw new WorkspaceRequestError(409, "Start the campaign before pausing it.");
    }
    const stopped = await pauseCampaignForSync(id, campaign.lifecycleState, configuration.revision);
    return { state: "paused", configuration: { ...configuration, revision: stopped.revision } };
  });
}

export async function syncCampaignAgents(id: string, expectedRevision: unknown) {
  const parsed = revision.safeParse(expectedRevision);
  if (!workspaceId.safeParse(id).success || !parsed.success) throw new WorkspaceRequestError(422, "Reload the campaign to sync its latest revision.");
  return withCampaignEdit(id, () => syncCampaignRecord(id, parsed.data));
}

const campaignChanges = z.object({ revision, integrations: revision });
export type CampaignChanges = z.infer<typeof campaignChanges>;

export async function readCampaignChanges(id: string): Promise<CampaignChanges | undefined> {
  if (!workspaceId.safeParse(id).success) return undefined;
  try {
    return campaignChanges.parse(await workspaceRequest("/workspace/campaigns/" + id + "/changes"));
  } catch {
    return undefined;
  }
}

/** Sync authored records when a chat turn changed them. */
export async function syncCampaignChatChanges(
  id: string, previous: unknown,
): Promise<CampaignConfigurationResult | undefined> {
  const before = campaignChanges.safeParse(previous);
  if (!workspaceId.safeParse(id).success || !before.success) return undefined;
  return withCampaignEdit(id, async () => {
    const after = await readCampaignChanges(id);
    if (!after) return { error: "Couldn’t check campaign changes. Open Agents to sync the saved records." };
    if (before.data.revision === after.revision) return undefined;
    const { configuration } = await editableCampaign(id);
    return syncCampaignRecord(id, configuration.revision);
  });
}

function publicationsPath(id: string) {
  if (!publicationCampaignId.safeParse(id).success) throw new WorkspaceRequestError(404, "This campaign was not found.");
  return `/workspace/campaigns/${id}/publications`;
}

export async function listWorkspacePublications(id: string, before?: number) {
  const path = publicationsPath(id);
  const cursor = before === undefined ? "" : `?before=${publicationRevision.parse(before)}`;
  const result = publicationsPage.safeParse(await workspaceRequest(path + cursor));
  if (!result.success || result.data.campaign_id !== id) {
    throw new WorkspaceRequestError(502, "The agent workspace returned invalid publications.");
  }
  return result.data;
}

export async function approveWorkspacePublication(id: string, item: string, revision: number, approver: string,
  schedule_version?: number, account_id?: string) {
  return mutateWorkspacePublication(id, item, "approve", { revision, schedule_version, approver, ...(account_id && { account_id }) });
}

/** Saves the reviewer's wording as the next revision, still awaiting approval. */
export async function editWorkspacePublication(id: string, item: string,
  body: { revision: number; approver: string; text: string; title?: string }) {
  if (!publicationId.safeParse(item).success) throw new WorkspaceRequestError(404, "Publication not found.");
  const result = nativeCampaignPublication.safeParse(
    await workspaceRequest(`${publicationsPath(id)}/${item}/edit`, body, "POST"));
  if (!result.success || result.data.id !== item || result.data.revision !== body.revision + 1
    || result.data.status !== "pending_approval") {
    throw new WorkspaceRequestError(502, "The agent workspace returned an invalid publication update.");
  }
  return result.data;
}

/** Deletes a publication that hasn't gone out, with its publisher card, so it never goes out. */
export async function deleteWorkspacePublication(id: string, item: string, body: { revision: number; approver: string }) {
  if (!publicationId.safeParse(item).success) throw new WorkspaceRequestError(404, "Publication not found.");
  let reply: unknown;
  try {
    reply = await workspaceRequest(`${publicationsPath(id)}/${item}/delete`, body, "POST");
  } catch (error) {
    // An agent from before deleting existed doesn't know the request.
    if (error instanceof WorkspaceRequestError && error.status === 404 && error.message === "Unknown workspace request.") {
      throw new WorkspaceRequestError(501, "Update oma-agent to delete drafts: restart OMA, then try again.");
    }
    throw error;
  }
  const result = z.object({ id: z.string(), revision: z.number(), deleted: z.literal(true) }).safeParse(reply);
  if (!result.success || result.data.id !== item || result.data.revision !== body.revision) {
    throw new WorkspaceRequestError(502, "The agent workspace returned an invalid publication update.");
  }
  return result.data;
}

/** Answers a listing's questions; the agent queues the same copy again as the next revision. */
export async function answerWorkspacePublication(id: string, item: string,
  body: { revision: number; approver: string; answers: Record<string, string> }) {
  if (!publicationId.safeParse(item).success) throw new WorkspaceRequestError(404, "Publication not found.");
  const result = nativeCampaignPublication.safeParse(
    await workspaceRequest(`${publicationsPath(id)}/${item}/answer`, body, "POST"));
  if (!result.success || result.data.id !== item || result.data.revision !== body.revision + 1) {
    throw new WorkspaceRequestError(502, "The agent workspace returned an invalid publication update.");
  }
  return result.data;
}

export async function mutateWorkspacePublication(id: string, item: string,
  operation: "approve" | "schedule" | "post-now" | "person-done",
  body: { revision: number; schedule_version?: number; [key: string]: unknown }) {
  const path = publicationsPath(id);
  if (!publicationId.safeParse(item).success) throw new WorkspaceRequestError(404, "Publication not found.");
  const result = nativeCampaignPublication.safeParse(await workspaceRequest(`${path}/${item}/${operation}`, body, "POST"));
  if (!result.success || result.data.id !== item || result.data.revision !== body.revision ||
    (["schedule", "post-now"].includes(operation) && result.data.schedule_version !== (body.schedule_version ?? 0) + 1)) {
    throw new WorkspaceRequestError(502, "The agent workspace returned an invalid publication update.");
  }
  return result.data;
}
