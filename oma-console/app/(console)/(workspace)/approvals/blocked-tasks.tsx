/**
 * Tasks that stopped until a person answers them: why the agent stopped, the answers it offered, and a box for the
 * person's own instructions. Answering records the reply and continues the task in one step.
 */

"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { ArrowUpRight, Check, CircleAlert } from "lucide-react";
import { answerBlockedTask, unblockTask } from "@/app/actions/tasks";
import { Cushion } from "@/components/design-system";
import { agentDisplayName } from "@/lib/agent-name";
import { taskPath } from "@/lib/console-links";
import { maxTaskComment, type TaskActionResult } from "@/lib/tasks";
import type { BlockedTask, BlockedTasks } from "@/lib/server/blocked-tasks";

export const blockedTaskKey = ({ board, id }: { board: string; id: string }) => `${board}/${id}`;

/** One blocked task, answered with an offered option, the person's own instructions, or simply continued. */
function BlockedTaskCard({ task, focused }: { task: BlockedTask; focused: boolean }) {
  const router = useRouter();
  const prefix = useId();
  const ref = useRef<HTMLElement>(null);
  const [instructions, setInstructions] = useState("");
  const [busy, setBusy] = useState<string>();
  const [result, setResult] = useState<TaskActionResult>({});
  const { board, id, title, reason, block, comments } = task;
  const done = Boolean(result.message);

  useEffect(() => {
    if (focused) ref.current?.scrollIntoView({ block: "start" });
  }, [focused]);

  async function act(key: string, run: () => Promise<TaskActionResult>) {
    setBusy(key);
    setResult({});
    const outcome: TaskActionResult = await run().catch((): TaskActionResult => ({ error: "Couldn’t reach OMA. Try again." }));
    setBusy(undefined);
    setResult(outcome);
    if (outcome.message) router.refresh();
  }

  const answer = (choice: { option: number } | { body: string }) => block
    ? answerBlockedTask(board, id, block.event, choice)
    : Promise.resolve({ error: "Refresh the page, then answer this task." });

  return (
    <article ref={ref} className="aq-blocked-card" aria-labelledby={`${prefix}-title`} data-focused={focused || undefined}
      data-done={done || undefined}>
      <header className="aq-card-head">
        <CircleAlert className="aq-blocked-icon" size={18} aria-hidden="true" />
        <h3 id={`${prefix}-title`}>{title}</h3>
      </header>
      <div className="aq-card-sub">
        <span>{task.campaign?.name ?? task.boardName}</span>
        {task.assignee && <span>{agentDisplayName({ id: task.assignee, name: task.assignee })}</span>}
      </div>
      <div className="aq-blocked-body">
        <p className="aq-blocked-reason">{reason || "The agent didn’t say why it stopped. Open the task to see its runs."}</p>
        {comments.length > 0 && <details className="aq-blocked-comments">
          <summary>Latest {comments.length === 1 ? "comment" : `${comments.length} comments`}</summary>
          <ol>{comments.map((comment) => <li key={comment.id}>
            <strong>{comment.author ? agentDisplayName({ id: comment.author, name: comment.author }) : "Unknown author"}</strong>
            <span>{comment.userSummary?.trim() || comment.body}</span>
          </li>)}</ol>
        </details>}

        {done ? <p className="aq-blocked-done" role="status"><Check size={15} strokeWidth={3} aria-hidden="true" />{result.message}</p> : <>
          {block && block.options.length > 0 && <div className="aq-blocked-options" role="group" aria-label="Answers the task offers">
            {block.options.map((option, index) => <Cushion key={option} type="button" tone="navy" size="control"
              disabled={Boolean(busy)} onClick={() => void act(`option-${index}`, () => answer({ option: index }))}>
              {busy === `option-${index}` ? "Sending…" : option}
            </Cushion>)}
          </div>}
          <form className="aq-blocked-reply" onSubmit={(event) => {
            event.preventDefault();
            const body = instructions.trim();
            if (!body) return setResult({ error: "Write your instructions first." });
            void act("answer", () => answer({ body }));
          }}>
            <label htmlFor={`${prefix}-reply`}>{block?.options.length ? "Or tell it what to do instead" : "Tell it what to do"}</label>
            <textarea id={`${prefix}-reply`} className="ds-input" rows={2} maxLength={maxTaskComment} value={instructions}
              onChange={(event) => setInstructions(event.target.value)} disabled={Boolean(busy)}
              placeholder="Answer the question, or give new instructions…" />
            <div className="aq-blocked-actions">
              <Cushion type="submit" tone={block?.options.length ? "white" : "navy"} size="control" disabled={Boolean(busy) || !instructions.trim()}>
                {busy === "answer" ? "Sending…" : "Send and continue"}
              </Cushion>
              <Cushion type="button" size="control" disabled={Boolean(busy) || Boolean(instructions.trim())}
                title={instructions.trim() ? "Send your instructions, or clear them to continue without an answer." : undefined}
                onClick={() => void act("continue", () => unblockTask(board, id))}>
                {busy === "continue" ? "Continuing…" : "Continue"}
              </Cushion>
              <Link className="aq-blocked-open" href={taskPath(board, id)} prefetch={false}>
                Open task <ArrowUpRight size={13} aria-hidden="true" />
              </Link>
            </div>
          </form>
        </>}
        {result.error && <p className="ds-problem" role="alert">{result.error}</p>}
      </div>
    </article>
  );
}

/** The blocked tasks section of Approvals, oldest first, limited to the chosen campaign. */
export function BlockedTaskList({ blocked, items, focus }: { blocked: BlockedTasks; items: BlockedTask[]; focus?: string }) {
  if (!items.length && !blocked.error) return null;
  return (
    <section className="aq-blocked" aria-labelledby="aq-blocked-h">
      <h2 id="aq-blocked-h">Tasks waiting on you <span className="aq-chip-n" data-hot>{items.length + blocked.more}</span></h2>
      {blocked.error && <p role="alert" className="ds-problem">{blocked.error}</p>}
      <div className="aq-blocked-grid">
        {items.map((task) => <BlockedTaskCard key={blockedTaskKey(task)} task={task} focused={focus === blockedTaskKey(task)} />)}
      </div>
      {blocked.more > 0 && <p className="aq-blocked-more">
        {blocked.more} more blocked {blocked.more === 1 ? "task" : "tasks"}. Answer these first and the rest show up here.
      </p>}
    </section>
  );
}
