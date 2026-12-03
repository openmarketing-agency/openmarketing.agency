"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";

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

  return <div className="grid gap-2">
    <Button type="button" variant="outline" size="sm" className="justify-self-start" disabled={pending} onClick={check}>
      Check AI search coverage
    </Button>
    {pending && <p role="status" className="text-sm text-muted-foreground">Checking AI search coverage…</p>}
    {result && <p role={result.error ? "alert" : "status"} className={result.error ? "form-error" : "text-sm text-muted-foreground"}>
      {result.message}
    </p>}
  </div>;
}