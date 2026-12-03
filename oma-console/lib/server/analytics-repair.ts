/**
 * Rebuilds model-written dashboards into programs the validator accepts, and designs a starter dashboard
 * from a campaign's measurement fields. Repairs work on the parsed component tree, so a dashboard with
 * several unrelated slips is fixed in one pass instead of failing one rule at a time.
 */

import { createParser, isElementNode, type ElementNode, type LibrarySpec } from "@openuidev/lang-core";

import { observationColumns } from "../analytics";
import { observationQueryStatement } from "../observation-dashboard";
import spec from "./analytics-library.spec.json";
import { measurementLabel, rankedField, shortSourceName, snapshotGroups, sourceName, type MeasurementField, type SnapshotGroup } from "./campaign-observations";
import { repairProgram } from "./openui-repair";

const library = spec as LibrarySpec;
const parser = createParser(library.schema!, library.root);
const queryName = "activity";

/** The arguments each component may use, in positional order. The prompt and the validator share this list. */
export const dashboardArguments = {
  Dashboard: ["children"], FilterBar: ["filters"], SelectFilter: ["value", "options", "label"],
  Section: ["title", "rows", "description"], Row: ["items", "height"],
  Card: ["title", "content", "width", "subtitle"], Kpis: ["items"], Kpi: ["label", "value", "format", "previous"],
  Stat: ["value", "format"], Bars: ["labels", "series", "format"], TimeSeries: ["labels", "series", "type", "format"],
  Series: ["name", "values"], Table: ["columns"], Column: ["label", "values", "kind"],
} as const satisfies Record<string, readonly string[]>;
type Component = keyof typeof dashboardArguments;

export const rowHeights = [240, 320, 400, 480, 560, 640] as const;
export const cardWidths = ["quarter", "third", "half", "two-thirds", "three-quarters", "full"] as const;
export const valueFormats = ["number", "compact", "currency", "currency-compact", "percent", "ratio", "multiplier", "duration", "ms", "days"] as const;
const seriesTypes = ["line", "area", "bar"] as const;
const textKinds = ["primary", "text"] as const;
const numberKinds = ["number", "bar"] as const;

export const dateFilterStatement = 'filters = FilterBar([SelectFilter($dateRange, [{value: "7d", label: "Last 7 days"}, {value: "28d", label: "Last 28 days"}], "Observation period")])';

type Props = Record<string, unknown>;
type Node = ElementNode;
type Binding =
  | { dataset: "sources"; field: string }
  | { dataset: "observations"; field: string }
  | { dataset: "measurements"; id: string; field: string }
  | { dataset: "snapshots"; id: string; field: string };

function element(typeName: Component, props: Props): Node {
  return { type: "element", typeName, props, partial: false } as unknown as Node;
}

const elements = (value: unknown) => Array.isArray(value) ? value.filter(isElementNode) : [];
const text = (value: unknown) => typeof value === "string" ? value.trim() : undefined;

/** Spell out a bound value such as activity.measurements.<id>.latest. */
function pathOf(value: unknown): string | undefined {
  if (!value || typeof value !== "object" || isElementNode(value)) return;
  const node = value as { k?: string; n?: string; field?: string; obj?: unknown };
  if (node.k === "RuntimeRef" || node.k === "Ref") return node.n;
  if (node.k !== "Member") return;
  const object = pathOf(node.obj);
  return object && `${object}.${node.field}`;
}

function bindingOf(value: unknown): Binding | undefined {
  const parts = pathOf(value)?.split(".");
  if (!parts || parts[0] !== queryName) return;
  if ((parts[1] === "sources" || parts[1] === "observations") && parts.length === 3) return { dataset: parts[1], field: parts[2] };
  if ((parts[1] === "measurements" || parts[1] === "snapshots") && parts.length === 4) return { dataset: parts[1], id: parts[2], field: parts[3] };
}

/** A reference written into the rebuilt program. */
function bound(path: string) {
  const [object, ...fields] = path.split(".");
  return fields.reduce<unknown>((obj, field) => ({ k: "Member", obj, field }), { k: "RuntimeRef", n: object, refType: "query" });
}

export { measurementLabel };

const ranked = rankedField;
const labelOf = (field: MeasurementField) => field.label ?? measurementLabel(field);

/** The dashboard library's formats: "ratio" shows 0.08 as 8%, "percent" expects 8 for 8%. */
export function formatFor(field: Pick<MeasurementField, "unit" | "path" | "metric">) {
  if (/^(usd|eur|gbp|inr|currency)$/i.test(field.unit)) return "currency";
  if (/^ratio$/i.test(field.unit)) return "ratio";
  if (/^(percent|%)$/i.test(field.unit)) return "percent";
  if (/second/i.test(field.unit)) return "duration";
  if (/position|average|avg|score|ctr|rate/i.test([...field.path, field.metric].join(" "))) return "number";
  return "compact";
}

