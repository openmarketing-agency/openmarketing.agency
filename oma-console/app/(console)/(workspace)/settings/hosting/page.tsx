import type { Metadata } from "next";

import { HostingSettings } from "@/components/hosting-settings";
import { SettingsNavigation } from "@/components/settings-navigation";

import "../settings.css";

export const metadata: Metadata = { title: "Hosting Settings" };

export default function HostingSettingsPage() {
  return (
    <div className="workspace-settings">
      <header>
        <h1>Hosting Settings</h1>
        <p>Choose how this OMA Console is reached and set its address.</p>
      </header>
      <SettingsNavigation current="hosting" />
      <HostingSettings />
    </div>
  );
}
