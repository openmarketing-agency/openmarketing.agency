/**
 * Saves what onboarding starts from (the project link, or a description when there is no link, and any files the user
 * gave) and tracks its delivery to oma-agent.
 */

import { randomUUID } from "node:crypto";
import { z } from "zod";

import { getDb } from "@/lib/db";
import { AgentChatError, getAgentRunProgress } from "./agent-chat";
import { workspaceRequest, WorkspaceRequestError } from "./agent-workspace";

/** The agent's limit on files given at onboarding (`MAX_FILES`). */
export const maxProjectFiles = 10;
export const projectFile = z.object({
  id: z.string().regex(/^[a-f0-9]{16}$/), name: z.string().min(1).max(200), size: z.number().int().positive(),
  type: z.string().max(120),
});
export type ProjectFile = z.infer<typeof projectFile>;
const projectLinks = z.object({
  websiteUrl: z.string().nullable(), githubUrl: z.string().nullable(),
  /** The user's own words about the business, when they gave no link. */
  description: z.string().nullable().optional(),
  /** Files the user uploaded to the agent workspace about the business. */
  files: z.array(projectFile).max(maxProjectFiles).optional(),
});
const setupSchema = z.discriminatedUnion("status", [
  projectLinks.extend({ status: z.literal("done") }),
  z.object({ status: z.literal("skipped") }),
]);
const deliverySchema = z.object({
  sessionId: z.uuid().optional(), turnId: z.uuid(), runHandle: z.string().optional(), boardStarted: z.literal(true).optional(),
});
const envelopeSchema = z.object({
  kind: z.literal("project-setup"),
  setup: setupSchema,
  agent: z.json(),
  delivery: deliverySchema.optional(),
});

export type ProjectLinks = z.infer<typeof projectLinks>;
type CompletedAnswers = Extract<z.infer<typeof setupSchema>, { status: "done" }>;
export type ProjectSetupAnswers = CompletedAnswers;
export type ProjectSetupEnvelope = z.infer<typeof envelopeSchema>;
export const projectSetupIntro = "The user submitted these project setup questions and answers.";

export function readProjectSetupEnvelope(value: unknown) {
  const result = envelopeSchema.safeParse(value);
  return result.success ? result.data : undefined;
}

export function readProjectSetup(userId: string) {
  const row = getDb().prepare("SELECT onboarding_state FROM users WHERE id = ?").get(userId);
  return row?.onboarding_state == null ? undefined : readProjectSetupEnvelope(JSON.parse(String(row.onboarding_state)));
}

export function isProjectSetupComplete(project: ProjectSetupEnvelope | undefined) {
  return project?.setup.status === "skipped" || Boolean(project?.delivery?.boardStarted || project?.delivery?.runHandle);
}

export function skipSavedProjectSetup(userId: string) {
  return getDb().prepare(`
    UPDATE users SET onboarding_state = json_object(
      'kind', 'project-setup', 'setup', json('{"status":"skipped"}'), 'agent', json(onboarding_state)
    )
    WHERE id = ? AND json_extract(onboarding_state, '$.kind') IS NOT 'project-setup'
  `).run(userId).changes === 1;
}

export async function sendProjectSetup(userId: string, answers: CompletedAnswers):
  Promise<{ ok: true } | { ok: false; error: string }> {
  const db = getDb();
  const existing = readProjectSetup(userId);
  if (isProjectSetupComplete(existing)) return { ok: true };

  if (!existing?.delivery) {
    const delivery = { turnId: randomUUID() };

    // Store the original link before contacting the runtime. It is also the board's retry key.
    db.prepare(`
      UPDATE users SET onboarding_state = json_set(
        CASE WHEN json_extract(onboarding_state, '$.kind') = 'project-setup' THEN onboarding_state
          ELSE json_object('kind', 'project-setup', 'agent', json(onboarding_state)) END,
        '$.setup', json(?), '$.delivery', json(?)
      )
      WHERE id = ? AND (json_extract(onboarding_state, '$.kind') IS NOT 'project-setup'
        OR (json_extract(onboarding_state, '$.setup.status') = 'done' AND json_type(onboarding_state, '$.delivery') IS NULL))
    `).run(JSON.stringify(answers), JSON.stringify(delivery), userId);
  }

  const project = readProjectSetup(userId);
  if (isProjectSetupComplete(project)) return { ok: true };
  if (project?.setup.status !== "done" || !project.delivery) throw new Error("Project setup could not be prepared.");
  return deliverBoard(userId, project.setup, project.delivery.turnId);
}

async function deliverBoard(userId: string, setup: CompletedAnswers, turnId: string):
  Promise<{ ok: true } | { ok: false; error: string }> {
  const url = setup.websiteUrl ?? setup.githubUrl;
  const files = setup.files?.length ? { files: setup.files.map(({ id }) => id) } : {};
  const start = url ? { url, ...files } : setup.description ? { description: setup.description, ...files }
    : setup.files?.length ? files : null;
  if (!start) return { ok: false, error: "Add your project link, describe your business or attach files before starting setup." };
  try {
    const board = z.object({ state: z.literal("ready") }).safeParse(
      await workspaceRequest("/workspace/onboarding/start", start, "POST"),
    );
    if (!board.success) return { ok: false, error: "Your link is saved. oma-agent returned an invalid onboarding board." };
  } catch (error) {
    if (!(error instanceof WorkspaceRequestError)) throw error;
    return { ok: false, error: [409, 422].includes(error.status) ? error.message : "Your link is saved. Check oma-agent and try again." };
  }

  getDb().prepare(`
    UPDATE users SET onboarding_state = json_set(onboarding_state, '$.delivery.boardStarted', json('true'))
    WHERE id = ? AND json_extract(onboarding_state, '$.delivery.turnId') = ?
  `).run(userId, turnId);
  return { ok: true };
}

