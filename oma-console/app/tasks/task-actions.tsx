"use client";

import { startTransition, useActionState, useState } from "react";
import { Archive, CircleCheck, Square, Unlock } from "lucide-react";
import { commentOnTask, operateTask, unblockTask } from "@/app/actions/tasks";
import { maxTaskComment, type TaskActionResult } from "@/lib/tasks";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

type Operation = "stop" | "complete" | "archive";
const operations: { action: Operation; label: string; busy: string; confirm: string; icon: typeof Square; when: (status: string) => boolean }[] = [
  { action: "stop", label: "Stop", busy: "Stopping…", confirm: "Stop it?", icon: Square, when: (status) => status === "running" || status === "ready" },
  { action: "complete", label: "Mark done", busy: "Marking…", confirm: "Mark done?", icon: CircleCheck,
    when: (status) => ["running", "ready", "blocked", "review"].includes(status) },
  { action: "archive", label: "Archive", busy: "Archiving…", confirm: "Archive it?", icon: Archive, when: (status) => status !== "archived" },
];

/** Stop, Mark done and Archive; each asks once more on the button itself before it acts. */
function TaskOperations({ board, id, status, busy }: { board: string; id: string; status: string; busy: boolean }) {
  const [armed, setArmed] = useState<Operation>();
  const [result, run, working] = useActionState(async (_previous: TaskActionResult, action: Operation) => {
    setArmed(undefined);
    return operateTask(board, id, action);
  }, {});
  const available = operations.filter((operation) => operation.when(status));
  if (!available.length) return null;
  return <div className="task-operations">
    <div className="task-action-buttons">
      {available.map(({ action, label, busy: busyLabel, confirm, icon: Icon }) =>
        <Button key={action} type="button" variant={armed === action ? "default" : "ghost"} size="sm" disabled={busy || working}
          onClick={() => { if (armed !== action) { setArmed(action); return; } startTransition(() => run(action)); }}
          onBlur={() => setArmed((current) => current === action ? undefined : current)}>
          <Icon size={14} aria-hidden="true" />{working ? busyLabel : armed === action ? confirm : label}
        </Button>)}
    </div>
    {result.error && <p className="form-error" role="alert">{result.error}</p>}
    {result.message && <p className="task-feedback" role="status">{result.message}</p>}
  </div>;
}

export function TaskActions({ board, id, blocked, status }: { board: string; id: string; blocked: boolean; status: string }) {
  const [draft, setDraft] = useState("");
  const [comment, submitComment, posting] = useActionState(async (previous: TaskActionResult, form: FormData) => {
    const result = await commentOnTask(board, id, previous, form);
    if (result.message) setDraft("");
    return result;
  }, {});
  const [unblock, submitUnblock, moving] = useActionState(unblockTask.bind(null, board, id), {});
  return (
    <div className="task-actions">
      <form action={submitComment}>
        <label htmlFor="task-comment">Add a comment</label>
        <Textarea id="task-comment" name="comment" rows={2} required maxLength={maxTaskComment}
          value={draft} onChange={(event) => setDraft(event.target.value)} disabled={posting || moving}
          placeholder="Share an update or explain what changed…" />
        <div className="task-action-buttons">
          <Button type="submit" variant="outline" disabled={!draft.trim() || posting || moving}>
            {posting ? "Posting…" : "Post comment"}
          </Button>
          {blocked && <Button type="submit" form="task-unblock-form"
            aria-describedby="task-unblock-help" disabled={moving || posting || Boolean(draft.trim())}>
            <Unlock size={15} aria-hidden="true" />{moving ? "Unblocking…" : "Unblock task"}
          </Button>}
        </div>
        {comment.error && <p className="form-error" role="alert">{comment.error}</p>}
        {comment.message && <p className="task-feedback" role="status">{comment.message}</p>}
      </form>
      {blocked && <>
        <form id="task-unblock-form" action={submitUnblock} />
        <p className="task-feedback" id="task-unblock-help">{draft.trim() ? "Post or clear your comment before unblocking."
          : "Open dependencies keep the task in To do."}</p>
      </>}
      {unblock.error && <p className="form-error" role="alert">{unblock.error}</p>}
      {unblock.message && <p className="task-feedback" role="status">{unblock.message}</p>}
      <TaskOperations board={board} id={id} status={status} busy={posting || moving} />
    </div>
  );
}
