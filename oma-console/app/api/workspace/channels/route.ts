/** Exposes channel updates and redacted status only to the signed-in workspace operator. */

import { getSessionUser } from "@/lib/dal";
import { channelUpdate } from "@/lib/channel-settings";
import { channelSettingsError, loadChannelSettings } from "@/lib/server/channels";
import { sameOriginPost } from "@/lib/server/http";

function reply(body: object, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

export async function GET() {
  if (!await getSessionUser()) return reply({ error: "Sign in to view Channels." }, 401);
  try {
    return reply(await loadChannelSettings());
  } catch (error) {
    const { status, message } = channelSettingsError(error);
    return reply({ error: message }, status);
  }
}

export async function PUT(request: Request) {
  if (!await getSessionUser()) return reply({ error: "Sign in to update Channels." }, 401);
  if (request.headers.get("content-type") !== "application/json") {
    return reply({ error: "Channel updates require a JSON request." }, 415);
  }
  const parsed = channelUpdate.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return reply({ error: "Check the channel settings or chat route and try again." }, 422);
  const update = parsed.data;
  const changesAccess = update.kind === "enabled" || (update.kind === "connection" && update.platform === "telegram");
  if (changesAccess && !sameOriginPost(request)) {
    return reply({ error: "Change channel connections from the Console." }, 403);
  }
  try {
    return reply(await loadChannelSettings(update));
  } catch (error) {
    const { status, message } = channelSettingsError(error);
    return reply({ error: message }, status);
  }
}
