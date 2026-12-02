/** Refreshes paused campaign tool plans and checks GEO coverage during a dashboard batch. */

"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";

type Target = { id: string; name: string; revision: string };
type RefreshResult = {
  saved: number;
  total: number;
  errors: { id: string; message: string }[];
  geoSuggested?: boolean;
  geoError?: string;
};

async function postRefresh(path: string, body: Record<string, string>, fallback: string): Promise<Record<string, unknown>> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error(typeof data?.error === "string" ? data.error : fallback);
  }
  return data;
}

export function RegenerateCampaignToolPlans({ campaigns, disabled, bulk }: {
  campaigns: Target[];
  disabled?: boolean;
  bulk?: boolean;
}) {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const [current, setCurrent] = useState<number | "geo">(0);
  const [result, setResult] = useState<RefreshResult>();
  if (!campaigns.length) return null;

  const single = campaigns.length === 1;
  async function regenerate() {
    setResult(undefined);
    let saved = 0;
    const errors: RefreshResult["errors"] = [];
    for (const [index, { id, name, revision }] of campaigns.entries()) {
      setCurrent(index + 1);
      try {
        const fallback = "Couldn’t confirm the saved tool plan.";
        const data = await postRefresh(`/api/campaigns/${encodeURIComponent(id)}/tools`, { revision }, fallback);
        if (typeof data.revision !== "string") throw new Error(fallback);
        saved += 1;
      } catch (error) {
        const message = error instanceof Error ? error.message : "Couldn’t regenerate the tool plan.";
        errors.push({ id, message: single ? message : `${name} · ${message}` });
      }
    }
    const next: RefreshResult = { saved, total: campaigns.length, errors };
    if (bulk) {
      // The Workspace model lock is shared with per-campaign regeneration.
      setCurrent("geo");
      const fallback = "Couldn’t check GEO coverage.";
      try {
        const data = await postRefresh("/api/campaigns/suggestions", {}, fallback);
        next.geoSuggested = Boolean(data.suggestion);
      } catch (error) {
        next.geoError = error instanceof Error ? error.message : fallback;
      }
    }
    setResult(next);
    setCurrent(0);
    startRefresh(() => router.refresh());
  }

  return <div className="grid gap-2">
    <Button type="button" variant="outline" size="sm" className="justify-self-start"
      disabled={disabled || current !== 0 || refreshing} onClick={() => void regenerate()}>
      {bulk ? "Regenerate paused tool plans" : "Regenerate tool plan"}
    </Button>
    {current !== 0 && <p role="status" className="text-sm text-muted-foreground">
      {current === "geo" ? "Reviewing AI search coverage…" :
        single ? "Regenerating tool plan…" : `Regenerating ${current} of ${campaigns.length}…`}
    </p>}
    {!!result?.saved && <p role="status" className="text-sm text-muted-foreground">
      {result.total === 1 ? "Tool plan saved." : `${result.saved} of ${result.total} tool plans saved.`}
    </p>}
    {!!result?.errors.length && <ul role="alert" className="form-error grid gap-1">
      {result.errors.map(({ id, message }) => <li key={id}>{message}</li>)}
    </ul>}
    {result?.geoSuggested && <p role="status" className="text-sm text-muted-foreground">GEO suggestion ready to review.</p>}
    {result?.geoError && <p role="alert" className="form-error">{result.geoError}</p>}
  </div>;
}
