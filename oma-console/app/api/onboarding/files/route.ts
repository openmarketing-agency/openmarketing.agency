/** Saves one file given at onboarding or on Brand · Assets to the agent workspace, where brand research reads it. */

import { uploadFromRequest } from "@/lib/server/uploads";

export function POST(request: Request) {
  return uploadFromRequest(request, "onboarding");
}