/** How much a reader cares about a measurement at a glance: outcomes first, then audience, then volume. */
function importance(field: MeasurementField) {
  const name = [field.metric, ...field.path].join(" ").toLowerCase();
  const ranks: [RegExp, number][] = [
    [/conversion|key ?events?|revenue|purchase|sign ?ups?|leads?/, 10], [/active ?users|visitors|^users|total ?users/, 9],
    [/clicks/, 9], [/interactions|engagements?$/, 8], [/reach/, 8], [/sessions/, 7], [/engagement ?rate|ctr/, 7],
    [/accounts ?engaged/, 7], [/followers|subscribers|karma/, 6], [/page ?views|profile ?views|views/, 6],
    [/new ?users/, 5], [/engaged/, 5], [/posts?|published/, 4], [/impressions/, 4], [/comments?/, 3],
  ];
  return ranks.find(([pattern]) => pattern.test(name))?.[1] ?? 3;
}

// ---------------------------------------------------------------------------------------------------------
// Printing

function print(value: unknown): string {
  if (isElementNode(value)) {
    const names = dashboardArguments[value.typeName as Component] ?? [];
    const args = names.map((name) => value.props[name]);
    while (args.length && (args.at(-1) === undefined || args.at(-1) === null)) args.pop();
    return `${value.typeName}(${args.map((arg) => arg === undefined ? "null" : print(arg)).join(", ")})`;
  }
  const path = pathOf(value);
  if (path) return path;
  if (Array.isArray(value)) return "[" + value.map(print).join(", ") + "]";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value && typeof value === "object") {
    const entries = Object.entries(value).filter(([, entry]) => entry !== undefined);
    return "{" + entries.map(([key, entry]) => `${/^[A-Za-z_]\w*$/.test(key) ? key : JSON.stringify(key)}: ${print(entry)}`).join(", ") + "}";
  }
  return "null";
}

/** Write sections as one statement each after the fixed filter, state, and live query. */
export function printDashboard(sections: Node[]) {
  const names = sections.map((_, index) => `section${index + 1}`);
  return [
    `root = Dashboard([${["filters", ...names].join(", ")}])`,
    '$dateRange = "7d"',
    observationQueryStatement,
    dateFilterStatement,
    ...sections.map((section, index) => `${names[index]} = ${print(section)}`),
  ].join("\n");
}

// ---------------------------------------------------------------------------------------------------------
// Building blocks shared by the starter and the repair

function seriesChart(type: "Bars" | "TimeSeries", field: MeasurementField, name = labelOf(field)) {
  const base = `${queryName}.measurements.${field.id}`;
  return element(type, {
    labels: bound(base + ".labels"),
    series: [element("Series", { name, values: bound(base + ".values") })],
    ...(type === "TimeSeries" && { type: "line" }),
    format: formatFor(field),
  });
}

function measurementTable(field: MeasurementField, label = labelOf(field)) {
  const base = `${queryName}.measurements.${field.id}`;
  return element("Table", { columns: [
    element("Column", { label: "Period", values: bound(base + ".labels"), kind: "primary" }),
    element("Column", { label, values: bound(base + (field.numeric ? ".values" : ".display")), kind: field.numeric ? "number" : "text" }),
  ] });
}

const columnLabels: Record<typeof observationColumns[number], string> = {
  source: "Source", account: "Account", metric: "Metric", period: "Period", value: "Value", dimensions: "Dimensions",
};

/** The required record of every saved observation, last on every dashboard. */
export function recordsSection() {
  const columns = observationColumns.map((column) => element("Column", {
    label: columnLabels[column], values: bound(`${queryName}.observations.${column}`), kind: column === "source" ? "primary" : "text",
  }));
  return element("Section", {
    title: "Saved observations",
    rows: [element("Row", { items: [element("Card", {
      title: "All saved observations", content: [element("Table", { columns })], width: "full",
      subtitle: bound(`${queryName}.observations.note`),
    })], height: 480 })],
    description: "Every record the collector saved for this campaign in the selected period.",
  });
}

function sourcesCard(width: typeof cardWidths[number]) {
  return element("Card", {
    title: "Observations by source",
    content: [element("Bars", { labels: bound(`${queryName}.sources.labels`), series: [element("Series", { name: "Observations", values: bound(`${queryName}.sources.counts`) })], format: "number" })],
    width, subtitle: bound(`${queryName}.sources.note`),
  });
}

