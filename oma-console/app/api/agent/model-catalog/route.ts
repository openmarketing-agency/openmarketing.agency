import { getSessionUser } from "@/lib/dal";
import { modelCatalogResponse } from "@/lib/server/provider-auth-http";

export function GET() {
  return modelCatalogResponse(getSessionUser);
}
