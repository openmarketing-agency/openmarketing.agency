/**
 * Tasks that stopped until a person answers them, shown in the Approvals list beside the drafts: a row in the list, and
 * the open task in the review pane with why the agent stopped, the answers it offered, and a box for the person's own
 * instructions. Answering records the reply and continues the task in one step; there is no continuing without one.
 */

"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { ArrowLeft, ArrowUpRight, Check, ChevronLeft, ChevronRight, CircleAlert } from "lucide-react";
import { answerBlockedTask } from "@/app/actions/tasks";
import { Cushion } from "@/components/design-system";
import { agentDisplayName } from "@/lib/agent-name";
import { taskPath } from "@/lib/console-links";
import { maxTaskComment, type TaskActionResult } from "@/lib/tasks";
import type { BlockedTask } from "@/lib/server/blocked-tasks";

export const blockedTaskKey = ({ board, id }: { board: string; id: string }) => `${board}/${id}`;

const noReason = "The agent didn’t say why it stopped. Open the task to see its runs.";

/** A blocked task's row in the Approvals list, drawn like a draft's. */
export function BlockedTaskItem({ task, current, onOpen, when }: {
  task: BlockedTask; current: boolean; onOpen: () => void; when: string;
}) {
  return <button type="button" className="approval-list-item" aria-current={current || undefined} onClick={onOpen}>
    <span className="aq-item-mark"><CircleAlert className="aq-blocked-icon" size={18} aria-hidden="true" /></span>
    <span className="approval-list-text">
      <span className="approval-list-title">
        <strong>{task.title}</strong>
        {when && <time className="aq-item-time" suppressHydrationWarning>{when}</time>}
      </span>
      <span className="approval-status" data-status="failed">Blocked · needs your answer</span>
      <span className="approval-list-preview">{task.reason || noReason}</span>
    </span>
  </button>;
}

/** The open blocked task, answered with an offered option or the person's own instructions. */
export function BlockedTaskReview({ task, when, position, onMove, onBack }: {
  task: BlockedTask;
  when: string;
  position?: { index: number; total: number };
  onMove?: (step: number) => void;
  onBack?: () => void;
}) {
  const router = useRouter();
  const prefix = useId();
  const [instructions, setInstructions] = useState("");
  const [busy, setBusy] = useState<string>();
  const [result, setResult] = useState<TaskActionResult>({});
  const { board, id, title, reason, block, comments } = task;
  const options = block?.options ?? [];
  const done = Boolean(result.message);

  async function answer(key: string, choice: { option: number } | { body: string }) {
    setBusy(key);
    setResult({});
    const outcome: TaskActionResult = block
      ? await answerBlockedTask(board, id, block.event, choice).catch((): TaskActionResult => ({ error: "Couldn’t reach OMA. Try again." }))
      : { error: "Refresh the page, then answer this task." };
    setBusy(undefined);
    setResult(outcome);
    if (outcome.message) router.refresh();
  }

  return (
    <article className="publication-review aq-card aq-blocked-card" aria-labelledby={`${prefix}-title`} data-done={done || undefined}>
      <header className="aq-card-head">
        {onBack && <button type="button" className="publication-back" onClick={onBack}>
          <ArrowLeft size={15} aria-hidden="true" /> All items
        </button>}
        <CircleAlert className="aq-blocked-icon" size={18} aria-hidden="true" />
        <h2 id={`${prefix}-title`}>{title}</h2>
        {when && <span className="aq-card-when" suppressHydrationWarning>blocked {when}</span>}
        {position && onMove && position.total > 1 && <div className="publication-stepper">
          <span>{position.index + 1} of {position.total}</span>
          <Cushion size="xs" className="publication-step" type="button" aria-label="Previous item" disabled={position.index === 0}
            onClick={() => onMove(-1)}><ChevronLeft size={16} aria-hidden="true" /></Cushion>
          <Cushion size="xs" className="publication-step" type="button" aria-label="Next item" disabled={position.index === position.total - 1}
            onClick={() => onMove(1)}><ChevronRight size={16} aria-hidden="true" /></Cushion>
        </div>}
      </header>
      <div className="aq-card-sub">
        <span>{task.campaign?.name ?? task.boardName}</span>
        {task.assignee && <span>{agentDisplayName({ id: task.assignee, name: task.assignee })}</span>}
      </div>

      <div className="publication-review-body" role="region" aria-label="Why the task stopped" tabIndex={0}>
        <p className="aq-blocked-reason">{reason || noReason}</p>
        {comments.length > 0 && <details className="aq-blocked-comments">
          <summary>Latest {comments.length === 1 ? "comment" : `${comments.length} comments`}</summary>
          <ol>{comments.map((comment) => <li key={comment.id}>
            <strong>{comment.author ? agentDisplayName({ id: comment.author, name: comment.author }) : "Unknown author"}</strong>
            <span>{comment.userSummary?.trim() || comment.body}</span>
          </li>)}</ol>
        </details>}
        {done && <p className="aq-blocked-done" role="status"><Check size={15} strokeWidth={3} aria-hidden="true" />{result.message}</p>}
      </div>

      {!done && <footer className="aq-card-actions aq-blocked-answer">
        {options.length > 0 && <div className="aq-blocked-options" role="group" aria-label="Answers the task offers">
          {options.map((option, index) => <Cushion key={option} type="button" tone="navy" size="control"
            disabled={Boolean(busy)} onClick={() => void answer(`option-${index}`, { option: index })}>
            {busy === `option-${index}` ? "Sending…" : option}
          </Cushion>)}
        </div>}
        <form className="aq-blocked-reply" onSubmit={(event) => {
          event.preventDefault();
          const body = instructions.trim();
          if (!body) return setResult({ error: "Write your instructions first." });
          void answer("answer", { body });
        }}>
          <label htmlFor={`${prefix}-reply`}>{options.length ? "Or tell it what to do instead" : "Tell it what to do"}</label>
          <textarea id={`${prefix}-reply`} className="ds-input" rows={2} maxLength={maxTaskComment} value={instructions}
            onChange={(event) => setInstructions(event.target.value)} disabled={Boolean(busy)}
            placeholder="Answer the question, or give new instructions…" />
          <div className="aq-blocked-actions">
            <Cushion type="submit" tone={options.length ? "white" : "navy"} size="control" disabled={Boolean(busy) || !instructions.trim()}>
              {busy === "answer" ? "Sending…" : "Send and continue"}
            </Cushion>
            <Link className="aq-blocked-open" href={taskPath(board, id)} prefetch={false}>
              Open task <ArrowUpRight size={13} aria-hidden="true" />
            </Link>
          </div>
        </form>
        {result.error && <p className="ds-problem" role="alert">{result.error}</p>}
      </footer>}
    </article>
  );
}
