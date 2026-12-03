/** Saves one dashboard per account and campaign while reading its metrics live from oma-agent. */

import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { AnalyticsDateRange, AnalyticsReport, AnalyticsView } from "../analytics";
import { getDb, writeTransaction } from "../db";
import { loadAgentWorkspace, workspaceRequest, WorkspaceRequestError } from "./agent-workspace";
import { analyticsQueryResult, summarizeAnalytics } from "./analytics-data";
import { dashboardOutline, dashboardSystemPrompt, validateAnalyticsProgram } from "./analytics-program";
import { compactStatCards, repairDashboard, starterDashboard, tooltipsFor } from "./analytics-repair";
import { campaignObservationContext, measurementField, promptSnapshotGroups, queryCampaignObservations, type MeasurementField } from "./campaign-observations";
import { readCampaignProgress } from "./campaign-progress";
import { plannedFields, planScope, readMonitoringPlan, type MonitoringPlan } from "./campaign-monitoring";

type AnalyticsKey = { userId: string; id: string };

const generatedDashboard = z.object({ source: z.string(), userMessage: z.string().min(1) });
const savedDashboard = z.object({
  source: z.string(),
  dataSource: z.literal("observations").optional(),
  generation: z.object({ systemPrompt: z.string(), userMessage: z.string().optional(), repairs: z.array(z.string()).optional() }),
  fallback: z.boolean().optional(),
  measurementFields: z.array(measurementField).optional(),
});

export async function requireAnalyticsCampaign(id: string) {
  const { records } = await loadAgentWorkspace();
  if (!records) throw new WorkspaceRequestError(503, "Check that oma-agent is running to view analytics.");
  if (!records.campaigns.some((record) => record.id === id)) {
    throw new WorkspaceRequestError(404, "Campaign not found.");
  }
}

export async function queryLegacyAnalytics(id: string, dateRange: AnalyticsDateRange) {
  const progress = await readCampaignProgress(id).catch(() => {
    throw new WorkspaceRequestError(503, "Campaign analytics are unavailable. Check oma-agent and try again.");
  });
  return analyticsQueryResult(summarizeAnalytics(progress), dateRange);
}

/** Show single-number cards as KPI strips. Keeps the source when the compacted program would not validate. */
function polishDashboard<T extends { source: string }>(dashboard: T, fields: MeasurementField[]): T {
  const source = compactStatCards(dashboard.source, fields);
  if (source === dashboard.source) return dashboard;
  try {
    return { ...dashboard, source: validateAnalyticsProgram(source, fields).source };
  } catch {
    return dashboard;
  }
}

function readLayout(key: AnalyticsKey) {
  const db = getDb();
  const row = db.prepare(`
    SELECT layout, generated_at, lease_until FROM workspace_analytics
    WHERE user_id = ? AND scope = 'campaigns' AND target_id = ?
  `).get(key.userId, key.id);
  const generating = Number(row?.lease_until) > Date.now();
  if (typeof row?.layout !== "string") return { report: null, generating, measurementFields: [] };

  // Older OpenUI reports save only the source string. Pre-OpenUI layouts cannot be rendered by OpenUI.
  const layout: unknown = JSON.parse(row.layout);
  const dashboard = typeof layout === "string" ? { source: layout, measurementFields: undefined }
    : savedDashboard.safeParse(layout).data;
  if (!dashboard) return { report: null, generating, measurementFields: [] };
  const { measurementFields = [], ...saved } = dashboard;
  // Dashboards saved before stat cards were compacted get the same layout when read.
  const report = "dataSource" in saved && saved.dataSource === "observations" ? polishDashboard(saved, measurementFields) : saved;
  return { report: { ...report, generatedAt: Number(row.generated_at) }, generating, measurementFields };
}

export function readAnalytics(key: AnalyticsKey): AnalyticsView {
  const { report, generating } = readLayout(key);
  return { report, generating };
}

/** When this process last tried a plan's first dashboard, so a failure is retried later rather than on every read. */
const autoStarted = new Map<string, number>();
export const autoRetryMs = 5 * 60_000;