const widthsFor = (count: number): typeof cardWidths[number] => count >= 4 ? "quarter" : count === 3 ? "third" : count === 2 ? "half" : "full";
const columnsOf: Record<typeof cardWidths[number], number> = { quarter: 3, third: 4, half: 6, "two-thirds": 8, "three-quarters": 9, full: 12 };

/** Split cards into rows of at most three. Keep the model's widths when they fill the row; otherwise share it evenly. */
function rowsOf(cards: Node[], height: typeof rowHeights[number]) {
  const rows: Node[] = [];
  for (let index = 0; index < cards.length; index += 3) {
    const items = cards.slice(index, index + 3);
    const columns = items.reduce((sum, item) => sum + (columnsOf[item.props.width as typeof cardWidths[number]] ?? 0), 0);
    if (columns !== 12) for (const item of items) item.props.width = widthsFor(items.length);
    rows.push(element("Row", { items, height }));
  }
  return rows;
}

const measurementPath = (field: MeasurementField, key: string) => bound(`${queryName}.measurements.${field.id}.${key}`);
const snapshotPath = (group: SnapshotGroup, key: string) => bound(`${queryName}.snapshots.${group.id}.${key}`);

function kpi(field: MeasurementField) {
  return element("Kpi", { label: labelOf(field), value: measurementPath(field, "latest"), format: formatFor(field), previous: measurementPath(field, "previous") });
}

function snapshotCard(group: SnapshotGroup, title: string) {
  return element("Card", {
    title,
    content: [element("Bars", { labels: snapshotPath(group, "labels"), series: [element("Series", { name: "Latest value", values: snapshotPath(group, "values") })], format: formatFor(group.fields[0]) })],
    subtitle: snapshotPath(group, "note"),
  });
}

function statCard(field: MeasurementField) {
  return element("Card", { title: labelOf(field), content: [element("Stat", { value: measurementPath(field, "latest"), format: formatFor(field) })], subtitle: measurementPath(field, "note") });
}

function trendCard(field: MeasurementField) {
  return element("Card", { title: `${labelOf(field)} over time`, content: [seriesChart("TimeSeries", field, labelOf(field))], subtitle: measurementPath(field, "note") });
}

