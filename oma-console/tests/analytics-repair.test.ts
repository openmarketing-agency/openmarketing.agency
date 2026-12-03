/** Exercises the dashboard repair, the measurement starter, and agreement between the prompt and the validator. */

import assert from "node:assert/strict";
import { test } from "node:test";

import { dashboardSystemPrompt, validateAnalyticsProgram } from "../lib/server/analytics-program";
import { compactStatCards, measurementLabel, printDashboard, recordsSection, repairDashboard, starterDashboard, tooltipsFor } from "../lib/server/analytics-repair";
import type { MeasurementField } from "../lib/server/campaign-observations";

const field = (id: string, path: MeasurementField["path"], numeric = true, metric = "search_performance", source = "google-search-console"): MeasurementField =>
  ({ id: "m" + id.repeat(16), source, account: "sc-domain:example.test", metric, unit: "count", path, numeric, periods: 1 });
const fields = [
  field("1", ["totals", "clicks"]), field("2", ["totals", "impressions"]), field("3", ["totals", "ctr"]),
  field("4", ["rows", 0, "page"], false), field("5", [], true, "followers", "linkedin"),
];
const m = (digit: string) => "data.measurements.m" + digit.repeat(16);

test("the prompt documents only what the validator accepts", () => {
  for (const name of ["Donut", "Funnel", "Heatmap", "PeriodPicker", "DateRangeFilter", "goodWhen", '"badge"', '"date"']) {
    assert.ok(!dashboardSystemPrompt.includes(name), name);
  }
  assert.match(dashboardSystemPrompt, /TimeSeries\(labels: activity\.measurements\.<id>\.labels/);
  assert.match(dashboardSystemPrompt, /Column\(label: string, values: a live binding, kind\?: "primary" \| "text" \| "number" \| "bar"\)/);
  assert.ok(dashboardSystemPrompt.length + starterDashboard(fields).length < 30_000);
});

test("the starter is a valid, story-ordered dashboard for any set of measurements", () => {
  for (const set of [fields, [], fields.slice(3, 4), fields.slice(0, 1)]) {
    const starter = starterDashboard(set);
    assert.doesNotThrow(() => validateAnalyticsProgram(starter, set), starter);
    assert.match(starter, /^section\d+ = Section\("Saved observations"/m);
  }
  const starter = starterDashboard(fields);
  // Lead KPIs and a hero trend, ranked values only in tables, and rows whose widths fill the grid.
  // Headline KPIs with change badges, led by the primary source; another source's KPI names its source.
  assert.match(starter, /section1 = Section\("Campaign at a glance", \[Kpis\(\[Kpi\("Clicks", activity\.measurements\.m1{16}\.latest, "compact", activity\.measurements\.m1{16}\.previous\)/);
  assert.match(starter, /Kpi\("LinkedIn followers"/);
  assert.match(starter, /Kpi\("CTR", activity\.measurements\.m3{16}\.latest, "number"/);
  // With one saved period there is no trend to draw; the source's measurements are compared instead.
  assert.doesNotMatch(starter, /TimeSeries/);
  assert.match(starter, /Card\("Google Search Console measurements compared", \[Bars\(activity\.snapshots\.s[0-9a-f]{16}\.labels/);
  const withHistory = starterDashboard(fields.map((item) => ({ ...item, periods: 5 })));
  assert.match(withHistory, /Card\("Clicks over time", \[TimeSeries\(/);
  assert.doesNotThrow(() => validateAnalyticsProgram(withHistory, fields));
  assert.doesNotMatch(starter, /m4{16}\.(latest|values)/);
  assert.match(starter, /Column\("Page", activity\.measurements\.m4{16}\.display, "text"\)/);
  assert.equal(measurementLabel(fields[2]), "CTR");
});

test("repairs a draft with the slips models make, keeping its own design", () => {
  const draft = [
    "Here is the dashboard:", "```",
    "root = Dashboard([filters, perf, records])",
    '$dateRange = "28d"',
    'data = Query("campaign_observations", {dateRange: $dateRange}, {extra: 1}, 30)',
    "filters = FilterBar([PeriodPicker($dateRange)])",
    'perf = Section(title: "Search performance", rows: [kpis, trend])',
    `kpis = Kpis([Kpi("Clicks", ${m("1")}.latest, "compact", 120, "up"), Kpi("Pages", ${m("4")}.latest), Kpi("CTR", ${m("3")}.values, "percent")])`,
    `trend = Row([Card("Clicks over time", [TimeSeries(${m("1")}.labels, [Series("Clicks", ${m("1")}.values)], "area")], "two-thirds", ${m("1")}.note), Card("Mix", [Donut(data.sources.labels, data.sources.counts)], "third")], 300)`,
    'records = Row([Card("Saved observations", [Table([Column("Source", data.observations.source, "badge"), Column("Period", data.observations.period, "date"), Column("Value", data.observations.value, "number")])], "full", data.observations.note)], 420)',
    "```",
  ].join("\n");
  assert.throws(() => validateAnalyticsProgram(draft, fields));
  const repaired = repairDashboard(draft, fields)!;
  assert.doesNotThrow(() => validateAnalyticsProgram(repaired.source, fields), repaired.source);
  assert.equal(repaired.major, false);
  // The model's section, titles, chart type, and series style survive; unusable parts are dropped, not guessed.
  assert.match(repaired.source, /Section\("Search performance", \[Kpis\(\[Kpi\("Clicks", activity\.measurements\.m1{16}\.latest, "compact"\), Kpi\("CTR", activity\.measurements\.m3{16}\.latest, "percent"\)\]\)/);
  assert.match(repaired.source, /Card\("Clicks over time", \[TimeSeries\([^\n]+"area"[^\n]+\], "full", activity\.measurements\.m1{16}\.note\)\], 320\)/);
  assert.doesNotMatch(repaired.source, /Donut|PeriodPicker|"badge"|"date"|Pages/);
  assert.deepEqual(repaired.changes.sort(), [
    "added the saved observations table", "bound a single value to .latest", "changed column kinds to the ones each value supports",
    "dropped a KPI comparison without a live previous value", "dropped a KPI without a live value", "dropped a card without live content",
  ]);
});

test("the column kinds in the reported error are repaired, and a draft without measurements is a major repair", () => {
  const draft = starterDashboard([]).replace('Column("Value", activity.observations.value, "text")', 'Column("Value", activity.observations.value, "number")');
  assert.throws(() => validateAnalyticsProgram(draft, []), /Use text or primary columns/);
  assert.doesNotThrow(() => validateAnalyticsProgram(repairDashboard(draft, [])!.source, []));

  const withoutMeasurements = repairDashboard(starterDashboard([]), fields)!;
  assert.equal(withoutMeasurements.major, true);
  assert.doesNotThrow(() => validateAnalyticsProgram(withoutMeasurements.source, fields));
  // The source coverage chart already on the page isn't repeated beside the new hero trend.
  assert.equal(withoutMeasurements.source.match(/activity\.sources\.counts/g)?.length, 1);
  assert.equal(repairDashboard("Sorry, I can't help with that.", fields), undefined);
});

test("measurements take one value per period, prefer the total, and compare non-overlapping periods", async () => {
  const { observationQueryResult } = await import("../lib/server/campaign-observations");
  const row = (id: number, start: string, end: string, value: number, dimensions: Record<string, string> = {}) => ({
    id, source: "google-analytics", account: "properties/1", metric: "activeUsers", unit: "count", value, dimensions,
    period_start: start + "T00:00:00+00:00", period_end: end + "T00:00:00+00:00", collected_at: end + "T06:00:00+00:00",
  });
  const users: MeasurementField = { id: "m" + "a".repeat(16), source: "google-analytics", account: "properties/1", metric: "activeUsers", unit: "count", path: [], numeric: true, label: "Active users" };
  const sessions: MeasurementField = { ...users, id: "m" + "b".repeat(16), metric: "sessions", label: "Sessions" };
  const observations = [
    row(1, "2026-10-06", "2026-11-03", 300), row(2, "2026-11-03", "2026-12-01", 477, { hostname: "clozva.shop" }),
    row(3, "2026-11-03", "2026-12-01", 485), { ...row(4, "2026-11-03", "2026-12-01", 487), metric: "sessions" },
  ];
  const result = observationQueryResult({ observations, last_collected_at: null, next_cursor: null }, [users, sessions]);
  const active = result.measurements[users.id];
  // The site total wins over the per-hostname row of the same window, and the earlier window is the baseline.
  assert.deepEqual(active.labels, ["6 Oct – 2 Nov 2026", "3 Nov – 30 Nov 2026"]);
  assert.deepEqual(active.values, [300, 485]);
  assert.equal(active.latest, 485);
  assert.equal(active.previous, 300);
  assert.equal(active.note, "28-day total · latest 3 Nov – 30 Nov 2026");
  const [snapshot] = Object.values(result.snapshots);
  assert.deepEqual(snapshot, { labels: ["Active users", "Sessions"], values: [485, 487], note: "Google Analytics 4 · latest saved period · 3 Nov – 30 Nov 2026" });
});

test("snapshot groups follow metric families, and the starter leads with active measurements", async () => {
  const { snapshotGroups } = await import("../lib/server/campaign-observations");
  const social = (metric: string, active = true, source = "instagram"): MeasurementField => ({
    id: "m" + Buffer.from(metric + source).toString("hex").padEnd(16, "0").slice(0, 16), source, account: "brand", metric,
    unit: "count", path: [], numeric: true, periods: 1, active, label: measurementLabel({ metric, path: [] }),
  });
  const instagram = ["total_interactions", "reach", "profile_views", "website_clicks", "comments_replied", "comments_unreplied", "comments_inventoried"]
    .map((metric) => social(metric, metric !== "website_clicks"));
  const x = [social("followers_count", false, "x"), social("following_count", false, "x")];
  const groups = snapshotGroups([...instagram, ...x]);
  assert.deepEqual(groups.map((group) => [group.source, group.label, group.fields.length]), [
    ["instagram", "", 4], ["instagram", "Comments", 3], ["x", "", 2],
  ]);
  const starter = starterDashboard([...instagram, ...x]);
  assert.doesNotThrow(() => validateAnalyticsProgram(starter, [...instagram, ...x]));
  // Outcomes lead; an inactive metric never takes a headline slot, and an all-zero source gets no chart.
  assert.deepEqual([...starter.matchAll(/Kpi\("([^"]+)"/g)].map(([, label]) => label).slice(0, 3), ["Total interactions", "Reach", "Profile views"]);
  assert.doesNotMatch(starter, /Kpi\("Website clicks"|X measurements compared|X count/);
  assert.match(starter, /Card\("Instagram comments", \[Bars\(activity\.snapshots\./);
});

test("rows of single-number cards become KPI strips, and stat cards beside a chart keep their row", () => {
  const a = (digit: string) => "activity.measurements.m" + digit.repeat(16);
  const records = printDashboard([recordsSection()]).split("\n").find((line) => line.startsWith("section1 = "))!.replace("section1", "records");
  const source = [
    "root = Dashboard([filters, ga, li, records])",
    ...printDashboard([]).split("\n").slice(1),
    `ga = Section("Search", [Row([Card("Clicks", [Stat(${a("1")}.latest, "compact")], "half", ${a("1")}.note), Card("Impressions", [Stat(${a("2")}.latest)], "half")], 320), Row([Card("CTR", [Stat(${a("3")}.latest, "number")], "full")], 400)])`,
    `li = Section("LinkedIn", [Row([Card("Compared", [Bars(${a("5")}.labels, [Series("Followers", ${a("5")}.values)])], "two-thirds"), Card("Followers", [Stat(${a("5")}.latest)], "third")], 320)])`,
    records,
  ].join("\n");
  assert.doesNotThrow(() => validateAnalyticsProgram(source, fields), source);
  const compact = compactStatCards(source, fields);
  assert.doesNotThrow(() => validateAnalyticsProgram(compact, fields), compact);
  // Two rows of stat cards merge into one strip, with change against the previous period.
  assert.match(compact, new RegExp(`Section\\("Search", \\[Kpis\\(\\[Kpi\\("Clicks", ${a("1")}\\.latest, "compact", ${a("1")}\\.previous\\), Kpi\\("Impressions", ${a("2")}\\.latest, "compact", ${a("2")}\\.previous\\), Kpi\\("CTR"`));
  assert.doesNotMatch(compact, /Stat\(activity\.measurements\.m1/);
  // A Stat beside a chart is the design's hero pairing, so it stays a card.
  assert.match(compact, /Card\("Followers", \[Stat\(/);
  assert.equal(compactStatCards(compact, fields), compact);
});

test("every tile and card explains what it shows on hover, from its measure's description", () => {
  const described = fields.map((item, index) => index === 0 ? { ...item, description: "Clicks from Google search results." } : item);
  const tips = tooltipsFor(starterDashboard(described), described);
  const values = Object.values(tips);
  assert.ok(values.includes("Clicks from Google search results."), JSON.stringify(tips));
  // A measure without a description still says what it is and where it comes from.
  assert.ok(values.some((tip) => tip.endsWith("from LinkedIn.")), JSON.stringify(tips));
  assert.ok(values.includes("Every saved record behind this dashboard, newest first."), "the records table explains itself");
  assert.deepEqual(tooltipsFor("not a program", described), {});
});