/** Start the first dashboard by itself: only without one, only for a monitoring plan, and not again within the retry wait. */
export function shouldAutoGenerate(view: AnalyticsView, plan: MonitoringPlan | null, marker: string,
  started: Map<string, number>, now = Date.now()) {
  const last = started.get(marker);
  return !view.report && !view.generating && plan !== null && (last === undefined || now - last >= autoRetryMs);
}

/**
 * Read the dashboard, and start the first one as soon as the campaign has a monitoring plan: the plan names
 * every measure, so the layout doesn't wait for data and fills in as collectors save rows.
 * Generation runs on after this returns; the reader polls while `generating` is true.
 */
export async function readOrStartAnalytics(key: AnalyticsKey): Promise<AnalyticsView> {
  const view = readAnalytics(key);
  const plan = await readMonitoringPlan(key.id).then((result) => result.plan, () => null);
  if (view.report || view.generating) return withTooltips(key, view, plan);
  const marker = plan ? `${key.userId}:${key.id}:${plan.created_at}` : "";
  if (!shouldAutoGenerate(view, plan, marker, autoStarted)) return view;
  autoStarted.set(marker, Date.now());
  // The generation lease is written before generateAnalytics first awaits, so a second reader sees `generating`.
  generateAnalytics(key).catch((error: unknown) => {
    // The next read after autoRetryMs tries again; until then the tab offers Generate dashboard.
    console.warn(`First dashboard for campaign ${key.id} not generated:`, error instanceof Error ? error.message : error);
  });
  return { ...view, generating: true };
}

const planWaitMs = 5 * 60_000;
const planPollMs = 3_000;
const dashboardAttempts = 3;
const preparing = new Set<string>();

/**
 * Design a new campaign's dashboard as soon as its monitoring plan is written, without waiting for a reader or
 * for data: deploy starts the plan, this waits for it, then generates, retrying a failed attempt.
 */
export async function prepareCampaignDashboard(key: AnalyticsKey, wait = (ms: number) => new Promise((done) => setTimeout(done, ms))) {
  const marker = `${key.userId}:${key.id}`;
  if (preparing.has(marker)) return;
  preparing.add(marker);
  try {
    let plan: MonitoringPlan | null = null;
    for (const deadline = Date.now() + planWaitMs; !plan && Date.now() < deadline;) {
      await wait(planPollMs);
      const view = await readMonitoringPlan(key.id).catch(() => null);
      if (view && !view.planning) {
        if (view.error && !view.plan) throw new Error(view.error);
        plan = view.plan;
      }
    }
    if (!plan) throw new Error("the monitoring plan wasn't written in time");
    for (let attempt = 1; attempt <= dashboardAttempts; attempt++) {
      const view = readAnalytics(key);
      if (view.report && view.report.generatedAt >= Date.parse(plan.created_at)) return;
      try {
        await generateAnalytics(key, Boolean(view.report));
        return;
      } catch (error) {
        if (attempt === dashboardAttempts) throw error;
        await wait(attempt * 10_000);
      }
    }
  } catch (error) {
    // Opening the tab still starts it (readOrStartAnalytics), and Generate dashboard stays available.
    console.warn(`Dashboard for new campaign ${key.id} not prepared:`, error instanceof Error ? error.message : error);
  } finally {
    preparing.delete(marker);
  }
}

/** Each tile and card explains itself on hover, from the plan's description of its measure when there is one. */
function withTooltips(key: AnalyticsKey, view: AnalyticsView, plan: MonitoringPlan | null): AnalyticsView {
  if (view.report?.dataSource !== "observations") return view;
  const planned = new Map((plan ? plannedFields(plan, key.id) : []).map((field) => [field.id, field.description]));
  const fields = readLayout(key).measurementFields.map((field) => ({ ...field, description: planned.get(field.id) ?? field.description }));
  return { ...view, report: { ...view.report, tooltips: tooltipsFor(view.report.source, fields) } };
}

