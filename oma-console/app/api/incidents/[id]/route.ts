import { getSessionUser } from "@/lib/dal";
import { incidentsResponse } from "@/lib/server/incidents-http";

export async function GET(request: Request, { params }: RouteContext<"/api/incidents/[id]">) {
  return incidentsResponse(request, (await params).id, getSessionUser);
}
