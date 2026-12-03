/** The Run view of one campaign session: how it ended, what it was asked, and each step it took. */
"use client";

import { useState } from "react";
import { AlertTriangle, CheckCircle2, CircleDashed, HelpCircle, PencilLine, SquareTerminal, XCircle } from "lucide-react";

import type { CampaignActivityRun, CampaignActivityRunItem, CampaignActivityText } from "@/lib/server/campaign-activity";
import { useCampaignFeed } from "./use-campaign-feed";
import { Button } from "@/components/ui/button";
import { MarkdownContent } from "@/components/workspace-document";

type Step = Extract<CampaignActivityRunItem, { type: "step" }>;
type Filter = "all" | "changes" | "problems";
const clock = new Intl.DateTimeFormat(undefined, { timeStyle: "medium" });
const filters: Record<Filter, string> = { all: "All steps", changes: "Changes", problems: "Problems" };
const effects = {
  change: { icon: PencilLine, label: "Changed something" },
  run: { icon: SquareTerminal, label: "Ran a command" },
  ask: { icon: HelpCircle, label: "Asked you" },
  read: { icon: CheckCircle2, label: "Read" },
} as const;

function at(value: number | null) {
  return value === null ? null : <time dateTime={new Date(value * 1000).toISOString()}>{clock.format(new Date(value * 1000))}</time>;
}

export function duration(seconds: number) {
  const whole = Math.max(0, Math.round(seconds));
  const hours = Math.floor(whole / 3600), minutes = Math.floor((whole % 3600) / 60), rest = whole % 60;
  return hours ? `${hours}h ${minutes}m` : minutes ? `${minutes}m ${rest}s` : `${rest}s`;
}

function thousands(count: number) {
  return count >= 1000 ? `${(count / 1000).toFixed(1).replace(/\.0$/, "")}k` : String(count);
}

/** The facts line under the title: only what the run actually has. */
export function runFacts(header: CampaignActivityRun["header"]) {
  const facts: string[] = [];
  if (header.started !== null && header.ended !== null) facts.push(duration(header.ended - header.started));
  facts.push(`${header.steps} ${header.steps === 1 ? "step" : "steps"}`);
  if (header.changes) facts.push(`${header.changes} ${header.changes === 1 ? "change" : "changes"}`);
  if (header.failed) facts.push(`${header.failed} failed`);
  if (header.modelCalls) facts.push(`${header.modelCalls} model calls · peak context ${thousands(header.peakContext)} tokens`);
  const counted = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
  const runtime = [header.errors && counted(header.errors, "error"), header.warnings && counted(header.warnings, "warning")].filter(Boolean);
  if (runtime.length) facts.push(`${runtime.join(", ")} in the runtime`);
  return facts;
}

/** Which items a filter keeps; notes stay only in the full list. */
export function filterItems(items: CampaignActivityRunItem[], filter: Filter) {
  if (filter === "changes") return items.filter((item) => item.type === "step" && item.effect === "change");
  if (filter === "problems") return items.filter((item) => item.type === "problem" || (item.type === "step" && item.status === "error"));
  return items;
}

function StepResult({ path, fields, id, refresh }: { path: string; fields: Record<string, string>; id: number; refresh: number }) {
  const query = new URLSearchParams({ ...fields, view: "message", message: String(id), offset: "0" });
  const result = useCampaignFeed<CampaignActivityText>(`${path}?${query}`, refresh, false);
  if (!result) return <p role="status">Loading the result…</p>;
  if (result.error) return <p className="form-error" role="status">{result.error}</p>;
  return <>
    <pre className="campaign-activity-log" tabIndex={0} aria-label="Result">{result.data?.text || "The tool returned nothing."}</pre>
    {result.data?.nextOffset !== null && <p className="campaign-run-muted">The result continues; read it in full on the Transcript tab.</p>}
  </>;
}