/** Retry the same link. Let an older setup turn finish before starting its replacement board. */
export async function retrySavedProjectSetup(userId: string): Promise<{ error?: string }> {
  const project = readProjectSetup(userId);
  if (project?.setup.status !== "done") return { error: "Add your project links before retrying setup." };

  const previous = project.delivery;
  if (previous?.runHandle && !previous.boardStarted) {
    try {
      const { status } = await getAgentRunProgress(userId, previous.runHandle, "default");
      if (!["completed", "failed", "cancelled", "unavailable"].includes(status)) {
        return { error: "Project setup is still running. Wait for that attempt to finish." };
      }
    } catch (error) {
      if (!(error instanceof AgentChatError)) throw error;
      if (error.status !== 404) return { error: "Couldn’t verify the last setup run. Check the oma-agent connection." };
    }
  }

  const delivery = previous ? await deliverBoard(userId, project.setup, previous.turnId)
    : await sendProjectSetup(userId, project.setup);
  return delivery.ok ? {} : { error: delivery.error };
}

export type ProjectFields = "websiteUrl" | "githubUrl";

/** The agent's limit on a description given instead of a link, and the least that says anything about a business. */
export const descriptionLimits = { min: 12, max: 2000 } as const;

/** A link never has spaces; anything with them is the user describing their business in their own words. */
export function describesProject(value: unknown): value is string {
  return typeof value === "string" && /\s/.test(value.trim());
}

/** The files the onboarding form sends (JSON), or an error. */
export function readProjectFiles(value: unknown): { ok: true; files: ProjectFile[] } | { ok: false; error: string } {
  if (value === null || value === "") return { ok: true, files: [] };
  try {
    const parsed = z.array(projectFile).max(maxProjectFiles).safeParse(JSON.parse(String(value)));
    if (parsed.success && new Set(parsed.data.map(({ id }) => id)).size === parsed.data.length) return { ok: true, files: parsed.data };
  } catch {
    // Reported below.
  }
  return { ok: false, error: `Attach up to ${maxProjectFiles} files, then try again.` };
}

/** Files alone are enough to start: the agent reads them and finds the brand's site from them. */
export function filesOnlySetup(files: ProjectFile[]) {
  return { status: "done", websiteUrl: null, githubUrl: null, files } satisfies CompletedAnswers;
}

export function validateProjectDescription(value: string) {
  const description = value.trim().replace(/[ \t]+/g, " ");
  const length = [...description].length;
  if (length < descriptionLimits.min) return { ok: false as const, error: "Tell us a little more: what you sell, and to whom." };
  if (length > descriptionLimits.max) {
    return { ok: false as const, error: `Keep it under ${descriptionLimits.max.toLocaleString("en")} characters.` };
  }
  return {
    ok: true as const, setup: { status: "done", websiteUrl: null, githubUrl: null, description },
  } satisfies { ok: true; setup: CompletedAnswers };
}

function parseHttpLink(value: string) {
  if (!value || value.length > 2048 || /\s/.test(value)) return;
  const url = URL.parse(value.includes("://") ? value : "https://" + value);
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password) return;
  if (url.hostname !== "localhost" && !url.hostname.includes(".") && !url.hostname.startsWith("[")) return;
  return url;
}

/** Route the single input to the saved website or GitHub field. */
export function splitProjectLink(value: unknown): Record<ProjectFields, unknown> {
  if (typeof value !== "string") return { websiteUrl: value, githubUrl: null };
  const link = value.trim();
  const url = parseHttpLink(link);
  return url && ["github.com", "www.github.com"].includes(url.hostname)
    ? { websiteUrl: null, githubUrl: link }
    : { websiteUrl: link, githubUrl: null };
}

export function validateProjectLinks(values: Record<ProjectFields, unknown>) {
  const websiteValue = typeof values.websiteUrl === "string" ? values.websiteUrl.trim() : "";
  const website = parseHttpLink(websiteValue);
  const githubValue = typeof values.githubUrl === "string" ? values.githubUrl.trim() : "";
  const github = parseHttpLink(githubValue);
  const githubPath = github && ["github.com", "www.github.com"].includes(github.hostname)
    && !github.port && /^\/[\w-]+(?:\/[\w.-]+)?\/?$/.test(github.pathname) ? github.pathname.replace(/\/$/, "") : null;
  const errors: Partial<Record<ProjectFields, string>> = {};
  if ((websiteValue && !website) || (values.websiteUrl != null && typeof values.websiteUrl !== "string")) {
    errors.websiteUrl = "Enter a website URL, such as example.com.";
  }
  if ((githubValue && !githubPath) || (values.githubUrl != null && typeof values.githubUrl !== "string")) {
    errors.githubUrl = "Enter a GitHub repository or organization URL.";
  } else if (!websiteValue && githubPath?.split("/").length === 2) {
    errors.githubUrl = "Enter a GitHub repository URL or add a website.";
  }
  if (!errors.websiteUrl && !errors.githubUrl && !website && !githubPath) {
    errors.websiteUrl = "Enter a website URL or a GitHub repository URL.";
  }
  if (errors.websiteUrl || errors.githubUrl) return { ok: false as const, errors };
  return {
    ok: true as const,
    setup: { status: "done", websiteUrl: website?.href ?? null, githubUrl: githubPath ? "https://github.com" + githubPath : null },
  } satisfies { ok: true; setup: CompletedAnswers };
}
