/**
 * A campaign's tools as the agent reports them, for the connect step and the Setup tab.
 *
 * The agent reuses a recent Composio answer, so ordinary checks are cheap; `refresh(true)` asks Composio again. A page
 * that already checked on the server passes `initial` and skips the first request. Coming back to the tab checks again,
 * and asks Composio afresh only when the person went to Composio to sign in (`expectSignIn`).
 */

"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { CampaignToolConnections } from "@/lib/server/agent-workspace";

export type CampaignToolsStatus = { data?: CampaignToolConnections; loading: boolean; error?: string };

export function useCampaignTools(campaignId: string, initial: CampaignToolConnections | undefined, failure: string) {
  const [status, setStatus] = useState<CampaignToolsStatus>({ data: initial, loading: !initial });
  const current = useRef<AbortController>(null);
  const checked = useRef(Boolean(initial));
  const signingIn = useRef(false);

  const refresh = useCallback(async (fresh?: boolean) => {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    setStatus((previous) => ({ ...previous, loading: true, error: undefined }));
    try {
      const response = await fetch(`/api/campaigns/${encodeURIComponent(campaignId)}/tools`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        // Only an explicit true: event handlers pass their event.
        body: JSON.stringify(fresh === true ? { fresh: true } : {}), signal: controller.signal,
      });
      if (!response.ok) throw new Error("tools");
      const data: CampaignToolConnections = await response.json();
      if (!controller.signal.aborted) setStatus({ data, loading: false });
    } catch {
      if (!controller.signal.aborted) setStatus((previous) => ({ ...previous, loading: false, error: failure }));
    }
  }, [campaignId, failure]);

  useEffect(() => {
    const timer = checked.current ? undefined : setTimeout(() => void refresh(), 0);
    const again = () => {
      if (document.hidden) return;
      const fresh = signingIn.current;
      signingIn.current = false;
      void refresh(fresh);
    };
    document.addEventListener("visibilitychange", again);
    return () => { clearTimeout(timer); current.current?.abort(); document.removeEventListener("visibilitychange", again); };
  }, [refresh]);

  const expectSignIn = useCallback(() => { signingIn.current = true; }, []);
  return { status, refresh, expectSignIn };
}
