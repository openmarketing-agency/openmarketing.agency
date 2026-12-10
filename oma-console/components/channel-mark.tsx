/** The mark on a channel filter: the platform's logo, or a globe for directories, which span many sites. */

import { Globe } from "lucide-react";

import { PlatformMark } from "@/components/native-preview";

export function ChannelMark({ channel, platform, size = 18 }: { channel: string; platform: string; size?: number }) {
  if (channel === "directories") return <Globe size={size - 2} aria-hidden="true" />;
  return <PlatformMark platform={channel === "web" || channel === "email" ? platform : channel} size={size} />;
}
