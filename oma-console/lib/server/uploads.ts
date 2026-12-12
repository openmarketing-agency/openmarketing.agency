/** Files the signed-in user uploads to the agent workspace: chat attachments and onboarding files, and reading those back. */

import "server-only";
import { z } from "zod";

import { getSessionUser } from "@/lib/dal";
import { chatFileLimit, isVideoFile, maxAttachmentBytes, uploadChunkBytes } from "@/lib/chat-attachments";
import { needsAgentSetup } from "./agent-setup";
import { workspaceRequest, WorkspaceRequestError, workspaceUpload } from "./agent-workspace";
import { readJson } from "./http";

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
// A chat file sent in parts: what starts it, and the agent's answers, which say how many bytes it holds.
const partsStart = z.object({ name: z.string(), type: z.string(), size: z.number().int().positive() });
const received = z.number().int().nonnegative();
const started = z.object({ id: uploadId, received });
// The last part's answer also says where the agent saved the file, as a file sent in one request does.
const partSaved = z.union([saved.extend({ id: uploadId, received }), started]);

export type UploadedFile = z.infer<typeof listed>["uploads"][number];
const areas = { chat: "/workspace/chat-files", onboarding: "/workspace/onboarding/files" } as const;
const unconfirmed = "oma-agent didn’t confirm the saved file. Update oma-agent and try again.";
const notAttached = "Couldn’t attach this file. Try again.";

function refusal(status: number, error: string) {
  return Response.json({ error }, { status, headers });
}

/** The answer for someone who can't attach files yet: signed out, or oma-agent not set up. Undefined lets them. */
async function uploadBlocked() {
  const user = await getSessionUser();
  if (!user) return refusal(401, "Sign in to attach files.");
  if (needsAgentSetup(user.id)) return refusal(409, "Connect oma-agent before attaching files.");
}

/** Passes the agent's refusal on; any other error is thrown on. */
function agentRefusal(error: unknown) {
  if (!(error instanceof WorkspaceRequestError)) throw error;
  return refusal(error.status, error.message);
}

/** Handles one multipart upload (`file`) from a route: checks the session and size, saves it in the agent workspace. */
export async function uploadFromRequest(request: Request, area: keyof typeof areas) {
  const blocked = await uploadBlocked();
  if (blocked) return blocked;
  let file: FormDataEntryValue | null;
  try {
    file = (await request.formData()).get("file");
  } catch {
    return refusal(400, "Attach one file at a time.");
  }
  if (!(file instanceof File) || !file.size) return refusal(422, "That file is empty.");
  if (file.size > maxAttachmentBytes) return refusal(413, `Attach files up to ${maxAttachmentBytes / (1024 * 1024)} MB.`);
  try {
    const content = Buffer.from(await file.arrayBuffer()).toString("base64");
    const result = saved.safeParse(await workspaceRequest(areas[area], { name: file.name, type: file.type, content }, "POST"));
    if (!result.success || (area === "onboarding" && !result.data.id)) return refusal(502, unconfirmed);
    return Response.json(result.data, { headers });
  } catch (error) {
    return agentRefusal(error);
  }
}

/**
 * Starts a chat file too big for one request: checks its size against the chat's limits, then has the agent open an
 * upload, whose parts go to `saveChatUploadPart`.
 */
export async function startChatUpload(request: Request) {
  const blocked = await uploadBlocked();
  if (blocked) return blocked;
  const file = partsStart.safeParse(await readJson(request, 16 * 1024).catch(() => undefined));
  if (!file.success) return refusal(422, notAttached);
  if (file.data.size > chatFileLimit(file.data)) {
    return refusal(413, isVideoFile(file.data) ? "Attach videos up to 1 GB." : "Attach files up to 100 MB, or videos up to 1 GB.");
  }
  try {
    const result = started.safeParse(await workspaceRequest(areas.chat + "/uploads", file.data, "POST"));
    return result.success ? Response.json(result.data, { headers }) : refusal(502, unconfirmed);
  } catch (error) {
    // An agent built before files went in parts doesn't know this request.
    if (error instanceof WorkspaceRequestError && error.status === 404) return refusal(404, "Update oma-agent to attach files over 8 MB.");
    return agentRefusal(error);
  }
}

/** Saves one part of a chat file at `?offset=`, and says how many bytes the agent holds, or where it saved the whole file. */
export async function saveChatUploadPart(request: Request, id: string) {
  const blocked = await uploadBlocked();
  if (blocked) return blocked;
  if (!uploadId.safeParse(id).success) return refusal(404, "This upload is no longer available. Attach the file again.");
  const offset = new URL(request.url).searchParams.get("offset") ?? "";
  if (!/^\d+$/.test(offset) || !Number.isSafeInteger(Number(offset))) return refusal(422, notAttached);
  // The proxy hands on only the first 10 MB of a body, so a part's stated length is checked before its bytes.
  if (Number(request.headers.get("content-length")) > uploadChunkBytes) return refusal(413, notAttached);
  let part: Uint8Array;
  try {
    part = new Uint8Array(await request.arrayBuffer());
  } catch {
    // The browser stopped sending, as when the person removes the file.
    return refusal(400, notAttached);
  }
  if (!part.byteLength || part.byteLength > uploadChunkBytes) return refusal(part.byteLength ? 413 : 422, notAttached);
  try {
    const result = partSaved.safeParse(await workspaceUpload(`${areas.chat}/uploads/${id}?offset=${Number(offset)}`, part));
    return result.success && result.data.id === id ? Response.json(result.data, { headers }) : refusal(502, unconfirmed);
  } catch (error) {
    return agentRefusal(error);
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
