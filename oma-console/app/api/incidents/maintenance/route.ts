import { getSessionUser } from "@/lib/dal";
import { maintenanceResponse } from "@/lib/server/apps-http";

function handle(request: Request) {
  return maintenanceResponse(request, getSessionUser);
}

export { handle as GET, handle as POST };
