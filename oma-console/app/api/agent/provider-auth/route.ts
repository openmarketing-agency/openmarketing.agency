import { getSessionUser } from "@/lib/dal";
import { providerAuthResponse } from "@/lib/server/provider-auth-http";

export function POST(request: Request) {
  return providerAuthResponse(request, getSessionUser);
}
