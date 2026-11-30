/** Reads and updates messaging settings over the authenticated private workspace connection. */

import { channelSettings, type ChannelUpdate } from "@/lib/channel-settings";
import { workspaceRequest, WorkspaceRequestError } from "@/lib/server/agent-workspace";

export async function loadChannelSettings(update?: ChannelUpdate) {
  const payload = await workspaceRequest("/workspace/channels", update);
  const settings = channelSettings.safeParse(payload);
  if (!settings.success) throw new WorkspaceRequestError(502, "The agent returned invalid channel settings.");
  return settings.data;
}

export function channelSettingsError(error: unknown) {
  if (error instanceof WorkspaceRequestError && error.status !== 404) {
    return { status: error.status, message: error.message };
  }
  return { status: 503, message: "Channels requires a running OMA Agent with channel settings support." };
}
