import { getSessionUser } from "@/lib/dal";
import { hostingResponse } from "@/lib/server/apps-http";

async function handle(request: Request) {
  return hostingResponse(request, getSessionUser);
}

export { handle as GET, handle as POST };
