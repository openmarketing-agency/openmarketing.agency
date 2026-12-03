/** Reads the campaign collector's saved observations and projects display values for OpenUI. */

import { createHash } from "node:crypto";
import { z } from "zod";

import type { AnalyticsDateRange, ObservationQueryResult } from "../analytics";
import { workspaceRequest, WorkspaceRequestError } from "./agent-workspace";

const observation = z.object({
  id: z.number().int().positive(),
  source: z.string(),
  account: z.string(),
  metric: z.string(),
  period_start: z.iso.datetime({ offset: true }),
  period_end: z.iso.datetime({ offset: true }),
  dimensions: z.record(z.string(), z.json()),
  value: z.json(),
  unit: z.string(),
  collected_at: z.iso.datetime({ offset: true }),
});

const observationPage = z.object({
  campaign_id: z.string(),
  observations: z.array(observation).max(100),
  last_collected_at: z.iso.datetime({ offset: true }).nullable(),
  next_cursor: z.number().int().positive().nullable(),
});
type Observation = z.infer<typeof observation>;
type ValuePath = (string | number)[];

export const measurementField = z.object({
  id: z.string().regex(/^m[a-f0-9]{16}$/),
  source: z.string(), account: z.string(), metric: z.string(), unit: z.string(),
  path: z.array(z.union([z.string(), z.number().int().nonnegative()])),
  numeric: z.boolean(),
  /** A readable name for headings and KPI labels. */
  label: z.string().optional(),
  /** One sentence saying what the number is, shown when the reader hovers its tile or card. */
  description: z.string().optional(),
  /** Distinct saved periods in the generation sample. A trend needs at least three. */
  periods: z.number().int().nonnegative().optional(),
  /** Whether the newest sampled value is a nonzero number. Designs lead with active measurements. */
  active: z.boolean().optional(),
});
export type MeasurementField = z.infer<typeof measurementField>;

/** A measurement's binding ID. A refreshed layout must never reuse an old ID for a different measurement. */
export function measurementFieldId(source: string, account: string, metric: string, unit: string, path: ValuePath) {
  return "m" + createHash("sha256").update(JSON.stringify([source, account, metric, unit, path])).digest("hex").slice(0, 16);
}

/** The snapshot groups the generation prompt lists: member fields by ID. */
export function promptSnapshotGroups(fields: MeasurementField[]) {
  return snapshotGroups(fields).map((group) => ({
    id: group.id, source: group.source, unit: group.unit, ...(group.label && { family: group.label }), fields: group.fields.map((field) => field.id),
  }));
}

const metricNames: Record<string, string> = {
  screenPageViews: "Page views", screenpageviews: "Page views", pageviews: "Page views", activeUsers: "Active users",
  newUsers: "New users", totalUsers: "Total users", engagedSessions: "Engaged sessions", engagementRate: "Engagement rate",
  bounceRate: "Bounce rate", averageSessionDuration: "Average session duration", userEngagementDuration: "Engagement time",
  conversions: "Conversions", keyEvents: "Key events", totalRevenue: "Revenue", ctr: "CTR", position: "Average position",
};
const acronyms = /\b(ctr|cpc|cpm|cpa|roi|roas|seo|url|ga4|kpi|aov|ltv|mrr|arr)\b/g;

/** A readable measurement name: a known metric name, or the last named path segment, or the metric in words. */
export function measurementLabel(field: Pick<MeasurementField, "metric" | "path">) {
  const tail = [...field.path].reverse().find((segment): segment is string => typeof segment === "string");
  const key = tail ?? field.metric;
  if (Object.hasOwn(metricNames, key)) return metricNames[key];
  const words = key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_./-]+/g, " ").trim().toLowerCase()
    .replace(acronyms, (acronym) => acronym.toUpperCase());
  return words ? words[0].toUpperCase() + words.slice(1) : "Measurement";
}

