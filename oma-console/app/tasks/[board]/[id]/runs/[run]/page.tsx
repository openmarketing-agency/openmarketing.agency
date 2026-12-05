/** One run of a Kanban card: what the agent thought and did, step by step. */
import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { ConsoleShell } from "@/components/console-shell";
import { Loading } from "@/components/ui";
import { requireUser } from "@/lib/dal";
import { agentDisplayName } from "@/lib/agent-name";
import { taskRunPath } from "@/lib/console-links";
import { WorkspaceRequestError } from "@/lib/server/agent-workspace";
import { readTaskRun, readTaskRuns, readWorkspaceTask } from "@/lib/server/workspace-tasks";
import { taskHref } from "@/lib/tasks";
import { RunTrace } from "../../../../task-trace";
import { LocalTime } from "@/components/local-time";
import "../../../../tasks.css";

type Params = { board: string; id: string; run: string };

export default function Page({ params }: { params: Promise<Params> }) {
  return <Suspense fallback={<Loading label="Loading run…" />}><Run params={params} /></Suspense>;
}

async function Run({ params }: { params: Promise<Params> }) {
  const user = await requireUser();
  const { board, id, run: runParam } = await params;
  if (!/^[1-9][0-9]{0,11}$/.test(runParam)) notFound();
  const missing = (error: unknown) => { if (error instanceof WorkspaceRequestError && error.status === 404) notFound(); throw error; };
  const [detail, runs, run] = await Promise.all([
    readWorkspaceTask(board, id).catch(missing),
    readTaskRuns(board, id).catch(() => []),
    readTaskRun(board, id, Number(runParam)).catch(missing),
  ]);
  const number = runs.length - runs.findIndex((item) => item.id === run.id);
  const back = `${taskHref(undefined, { board, id })}#task-detail`;
  return <ConsoleShell email={user.email}><div className="task-run-page">
    <header className="task-run-heading">
      <Link className="task-run-back" href={back}><ArrowLeft size={14} aria-hidden="true" /> {detail.task.title || id}</Link>
      <h1>Run {runs.length ? number : ""} · thinking trace</h1>
      <p>{agentDisplayName({ id: run.profile, name: run.profile })} · {run.status === "running" ? "running" : run.outcome || run.status}
        {run.startedAt ? <> · started <LocalTime at={run.startedAt} /></> : null}
        {run.endedAt ? <> · ended <LocalTime at={run.endedAt} /></> : null}</p>
      {runs.length > 1 && <nav className="task-run-others" aria-label="Other runs">
        {runs.map((item, index) => <Link key={item.id} href={taskRunPath(board, id, item.id)}
          aria-current={item.id === run.id ? "page" : undefined}>Run {runs.length - index}</Link>)}
      </nav>}
    </header>
    <RunTrace key={run.id} board={board} id={id} initial={run} />
  </div></ConsoleShell>;
}
