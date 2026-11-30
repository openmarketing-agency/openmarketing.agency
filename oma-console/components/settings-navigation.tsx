/** Links the agent and messaging sections within workspace Settings. */

import Link from "next/link";

export function SettingsNavigation({ current }: { current: "agents" | "channels" }) {
  return (
    <nav className="workspace-settings-nav" aria-label="Settings">
      <Link href="/settings" aria-current={current === "agents" ? "page" : undefined}>Agents</Link>
      <Link href="/settings/channels" aria-current={current === "channels" ? "page" : undefined}>Channels</Link>
    </nav>
  );
}
