import { getSessionUser } from "@/lib/dal";
import { consoleDomainResponse } from "@/lib/server/apps-http";

async function handle(request: Request) {
  return consoleDomainResponse(request, getSessionUser);
}

export { handle as GET, handle as POST };
