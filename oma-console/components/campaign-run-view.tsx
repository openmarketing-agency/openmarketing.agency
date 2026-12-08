/** The Run view of one campaign session: how it ended, what it was asked, and each step it took. */
"use client";

import { useState, type ReactNode } from "react";
import {
  AlertTriangle, Check, CheckCircle2, ChevronDown, CircleDashed, Clock3, FileText, HelpCircle, MessageSquare, PencilLine, Sparkles,
  SquareTerminal, User, XCircle,
} from "lucide-react";

import type { CampaignActivityRun, CampaignActivityRunItem, CampaignActivityText } from "@/lib/server/campaign-activity";
import { useCampaignFeed } from "./use-campaign-feed";
import { MarkdownContent } from "@/components/workspace-document";

type Step = Extract<CampaignActivityRunItem, { type: "step" }>;
type Filter = "all" | "changes" | "problems";
const clock = new Intl.DateTimeFormat(undefined, { timeStyle: "medium" });
const filters: Record<Filter, string> = { all: "Everything", changes: "Changes", problems: "Problems" };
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
  if (!result) return <p className="run-muted" role="status">Loading the result…</p>;
  if (result.error) return <p className="ds-problem" role="status">{result.error}</p>;
  return <>
    <pre className="run-log" tabIndex={0} aria-label="Result">{result.data?.text || "The tool returned nothing."}</pre>
    {result.data?.nextOffset !== null && <p className="run-muted">The result continues; read it in full on the Transcript tab.</p>}
  </>;
}

/** When a trace item happened, as minutes and seconds into the run, or the clock time when the start is unknown. */
function offset(value: number | null, started: number | null) {
  if (value === null) return null;
  if (started === null) return at(value);
  const seconds = Math.max(0, Math.round(value - started));
  return <time dateTime={new Date(value * 1000).toISOString()}>{`${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`}</time>;
}

const marks = {
  read: { icon: FileText, tone: "sky" },
  change: { icon: PencilLine, tone: "mint" },
  run: { icon: SquareTerminal, tone: "lemon" },
  ask: { icon: HelpCircle, tone: "peach" },
} as const;

function StepRow({ step, path, fields, refresh, started }: {
  step: Step; path: string; fields: Record<string, string>; refresh: number; started: number | null;
}) {
  const [open, setOpen] = useState(false);
  const Mark = step.status === "error" ? XCircle : marks[step.effect].icon;
  const state = step.status === "error" ? "Failed" : step.status === "pending" ? "No result recorded" : effects[step.effect].label;
  return <li className="run-item" data-kind="step" data-status={step.status} data-effect={step.effect}>
    <span className="run-at">{offset(step.at, started)}</span>
    <span className="run-mark" data-tone={step.status === "error" ? "peach" : marks[step.effect].tone}><Mark size={15} strokeWidth={2.4} aria-hidden="true" /></span>
    <details className="run-card" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <span className="run-call" title={step.label}><strong>{step.tool || step.label}</strong>{step.target && <code>{step.target}</code>}</span>
        {step.effect === "change" && step.status !== "error" && <span className="run-badge">Changed</span>}
        <span className="run-state" aria-label={state} title={state}>
          {step.status === "error" ? <XCircle size={15} strokeWidth={2.4} /> : step.status === "pending" ? <CircleDashed size={15} strokeWidth={2.4} />
            : <Check size={15} strokeWidth={2.8} />}
        </span>
        <span className="run-outcome"><b>Result</b>{step.outcome || (step.status === "pending" ? "None recorded" : step.label)}
          <ChevronDown size={15} aria-hidden="true" /></span>
      </summary>
      {open && <div className="run-detail">
        {step.arguments && <pre className="run-log" tabIndex={0} aria-label="Arguments">{step.arguments}</pre>}
        {step.id !== null ? <StepResult path={path} fields={fields} id={step.id} refresh={refresh} />
          : <p className="run-muted">No result was recorded for this step.</p>}
      </div>}
    </details>
  </li>;
}