/** Ranked results such as rows.0.page change meaning between observations. */
export const rankedField = (field: Pick<MeasurementField, "path">) => field.path.some((segment) => typeof segment === "number");

export type SnapshotGroup = { id: string; source: string; account: string; unit: string; label: string; fields: MeasurementField[] };

const genericWords = new Set(["count", "counts", "total", "totals", "number", "num", "value", "values", "amount", "sum", "rate", "metric", "metrics", "daily", "lifetime"]);

/** The words of a measurement's own name: its last named path segment, or its metric. */
const metricWords = (field: Pick<MeasurementField, "metric" | "path">) => {
  const name = [...field.path].reverse().find((segment): segment is string => typeof segment === "string") ?? field.metric;
  return name.replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase().split(/[_\s.\/-]+/).filter(Boolean);
};

/**
 * Numeric measurements from one source, account, and unit, compared side by side at their latest period.
 * Metrics that share a family word, such as comments_replied and comments_unreplied or link_karma and
 * total_karma, form their own group; the rest of the source forms one general group. A group needs two members.
 */
export function snapshotGroups(fields: MeasurementField[]): SnapshotGroup[] {
  const buckets = new Map<string, MeasurementField[]>();
  for (const field of fields) {
    if (!field.numeric || rankedField(field)) continue;
    const key = JSON.stringify([field.source, field.account, field.unit]);
    buckets.set(key, [...(buckets.get(key) ?? []), field]);
  }
  const groups: SnapshotGroup[] = [];
  for (const [base, members] of buckets) {
    const count = (word: string | undefined, at: "first" | "last") => word
      ? members.filter((member) => (at === "first" ? metricWords(member)[0] : metricWords(member).at(-1)) === word).length : 0;
    const families = new Map<string, MeasurementField[]>();
    for (const field of members) {
      const words = metricWords(field);
      // A family word is shared by at least two metrics with more than one word, such as "comments" or "karma".
      // Words such as "count" or "total" describe the number, not what it measures, so they never name a family.
      const named = (word: string | undefined) => word && !genericWords.has(word) ? word : undefined;
      const family = words.length > 1 && named(words[0]) && count(words[0], "first") >= 2 ? words[0]
        : words.length > 1 && named(words.at(-1)) && count(words.at(-1), "last") >= 2 ? words.at(-1)! : "";
      families.set(family, [...(families.get(family) ?? []), field]);
    }
    const [source] = JSON.parse(base) as [string];
    for (const [family, grouped] of families) {
      if (grouped.length < 2) continue;
      // The general group keeps the original ID, so dashboards saved before families still bind.
      const key = family ? JSON.stringify([...JSON.parse(base), family]) : base;
      const id = "s" + createHash("sha256").update(key).digest("hex").slice(0, 16);
      groups.push({ id, source, account: grouped[0].account, unit: grouped[0].unit,
        label: family ? family[0].toUpperCase() + family.slice(1) : "", fields: grouped });
    }
  }
  return groups;
}

const shortSourceNames: Record<string, string> = { "google-analytics": "GA4", "google-search-console": "Search Console", "wordpress-com": "Blog" };

/** A source name short enough for a KPI label. */
export function shortSourceName(source: string) {
  return Object.hasOwn(shortSourceNames, source) ? shortSourceNames[source] : sourceName(source);
}

export function sourceName(source: string) {
  return Object.hasOwn(sourceNames, source) ? sourceNames[source]
    : source.split(/[-_]/).map((word) => word === "com" ? "com" : word[0]?.toUpperCase() + word.slice(1)).join(" ").replace(/ com$/, ".com");
}

const observationPromptBudget = 28 * 1024;
const fieldPromptBudget = 6 * 1024;
const measurementFieldLimit = 32;