function StepRow({ step, path, fields, refresh }: { step: Step; path: string; fields: Record<string, string>; refresh: number }) {
  const [open, setOpen] = useState(false);
  const Icon = step.status === "error" ? XCircle : step.status === "pending" ? CircleDashed : effects[step.effect].icon;
  const state = step.status === "error" ? "Failed" : step.status === "pending" ? "No result recorded" : effects[step.effect].label;
  return <li className="campaign-run-step" data-status={step.status} data-effect={step.effect}>
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <Icon aria-label={state} size={16} />
        <span className="campaign-run-step-text">
          <strong>{step.label}</strong>{step.target && <> <code>{step.target}</code></>}
          {step.outcome && <span className="campaign-run-outcome"> — {step.outcome}</span>}
        </span>
        {step.effect === "change" && step.status !== "error" && <span className="campaign-run-badge">Changed</span>}
        {at(step.at)}
      </summary>
      {open && <div className="campaign-run-step-detail">
        <p className="campaign-run-muted">Tool <code>{step.tool}</code></p>
        {step.arguments && <pre className="campaign-activity-log" tabIndex={0} aria-label="Arguments">{step.arguments}</pre>}
        {step.id !== null ? <StepResult path={path} fields={fields} id={step.id} refresh={refresh} />
          : <p className="campaign-run-muted">No result was recorded for this step.</p>}
      </div>}
    </details>
  </li>;
}

function RunItem({ item, path, fields, refresh }: { item: CampaignActivityRunItem; path: string; fields: Record<string, string>; refresh: number }) {
  if (item.type === "step") return <StepRow step={item} path={path} fields={fields} refresh={refresh} />;
  if (item.type === "problem") {
    return <li className="campaign-run-problem" data-level={item.level}>
      <AlertTriangle aria-label={item.level === "error" ? "Runtime error" : "Runtime warning"} size={16} />
      <span>{item.text}{item.detail.map((line, index) => <span key={index} className="campaign-run-muted"><br />{line}</span>)}</span>
      {at(item.at)}
    </li>;
  }
  return <li className={`campaign-run-${item.type}`}>
    {item.type === "user" && <strong>You</strong>}
    <MarkdownContent className="doc-compact campaign-progress-text" text={item.text} />
  </li>;
}

export function RunView({ path, fields, refresh, status }: {
  path: string; fields: Record<string, string>; refresh: number; status: string;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const [fullTask, setFullTask] = useState(false);
  const query = new URLSearchParams({ ...fields, view: "run", offset: "0" });
  const result = useCampaignFeed<CampaignActivityRun>(`${path}?${query}`, refresh, true);
  if (!result) return <p role="status">Loading the run…</p>;
  if (!result.data) return <p className="form-error" role="status">{result.error}</p>;
  const run = result.data;
  const items = filterItems(run.items, filter);
  const longTask = (run.task?.task.length ?? 0) > 700;
  return <div className="campaign-run">
    {result.error && <p className="campaign-progress-warning" role="status">{result.error}</p>}
    <p className="campaign-run-facts">{runFacts(run.header).join(" · ")}</p>

    <section aria-labelledby="campaign-run-result">
      <h4 id="campaign-run-result">Result</h4>
      {run.result ? <MarkdownContent className="doc-compact campaign-progress-text" text={run.result} />
        : <p className="campaign-run-muted">{status ? "The run ended without a final message." : "No final message yet."}</p>}
    </section>

    {run.task && <section aria-labelledby="campaign-run-task">
      <h4 id="campaign-run-task">{run.task.title}</h4>
      <div className={longTask && !fullTask ? "campaign-run-clipped" : undefined}>
        <MarkdownContent className="doc-compact campaign-progress-text" text={run.task.task} />
      </div>
      {longTask && <Button type="button" variant="outline" onClick={() => setFullTask(!fullTask)}>
        {fullTask ? "Show less" : "Show the full task"}</Button>}
      {run.task.preamble && <details className="campaign-run-preamble">
        <summary>Runtime instructions</summary>
        <pre className="campaign-activity-log" tabIndex={0} aria-label="Runtime instructions">{run.task.preamble}</pre>
      </details>}
    </section>}

    <section aria-labelledby="campaign-run-steps">
      <div className="campaign-run-steps-heading">
        <h4 id="campaign-run-steps">Steps</h4>
        <div className="campaign-progress-filters" role="group" aria-label="Show steps">
          {(Object.keys(filters) as Filter[]).map((name) => <Button key={name} type="button" variant="ghost"
            aria-pressed={filter === name} onClick={() => setFilter(name)}>{filters[name]}</Button>)}
        </div>
      </div>
      {items.length ? <ol className="campaign-run-items">
        {items.map((item, index) => <RunItem key={`${item.type}-${"id" in item ? item.id : ""}-${index}`}
          item={item} path={path} fields={fields} refresh={refresh} />)}
      </ol> : <p className="campaign-run-muted">{filter === "all" ? "No steps have been recorded yet."
        : filter === "changes" ? "This run didn’t change anything." : "No problems in this run."}</p>}
      {run.truncated && <p className="campaign-run-muted">Only the first steps are shown. The Transcript tab has the rest.</p>}
    </section>
  </div>;
}
