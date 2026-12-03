"use client";

/** Renders saved OpenUI dashboards and connects their read-only queries to the active workspace record. */

import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ThemeProvider, type ThemeProviderProps } from "@openuidev/dashboard-library";
import { Renderer, useRendererQuery } from "@openuidev/react-lang";
import { BarChart3, RefreshCw, Sparkles } from "lucide-react";

import { AnalyticsGenerationDetails } from "@/components/analytics-generation-details";
import { CampaignMonitoringPlan } from "@/components/campaign-monitoring-plan";
import { Loading } from "@/components/ui";
import {
  analyticsDateRange, legacyAnalyticsQueryTool, observationQueryTool,
  type AnalyticsCollectorStatus, type AnalyticsView, type ObservationQueryResult,
} from "@/lib/analytics";
import { AnalyticsTooltips, analyticsLibrary } from "@/lib/analytics-library";

const noTooltips: Record<string, string> = {};
import { observationDashboard } from "@/lib/observation-dashboard";
import "./workspace-analytics.css";
import { Button, buttonVariants } from "@/components/ui/button";

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const chartTint = (color: string, percent: number) => `color-mix(in srgb, ${color} ${percent}%, var(--surface))`;

export const analyticsTheme: ThemeProviderProps["lightTheme"] = {
  page: "var(--ground)", surface: "var(--surface)", surfaceSubtle: "var(--raised)",
  border: "var(--border)", borderStrong: "var(--control)", grid: "var(--border)",
  ink: "var(--text)", inkSecondary: "var(--muted)", inkMuted: "var(--muted)",
  accent: "var(--accent)", accentInk: "var(--surface)",
  series1: "var(--brand-harbor-blue)",
  series2: "var(--brand-amber)",
  series3: "color-mix(in srgb, var(--brand-sky-blue) 70%, var(--brand-ink))",
  series4: "var(--brand-ink)",
  series5: "var(--positive)",
  series6: "color-mix(in srgb, var(--brand-amber) 55%, var(--negative))",
  series7: "var(--muted)",
  series8: "color-mix(in srgb, var(--brand-harbor-blue) 70%, var(--negative))",
  mutedMark: "var(--control)",
  // The last two steps have white labels. Keep the earlier tints light enough for dark labels.
  seq1: chartTint("var(--accent)", 5), seq2: chartTint("var(--accent)", 15),
  seq3: chartTint("var(--accent)", 26), seq4: chartTint("var(--accent)", 38),
  seq5: chartTint("var(--accent)", 52), seq6: chartTint("var(--accent)", 66),
  seq7: chartTint("var(--accent)", 80), seq8: chartTint("var(--accent)", 90),
  seq9: "var(--accent)", seqInk7: "var(--text)", seqInk8: "var(--surface)", seqInk9: "var(--surface)",
  div1: "var(--negative)", div2: chartTint("var(--negative)", 65),
  div3: chartTint("var(--negative)", 45), div4: chartTint("var(--negative)", 22),
  div5: "var(--raised)", div6: chartTint("var(--accent)", 22),
  div7: chartTint("var(--accent)", 45), div8: chartTint("var(--accent)", 65),
  div9: "var(--accent)", divInk1: "var(--surface)", divInk9: "var(--surface)",
  good: "var(--positive)", goodMark: "var(--brand-green)",
  bad: "var(--negative)", badMark: "var(--negative)",
  warning: "var(--warning)", warningSoft: "var(--warning-soft)", warningMark: "var(--brand-amber)",
  info: "var(--accent)", neutralSoft: "var(--raised)", mapLand: "var(--raised)",
  radius: "14px", radiusMd: "var(--radius)", radiusSm: "6px",
  spaceSm: "12px", spaceMd: "18px", spaceLg: "22px", spaceXl: "26px", space2xl: "36px",
  // Flat fills read cleaner than the default dotted bar texture on the console palette.
  barInk: "0", texInk: "0.18", areaWash: "0.12",
  // Cards sit on the ground color like the console's document cards; tooltips float above them.
  shadow: "var(--panel-shadow)", shadowPop: "0 8px 24px #0000001f, 0 1px 3px #00000014",
};

async function requestAnalytics<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, { ...options, cache: "no-store" });
  if (response.redirected) throw new Error("Sign in again to use analytics.");
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "Couldn’t load analytics.");
  return result;
}

