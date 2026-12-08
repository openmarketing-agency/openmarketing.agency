import { getSessionUser } from "@/lib/dal";
import { externalMcpCallbackResponse } from "@/lib/server/external-mcp-http";

export function GET(request: Request) {
  return externalMcpCallbackResponse(request, getSessionUser);
}
