/** Saves one part of a chat file sent in parts, and says how much of it the agent holds, or where it saved the file. */

import { saveChatUploadPart } from "@/lib/server/uploads";

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return saveChatUploadPart(request, (await params).id);
}
