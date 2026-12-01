import { getSessionUser } from "@/lib/dal";
import { externalMcpResponse } from "@/lib/server/external-mcp-http";

export function GET(request: Request) {
  return externalMcpResponse(request, getSessionUser);
}

export function POST(request: Request) {
  return externalMcpResponse(request, getSessionUser);
}