/** A step inside a batch the agent started at once: one compact row that opens to its arguments and result. */
function BatchRow({ step, path, fields, refresh }: { step: Step; path: string; fields: Record<string, string>; refresh: number }) {
  const [open, setOpen] = useState(false);
  const state = step.status === "error" ? "Failed" : step.status === "pending" ? "No result recorded" : effects[step.effect].label;
  return <li data-status={step.status}>
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <span className="run-call" title={step.label}><strong>{step.tool || step.label}</strong>{step.target && <code>{step.target}</code>}</span>
        <span className="run-batch-out">{step.outcome || (step.status === "pending" ? "None recorded" : "")}</span>
        <span className="run-state" aria-label={state} title={state}>
          {step.status === "error" ? <XCircle size={15} strokeWidth={2.4} /> : step.status === "pending" ? <CircleDashed size={15} strokeWidth={2.4} />
            : <Check size={15} strokeWidth={2.8} />}
        </span>
      </summary>
      {open && <div className="run-detail">
        {step.arguments && <pre className="run-log" tabIndex={0} aria-label="Arguments">{step.arguments}</pre>}
        {step.id !== null ? <StepResult path={path} fields={fields} id={step.id} refresh={refresh} />
          : <p className="run-muted">No result was recorded for this step.</p>}
      </div>}
    </details>
  </li>;
}

/** Tool calls the agent made in one go share a start time; they read as one batch, the way they ran. */
export function batches(items: CampaignActivityRunItem[]) {
  const out: (CampaignActivityRunItem | Step[])[] = [];
  for (const item of items) {
    const last = out.at(-1);
    const previous = Array.isArray(last) ? last[0] : last;
    if (item.type === "step" && item.at !== null && previous?.type === "step" && previous.at === item.at) {
      if (Array.isArray(last)) last.push(item);
      else out[out.length - 1] = [previous, item];
    } else out.push(item);
  }
  return out;
}

function Batch({ steps, path, fields, refresh, started }: {
  steps: Step[]; path: string; fields: Record<string, string>; refresh: number; started: number | null;
}) {
  const searches = steps.every((step) => /search/i.test(step.tool));
  const failed = steps.some((step) => step.status === "error");
  return <li className="run-item" data-kind="batch" data-status={failed ? "error" : undefined}>
    <span className="run-at">{offset(steps[0].at, started)}</span>
    <span className="run-mark" data-tone={failed ? "peach" : "well"}><b>×{steps.length}</b></span>
    <div className="run-batch">
      <span className="run-kicker">{steps.length} {searches ? "searches" : "tool calls"} at once</span>
      <ul>{steps.map((step, index) => <BatchRow key={`${step.id}-${index}`} step={step} path={path} fields={fields} refresh={refresh} />)}</ul>
    </div>
  </li>;
}

const textKinds = { note: { label: "Thinking", tone: "lilac" }, reply: { label: "Said", tone: "well" }, user: { label: "You", tone: "lemon" } } as const;

function RunItem({ item, path, fields, refresh, started }: {
  item: CampaignActivityRunItem; path: string; fields: Record<string, string>; refresh: number; started: number | null;
}) {
  if (item.type === "step") return <StepRow step={item} path={path} fields={fields} refresh={refresh} started={started} />;
  if (item.type === "problem") {
    return <li className="run-item" data-kind="problem" data-level={item.level}>
      <span className="run-at">{offset(item.at, started)}</span>
      <span className="run-mark" data-tone="peach"><AlertTriangle size={15} strokeWidth={2.4} aria-hidden="true" /></span>
      <div className="run-box" data-tone="peach">
        <span className="run-kicker">{item.level === "error" ? "Runtime error" : "Runtime warning"}</span>
        <p>{item.text}{item.detail.map((line, index) => <span key={index} className="run-muted"><br />{line}</span>)}</p>
      </div>
    </li>;
  }
  const kind = textKinds[item.type];
  return <li className="run-item" data-kind={item.type}>
    <span className="run-at">{offset(item.at, started)}</span>
    <span className="run-mark" data-tone={kind.tone}>{item.type === "note" ? <Sparkles size={15} strokeWidth={2.4} aria-hidden="true" />
      : item.type === "user" ? <User size={15} strokeWidth={2.4} aria-hidden="true" /> : <MessageSquare size={15} strokeWidth={2.4} aria-hidden="true" />}</span>
    <div className="run-box" data-tone={kind.tone}>
      <span className="run-kicker">{item.type === "note" && <Sparkles size={12} strokeWidth={2.6} aria-hidden="true" />}{kind.label}</span>
      <MarkdownContent className="doc-compact campaign-progress-text" text={item.text} />
    </div>
  </li>;
}

