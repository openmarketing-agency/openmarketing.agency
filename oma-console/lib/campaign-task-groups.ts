/**
 * The four kinds of task a campaign's board holds, as a person reads them: what needs attention, what's in progress,
 * what's still to do, and what's done. The Overview's tally and the full task list both group by these, so a count on
 * the Overview is the number of tasks its link opens.
 */

export const taskGroups = [
  { id: "attention", label: "Needs attention", count: "needs attention" },
  { id: "running", label: "In progress", count: "in progress" },
  { id: "todo", label: "To do", count: "to do" },
  { id: "done", label: "Done", count: "done" },
] as const;

export type TaskGroup = typeof taskGroups[number]["id"];

/** A Kanban status's group; any status Kanban adds later counts as still to do. */
export function taskGroup(status: string): TaskGroup {
  if (status === "running" || status === "done") return status;
  // A task in review waits on someone, like a blocked or failed one.
  if (status === "blocked" || status === "review" || status === "failed" || status === "triage") return "attention";
  return "todo";
}

/** A group named in a link (`?view=tasks&status=done`), or none for an unknown name. */
export function parseTaskGroup(value: unknown): TaskGroup | undefined {
  return taskGroups.find(({ id }) => id === value)?.id;
}

/** How many tasks are in each group, from the board's count per status. */
export function taskGroupCounts(counts: Record<string, number>) {
  const totals: Record<TaskGroup, number> & { all: number } = { all: 0, attention: 0, running: 0, todo: 0, done: 0 };
  for (const [status, value] of Object.entries(counts)) {
    totals[taskGroup(status)] += value;
    totals.all += value;
  }
  return totals;
}

/** The Overview's tally: done first, then what's moving and what's left; empty groups say nothing. */
export function taskTally(counts: Record<string, number>) {
  const totals = taskGroupCounts(counts);
  const order: TaskGroup[] = ["done", "running", "todo", "attention"];
  return {
    total: totals.all,
    groups: order.filter((id) => totals[id] > 0)
      .map((id) => ({ id, value: totals[id], label: `${totals[id]} ${taskGroups.find((group) => group.id === id)!.count}` })),
  };
}
