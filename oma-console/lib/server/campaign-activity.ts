/** Validates activity requests and the campaign-scoped history returned by the private VM. */

import { z } from "zod";

import { workspaceId, workspaceRequest } from "./agent-workspace";
import { campaignChatScope } from "./chat-history";

const category = z.enum(["chat", "agent", "worker", "cron", "delegated"]);
const kind = z.enum(["session", "task-log", "job-log", "profile-log"]);
const reference = z.string().min(1).max(200).regex(/^[a-zA-Z0-9_./-]+$/);
const profile = z.union([workspaceId, z.literal("")]);
const position = z.number().int().min(0).max(2_000_000_000);
const offset = z.string().regex(/^\d{1,10}$/).transform(Number).pipe(position).default(0);
const at = z.number().positive().max(253402300799.999).nullable();
const entry = z.object({
  kind, category, profile, ref: reference, parent: reference.nullable(), title: z.string(), at,
  status: z.string(), messages: z.number().int().nonnegative(), tools: z.number().int().nonnegative(),
});
const index = z.object({ entries: z.array(entry).max(30), nextOffset: position.nullable(), partial: z.boolean() });
const textPage = z.object({ text: z.string(), nextOffset: position.nullable() });
const transcript = z.object({
  messages: z.array(z.object({
    id: z.number().int(), role: z.enum(["user", "assistant", "tool"]), at, text: z.string(),
    truncated: z.boolean(), tool: z.string(), calls: z.array(z.object({ name: z.string(), arguments: z.string() })),
  })).max(25), nextOffset: position.nullable(),
});
const text = (max: number) => z.string().max(max);
const runItem = z.discriminatedUnion("type", [
  z.object({ type: z.literal("step"), id: z.number().int().nullable(), at, tool: text(200), label: text(200), target: text(400),
    effect: z.enum(["read", "change", "run", "ask"]), status: z.enum(["ok", "error", "pending"]), outcome: text(400), arguments: text(4000) }),
  z.object({ type: z.enum(["note", "reply", "user"]), id: z.number().int(), at, text: text(24000) }),
  z.object({ type: z.literal("problem"), at, level: z.enum(["warning", "error"]), text: text(2000), detail: z.array(text(2000)).max(3) }),
]);
export const campaignActivityRun = z.object({
  header: z.object({
    started: at, ended: at, steps: z.number().int().nonnegative(), failed: z.number().int().nonnegative(),
    changes: z.number().int().nonnegative(), modelCalls: z.number().int().nonnegative(), peakContext: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(), warnings: z.number().int().nonnegative(), errors: z.number().int().nonnegative(),
  }),
  task: z.object({ title: text(600), task: text(200_000), preamble: text(200_000) }).nullable(),
  result: text(24000).nullable(),
  items: z.array(runItem).max(1500),
  truncated: z.boolean(),
});

// `sessions=1` asks for the agents' work only, without the runtime, cron and worker log files.
const listQuery = z.strictObject({ category: category.optional(), agent: workspaceId.optional(), offset,
  sessions: z.literal("1").transform(() => true).optional() });
const detailQuery = z.strictObject({ kind, profile, ref: reference, offset, view: z.enum(["log", "message", "run"]).optional(),
  format: z.literal("raw").optional(),
  message: z.string().regex(/^\d{1,16}$/).transform(Number).pipe(z.number().int().positive().max(Number.MAX_SAFE_INTEGER)).optional(),
}).refine((query) => query.view === "message" ? query.kind === "session" && query.message !== undefined : query.message === undefined)
  .refine((query) => query.view !== "run" || query.kind === "session");
export const campaignActivityQuery = z.union([listQuery, detailQuery]);
export type CampaignActivityCategory = z.infer<typeof category>;
export type CampaignActivityEntry = z.infer<typeof entry>;
export type CampaignActivityIndex = z.infer<typeof index>;
export type CampaignActivityTranscript = z.infer<typeof transcript>;
export type CampaignActivityText = z.infer<typeof textPage>;
export type CampaignActivityRun = z.infer<typeof campaignActivityRun>;
export type CampaignActivityRunItem = z.infer<typeof runItem>;

export async function readCampaignActivity(userId: string, id: string, query: z.output<typeof campaignActivityQuery>) {
  const scope = campaignChatScope(userId, id);
  const result = await workspaceRequest(`/workspace/campaigns/${id}/activity`, { ...query, ...scope }, "POST");
  if (!("kind" in query)) return index.parse(result);
  if (query.kind === "session" && query.view === "run") return campaignActivityRun.parse(result);
  return query.kind === "session" && !query.view ? transcript.parse(result) : textPage.parse(result);
}
