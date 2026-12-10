/** Saves one file given at onboarding to the agent workspace, where brand research reads it and Assets lists it. */

import { uploadFromRequest } from "@/lib/server/uploads";

export function POST(request: Request) {
  return uploadFromRequest(request, "onboarding");
}
