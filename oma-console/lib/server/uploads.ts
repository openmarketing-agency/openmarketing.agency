/** Files the signed-in user uploads to the agent workspace: chat attachments and onboarding files, and reading those back. */

import "server-only";
import { z } from "zod";

import { getSessionUser } from "@/lib/dal";
import { maxAttachmentBytes } from "@/lib/chat-attachments";
import { needsAgentSetup } from "./agent-setup";
import { workspaceRequest, WorkspaceRequestError } from "./agent-workspace";

const headers = { "Cache-Control": "private, no-store" };
export const uploadId = z.string().regex(/^[a-f0-9]{16}$/);
const saved = z.object({
  // An agent built before onboarding files names no id; chat attachments don't need one.
  id: uploadId.optional(), path: z.string().min(1), name: z.string().min(1), size: z.number().int().positive(), type: z.string(),
});
const listed = z.object({ uploads: z.array(z.object({
  id: uploadId, name: z.string().min(1), size: z.number().int().nonnegative(), type: z.string(), createdAt: z.string(),
})) });
const served = z.object({ filename: z.string().min(1), mediaType: z.string().min(1), content: z.string() });

export type UploadedFile = z.infer<typeof listed>["uploads"][number];
const areas = { chat: "/workspace/chat-files", onboarding: "/workspace/onboarding/files" } as const;

/** Handles one multipart upload (`file`) from a route: checks the session and size, saves it in the agent workspace. */
export async function uploadFromRequest(request: Request, area: keyof typeof areas) {
  const user = await getSessionUser();
  if (!user) return Response.json({ error: "Sign in to attach files." }, { status: 401, headers });
  if (needsAgentSetup(user.id)) return Response.json({ error: "Connect oma-agent before attaching files." }, { status: 409, headers });
  let file: FormDataEntryValue | null;
  try {
    file = (await request.formData()).get("file");
  } catch {
    return Response.json({ error: "Attach one file at a time." }, { status: 400, headers });
  }
  if (!(file instanceof File) || !file.size) return Response.json({ error: "That file is empty." }, { status: 422, headers });
  if (file.size > maxAttachmentBytes) {
    return Response.json({ error: `Attach files up to ${maxAttachmentBytes / (1024 * 1024)} MB.` }, { status: 413, headers });
  }
  try {
    const content = Buffer.from(await file.arrayBuffer()).toString("base64");
    const result = saved.safeParse(await workspaceRequest(areas[area], { name: file.name, type: file.type, content }, "POST"));
    if (!result.success || (area === "onboarding" && !result.data.id)) {
      return Response.json({ error: "oma-agent didn’t confirm the saved file. Update oma-agent and try again." }, { status: 502, headers });
    }
    return Response.json(result.data, { headers });
  } catch (error) {
    if (!(error instanceof WorkspaceRequestError)) throw error;
    return Response.json({ error: error.message }, { status: error.status, headers });
  }
}

/** The files given at onboarding, newest first. */
export async function listUploads(): Promise<UploadedFile[]> {
  const parsed = listed.safeParse(await workspaceRequest("/workspace/uploads"));
  if (!parsed.success) throw new WorkspaceRequestError(502, "oma-agent returned an invalid file list.");
  return parsed.data.uploads;
}

/** One onboarding file's bytes, or undefined when there is no such file. */
export async function loadUpload(id: string) {
  if (!uploadId.safeParse(id).success) return;
  try {
    const parsed = served.safeParse(await workspaceRequest("/workspace/uploads/" + id));
    if (!parsed.success) throw new WorkspaceRequestError(502, "oma-agent returned an invalid file.");
    return parsed.data;
  } catch (error) {
    if (error instanceof WorkspaceRequestError && error.status === 404) return;
    throw error;
  }
}
