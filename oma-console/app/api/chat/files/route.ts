/** Saves one file attached in the chat composer to the agent workspace, and says where the agent finds it. */

import { uploadFromRequest } from "@/lib/server/uploads";

export function POST(request: Request) {
  return uploadFromRequest(request, "chat");
}
