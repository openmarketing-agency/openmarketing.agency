import { getSessionUser } from "@/lib/dal";
import { defaultAgentToolsResponse } from "@/lib/server/default-agent-tools-http";

async function handle(request: Request) {
  return defaultAgentToolsResponse(request, getSessionUser);
}

export { handle as GET, handle as POST };
