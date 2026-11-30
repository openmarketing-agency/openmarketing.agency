/** Checks resolved layout slots and verifies that the saved Markdown supports visual quotations and measurements. */

import { isElementNode, type ElementNode } from "@openuidev/lang-core";
import type { Nodes } from "mdast";
import { toString } from "mdast-util-to-string";
import { z } from "zod";

import { comparableBarValues } from "../document-visual-values";
import { parseMarkdown } from "../workspace-document";

function normalize(text: string) {
  return text.normalize("NFKC").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, "-").replace(/\s+/g, " ").trim();
}

function passages(markdown: string) {
  const text: string[] = [];
  const tableAmounts: string[] = [];
  const groups: string[][] = [];
  function visit(node: Nodes) {
    if (node.type === "list") groups.push(node.children.map((item) => normalize(toString(item))));
    if (node.type === "table") {
      const [head, ...rows] = node.children;
      const headers = head.children.map((cell) => normalize(toString(cell)));
      const table: string[] = [];
      for (const row of rows) {
        const cells = row.children.map((cell) => normalize(toString(cell)));
        text.push(cells.join(" "));
        table.push(cells.join(" "));
        // A count's unit can be the column header, with the category and bare count in the row below.
        cells.slice(1).forEach((cell, index) => {
          tableAmounts.push([cells[0], cell, headers[index + 1]].join(" "));
        });
      }
      groups.push(table);
    } else if (node.type === "paragraph" || node.type === "heading" || node.type === "code") text.push(normalize(toString(node)));
    else if ("children" in node) node.children.forEach(visit);
  }
  visit(parseMarkdown(markdown));
  return { text, measurements: [...text, ...tableAmounts], groups };
}

const barItems = z.array(z.object({ label: z.string().trim().min(1), value: z.string().trim().min(1) })).min(2);

function measurementPattern(amount: string) {
  const escaped = amount.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Exact digit boundaries distinguish 50 from 150, 50.5, -50, and bare 50 from $50 or 50%.
  return new RegExp(`(?<![\\p{L}\\p{N}\\p{Sc}.,−+\\-])${escaped}(?![\\p{L}\\p{N}\\p{Sc}%]|[.,]\\d|\\s*-\\s*\\p{Sc}?\\d)`, "iu");
}

// Require only a total the author explicitly gave for the particular list or table these bars cover.
function sourceTotal(bars: z.infer<typeof barItems>, groups: string[][]) {
  for (const group of groups) {
    if (group.length !== bars.length + 1) continue;
    const rows = new Set(group);
    for (const { label, value } of bars) {
      const amount = measurementPattern(normalize(value));
      const row = [...rows].find((entry) => entry.toLowerCase().includes(normalize(label).toLowerCase()) && amount.test(entry));
      if (row) rows.delete(row);
    }
    if (rows.size !== 1) continue;
    const remaining = [...rows][0];
    const total = /^(?:grand total|total(?: (?:budget|spend|cost))?)(?:\s*:\s*|\s+)(.+)$/i.exec(remaining)?.[1];
    if (total && comparableBarValues([bars[0].value, total])) return total;
  }
}