const hourMinute = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

export function RunView({ path, fields, refresh, status, head, labelledBy }: {
  path: string; fields: Record<string, string>; refresh: number; status: string;
  /** Who ran it and what it was; the run's facts and outcome sit under it in one card, and the trace follows in its own. */
  head?: ReactNode; labelledBy?: string;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const [fullTask, setFullTask] = useState(false);
  const query = new URLSearchParams({ ...fields, view: "run", offset: "0" });
  const result = useCampaignFeed<CampaignActivityRun>(`${path}?${query}`, refresh, true);
  if (!result || !result.data) {
    return <div className="run"><article className="run-head" aria-labelledby={labelledBy}>{head}
      {result ? <p className="ds-problem" role="status">{result.error}</p> : <p className="run-muted" role="status">Loading the run…</p>}
    </article></div>;
  }
  const run = result.data;
  const items = filterItems(run.items, filter);
  const longTask = (run.task?.task.length ?? 0) > 700;
  const { started, ended } = run.header;
  return <div className="run">
    <article className="run-head" aria-labelledby={labelledBy}>
    {head}
    <div className="run-sum">
    {result.error && <p className="ds-warn" role="status">{result.error}</p>}
    <ul className="run-chips" aria-label="About this run">
      {started !== null && ended !== null && <li><Clock3 size={13} strokeWidth={2.4} aria-hidden="true" />
        {hourMinute.format(new Date(started * 1000))} to {hourMinute.format(new Date(ended * 1000))}</li>}
      {runFacts(run.header).map((fact) => <li key={fact}>{fact}</li>)}
    </ul>

    <section className="run-result" aria-labelledby="campaign-run-result">
      <h4 id="campaign-run-result"><CheckCircle2 size={15} strokeWidth={2.6} aria-hidden="true" />What came out of it</h4>
      {run.result ? <MarkdownContent className="doc-compact campaign-progress-text" text={run.result} />
        : <p className="run-muted">{status ? "The run ended without a final message." : "No final message yet."}</p>}
    </section>

    {run.task && <details className="run-task">
      <summary>What it was asked: <strong>{run.task.title}</strong></summary>
      <div className={longTask && !fullTask ? "run-clipped" : undefined}>
        <MarkdownContent className="doc-compact campaign-progress-text" text={run.task.task} />
      </div>
      {longTask && <button type="button" className="ds-quiet" data-tone="link" onClick={() => setFullTask(!fullTask)}>
        {fullTask ? "Show less" : "Show the full task"}</button>}
      {run.task.preamble && <details className="run-preamble">
        <summary>Runtime instructions</summary>
        <pre className="run-log" tabIndex={0} aria-label="Runtime instructions">{run.task.preamble}</pre>
      </details>}
    </details>}
    </div>
    </article>

    <section className="run-trace" aria-labelledby="campaign-run-steps">
      <div className="run-trace-head">
        <h4 id="campaign-run-steps">Trace</h4>
        <span>Every thought and tool call, in order</span>
        <div className="run-seg" role="group" aria-label="Show steps">
          {(Object.keys(filters) as Filter[]).map((name) => <button key={name} type="button"
            aria-pressed={filter === name} onClick={() => setFilter(name)}>{filters[name]}</button>)}
        </div>
      </div>
      {items.length ? <ol className="run-items">
        {batches(items).map((item, index) => Array.isArray(item)
          ? <Batch key={`batch-${index}`} steps={item} path={path} fields={fields} refresh={refresh} started={started} />
          : <RunItem key={`${item.type}-${"id" in item ? item.id : ""}-${index}`}
            item={item} path={path} fields={fields} refresh={refresh} started={started} />)}
      </ol> : <p className="run-muted">{filter === "all" ? "No steps have been recorded yet."
        : filter === "changes" ? "This run didn’t change anything." : "No problems in this run."}</p>}
      {run.truncated && <p className="run-muted">Only the first steps are shown. The Transcript tab has the rest.</p>}
    </section>
  </div>;
}
