"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Cushion } from "@/components/design-system";

export function CheckAiSearchCoverage() {
  const router = useRouter();
  const [pending, startCheck] = useTransition();
  const [result, setResult] = useState<{ message: string; error?: boolean }>();

  function check() {
    setResult(undefined);
    startCheck(async () => {
      const fallback = "Couldn’t check AI search coverage. Try again.";
      try {
        const response = await fetch("/api/campaigns/suggestions", {
          method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
        });
        const data = await response.json().catch(() => null);
        if (!response.ok || !data || typeof data !== "object" || Array.isArray(data)) {
          setResult({ message: typeof data?.error === "string" ? data.error : fallback, error: true });
          return;
        }
        setResult({ message: data.suggestion ? "AI search campaign proposal ready to review." : "No new AI search campaign proposed." });
        router.refresh();
      } catch {
        setResult({ message: fallback, error: true });
      }
    });
  }

  return <div className="ai-coverage">
    <Cushion type="button" tone="white" className="ai-coverage-button" disabled={pending} onClick={check}>
      <span className="ai-coverage-dot" aria-hidden="true" />Check AI search coverage
    </Cushion>
    {pending && <p role="status" className="ai-coverage-note">Checking AI search coverage…</p>}
    {result && <p role={result.error ? "alert" : "status"} className="ai-coverage-note" data-error={result.error || undefined}>
      {result.message}
    </p>}
  </div>;
}