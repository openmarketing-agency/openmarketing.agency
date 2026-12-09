import { Suspense } from "react";
import Link from "next/link";
import { Box, ChevronRight, Circle, CircleAlert, CircleCheck, CircleDashed, Clock, MessageSquare, X } from "lucide-react";
import { ConsoleShell } from "@/components/console-shell";
import { Loading } from "@/components/ui";
import { requireUser } from "@/lib/dal";
import { maintenanceBoard } from "@/lib/incidents";
import { requireAgentSetup } from "@/lib/server/agent-setup";
import { WorkspaceRequestError } from "@/lib/server/agent-workspace";
import { listWorkspaceTasks, readTaskRuns, readWorkspaceTask } from "@/lib/server/workspace-tasks";
import { approvalsPath, blockedTaskPath, taskRunPath } from "@/lib/console-links";
import { blockedReason, groupTasks, selectTaskBoard, selectTaskCard, taskHref, taskStatusLabel } from "@/lib/tasks";
import { TaskActions } from "./task-actions";
import { LocalTime } from "@/components/local-time";
import { KanbanBody } from "@/components/kanban-body";
import { MarkdownContent } from "@/components/workspace-document";
import { agentDisplayName, agentInitials } from "@/lib/agent-name";
import "@/components/workspace-document.css";
import "./tasks.css";
import { Cushion } from "@/components/design-system";

type Query = { board?: string | string[]; task?: string | string[] };
export const instant = false;
const dateFormat = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", timeZone: "UTC" });

function StatusIcon({ status }: { status: string }) {
  const props = { className: "task-status-icon", "data-status": status, size: 16, "aria-hidden": true } as const;
  switch (status) {
    case "blocked": return <CircleAlert {...props} />;
    case "review": case "triage": return <CircleDashed {...props} />;
    case "running": case "scheduled": return <Clock {...props} />;
    case "ready": case "done": return <CircleCheck {...props} />;
    default: return <Circle {...props} />;
  }
}

function TaskDate({ at }: { at: number }) {
  const date = new Date(at * 1000);
  return <time dateTime={date.toISOString()}>{dateFormat.format(date)}</time>;
}

export default function Page({ searchParams }: { searchParams: Promise<Query> }) {
  return <Suspense fallback={<Loading label="Loading tasks…" />}><Tasks searchParams={searchParams} /></Suspense>;
}

