/** Saves one file attached in the chat composer to the agent workspace, and says where the agent finds it. */

import { z } from "zod";

import { getSessionUser } from "@/lib/dal";
import { maxAttachmentBytes } from "@/lib/chat-attachments";
import { needsAgentSetup } from "@/lib/server/agent-setup";
import { workspaceRequest, WorkspaceRequestError } from "@/lib/server/agent-workspace";

const headers = { "Cache-Control": "private, no-store" };
const saved = z.object({ path: z.string().min(1), name: z.string().min(1), size: z.number().int().positive(), type: z.string() });

export async function POST(request: Request) {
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
    const result = saved.safeParse(await workspaceRequest("/workspace/chat-files", { name: file.name, type: file.type, content }, "POST"));
    if (!result.success) return Response.json({ error: "oma-agent didn’t confirm the saved file." }, { status: 502, headers });
    return Response.json(result.data, { headers });
  } catch (error) {
    if (!(error instanceof WorkspaceRequestError)) throw error;
    return Response.json({ error: error.message }, { status: error.status, headers });
  }
}
