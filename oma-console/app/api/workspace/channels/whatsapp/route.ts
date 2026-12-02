/** Relays personal WhatsApp pairing for the signed-in operator without caching pairing data. */

import { getSessionUser } from "@/lib/dal";
import { whatsappLinkReceipt, whatsappLinkRequest, whatsappLinkStatus } from "@/lib/channel-settings";
import { workspaceRequest, WorkspaceRequestError } from "@/lib/server/agent-workspace";
import { ApiError } from "@/lib/server/common/api-error";
import { json, readJson, sameOriginPost } from "@/lib/server/http";

export async function POST(request: Request) {
  if (!await getSessionUser()) return json({ error: "Sign in to link WhatsApp." }, 401);
  if (!sameOriginPost(request)) return json({ error: "Link WhatsApp from the Console." }, 403);
  if (request.headers.get("content-type") !== "application/json") {
    return json({ error: "WhatsApp setup requires a JSON request." }, 415);
  }

  try {
    const parsed = whatsappLinkRequest.safeParse(await readJson(request, 1024));
    if (!parsed.success) return json({ error: "Invalid WhatsApp setup request." }, 422);
    const payload = await workspaceRequest("/workspace/channels/whatsapp", parsed.data, "POST");
    const schema = parsed.data.action === "start" || parsed.data.action === "status" ? whatsappLinkStatus : whatsappLinkReceipt;
    const result = schema.safeParse(payload);
    if (!result.success) return json({ error: "The agent returned an invalid WhatsApp setup response." }, 502);
    return json(result.data);
  } catch (error) {
    if (error instanceof ApiError || (error instanceof WorkspaceRequestError && error.status !== 404)) {
      return json({ error: error.message }, error.status);
    }
    return json({ error: "Linking WhatsApp requires an updated, running OMA Agent." }, 503);
  }
}