/** Ordered, populated sections: headline KPIs and the strongest comparison, one chapter per source, details. */
function leadSections(fields: MeasurementField[], withSources = true) {
  // Without sample values every measurement counts as active.
  const active = (field: MeasurementField) => field.active !== false;
  const numeric = fields.filter((field) => field.numeric && !ranked(field));
  const details = fields.filter((field) => !field.numeric || ranked(field));
  const groups = snapshotGroups(fields).filter((group) => group.fields.some(active));
  const trend = (field: MeasurementField) => (field.periods ?? 0) >= 3 && active(field);
  const sections: Node[] = [];

  if (numeric.length) {
    // The primary source has the most active measurements. It leads with up to three headline KPIs, and the most
    // important active measurement of another source completes the strip, named with a short source name.
    const weight = (source: string) => numeric.filter((field) => field.source === source).reduce((sum, field) => sum + (active(field) ? 2 : 1), 0);
    const primary = [...new Set(numeric.map((field) => field.source))].sort((a, b) => weight(b) - weight(a))[0];
    const ordered = [...numeric].sort((a, b) => Number(active(b)) - Number(active(a))
      || Number(b.source === primary) - Number(a.source === primary) || importance(b) - importance(a));
    const candidates = ordered.filter(active).length >= 2 ? ordered.filter(active) : ordered;
    const headline: MeasurementField[] = [];
    for (const field of candidates) {
      if (headline.length < 4 && headline.filter((other) => other.source === field.source).length < 3) headline.push(field);
    }
    const kpiOf = (field: MeasurementField) => {
      const tile = kpi(field);
      if (field.source !== primary) tile.props.label = `${shortSourceName(field.source)} ${labelOf(field).toLowerCase()}`;
      return tile;
    };
    // The lead visual: a trend when there is history, else the primary source's general comparison.
    const hero = headline.find(trend);
    const lead = groups.filter((group) => group.source === primary).sort((a, b) => Number(!b.label) - Number(!a.label) || b.fields.length - a.fields.length)[0]
      ?? groups[0];
    const leadCard = hero ? trendCard(hero) : lead ? snapshotCard(lead, snapshotTitle(lead)) : undefined;
    const used = new Set<SnapshotGroup>(hero || !lead ? [] : [lead]);
    const side = numeric.find((field) => (field.unit === "ratio" || field.unit === "percent") && active(field) && !headline.includes(field) && field !== hero);
    const sideCard = side ? statCard(side) : withSources ? sourcesCard("third") : undefined;
    const rows: Node[] = [element("Kpis", { items: headline.map(kpiOf) })];
    if (leadCard) {
      leadCard.props.width = sideCard ? "two-thirds" : "full";
      if (sideCard) sideCard.props.width = "third";
      rows.push(element("Row", { items: sideCard ? [leadCard, sideCard] : [leadCard], height: 320 }));
    }
    sections.push(element("Section", {
      title: "Campaign at a glance", rows,
      description: "The latest saved value of the measurements that matter most, with change against the previous period when one exists.",
    }));

    // One chapter per source, most active first: single values as a KPI strip, then comparisons and trends.
    const sources = [...new Set(ordered.map((field) => field.source))];
    const compact: Node[] = [];
    for (const source of sources) {
      const own = numeric.filter((field) => field.source === source);
      const grouped = (field: MeasurementField) => groups.some((group) => group.fields.includes(field));
      const singles = own.filter((field) => active(field) && !grouped(field) && !headline.includes(field) && field !== side && !trend(field));
      const cards: Node[] = [
        ...groups.filter((group) => group.source === source && !used.has(group)).map((group) => snapshotCard(group, snapshotTitle(group))),
        ...own.filter(trend).filter((field) => field !== hero).slice(0, 4).map(trendCard),
      ];
      const rows: Node[] = [...(singles.length ? [element("Kpis", { items: singles.slice(0, 6).map(kpi) })] : []), ...rowsOf(cards, 320)];
      if (!rows.length) continue;
      if (!singles.length && cards.length === 1 && source !== primary) {
        compact.push(cards[0]);
        continue;
      }
      sections.push(element("Section", {
        title: sourceName(source), rows,
        description: `What ${sourceName(source)} recorded for this campaign in the selected period.`,
      }));
    }
    if (compact.length) {
      sections.push(element("Section", {
        title: compact.length === 1 ? "Other channel" : "Other channels", rows: rowsOf(compact, 320),
        description: "Each remaining channel's latest saved values, side by side.",
      }));
    }
  }

  const tables = details.slice(0, 4).map((field) => element("Card", {
    title: labelOf(field), content: [measurementTable(field, labelOf(field))], subtitle: measurementPath(field, "note"),
  }));
  if (tables.length) {
    sections.push(element("Section", { title: "Details", rows: rowsOf(tables, 400),
      description: "Text and ranked values, listed by the period they were saved for." }));
  }
  if (!numeric.length) {
    sections.unshift(element("Section", { title: "Campaign activity", rows: [
      element("Kpis", { items: [element("Kpi", { label: "Observations shown", value: bound(`${queryName}.sources.total`), format: "number" })] }),
      element("Row", { items: [sourcesCard("full")], height: 320 }),
    ], description: "How many observations each connected source saved in this period." }));
  }
  return sections;
}

/** "Instagram comments" for a family, "Instagram audience and activity" for a source's general group. */
function snapshotTitle(group: SnapshotGroup) {
  return group.label ? `${sourceName(group.source)} ${group.label.toLowerCase()}` : `${sourceName(group.source)} measurements compared`;
}

/** A complete, valid dashboard designed from this campaign's measurement fields. */
export function starterDashboard(fields: MeasurementField[]) {
  return printDashboard([...leadSections(fields), recordsSection()]);
}

// ---------------------------------------------------------------------------------------------------------
// Repair

type Context = { fields: Map<string, MeasurementField>; groups: Map<string, SnapshotGroup>; changes: Set<string> };

function measurement(binding: Binding | undefined, context: Context) {
  return binding?.dataset === "measurements" ? context.fields.get(binding.id) : undefined;
}

function format(value: unknown) {
  if (typeof value === "string" && (valueFormats as readonly string[]).includes(value)) return value;
  if (value && typeof value === "object" && !isElementNode(value) && !pathOf(value)) {
    const type = (value as { type?: unknown }).type;
    if (typeof type === "string" && (valueFormats as readonly string[]).includes(type)) return type;
  }
}

/** A single number: the latest numeric measurement or the observation total. */
function singleValue(value: unknown, context: Context) {
  const binding = bindingOf(value);
  const field = measurement(binding, context);
  if (field?.numeric) {
    if (binding!.field !== "latest") context.changes.add("bound a single value to .latest");
    return `${queryName}.measurements.${field.id}.latest`;
  }
  if (binding?.dataset === "sources" && (binding.field === "total" || binding.field === "counts")) return `${queryName}.sources.total`;
}

