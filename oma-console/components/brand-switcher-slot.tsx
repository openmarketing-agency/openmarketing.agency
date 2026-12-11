/** Loads the brand for the rail's brand button. The layout streams it in, so a slow workspace never holds the rail. */

import { BrandSwitcher } from "@/components/brand-switcher";
import { brandSummary } from "@/lib/brand-profile";
import { loadAgentWorkspace } from "@/lib/server/agent-workspace";

export async function BrandSwitcherSlot() {
  const { records } = await loadAgentWorkspace().catch(() => ({ records: undefined }));
  const brand = records && brandSummary(records);
  // Before onboarding saves a brand there is nothing to switch to; the rail's Brand item still opens the page.
  return brand ? <BrandSwitcher {...brand} /> : null;
}
