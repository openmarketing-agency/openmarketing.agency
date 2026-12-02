/** Hosts canonical Console URL settings within the signed-in workspace. */

import type { Metadata } from "next";

import { ConsoleDomainSettings } from "@/components/console-domain-settings";
import { SettingsNavigation } from "@/components/settings-navigation";

import "../settings.css";

export const metadata: Metadata = { title: "Console Settings" };

export default function ConsoleSettingsPage() {
  return (
    <div className="workspace-settings">
      <header>
        <h1>Console Settings</h1>
        <p>Choose the canonical address for this OMA Console.</p>
      </header>
      <SettingsNavigation current="console" />
      <ConsoleDomainSettings />
    </div>
  );
}