/** Requests tool suggestions from saved campaign plans and checks GEO coverage during a dashboard batch. */

"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";

type Target = { id: string; name: string; revision: string };
type SuggestionResult = {
  saved: number;
  total: number;
  suggestionCount: number;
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

export function SuggestCampaignTools({ campaigns, disabled, bulk }: {
  campaigns: Target[];
  disabled?: boolean;
  bulk?: boolean;
}) {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const [current, setCurrent] = useState<number | "geo">(0);
  const [result, setResult] = useState<SuggestionResult>();
  if (!campaigns.length) return null;

  const single = campaigns.length === 1;
  async function suggest() {
    setResult(undefined);
    let saved = 0;
    let suggestionCount = 0;
    const errors: SuggestionResult["errors"] = [];
    for (const [index, { id, name, revision }] of campaigns.entries()) {
      setCurrent(index + 1);
      try {
        const fallback = "Couldn’t confirm the saved tool suggestions.";
        const data = await postRefresh(`/api/campaigns/${encodeURIComponent(id)}/tools`, { revision }, fallback);
        if (typeof data.revision !== "string" || typeof data.suggestionCount !== "number") throw new Error(fallback);
        saved += 1;
        suggestionCount += data.suggestionCount;
      } catch (error) {
        const message = error instanceof Error ? error.message : "Couldn’t suggest tools from the plan.";
        errors.push({ id, message: single ? message : `${name} · ${message}` });
      }
    }
    const next: SuggestionResult = { saved, total: campaigns.length, suggestionCount, errors };
    if (bulk) {
      // Both requests use the same Workspace model lock.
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
      disabled={disabled || current !== 0 || refreshing} onClick={() => void suggest()}>
      {bulk ? "Suggest tools from paused plans" : "Suggest tools from plan"}
    </Button>
    {current !== 0 && <p role="status" className="text-sm text-muted-foreground">
      {current === "geo" ? "Reviewing AI search coverage…" :
        single ? "Reviewing plan for tool suggestions…" : `Reviewing plan ${current} of ${campaigns.length}…`}
    </p>}
    {!!result?.saved && <p role="status" className="text-sm text-muted-foreground">
      {bulk ? `Checked ${result.saved} of ${result.total} campaigns for tool suggestions.`
        : result.suggestionCount > 0 ? "Tool suggestions saved." : "No Composio toolkit suggestions for this plan."}
    </p>}
    {!!result?.errors.length && <ul role="alert" className="form-error grid gap-1">
      {result.errors.map(({ id, message }) => <li key={id}>{message}</li>)}
    </ul>}
    {result?.geoSuggested && <p role="status" className="text-sm text-muted-foreground">GEO suggestion ready to review.</p>}
    {result?.geoError && <p role="alert" className="form-error">{result.geoError}</p>}
  </div>;
}