export function queryAnalytics(key: AnalyticsKey, range: AnalyticsDateRange) {
  return queryCampaignObservations(key.id, range, readLayout(key).measurementFields);
}

/**
 * With a monitoring plan, the dashboard shows what the campaign's owner needs: only the observations and
 * fields the plan names. Without one, or if the plan can't be read, every collected measurement is offered.
 */
type ObservationContext = Awaited<ReturnType<typeof campaignObservationContext>>;

async function scopedToPlan(id: string, context: ObservationContext): Promise<ObservationContext> {
  const plan = await readMonitoringPlan(id).then((view) => view.plan, () => null);
  if (!plan) return context;
  // Saved rows of a planned measure keep their sampled periods; a measure with none yet is still offered.
  const saved = new Map(planScope(plan, context.measurement_fields).map((field) => [field.id, field]));
  const fields = plannedFields(plan, id).map((field) => ({ ...field, ...saved.get(field.id), label: field.label }));
  return { ...context, observations: planScope(plan, context.observations), measurement_fields: fields,
    snapshot_groups: promptSnapshotGroups(fields) };
}

export async function generateAnalytics(key: AnalyticsKey, regenerate = false): Promise<AnalyticsView> {
  const db = getDb();
  const attempt = randomUUID();
  const now = Date.now();
  const savedKey = [key.userId, "campaigns", key.id] as const;
  const existing = writeTransaction(db, () => {
    const view = readAnalytics(key);
    if (view.report && !regenerate) return { view };
    if (view.generating) throw new WorkspaceRequestError(409, "Analytics generation is already running.");

    db.prepare(`
      INSERT INTO workspace_analytics (user_id, scope, target_id, attempt, lease_until)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(user_id, scope, target_id) DO UPDATE SET attempt = excluded.attempt, lease_until = excluded.lease_until
    `).run(...savedKey, attempt, now + 185_000);
    return { previousSource: view.report?.dataSource === "observations" ? view.report.source : undefined };
  });
  if (existing.view) return existing.view;
  const previous = existing.previousSource ? dashboardOutline(existing.previousSource) : undefined;

  try {
    const observationContext = await scopedToPlan(key.id, await campaignObservationContext(key.id, now));
    // Without sample records the agent cannot see the value structure and only repeats the example layout. A
    // monitoring plan names each measure's field, so its dashboard is designed before the first rows arrive.
    if (!observationContext.observations.length && !observationContext.measurement_fields.length) {
      throw new WorkspaceRequestError(409,
        "No observations have been collected for this campaign in the last 28 days. Refresh the data once a source has records, then generate the dashboard.");
    }
    const request = { scope: "campaigns", targetId: key.id, campaignIds: [key.id], observationContext };
    // An identical request can be answered from a provider's response cache, and the same prompt and sample
    // reliably produce the same layout. A regenerate names its request and describes the dashboard it replaces.
    const regenerateInstruction = !regenerate ? "" : `\n\nThe reader chose Regenerate (request ${attempt.slice(-12)}).`
      + (previous?.text ? " The saved dashboard, in reading order:\n" + previous.text.slice(0, 2400)
        + "\nBuild a noticeably different dashboard from the same data. Lead with other offered measurements, show them with a different chart or a table, "
        + "regroup or reorder the Sections and Rows, or change card widths and row heights. Keep the required live query, date filter, and observations table." : "");
    const fields = observationContext.measurement_fields;
    // A valid dashboard built from this campaign's own measurement IDs shows the model real bindings and sets a floor.
    const starter = starterDashboard(fields);
    const starterInstruction = "\n\nA valid starter dashboard built from this campaign's measurement_fields follows. Treat it as the minimum quality bar, "
      + "not a template: keep bindings this valid, and improve which measurements lead, the grouping by source or channel, titles, and chart choices where the data supports it.\n\n" + starter;
    let correction = "";
    let lastProblem = "";
    let lastPrompt = "";
    let lastUserMessage: string | undefined;
    let dashboard: (Omit<AnalyticsReport, "generatedAt"> & { measurementFields: MeasurementField[] }) | undefined;
    for (let attemptNo = 0; attemptNo < 2; attemptNo++) {
      const systemPrompt = dashboardSystemPrompt + starterInstruction + regenerateInstruction + correction;
      lastPrompt = systemPrompt;
      const reply = await workspaceRequest("/workspace/analytics", {
        ...request, prompt: systemPrompt,
      }, "POST", { "X-OMA-Analytics-Details": "1" });
      try {
        // Older VMs return the OpenUI source without the exact serialized user message.
        const output = typeof reply === "string" ? { source: reply } : generatedDashboard.safeParse(reply).data;
        if (!output) throw new Error("Return OpenUI Lang source as plain text.");
        if ("userMessage" in output) lastUserMessage = output.userMessage;
        let validated: ReturnType<typeof validateAnalyticsProgram>;
        let repairs: string[] | undefined;
        try {
          validated = validateAnalyticsProgram(output.source, fields);
        } catch (error) {
          // Rebuild the draft from its parsed components before asking the model again.
          // On the first attempt, accept only repairs that keep the model's own design; ask again for missing content.
          const fixed = repairDashboard(output.source, fields);
          if (!fixed || (fixed.major && attemptNo === 0)) throw error;
          try {
            validated = validateAnalyticsProgram(fixed.source, fields);
          } catch {
            throw error;
          }
          repairs = fixed.changes.length ? fixed.changes : ["rewrote the program in canonical form"];
        }
        validated = polishDashboard(validated, fields);
        if (previous?.shape && dashboardOutline(validated.source).shape === previous.shape) {
          throw new Error("Regenerate repeated the saved dashboard's arrangement with new wording at most. Change which measurements lead, the chart types, or the Section and Row order.");
        }
        dashboard = {
          ...validated,
          dataSource: "observations",
          generation: { systemPrompt, ...("userMessage" in output && { userMessage: output.userMessage }), ...(repairs && { repairs }) },
        };
        break;
      } catch (error) {
        const guidance = error instanceof Error ? error.message.replace(/\s+/g, " ").trim().slice(0, 1000) : "Follow the dashboard example.";
        lastProblem = guidance;
        correction = "\n\nYour previous dashboard failed validation. Write a new complete program that keeps the example's query, "
          + "filter and observations table and fixes this issue: " + guidance;
      }
    }
    if (!dashboard) {
      // Neither draft could be used. Save the starter built from this campaign's measurements instead of an error,
      // and say so on the dashboard. The starter always validates; if it ever doesn't, report the model's problem.
      const detail = lastProblem.length > 300 ? lastProblem.slice(0, 297) + "…" : lastProblem;
      try {
        dashboard = {
          ...validateAnalyticsProgram(starter, fields),
          dataSource: "observations",
          fallback: true,
          generation: { systemPrompt: lastPrompt, ...(lastUserMessage && { userMessage: lastUserMessage }),
            repairs: ["used the starter dashboard because both drafts failed validation. Last check: " + detail] },
        };
      } catch {
        throw new WorkspaceRequestError(502, "The default agent returned an invalid OpenUI dashboard twice. Last check: " + detail + " Try regenerating.");
      }
    }
    const { measurementFields, ...view } = dashboard;
    const report: AnalyticsReport = { ...view, generatedAt: Date.now() };
    const update = db.prepare(`
      UPDATE workspace_analytics SET layout = ?, generated_at = ?, attempt = NULL, lease_until = NULL
      WHERE user_id = ? AND scope = ? AND target_id = ? AND attempt = ?
    `).run(JSON.stringify({ ...view, measurementFields }), report.generatedAt, ...savedKey, attempt);
    if (!update.changes) throw new WorkspaceRequestError(409, "Analytics generation was superseded. Reload the report.");
    return { report, generating: false };
  } finally {
    db.prepare(`
      UPDATE workspace_analytics SET attempt = NULL, lease_until = NULL
      WHERE user_id = ? AND scope = ? AND target_id = ? AND attempt = ?
    `).run(...savedKey, attempt);
  }
}