function fixKpi(node: Node, context: Context) {
  const value = singleValue(node.props.value, context);
  if (!value) return void context.changes.add("dropped a KPI without a live value");
  const field = measurement(bindingOf(bound(value)), context);
  const previous = bindingOf(node.props.previous);
  const keepPrevious = field && previous?.dataset === "measurements" && previous.id === field.id;
  if (node.props.previous !== undefined && node.props.previous !== null && !keepPrevious) context.changes.add("dropped a KPI comparison without a live previous value");
  return element("Kpi", { label: text(node.props.label) || (field ? labelOf(field) : "Observations shown"), value: bound(value),
    format: format(node.props.format) ?? (field && formatFor(field)), previous: keepPrevious ? measurementPath(field, "previous") : undefined });
}

function fixChart(node: Node, context: Context): Node | undefined {
  const labels = bindingOf(node.props.labels);
  const series = elements(node.props.series).filter((item) => item.typeName === "Series");
  const valueBindings = series.map((item) => bindingOf(item.props.values));
  const group = [labels, ...valueBindings].map((binding) => binding?.dataset === "snapshots" ? context.groups.get(binding.id) : undefined).find(Boolean);
  if (group) {
    if (node.typeName === "TimeSeries") context.changes.add("drew a snapshot comparison as bars");
    return element("Bars", { labels: snapshotPath(group, "labels"),
      series: [element("Series", { name: text(series[0]?.props.name) || "Latest value", values: snapshotPath(group, "values") })],
      format: format(node.props.format) ?? formatFor(group.fields[0]) });
  }
  // A measurement chart has one series whose labels and values come from the same numeric measurement.
  const field = [measurement(labels, context), ...valueBindings.map((binding) => measurement(binding, context))]
    .find((candidate) => candidate?.numeric);
  const type = node.typeName === "TimeSeries" ? "TimeSeries" : "Bars";
  if (field) {
    const name = text(series[0]?.props.name) || measurementLabel(field);
    const chart = seriesChart(type, field, name);
    chart.props.format = format(node.props.format) === "percent" && field.unit === "ratio" ? "ratio" : format(node.props.format) ?? chart.props.format;
    if (type === "TimeSeries") chart.props.type = (seriesTypes as readonly string[]).includes(node.props.type as string) ? node.props.type : "line";
    if (series.length !== 1 || measurement(labels, context) !== field) context.changes.add("matched chart labels and values to one measurement");
    return chart;
  }
  const counts = series.find((item) => bindingOf(item.props.values)?.dataset === "sources");
  if (labels?.dataset === "sources" || counts) {
    // Source labels are categories, not periods, so they always use bars.
    if (type === "TimeSeries") context.changes.add("drew source counts as bars");
    return element("Bars", {
      labels: bound(`${queryName}.sources.labels`),
      series: [element("Series", { name: text(counts?.props.name) || "Observations", values: bound(`${queryName}.sources.counts`) })],
      format: format(node.props.format) ?? "number",
    });
  }
  context.changes.add(`dropped a ${node.typeName} without live data`);
}

type ColumnPlan = { node: Node; group: string; labels?: boolean };

function fixColumn(node: Node, context: Context): ColumnPlan | undefined {
  const binding = bindingOf(node.props.values);
  const label = text(node.props.label) || "Value";
  const kind = (choices: readonly string[], fallback: string) => {
    const chosen = choices.includes(node.props.kind as string) ? node.props.kind as string : fallback;
    if (chosen !== node.props.kind && node.props.kind !== undefined) context.changes.add("changed column kinds to the ones each value supports");
    return chosen;
  };
  if (binding?.dataset === "observations" && (observationColumns as readonly string[]).includes(binding.field)) {
    return { group: "observations", node: element("Column", { label, values: bound(`${queryName}.observations.${binding.field}`), kind: kind(textKinds, binding.field === "source" ? "primary" : "text") }) };
  }
  if (binding?.dataset === "sources" && (binding.field === "labels" || binding.field === "counts")) {
    const counts = binding.field === "counts";
    return { group: "sources", labels: !counts, node: element("Column", { label, values: bound(`${queryName}.sources.${binding.field}`), kind: counts ? kind(numberKinds, "number") : kind(textKinds, "primary") }) };
  }
  if (binding?.dataset === "snapshots" && context.groups.has(binding.id) && (binding.field === "labels" || binding.field === "values")) {
    const base = `${queryName}.snapshots.${binding.id}`;
    return binding.field === "labels"
      ? { group: binding.id, labels: true, node: element("Column", { label, values: bound(base + ".labels"), kind: kind(textKinds, "primary") }) }
      : { group: binding.id, node: element("Column", { label, values: bound(base + ".values"), kind: kind(numberKinds, "number") }) };
  }
  const field = measurement(binding, context);
  if (field && binding?.dataset === "measurements") {
    const base = `${queryName}.measurements.${field.id}`;
    if (binding.field === "labels") return { group: field.id, labels: true, node: element("Column", { label, values: bound(base + ".labels"), kind: kind(textKinds, "primary") }) };
    if (field.numeric && binding.field !== "display") {
      return { group: field.id, node: element("Column", { label, values: bound(base + ".values"), kind: kind(numberKinds, "number") }) };
    }
    return { group: field.id, node: element("Column", { label, values: bound(base + ".display"), kind: kind(textKinds, "text") }) };
  }
  context.changes.add("dropped table columns without live data");
}