function barProblem(items: unknown, source: ReturnType<typeof passages>, requiredTotals?: Set<string>) {
  const bars = barItems.safeParse(items);
  const numbers = bars.success && comparableBarValues(bars.data.map((item) => item.value));
  if (!bars.success || !numbers) {
    return "ComparisonBars needs two or more exact nonnegative measurements with the same unit. Move independent targets and deadlines to KeyFigures, or qualitative descriptions to EntityList.";
  }
  const labels = bars.data.map(({ label }) => normalize(label).toLowerCase());
  if (new Set(labels).size !== labels.length) return "Give each bar a distinct category label from the source.";
  const total = labels.findIndex((label) => /^(grand total|total|total (budget|spend|cost))$/.test(label));
  if (total !== -1 && numbers.length >= 3) {
    const parts = numbers.reduce((sum, number, index) => index === total ? sum : sum + number, 0);
    if (Math.abs(parts - numbers[total]) <= Math.max(parts * 1e-12, Number.EPSILON)) {
      return `Remove the aggregate total from the bars and keep its exact value (${bars.data[total].value.slice(0, 80)}) in the chart title or an adjacent line of text. Chart only the peer categories.`;
    }
  }
  for (const [index, { label, value }] of bars.data.entries()) {
    const category = normalize(label).toLowerCase();
    const amount = measurementPattern(normalize(value));
    const grounded = source.measurements.some((passage) => {
      const row = passage.toLowerCase();
      if (!row.includes(category) || !amount.test(row)) return false;
      const peers = labels.filter((peer) => !category.includes(peer) && row.includes(peer));
      if (!peers.length) return true;
      // A paragraph may mention several categories. Keep a number with its own clause when comparing them.
      return row.split(/;|,(?!\d)|\s+(?:and|while|versus|vs\.?)\s+/).some((clause) =>
        clause.includes(category) && amount.test(clause) && !peers.some((peer) => clause.includes(peer)));
    });
    if (!grounded) {
      return `Copy each chart label and its exact formatted amount from one source row or passage. Check bar ${index + 1}. Use a table if the units or category are ambiguous.`;
    }
  }
  if (requiredTotals) {
    const total = sourceTotal(bars.data, source.groups);
    if (total) requiredTotals.add(total);
  }
}

/** Report layout and source issues after OpenUI has resolved named slots and data references. */
export function documentVisualIssue(root: ElementNode, markdown: string, fresh: boolean) {
  let source: ReturnType<typeof passages> | undefined;
  const pending: unknown[] = [root];
  const seen = new Set<object>();
  const problems = new Set<string>();
  let retryHint: "composition" | "evidence" = "evidence";
  const requiredTotals = fresh ? new Set<string>() : undefined;
  const displayed: string[] = [];
  while (pending.length) {
    const value = pending.pop();
    if (fresh && typeof value === "string") displayed.push(value);
    if (typeof value !== "object" || value === null || seen.has(value)) continue;
    seen.add(value);
    if (isElementNode(value)) {
      // OpenUI checks each slot's item type but doesn't enforce JSON Schema minItems.
      if (value.typeName === "SplitRow" && [value.props.left, value.props.right].some((column) =>
        !Array.isArray(column) || column.length === 0 || !column.every(isElementNode))) {
        retryHint = "composition";
        problems.add("Fill both SplitRow columns with document components, or put the section directly in the root Stack for full width.");
      }
      if (value.typeName === "ComparisonBars") {
        const problem = barProblem(value.props.items, source ??= passages(markdown), requiredTotals);
        if (problem) problems.add(problem);
        // A figure in the visual's own title also counts as a displayed total.
        pending.push(value.props.title);
        continue;
      }
      if (value.typeName === "PullQuote") {
        const quote = typeof value.props.quote === "string" && normalize(value.props.quote).replace(/^"(.+)"$/, "$1");
        const text = (source ??= passages(markdown)).text;
        if (!quote || !text.some((passage) => passage.includes(quote))) {
          problems.add("Use an exact passage from the Markdown for PullQuote. Present paraphrases as ordinary text.");
        }
        const attribution = value.props.attribution;
        if (typeof attribution === "string" && !text.some((passage) => passage.toLowerCase().includes(normalize(attribution).toLowerCase()))) {
          problems.add("Copy the stated speaker or work from the source for a quote attribution, or omit the attribution.");
        }
      }
      pending.push(value.props);
    } else {
      pending.push(...Object.values(value));
    }
  }
  for (const total of requiredTotals ?? []) {
    const amount = measurementPattern(total);
    if (!displayed.some((entry) => amount.test(normalize(entry)))) {
      problems.add(`The chart's source includes a total of ${total.slice(0, 80)}. Show this amount in its title or adjacent text, outside the bars.`);
    }
  }
  if (problems.size) return { retryHint, message: [...problems].join(" ") };
}