const collectorFields = {
  campaign_id: z.string(),
  running: z.boolean(),
  run_id: z.string().nullable(),
  last_outcome: z.string().nullable(),
  last_finished_at: z.string().nullable(),
};
const collectorStatus = z.object({
  ...collectorFields,
  state: z.enum(["queued", "running", "idle", "unavailable"]),
  last_successful_refresh_at: z.iso.datetime({ offset: true }).nullable(),
});
// A campaign with tested collectors refreshes within the request, so the reply can already be idle.
const collectorRefresh = z.object({
  ...collectorFields,
  state: z.enum(["queued", "running", "idle"]),
  last_successful_refresh_at: z.iso.datetime({ offset: true }).nullable().optional(),
});

const day = 86_400_000;
const sourceNames: Record<string, string> = {
  "oma-publications": "OMA publications",
  "google-analytics": "Google Analytics 4",
  "google-search-console": "Google Search Console",
  "wordpress-com": "WordPress.com",
  reddit: "Reddit",
  linkedin: "LinkedIn",
  youtube: "YouTube",
  tiktok: "TikTok",
};

function campaignAnalyticsPath(id: string) {
  return `/workspace/campaigns/${encodeURIComponent(id)}/analytics`;
}

export async function readCampaignObservations(id: string, filters: URLSearchParams) {
  const query = filters.toString();
  const raw = await workspaceRequest(campaignAnalyticsPath(id) + (query ? "?" + query : ""));
  const page = observationPage.safeParse(raw);
  if (!page.success || page.data.campaign_id !== id) {
    throw new WorkspaceRequestError(503, "The agent workspace returned invalid campaign observations.");
  }
  return page.data;
}

export async function readCampaignCollector(id: string, refresh: boolean) {
  const raw = await workspaceRequest(
    campaignAnalyticsPath(id) + (refresh ? "/refresh" : "/status"), undefined, refresh ? "POST" : "GET",
  );
  const result = (refresh ? collectorRefresh : collectorStatus).safeParse(raw);
  if (!result.success || result.data.campaign_id !== id) {
    throw new WorkspaceRequestError(503, "The agent workspace returned an invalid collector status.");
  }
  return result.data;
}

const shortDate = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const longDate = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** A saved period in words: "3 Nov – 1 Dec 2026", or one day as "1 Dec 2026". */
export function periodLabel(start: string, end: string) {
  const from = Date.parse(start);
  // Period ends are exclusive, so a window that ends at a later midnight finishes the day before.
  const to = Math.max(from, Date.parse(end) - 1);
  if (Math.floor(from / day) === Math.floor(to / day)) return longDate.format(to);
  const sameYear = new Date(from).getUTCFullYear() === new Date(to).getUTCFullYear();
  return `${(sameYear ? shortDate : longDate).format(from)} – ${longDate.format(to)}`;
}

