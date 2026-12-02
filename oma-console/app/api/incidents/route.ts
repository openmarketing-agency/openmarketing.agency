import { getSessionUser } from "@/lib/dal";
import { incidentsResponse } from "@/lib/server/incidents-http";

export function GET(request: Request) {
  return incidentsResponse(request, undefined, getSessionUser);
}