export function WorkspaceAnalytics({ id }: { id: string }) {
  const path = `/api/workspace/analytics/campaigns/${id}`;
  const [view, setView] = useState<AnalyticsView>();
  const [readError, setReadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [retry, setRetry] = useState(0);
  // The collector toolbar lives inside the OpenUI renderer (it needs its query state) but shows in the page header.
  const [metaSlot, setMetaSlot] = useState<HTMLElement | null>(null);
  const [actionsSlot, setActionsSlot] = useState<HTMLElement | null>(null);
  const headerSlots = useMemo(() => ({ meta: metaSlot, actions: actionsSlot }), [metaSlot, actionsSlot]);

  useEffect(() => {
    if (submitting) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function update() {
      try {
        const result = await requestAnalytics<AnalyticsView>(path, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setView(result);
        setReadError("");
        if (result.generating) timer = setTimeout(update, 3000);
      } catch (error) {
        if (!controller.signal.aborted) setReadError(error instanceof Error ? error.message : "Couldn’t load analytics.");
      }
    }
    void update();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [path, retry, submitting]);

  async function generate() {
    setActionError("");
    setSubmitting(true);
    try {
      setView(await requestAnalytics<AnalyticsView>(view?.report ? path + "?regenerate=1" : path, {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(190_000),
      }));
      setReadError("");
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Couldn’t generate analytics.");
    } finally {
      setSubmitting(false);
    }
  }

  const report = view?.report;
  const busy = submitting || Boolean(view?.generating);
  const generateButton = view && (
    <Button type="button" variant={report ? "outline" : "default"} disabled={busy} onClick={generate}>
      <Sparkles size={15} aria-hidden="true" />
      {busy ? "Generating…" : report ? "Regenerate dashboard" : "Generate dashboard"}
    </Button>
  );

  return (
    <section className="workspace-analytics" aria-labelledby="analytics-heading">
      <header className="analytics-header">
        <div className="analytics-title">
          <h2 id="analytics-heading">Analytics</h2>
          <p className="analytics-meta">
            <span className="analytics-meta-item">Campaign performance from saved observations</span>
            <span ref={setMetaSlot} className="analytics-slot" />
            {report && (
              <span className="analytics-meta-item">
                Layout generated <time dateTime={new Date(report.generatedAt).toISOString()}>{dateTime.format(report.generatedAt)}</time>
              </span>
            )}
          </p>
        </div>
        <div className="analytics-actions">
          <span ref={setActionsSlot} className="analytics-slot" />
          {report && generateButton}
        </div>
      </header>

      {readError && (
        <div className="analytics-feedback" role="alert">
          <p className="form-error">{readError}</p>
          <Button type="button" variant="outline" onClick={() => setRetry((revision) => revision + 1)}>Try again</Button>
        </div>
      )}
      {actionError && <p className="form-error" role="alert">{actionError}</p>}
      <CampaignMonitoringPlan id={id} dashboardGeneratedAt={report?.generatedAt} />
      {!view && !readError && <Loading label="Loading analytics…" />}
      {busy && <p className="analytics-notice analytics-banner" role="status">oma-agent is generating your dashboard. You can return to this tab when it’s ready.</p>}

      {view && !report && !busy && (
        <div className="analytics-empty">
          <span className="analytics-title-icon" aria-hidden="true"><BarChart3 size={20} /></span>
          <h3>Create your analytics dashboard</h3>
          <p>oma-agent designs a saved dashboard from your campaign’s measurements and their sources.</p>
          {generateButton}
        </div>
      )}

      {report?.fallback && !busy && (
        <p className="analytics-notice analytics-banner analytics-fallback" role="note">
          oma-agent’s drafts didn’t pass validation, so this dashboard was designed by the console from your campaign’s measurements.
          Regenerate to ask the agent again; details are under Generation details.
        </p>
      )}
      {report && (
        <>
          <OpenUIAnalytics
            key={report.generatedAt}
            source={report.dataSource === "observations" ? report.source : observationDashboard}
            path={path}
            collectorPath={`/api/campaigns/${id}/analytics`}
            headerSlots={headerSlots}
            tooltips={report.dataSource === "observations" ? report.tooltips : undefined}
          />
          {report.dataSource !== "observations" && <OpenUIAnalytics source={report.source} path={path} />}
        </>
      )}

      {/* Prompts and source are for inspection, so they follow the dashboard rather than push it down. */}
      {view && <AnalyticsGenerationDetails report={report} />}
    </section>
  );
}

type HeaderSlots = { meta: HTMLElement | null; actions: HTMLElement | null };

function OpenUIAnalytics({ source, path, collectorPath, headerSlots, tooltips }: {
  source: string; path: string; collectorPath?: string; headerSlots?: HeaderSlots; tooltips?: Record<string, string>;
}) {
  const [lastCollectedAt, setLastCollectedAt] = useState<string | null>(null);
  const tools = useMemo(() => ({
    async [collectorPath ? observationQueryTool : legacyAnalyticsQueryTool]({ dateRange }: Record<string, unknown>) {
      const range = analyticsDateRange.parse(dateRange);
      const params = new URLSearchParams({ dateRange: range });
      if (collectorPath) {
        params.set("source", "observations");
        const data = await requestAnalytics<ObservationQueryResult>(path + "?" + params);
        setLastCollectedAt(data.lastCollectedAt);
        return data;
      }
      return requestAnalytics(path + "?" + params);
    },
  }), [path, collectorPath]);

  return (
    <ThemeProvider lightTheme={analyticsTheme}>
      <AnalyticsTooltips.Provider value={tooltips ?? noTooltips}>
        <Renderer response={source} library={analyticsLibrary} toolProvider={tools} publishObservability={false}>
          {collectorPath && headerSlots && <DashboardToolbar path={collectorPath} lastCollectedAt={lastCollectedAt} slots={headerSlots} />}
          <Renderer.QueryError>
            <div className="analytics-feedback" role="alert">
              <p className="form-error">Couldn’t load the dashboard data.</p>
              <Renderer.Retry className={buttonVariants({ variant: "outline" })}>Try again</Renderer.Retry>
            </div>
          </Renderer.QueryError>
          <Renderer.Content className="analytics-canvas" />
        </Renderer>
      </AnalyticsTooltips.Provider>
    </ThemeProvider>
  );
}

function DashboardToolbar({ path, lastCollectedAt, slots }: { path: string; lastCollectedAt: string | null; slots: HeaderSlots }) {
  const { retry, isLoading } = useRendererQuery();
  const reloadData = useEffectEvent(() => retry());
  const wasActive = useRef(false);
  const [status, setStatus] = useState<AnalyticsCollectorStatus>();
  const [queueing, setQueueing] = useState(false);
  const [statusError, setStatusError] = useState("");
  const [refreshError, setRefreshError] = useState("");
  const active = status?.state === "queued" || status?.state === "running";

  useEffect(() => {
    if (queueing) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function check() {
      try {
        const result = await requestAnalytics<AnalyticsCollectorStatus>(path + "/status", { signal: controller.signal });
        if (controller.signal.aborted) return;
        setStatus(result);
        setStatusError("");
        const pending = result.state === "queued" || result.state === "running";
        if (wasActive.current && !pending) reloadData();
        wasActive.current = pending;
      } catch (error) {
        if (controller.signal.aborted) return;
        setStatusError(error instanceof Error ? error.message : "Couldn’t check the collector status.");
      }
      timer = setTimeout(check, wasActive.current ? 2_000 : 30_000);
    }

    void check();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [path, queueing]);

  async function refresh() {
    setQueueing(true);
    setRefreshError("");
    try {
      const result = await requestAnalytics<Omit<AnalyticsCollectorStatus, "last_successful_refresh_at"> & {
        last_successful_refresh_at?: string | null;
      }>(path + "/refresh", { method: "POST" });
      // Set even when the refresh already finished, so the next status check reloads the data.
      wasActive.current = true;
      setStatus((previous) => ({
        ...result, last_successful_refresh_at: result.last_successful_refresh_at ?? previous?.last_successful_refresh_at ?? null,
      }));
    } catch (error) {
      setRefreshError(error instanceof Error ? error.message : "Couldn’t queue an analytics refresh.");
    } finally {
      setQueueing(false);
    }
  }

  const tone = queueing || active ? "busy" : status?.state === "unavailable" || (status?.last_outcome && status.last_outcome !== "ok") ? "warning"
    : lastCollectedAt ? "ok" : "idle";

  return (
    <>
      {slots.meta && status?.last_successful_refresh_at && createPortal(
        <span className="analytics-meta-item">
          Last refresh <time dateTime={status.last_successful_refresh_at}>{dateTime.format(new Date(status.last_successful_refresh_at))}</time>
        </span>,
        slots.meta,
      )}
      {slots.actions && createPortal(
        <>
          <span className="analytics-status" data-tone={tone}>
            <span className="analytics-status-dot" aria-hidden="true" />
            <span role="status">
              {queueing ? "Refreshing data…" : status?.state === "queued" ? "Refresh queued"
                : status?.state === "running" ? "Collecting analytics…" : status?.state === "unavailable" ? "Analyst unavailable"
                  : isLoading ? "Loading observations…" : lastCollectedAt
                    ? <>Updated <time dateTime={lastCollectedAt}>{dateTime.format(new Date(lastCollectedAt))}</time></>
                    : "Waiting for observations"}
            </span>
          </span>
          <Button type="button" variant="outline" disabled={queueing || active || status?.state === "unavailable"} onClick={refresh}>
            <RefreshCw size={15} aria-hidden="true" className={active || queueing ? "analytics-spin" : undefined} /> Refresh data
          </Button>
        </>,
        slots.actions,
      )}
      {statusError && <p className="form-error" role="alert">{statusError}</p>}
      {refreshError && <p className="form-error" role="alert">{refreshError}</p>}
      {!queueing && !active && status?.last_outcome && status.last_outcome !== "ok" && (
        <p className="analytics-notice analytics-banner analytics-fallback">Previous collector result was {status.last_outcome}. Saved observations may include partial results.</p>
      )}
    </>
  );
}