async function Tasks({ searchParams }: { searchParams: Promise<Query> }) {
  const user = await requireUser();
  const query = await searchParams;
  const boardFilter = query.board === "" ? undefined : query.board;
  // Exact Maintenance links must work before campaign setup without opening other boards.
  if (boardFilter !== maintenanceBoard) requireAgentSetup(user.id);
  const boards = await listWorkspaceTasks().catch(() => null);
  const filteredBoard = selectTaskBoard(boards ?? [], boardFilter);
  const visible = boardFilter === undefined ? boards ?? [] : filteredBoard ? [filteredBoard] : [];
  const all = groupTasks(visible);
  // Blocked tasks wait on a person, so they are answered in Approvals and left out of this list.
  const groups = all.filter(({ status }) => status !== "blocked");
  const blockedCount = all.find(({ status }) => status === "blocked")?.rows.length ?? 0;
  const total = groups.reduce((count, group) => count + group.rows.length, 0);
  const unread = visible.filter((board) => board.unavailable);
  const selection = selectTaskCard(boards ?? [], query.task, boardFilter);
  const hasSelection = selection !== null && boards !== null;
  return (
    <ConsoleShell email={user.email}><div className="tasks-page" data-detail={hasSelection || undefined}>
      <header className="ds-page-head tasks-heading">
        <div><h1>Tasks</h1><p>Kanban tasks across all workspace boards.</p></div>
      </header>
      {!boards ? <div className="tasks-empty" role="alert"><strong>Tasks unavailable</strong>
        <p>Couldn’t load Kanban tasks. Check that oma-agent is running, then refresh this page.</p>
      </div> : boardFilter !== undefined && !filteredBoard ? (
        <div className="tasks-empty" role="status"><strong>Board unavailable</strong>
          <p>This board was not found. <Link href={taskHref()}>View all boards</Link></p>
        </div>
      ) : (
        <>
          <div className="tasks-toolbar">
            <p>{total} {total === 1 ? "task" : "tasks"} <span aria-hidden="true">·</span> {visible.length} {visible.length === 1 ? "board" : "boards"}</p>
            {boards.length > 1 && <form action="/tasks">
              <label className="sr-only" htmlFor="task-board-filter">Filter by board</label>
              <select className="ds-input" id="task-board-filter" name="board" defaultValue={filteredBoard?.slug ?? ""} key={filteredBoard?.slug ?? "all"}>
                <option value="">All boards</option>
                {boards.map((board) => <option key={board.slug} value={board.slug}>{board.name}</option>)}
              </select>
              <Cushion size="control" type="submit">Apply</Cushion>
            </form>}
          </div>
          {unread.length > 0 && <p className="tasks-warning" role="status">Couldn’t load {unread.map((board) => board.name).join(", ")}. The list may be incomplete.</p>}
          {blockedCount > 0 && <p className="tasks-warning" role="status">
            {blockedCount} blocked {blockedCount === 1 ? "task waits" : "tasks wait"} for your answer.{" "}
            <Link href={approvalsPath()}>Answer in Approvals</Link>
          </p>}
          {query.task !== undefined && !selection && <p className="tasks-warning" role="status">Task not found on this board.</p>}
          <div className="tasks-layout">
            {hasSelection && selection && (
              <aside className="task-detail" id="task-detail" aria-labelledby="task-detail-title" tabIndex={-1}>
                <Suspense key={`${selection.board}/${selection.id}`} fallback={<Loading label="Loading task…" />}>
                  <TaskPanel board={selection.board} id={selection.id} filter={filteredBoard?.slug}
                    boardName={boards.find((board) => board.slug === selection.board)?.name ?? selection.board} />
                </Suspense>
              </aside>
            )}
            <div className="task-groups">
              {groups.map(({ status, rows }) => (
                <details className="task-group" data-status={status} key={status} open>
                  <summary><ChevronRight className="task-chevron" size={15} aria-hidden="true" />
                    <StatusIcon status={status} /><span>{taskStatusLabel(status)}</span><small>{rows.length}</small>
                  </summary>
                  <ul>
                    {rows.map(({ board, task }) => {
                      const selected = selection?.board === board.slug && selection.id === task.id;
                      return <li key={`${board.slug}/${task.id}`}>
                        <Link className="task-row" href={`${taskHref(filteredBoard?.slug, { board: board.slug, id: task.id })}#task-detail`}
                          prefetch={false} aria-current={selected ? "true" : undefined}>
                          <span className="task-row-id" title={task.id}>{task.id}</span>
                          <span className="task-row-title"><StatusIcon status={status} />{task.title || "Untitled task"}</span>
                          <span className="task-row-meta">
                            <span className="task-board-chip" title={board.name}><Box size={13} aria-hidden="true" /><span>{board.name}</span></span>
                            {task.commentCount > 0 && <span className="task-comment-count" aria-label={`${task.commentCount} comments`}>
                              <MessageSquare size={13} aria-hidden="true" />{task.commentCount}
                            </span>}
                            {task.assignee && <span className="task-assignee" title={task.assignee}>{task.assignee}</span>}
                            {task.createdAt && <TaskDate at={task.createdAt} />}
                          </span>
                        </Link>
                      </li>;
                    })}
                  </ul>
                </details>
              ))}
              {total === 0 && unread.length === 0 && <div className="tasks-empty"><strong>No tasks yet</strong>
                <p>{filteredBoard ? "There are no tasks on this board." : "Tasks will appear here when they’re added to a Kanban board."}</p>
              </div>}
            </div>
          </div>
        </>
      )}
    </div></ConsoleShell>
  );
}

/** The task's runs, newest first, each linking to its own page with the thinking trace. */
async function TaskRuns({ board, id }: { board: string; id: string }) {
  const runs = await readTaskRuns(board, id).catch(() => null);
  return <details className="task-detail-section" open>
    <summary><h3>Runs {runs && <small>{runs.length}</small>}</h3><ChevronRight className="task-chevron" size={16} aria-hidden="true" /></summary>
    <div className="task-detail-section-body">
      {!runs ? <p className="task-feedback">Couldn’t load this task’s runs.</p>
        : !runs.length ? <p className="task-feedback">No runs yet. They appear once an agent picks this task up.</p>
        : <ol className="task-runs">
          {runs.map((run, index) => <li key={run.id}>
            <Link href={taskRunPath(board, id, run.id)} className="task-run-link">
              <span><strong>Run {runs.length - index}</strong> · {agentDisplayName({ id: run.profile, name: run.profile })}</span>
              <span className="task-run-meta" data-status={run.status}>
                {run.status === "running" ? "Running" : run.outcome || run.status}
                {run.startedAt ? <> · <LocalTime at={run.startedAt} /></> : null}
              </span>
              <span className="task-run-open">Thinking trace <ChevronRight size={14} aria-hidden="true" /></span>
            </Link>
          </li>)}
        </ol>}
    </div>
  </details>;
}

