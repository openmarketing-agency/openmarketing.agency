import { getSessionUser } from "@/lib/dal";
import { maintenanceChatResponse } from "@/lib/server/maintenance-chat";

function handle(request: Request) {
  return maintenanceChatResponse(request, getSessionUser);
}

export { handle as GET, handle as POST };
