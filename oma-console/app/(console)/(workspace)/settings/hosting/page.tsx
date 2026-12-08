import type { Metadata } from "next";

import { HostingSettings } from "@/components/hosting-settings";
import { SettingsNavigation } from "@/components/settings-navigation";

import "../settings.css";

export const metadata: Metadata = { title: "Hosting Settings" };

export default function HostingSettingsPage() {
  return (
    <div className="ds-page" data-width="narrow">
      <SettingsNavigation current="hosting" />
      <HostingSettings />
    </div>
  );
}
