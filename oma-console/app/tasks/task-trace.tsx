/** One run's thinking trace: its reasoning, messages, tool calls and results, refreshed while the run is live. */

"use client";

import { useEffect, useState } from "react";
import { Brain, Wrench } from "lucide-react";

import type { TaskRun } from "@/lib/server/workspace-tasks";

const pollMs = 4000;

function Steps({ steps }: { steps: TaskRun["steps"] }) {
  return <ol className="task-trace-steps">
    {steps.map((step, index) => <li key={index} data-kind={step.kind}>
      {step.kind === "thinking" && <><span className="task-trace-label"><Brain size={13} aria-hidden="true" /> Thinking</span>
        <p>{step.text}</p></>}
      {step.kind === "message" && <p>{step.text}</p>}
      {step.kind === "tool" && <code><Wrench size={12} aria-hidden="true" /> <strong>{step.name}</strong> {step.text}</code>}
      {step.kind === "result" && <details><summary>{step.name || "tool"} result</summary><pre>{step.text || "(empty)"}</pre></details>}
    </li>)}
  </ol>;
}

export function RunTrace({ board, id, initial }: { board: string; id: string; initial: TaskRun }) {
  const [run, setRun] = useState(initial);
  const [error, setError] = useState("");
  const live = run.status === "running";

  useEffect(() => {
    if (!live) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () => fetch(`/api/tasks/${encodeURIComponent(board)}/${encodeURIComponent(id)}/runs/${run.id}`, { cache: "no-store" })
      .then(async (response) => {
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : "Couldn’t refresh this run.");
        if (stopped) return;
        setError("");
        setRun(body as TaskRun);
        // Keep following the newest step unless the reader has scrolled up.
        if (window.innerHeight + window.scrollY >= document.body.scrollHeight - 160) {
          requestAnimationFrame(() => window.scrollTo({ top: document.body.scrollHeight }));
        }
      })
      .catch((caught: unknown) => { if (!stopped) setError(caught instanceof Error ? caught.message : "Couldn’t refresh this run."); })
      .finally(() => { if (!stopped) timer = setTimeout(load, pollMs); });
    timer = setTimeout(load, pollMs);
    return () => { stopped = true; clearTimeout(timer); };
  }, [board, id, run.id, live]);

  return <section className="task-run-trace" aria-label="Thinking trace">
    {live && <p className="task-trace-live-note"><span className="task-trace-live">live</span> Updates every few seconds while the run works.</p>}
    {error && <p role="alert" className="task-feedback">{error}</p>}
    {!run.found ? <p className="task-feedback">This run’s session wasn’t found, so there is no trace to show.</p>
      : run.steps.length ? <Steps steps={run.steps} /> : <p className="task-feedback">Nothing recorded yet.</p>}
  </section>;
}