/** Dimensions in words, such as "hostname: clozva.shop". */
function dimensionLabel(dimensions: Record<string, unknown>) {
  return Object.entries(dimensions).map(([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`).join(" · ");
}

function observationWindow(range: AnalyticsDateRange, now: number) {
  const today = Math.floor(now / day) * day;
  const days = range === "7d" ? 7 : 28;
  return new URLSearchParams({
    start: new Date(today - (days - 1) * day).toISOString(),
    end: new Date(today + day).toISOString(),
    limit: "100",
  });
}

function* valueLeaves(value: Observation["value"], path: ValuePath = []): Generator<{ path: ValuePath; numeric: boolean }> {
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) yield* valueLeaves(item, [...path, index]);
  } else if (value !== null && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) yield* valueLeaves(item, [...path, key]);
  } else if (value !== null) {
    yield { path, numeric: typeof value === "number" };
  }
}

/** Offer whole records as examples alongside field IDs the saved dashboard can bind. */
export async function campaignObservationContext(id: string, now: number) {
  const window = observationWindow("28d", now);
  const page = await readCampaignObservations(id, window);
  const observations: Observation[] = [];
  let bytes = 2;
  for (const row of page.observations) {
    const rowBytes = Buffer.byteLength(JSON.stringify(row)) + 1;
    if (bytes + rowBytes <= observationPromptBudget) {
      observations.push(row);
      bytes += rowBytes;
    }
  }
  if (page.observations.length && !observations.length) {
    throw new WorkspaceRequestError(422, "The saved observation records exceed the dashboard generation limit.");
  }

  const byPath = new Map<string, MeasurementField>();
  let fieldBytes = 2;
  for (const { source, account, metric, unit, value } of observations) {
    for (const { path, numeric } of valueLeaves(value)) {
      const key = JSON.stringify([source, account, metric, unit, path]);
      const existing = byPath.get(key);
      if (existing) {
        existing.numeric &&= numeric;
      } else if (byPath.size < measurementFieldLimit) {
        const id = measurementFieldId(source, account, metric, unit, path);
        const field = { id, source, account, metric, unit, path, numeric };
        const size = Buffer.byteLength(JSON.stringify(field)) + 1;
        if (fieldBytes + size <= fieldPromptBudget) {
          byPath.set(key, field);
          fieldBytes += size;
        }
      }
    }
  }

  const fields = [...byPath.values()].map((field) => {
    const periods = periodsOf(observations, field);
    const latest = periods.length ? readValue(periods.at(-1)!.row.value, field.path) : null;
    return { ...field, label: measurementLabel(field), periods: periods.length, active: typeof latest === "number" && latest !== 0 };
  });
  return {
    ...page, observations,
    start: window.get("start"), end: window.get("end"),
    sample_truncated: page.next_cursor !== null || observations.length !== page.observations.length,
    measurement_fields: fields,
    snapshot_groups: promptSnapshotGroups(fields),
  };
}

function readValue(value: Observation["value"], path: ValuePath): Observation["value"] {
  for (const key of path) {
    if (typeof key === "number") {
      if (!Array.isArray(value) || key >= value.length) return null;
      value = value[key];
    } else {
      if (value === null || typeof value !== "object" || Array.isArray(value) || !Object.hasOwn(value, key)) return null;
      value = value[key];
    }
  }
  return value;
}

type Period = { key: string; start: number; end: number; label: string; row: Observation };

/**
 * One value per saved period, oldest first. When a period was saved more than once, such as a site total
 * and a per-hostname row, the row without dimensions is the measurement; otherwise the first row is.
 */
function periodsOf(rows: Observation[], field: MeasurementField) {
  const periods = new Map<string, Period>();
  for (const row of rows) {
    if (row.source !== field.source || row.account !== field.account || row.metric !== field.metric || row.unit !== field.unit) continue;
    const key = row.period_start + "|" + row.period_end;
    const existing = periods.get(key);
    const total = !Object.keys(row.dimensions).length;
    if (!existing || (total && Object.keys(existing.row.dimensions).length)) {
      periods.set(key, { key, start: Date.parse(row.period_start), end: Date.parse(row.period_end),
        label: periodLabel(row.period_start, row.period_end), row });
    }
  }
  return [...periods.values()].sort((a, b) => a.end - b.end || a.start - b.start);
}

const unitNotes: Record<string, string> = { count: "", ratio: "Share from 0 to 1", percent: "Percent" };

function projectMeasurements(rows: Observation[], fields: MeasurementField[]) {
  if (!fields.length) return {};
  return Object.fromEntries(fields.map((field) => {
    const periods = periodsOf(rows, field);
    const labels: string[] = [];
    const values: (number | null)[] = [];
    const display: (string | null)[] = [];
    for (const { label, row } of periods) {
      const value = readValue(row.value, field.path);
      const dimensions = Object.keys(row.dimensions).length ? ` · ${dimensionLabel(row.dimensions)}` : "";
      labels.push(label + dimensions);
      values.push(field.numeric && typeof value === "number" ? value : null);
      display.push(value !== null && typeof value !== "object" ? String(value) : null);
    }
    const last = periods.at(-1);
    // The change baseline is the newest earlier period that doesn't overlap the latest one.
    const before = last && periods.findLastIndex((period) => period.end <= last.start);
    const previous = before !== undefined && before >= 0 ? values[before] : null;
    const span = last ? Math.round((last.end - last.start) / day) : 0;
    const window = span > 1 ? `${span}-day total` : span === 1 ? "Daily value" : "";
    const unit = Object.hasOwn(unitNotes, field.unit) ? unitNotes[field.unit] : !field.path.length ? field.unit : "";
    return [field.id, {
      labels, values, display, latest: values.at(-1) ?? null, previous,
      note: display.some((value) => value !== null)
        ? [unit, window, last && `latest ${last.label}`].filter(Boolean).join(" · ")
        : "No saved values for this measurement in this period.",
    }];
  }));
}

/** The latest value of each measurement in a snapshot group, for side-by-side comparison. */
function projectSnapshots(measurements: ReturnType<typeof projectMeasurements>, fields: MeasurementField[]) {
  return Object.fromEntries(snapshotGroups(fields).map((group) => {
    const members = group.fields.filter((field) => measurements[field.id]?.latest !== null && measurements[field.id]?.latest !== undefined);
    // The note names the period only; dimensions belong to the individual measurements.
    const periods = new Set(members.map((field) => measurements[field.id].labels.at(-1)?.split(" · ")[0]));
    return [group.id, {
      labels: members.map((field) => field.label ?? measurementLabel(field)),
      values: members.map((field) => measurements[field.id].latest as number),
      note: members.length ? `${sourceName(group.source)}${group.label ? " " + group.label.toLowerCase() : ""} · latest saved period${periods.size === 1 ? " · " + [...periods][0] : "s"}`
        : "No saved values for these measurements in this period.",
    }];
  }));
}

export async function queryCampaignObservations(
  id: string, range: AnalyticsDateRange, fields: MeasurementField[] = [], now = Date.now(),
): Promise<ObservationQueryResult> {
  const page = await readCampaignObservations(id, observationWindow(range, now));
  return observationQueryResult(page, fields);
}

/** Project a page of saved observations into the live query's datasets. */
export function observationQueryResult(page: Pick<z.infer<typeof observationPage>, "observations" | "last_collected_at" | "next_cursor">, fields: MeasurementField[] = []): ObservationQueryResult {
  const rows = page.observations;
  const countsBySource = new Map<string, number>();
  const source = rows.map((row) => {
    const label = sourceName(row.source);
    countsBySource.set(label, (countsBySource.get(label) ?? 0) + 1);
    return label;
  });
  const note = rows.length === 0 ? "No saved observations in this period."
    : page.next_cursor ? "Showing the 100 newest observations in this period."
      : `${rows.length} saved observation${rows.length === 1 ? "" : "s"} in this period.`;

  const measurements = projectMeasurements(rows, fields);
  return {
    lastCollectedAt: page.last_collected_at,
    sources: {
      labels: [...countsBySource.keys()],
      counts: [...countsBySource.values()],
      total: rows.length,
      note: page.next_cursor ? "Counts of the observations shown below." : "Counts of saved observation records by source.",
    },
    observations: {
      source,
      account: rows.map((row) => row.account || "—"),
      metric: rows.map((row) => row.metric),
      period: rows.map((row) => periodLabel(row.period_start, row.period_end)),
      value: rows.map((row) => [typeof row.value === "string" ? row.value : JSON.stringify(row.value), row.unit === "count" ? "" : row.unit].filter(Boolean).join(" ")),
      dimensions: rows.map((row) => Object.keys(row.dimensions).length ? dimensionLabel(row.dimensions) : "—"),
      note,
    },
    measurements,
    snapshots: projectSnapshots(measurements, fields),
  };
}