function fixTable(node: Node, context: Context): Node | undefined {
  const plans = elements(node.props.columns).map((column) => fixColumn(column, context)).filter((plan) => plan !== undefined);
  if (!plans.length) return;
  // A table shows one dataset. Keep the group of the first column and drop the rest.
  const group = plans[0].group;
  const kept = plans.filter((plan) => plan.group === group);
  if (kept.length < plans.length) context.changes.add("split a table that mixed datasets");
  const field = context.fields.get(group);
  if (field && !kept.some((plan) => plan.labels)) {
    kept.unshift({ group, labels: true, node: element("Column", { label: "Period", values: bound(`${queryName}.measurements.${field.id}.labels`), kind: "primary" }) });
  }
  if (context.groups.has(group) && !kept.some((plan) => plan.labels)) {
    kept.unshift({ group, labels: true, node: element("Column", { label: "Measurement", values: bound(`${queryName}.snapshots.${group}.labels`), kind: "primary" }) });
  }
  return element("Table", { columns: kept.map((plan) => plan.node) });
}

function fixContent(node: Node, context: Context): Node | undefined {
  switch (node.typeName) {
    case "Stat": {
      const value = singleValue(node.props.value, context);
      const field = value && measurement(bindingOf(bound(value)), context);
      return value ? element("Stat", { value: bound(value), format: format(node.props.format) ?? (field && formatFor(field)) }) : undefined;
    }
    case "Bars": case "TimeSeries": return fixChart(node, context);
    case "Table": return fixTable(node, context);
    default:
      context.changes.add(`replaced unsupported ${node.typeName} content`);
  }
}

function fixSubtitle(value: unknown, context: Context) {
  if (typeof value === "string") return value;
  const binding = bindingOf(value);
  if (binding?.field !== "note") return;
  if (binding.dataset === "snapshots") return context.groups.has(binding.id) ? bound(`${queryName}.snapshots.${binding.id}.note`) : undefined;
  if (binding.dataset !== "measurements") return bound(`${queryName}.${binding.dataset}.note`);
  const field = measurement(binding, context);
  return field && bound(`${queryName}.measurements.${field.id}.note`);
}

function fixCard(node: Node, context: Context): Node | undefined {
  const content = elements(node.props.content).map((item) => fixContent(item, context)).filter((item) => item !== undefined);
  if (!content.length) return void context.changes.add("dropped a card without live content");
  const width = (cardWidths as readonly string[]).includes(node.props.width as string) ? node.props.width : undefined;
  return element("Card", { title: text(node.props.title) ?? "", content, width, subtitle: fixSubtitle(node.props.subtitle, context) });
}

function fixRows(rows: Node[], context: Context): Node[] {
  const fixed: Node[] = [];
  for (const row of rows) {
    if (row.typeName === "Kpis") {
      const items = elements(row.props.items).map((item) => item.typeName === "Kpi" ? fixKpi(item, context) : undefined).filter((item) => item !== undefined);
      if (items.length) fixed.push(element("Kpis", { items: items.slice(0, 6) }));
      continue;
    }
    const cards = (row.typeName === "Card" ? [row] : elements(row.props.items)).map((card) => fixCard(card, context)).filter((card) => card !== undefined);
    if (!cards.length) continue;
    const height = Number(row.props.height);
    const snapped = (rowHeights as readonly number[]).includes(height) ? height
      : rowHeights.reduce((best, option) => Math.abs(option - height) < Math.abs(best - height) ? option : best, 320);
    const table = cards.some((card) => elements(card.props.content).some((item) => item.typeName === "Table"));
    fixed.push(...rowsOf(cards, (Number.isFinite(height) ? snapped : table ? 480 : 320) as typeof rowHeights[number]));
  }
  return fixed;
}