async function TaskPanel({ board, id, filter, boardName }: { board: string; id: string; filter?: string; boardName: string }) {
  const close = <Link className="ds-icon-btn task-detail-close" href={taskHref(filter)} scroll={false} aria-label="Close task details"><X size={18} strokeWidth={2.4} aria-hidden="true" /></Link>;
  const detail = await readWorkspaceTask(board, id).then(
    (value) => ({ value }),
    (error: unknown) => ({ missing: error instanceof WorkspaceRequestError && error.status === 404 }),
  );
  if ("missing" in detail) {
    return <header className="task-detail-heading"><div><h2 id="task-detail-title">Task unavailable</h2>
      <p role="alert">{detail.missing ? "Task not found on this board." : "Couldn’t load this task. Refresh and try again."}</p></div>{close}</header>;
  }
  const { task, body, userSummary, blockReason, comments, commentsOmitted } = detail.value;
  const blocker = task.status === "blocked" ? blockedReason({ blockReason, failure: task.failure }) : "";
  return (
    <>
      <header className="task-detail-heading">
        <div><p className="task-detail-meta"><Box size={14} aria-hidden="true" /> {boardName} <span>·</span> {task.id}</p>
          <h2 id="task-detail-title">{task.title || "Untitled task"}</h2>
          <p className="task-detail-meta"><StatusIcon status={task.status} /> {taskStatusLabel(task.status)}{task.assignee ? ` · ${task.assignee}` : ""}</p>
        </div>
        {close}
      </header>
      <div className="task-detail-content" role="region" aria-label="Task details and comments" tabIndex={0}>
        <details className="task-detail-section" open>
          <summary><h3>Details</h3><ChevronRight className="task-chevron" size={16} aria-hidden="true" /></summary>
          <div className="task-detail-section-body">
            {task.status === "blocked" && <div className="tasks-warning"><strong>Why it’s blocked</strong>
              <MarkdownContent className="doc-compact" text={blocker || (userSummary?.trim() || body ? "The task below says what it needs." : "No reason was recorded.")} />
              <p><Link href={blockedTaskPath(board, id)}>Answer it in Approvals</Link></p>
            </div>}
            <KanbanBody body={body} userSummary={userSummary} className="doc-compact task-detail-text" originalLabel="Original task description" />
            {task.summary && task.summary !== body && task.summary !== blocker && (
              <div className="task-detail-update"><h4>Latest update</h4><MarkdownContent className="doc-compact task-detail-text" text={task.summary} /></div>
            )}
            {!body && !userSummary?.trim() && !task.summary && task.status !== "blocked" && <p className="task-feedback">No details yet.</p>}
          </div>
        </details>
        <TaskRuns board={board} id={id} />
        <details className="task-detail-section" open>
          <summary><h3>Comments <small>{comments.length + commentsOmitted}</small></h3><ChevronRight className="task-chevron" size={16} aria-hidden="true" /></summary>
          <div className="task-detail-section-body">
            {commentsOmitted > 0 && <p className="task-feedback">Showing the latest {comments.length} comments. The full history is available on the Kanban dashboard.</p>}
            {comments.length ? <ol className="task-comments">
              {comments.map((comment) => {
                const author = comment.author ? agentDisplayName({ id: comment.author, name: comment.author }) : "Unknown author";
                return <li key={comment.id}>
                  <div className="task-comment-heading">
                    <span className="task-comment-avatar" aria-hidden="true">{agentInitials(author)}</span>
                    <strong title={comment.author || undefined}>{author}</strong>
                    {comment.at && <TaskDate at={comment.at} />}
                  </div>
                  <KanbanBody body={comment.body} userSummary={comment.userSummary} className="doc-compact task-detail-text" originalLabel="Original comment" plain />
                </li>;
              })}
            </ol> : <p className="task-feedback">No comments yet.</p>}
          </div>
        </details>
      </div>
      <TaskActions key={`${board}/${id}`} board={board} id={id} status={task.status} />
    </>
  );
}
