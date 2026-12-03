"use client";

/** What a campaign's dashboard tracks and why, from the monitoring plan oma-agent wrote when the campaign started. */

import { useEffect, useState } from "react";
import { ListChecks } from "lucide-react";

import type { MonitoringPlan, MonitoringPlanView } from "@/lib/server/campaign-monitoring";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

const windows: Record<string, string> = {
  daily: "daily", weekly: "weekly", "28d": "28 days", "per-send": "per send", lifetime: "all time",
};

async function request(path: string, options?: RequestInit): Promise<MonitoringPlanView> {
  const response = await fetch(path, { ...options, cache: "no-store" });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "Couldn’t load the monitoring plan.");
  return { plan: null, planning: false, ...result };
}

/** Headline measures first, keeping the plan's order within each group. */
export function orderedMeasures(plan: MonitoringPlan) {
  return [...plan.measures.filter((measure) => measure.headline), ...plan.measures.filter((measure) => !measure.headline)];
}

export function CampaignMonitoringPlan({ id, dashboardGeneratedAt }: { id: string; dashboardGeneratedAt?: number }) {
  const path = `/api/campaigns/${id}/monitoring`;
  const [view, setView] = useState<MonitoringPlanView>();
  const [error, setError] = useState("");
  const [asked, setAsked] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function update() {
      try {
        const result = await request(path, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setView(result);
        setError("");
        if (result.planning) timer = setTimeout(update, 3000);
      } catch (problem) {
        if (!controller.signal.aborted) setError(problem instanceof Error ? problem.message : "Couldn’t load the monitoring plan.");
      }
    }
    void update();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [path, asked]);

  async function planAgain() {
    setError("");
    try {
      await request(path, { method: "POST", headers: { "Content-Type": "application/json" } });
      setAsked((count) => count + 1);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Couldn’t start planning.");
    }
  }

  if (!view && !error) return null;
  const plan = view?.plan;
  const planning = Boolean(view?.planning);
  const stale = plan && dashboardGeneratedAt !== undefined && dashboardGeneratedAt < Date.parse(plan.created_at);
  return (
    <details className="analytics-plan" open={!plan || undefined}>
      <summary>
        <ListChecks size={16} aria-hidden="true" />
        <span className="analytics-plan-title">What this campaign tracks</span>
        {plan && <span className="analytics-plan-count">{plan.measures.length} measures</span>}
      </summary>
      <div className="analytics-plan-body">
        {planning && <p role="status">oma-agent is deciding what this campaign should track. The analyst gets the plan as a task on the campaign’s board.</p>}
        {!plan && !planning && <p>No monitoring plan yet. oma-agent writes one when the campaign starts, from its goals, plans, connected tools and team.</p>}
        {plan && <>
          <p>{plan.summary}</p>
          <ul className="analytics-plan-measures">
            {orderedMeasures(plan).map((measure) => <li key={measure.id}>
              <strong>{measure.label}</strong>{measure.headline && <Badge variant="secondary">Headline</Badge>}
              <span>{measure.question}</span>
              <span className="analytics-plan-source">{measure.source} · {windows[measure.window] ?? measure.window}</span>
            </li>)}
          </ul>
          {plan.gaps.length > 0 && <>
            <h4>Not measurable yet</h4>
            <ul className="analytics-plan-gaps">
              {plan.gaps.map((gap) => <li key={gap.label}><strong>{gap.label}</strong> {gap.reason}</li>)}
            </ul>
          </>}
          {stale && <p className="analytics-notice" role="note">The dashboard was designed before this plan. Regenerate it to follow the plan.</p>}
        </>}
        {(view?.error || error) && <p className="form-error" role="alert">{view?.error || error}</p>}
        <div>
          <Button type="button" variant="outline" disabled={planning} onClick={planAgain}>
            {planning ? "Planning…" : plan ? "Plan again" : "Plan monitoring"}
          </Button>
        </div>
      </div>
    </details>
  );
}