/** Restore the single live query and date state, renaming the model's query references to `activity`. */
function restoreQuery(source: string) {
  let output = source;
  const query = new RegExp(`^\\s*([A-Za-z_]\\w*)\\s*=\\s*Query\\(.*$`, "m").exec(output);
  if (query && query[1] !== queryName) {
    output = output.replace(new RegExp(`\\b${query[1]}\\.(sources|observations|measurements)\\b`, "g"), `${queryName}.$1`);
  }
  output = output.replace(/^\s*[A-Za-z_]\w*\s*=\s*Query\(.*$/gm, "").replace(/^\s*\$dateRange\s*=.*$/gm, "");
  return [output.trim(), '$dateRange = "7d"', observationQueryStatement].join("\n");
}

function hasCompleteRecords(sections: Node[]) {
  return sections.some((section) => elements(section.props.rows).some((row) => elements(row.props.items).some((card) => {
    if (bindingOf(card.props.subtitle)?.field !== "note" || bindingOf(card.props.subtitle)?.dataset !== "observations") return false;
    const fields = new Set(elements(card.props.content).flatMap((item) => elements(item.props.columns))
      .map((column) => bindingOf(column.props.values)).filter((binding) => binding?.dataset === "observations").map((binding) => binding!.field));
    return observationColumns.every((column) => fields.has(column));
  })));
}

/** Remove partial record tables; the canonical records section replaces them. */
function withoutRecords(sections: Node[]) {
  return sections.flatMap((section) => {
    const rows = elements(section.props.rows).flatMap((row) => {
      if (row.typeName !== "Row") return [row];
      const items = elements(row.props.items).flatMap((card) => {
        const content = elements(card.props.content).filter((item) => !elements(item.props.columns)
          .some((column) => bindingOf(column.props.values)?.dataset === "observations"));
        return content.length ? [element("Card", { ...card.props, content })] : [];
      });
      return items.length ? [element("Row", { ...row.props, items })] : [];
    });
    return rows.length ? [element("Section", { ...section.props, rows })] : [];
  });
}

const usesMeasurement = (sections: Node[]) => {
  let used = false;
  const visit = (value: unknown) => {
    if (used) return;
    const binding = bindingOf(value);
    if ((binding?.dataset === "measurements" && ["latest", "values", "display"].includes(binding.field)) || (binding?.dataset === "snapshots" && binding.field === "values")) used = true;
    else if (isElementNode(value)) Object.values(value.props).forEach(visit);
    else if (Array.isArray(value)) value.forEach(visit);
  };
  sections.forEach(visit);
  return used;
};

/**
 * Rebuild a model-written dashboard: keep its sections, titles, chart choices, and order where they can be
 * bound to live data, fix arguments the validator rejects, and add the required filter, query, and records.
 * Returns undefined when nothing in the draft can be used.
 */
export function repairDashboard(value: string, fields: MeasurementField[] = []) {
  const context: Context = { fields: new Map(fields.map((field) => [field.id, field])), groups: new Map(snapshotGroups(fields).map((group) => [group.id, group])), changes: new Set() };
  let root: Node | null | undefined;
  try {
    const draft = repairProgram(value, library.schema as Parameters<typeof repairProgram>[1]);
    root = parser.parse(restoreQuery(draft)).root;
  } catch {
    return;
  }
  if (!root) return;
  const top = root.typeName === "Dashboard" ? elements(root.props.children) : [root];
  const loose: Node[] = [];
  let sections: Node[] = [];
  for (const child of top) {
    if (child.typeName === "FilterBar") continue;
    if (child.typeName === "Section") {
      const rows = fixRows(elements(child.props.rows), context);
      if (rows.length) sections.push(element("Section", { title: text(child.props.title) ?? "", rows, description: text(child.props.description) || undefined }));
    } else loose.push(child);
  }
  const looseRows = fixRows(loose, context);
  if (looseRows.length) sections.unshift(element("Section", { title: "", rows: looseRows }));
  if (!sections.length) return;
  if (!hasCompleteRecords(sections)) {
    sections = withoutRecords(sections);
    sections.push(recordsSection());
    context.changes.add("added the saved observations table");
  }
  let major = false;
  if (fields.length && !usesMeasurement(sections)) {
    // The draft shows none of the offered measurements. Lead with them, without repeating a source chart it already has.
    const hasSources = printDashboard(sections).includes(`${queryName}.sources.counts`);
    sections.unshift(...leadSections(fields, !hasSources).filter((section) => section.props.title !== "Details"));
    context.changes.add("added the campaign measurements");
    major = true;
  }
  // `major` marks a repair that adds content of the console's choosing rather than fixing the model's own design.
  return { source: printDashboard(sections), changes: [...context.changes], major };
}


// ---------------------------------------------------------------------------------------------------------
// Layout polish

/** The Stat inside a card that shows nothing else, or undefined. */
function soleStat(card: Node) {
  const content = card.typeName === "Card" ? elements(card.props.content) : [];
  return content.length === 1 && content[0].typeName === "Stat" ? content[0] : undefined;
}

/**
 * Turn rows of single-number cards into KPI strips. A Card that holds one Stat fills a whole row height
 * (240px or more) for one figure, so a dashboard of them reads as empty boxes. A strip shows the same
 * figures side by side, with change against the previous period. Rows that mix a Stat with a chart keep
 * their layout. Returns the source unchanged when nothing applies or the program is not section-shaped.
 */
export function compactStatCards(source: string, fields: MeasurementField[] = []) {
  let root: Node | null | undefined;
  try {
    root = parser.parse(source).root;
  } catch {
    return source;
  }
  const top = root?.typeName === "Dashboard" ? elements(root.props.children) : [];
  if (!top.length || top.some((child) => child.typeName !== "FilterBar" && child.typeName !== "Section")) return source;
  const byId = new Map(fields.map((field) => [field.id, field]));
  let changed = false;

  const kpiOf = (card: Node, stat: Node) => {
    const binding = bindingOf(stat.props.value);
    const field = binding?.dataset === "measurements" ? byId.get(binding.id) : undefined;
    return element("Kpi", {
      label: text(card.props.title) || (field ? labelOf(field) : "Value"), value: stat.props.value,
      format: stat.props.format ?? (field && formatFor(field)),
      previous: field?.numeric ? measurementPath(field, "previous") : undefined,
    });
  };

  const sections = top.filter((child) => child.typeName === "Section").map((section) => {
    const rows: Node[] = [];
    let strip: Node[] = [];
    const flush = () => {
      // Strips of up to four read as one line on a wide screen; longer runs split evenly.
      const lines = Math.ceil(strip.length / 4);
      const size = Math.ceil(strip.length / Math.max(lines, 1));
      for (let index = 0; index < strip.length; index += size) rows.push(element("Kpis", { items: strip.slice(index, index + size) }));
      strip = [];
    };
    for (const row of elements(section.props.rows)) {
      const cards = row.typeName === "Row" ? elements(row.props.items) : [];
      if (row.typeName === "Kpis") {
        strip.push(...elements(row.props.items));
        continue;
      }
      if (cards.length && cards.every(soleStat)) {
        strip.push(...cards.map((card) => kpiOf(card, soleStat(card)!)));
        changed = true;
        continue;
      }
      flush();
      rows.push(row);
    }
    flush();
    return element("Section", { ...section.props, rows });
  });
  return changed ? printDashboard(sections) : source;
}


// ---------------------------------------------------------------------------------------------------------
// Tooltips

const datasetInfo: Record<string, string> = {
  sources: "How many records each connected source has saved in this period.",
  observations: "Every saved record behind this dashboard, newest first.",
};

/** Every binding anywhere inside a node, in reading order. */
function bindingsIn(value: unknown, found: Binding[] = []): Binding[] {
  const binding = bindingOf(value);
  if (binding) {
    found.push(binding);
  } else if (isElementNode(value)) {
    Object.values(value.props).forEach((prop) => bindingsIn(prop, found));
  } else if (Array.isArray(value)) {
    value.forEach((item) => bindingsIn(item, found));
  }
  return found;
}

/**
 * What each KPI tile and card shows, in one sentence for its hover tooltip, keyed by the tile's label or the
 * card's title: the description of the first measurement it binds, or what the sources and records datasets
 * are. Computed on every read, so saved dashboards get tooltips too and a new plan's descriptions apply at once.
 */
export function tooltipsFor(source: string, fields: MeasurementField[]): Record<string, string> {
  let root: Node | null | undefined;
  try {
    root = parser.parse(source).root;
  } catch {
    return {};
  }
  const byId = new Map(fields.map((field) => [field.id, field]));
  const tips: Record<string, string> = {};
  const infoOf = (node: Node) => {
    for (const binding of bindingsIn(node.typeName === "Kpi" ? node.props.value : node.props.content)) {
      if (binding.dataset === "measurements") {
        const field = byId.get(binding.id);
        if (field) return field.description ?? `${labelOf(field)} from ${sourceName(field.source)}.`;
      } else if (binding.dataset in datasetInfo) {
        return datasetInfo[binding.dataset];
      }
    }
  };
  const visit = (value: unknown) => {
    if (Array.isArray(value)) return value.forEach(visit);
    if (!isElementNode(value)) return;
    const name = text(value.typeName === "Kpi" ? value.props.label : value.typeName === "Card" ? value.props.title : undefined);
    const info = name && infoOf(value);
    if (name && info && !(name in tips)) tips[name] = info;
    Object.values(value.props).forEach(visit);
  };
  visit(root);
  return tips;
}
