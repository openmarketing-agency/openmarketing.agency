/** Hosts the signed-in console's messaging connections. */

import type { Metadata } from "next";
import { Suspense } from "react";

import { ChannelsSettings } from "@/components/channels-settings";
import { SettingsNavigation } from "@/components/settings-navigation";
import { Loading } from "@/components/ui";
import { requireUser } from "@/lib/dal";
import { channelSettingsError, loadChannelSettings } from "@/lib/server/channels";

import "../settings.css";

export const metadata: Metadata = { title: "Channels" };

async function ChannelSettingsContent() {
  await requireUser();
  const props = await loadChannelSettings().then(
    (initial) => ({ initial }),
    (error: unknown) => ({ initialError: channelSettingsError(error).message }),
  );
  return <ChannelsSettings {...props} />;
}

export default function ChannelsPage() {
  return (
    <div className="workspace-settings">
      <header>
        <h1>Channels</h1>
        <p>Connect messaging channels to your OMA agent.</p>
      </header>
      <SettingsNavigation current="channels" />
      <Suspense fallback={<Loading label="Loading channels…" />}>
        <ChannelSettingsContent />
      </Suspense>
    </div>
  );
}
