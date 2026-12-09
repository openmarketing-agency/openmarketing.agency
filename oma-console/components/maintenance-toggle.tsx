"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Cushion } from "@/components/design-system";

/** Switches whether the host assigns incidents to the Maintenance agent. Monitoring continues either way. */
export function MaintenanceToggle({ enabled }: { enabled: boolean | null }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const [error, setError] = useState<string>();
  const busy = pending || refreshing;

  async function change() {
    if (enabled === null || busy) return;
    setPending(true);
    setError(undefined);
    try {
      const response = await fetch("/api/incidents/maintenance", {
        method: "POST", credentials: "same-origin", cache: "no-store", redirect: "error",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: !enabled }),
      }).catch(() => null);
      const body: unknown = await response?.json().catch(() => null);
      if (!response?.ok) {
        const message = body && typeof body === "object" && "error" in body && typeof body.error === "string" ? body.error : undefined;
        setError(message ?? "Couldn’t change Maintenance. Try again.");
        return;
      }
      startRefresh(() => router.refresh());
    } finally { setPending(false); }
  }

  return <section className="incidents-card maintenance-toggle" aria-labelledby="maintenance-toggle-title">
    <div className="incidents-section-heading">
      <h2 id="maintenance-toggle-title">Maintenance agent</h2>
      {enabled !== null && <span className="ds-status" data-tone={enabled ? "good" : undefined}>
        <i aria-hidden="true" />{enabled ? "Enabled" : "Disabled"}
      </span>}
    </div>
    <p>{enabled
      ? "New incidents are assigned to the Maintenance agent, which works on them from its board."
      : "Incidents are still monitored and recorded here, but nothing is assigned to the Maintenance agent."}</p>
    {enabled === null ? <p role="status" className="incidents-note">
      Couldn’t read the Maintenance setting from the host. On the host, run <code>oma maintenance status</code>.
    </p> : <div className="incident-actions">
      <Cushion type="button" size="control" tone={enabled ? undefined : "navy"} disabled={busy} onClick={change}>
        {busy ? "Saving…" : enabled ? "Disable Maintenance" : "Enable Maintenance"}
      </Cushion>
    </div>}
    {error && <p role="alert" className="ds-problem">{error}</p>}
  </section>;
}
