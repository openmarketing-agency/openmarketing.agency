import { Check, ChevronRight, Clock3, LoaderCircle } from "lucide-react";

import type { ChatToolCall } from "@/lib/agent-activity";
import type { ActiveAgentRun } from "@/lib/agent-chat";

type Words = readonly [now: string, done: string];

// Each step in words the person uses: what the agent is doing now, and what it did.
const named: Record<string, Words> = {
  web_search: ["Searching the web", "Searched the web"],
  web_extract: ["Reading a web page", "Read a web page"],
  vision_analyze: ["Looking at a picture", "Looked at a picture"],
  image_generate: ["Making a picture", "Made a picture"],
  read_file: ["Checking your workspace", "Checked your workspace"],
  search_files: ["Checking your workspace", "Checked your workspace"],
  write_file: ["Saving a change", "Saved a change"],
  patch: ["Saving a change", "Saved a change"],
  terminal: ["Running a check", "Ran a check"],
  process: ["Running a check", "Ran a check"],
  execute_code: ["Running a check", "Ran a check"],
  skill_view: ["Looking up how to do it", "Looked up how to do it"],
  skills_search: ["Looking up how to do it", "Looked up how to do it"],
  skills_list: ["Looking up how to do it", "Looked up how to do it"],
  delegate_task: ["Handing work to a teammate", "Handed work to a teammate"],
  kanban_create: ["Adding a task", "Added a task"],
  kanban_complete: ["Closing a task", "Closed a task"],
  session_search: ["Checking past chats", "Checked past chats"],
  memory: ["Making a note", "Made a note"],
  send_message: ["Sending a message", "Sent a message"],
  cronjob: ["Setting a schedule", "Set a schedule"],
  text_to_speech: ["Recording audio", "Recorded audio"],
};
// Steps that only find or wrap another tool, or that show themselves in the chat.
const unlisted = new Set(["tool_search", "tool_describe", "tool_call", "clarify", "todo", "_thinking"]);
const anyStep: Words = ["Working on a step", "Did a step"];

/** The words for a tool step, or null for a step the person does not need to see. */
export function stepWords(name: string): Words | null {
  if (unlisted.has(name)) return null;
  if (named[name]) return named[name];
  if (name.startsWith("browser_")) return ["Looking at a web page", "Looked at a web page"];
  if (name.startsWith("kanban_")) return ["Updating your tasks", "Updated your tasks"];
  if (name.startsWith("mcp_")) return ["Using a connected app", "Used a connected app"];
  return anyStep;
}

const phaseWords = {
  queued: "Getting started",
  running: "Working on it",
  waiting_for_answer: "Waiting for your answer",
  waiting_for_approval: "Waiting for your OK",
  stopping: "Stopping",
} satisfies Record<ActiveAgentRun["phase"], string>;

type Step = { key: string; words: Words; status: ChatToolCall["status"]; count: number };

/** Steps in order, with repeats of the same step in a row shown once with a count. */
function stepList(tools: ChatToolCall[]) {
  const steps: Step[] = [];
  for (const { id, name, status } of tools) {
    const words = stepWords(name);
    if (!words) continue;
    const last = steps.at(-1);
    if (last && last.words === words && last.status !== "failed" && status !== "failed") {
      last.count += 1;
      if (status === "running") last.status = status;
      continue;
    }
    steps.push({ key: id ? "call:" + id : "step:" + steps.length + ":" + name, words, status, count: 1 });
  }
  return steps;
}

function stepText({ words, status, count }: Step) {
  const text = status === "running" ? words[0] : words[1];
  return text + (count > 1 ? ` ${count} times` : "") + (status === "failed" ? ", but it didn’t work" : "");
}

/**
 * What the agent is doing, as the Console shows it during a turn: one quiet line in plain words, and the steps so far
 * in a fold. Tool names, times and raw states stay out of it.
 */
export function ChatProgress({ active = true, run, sending, reconnecting, tools = [], recordedTools = [], reasoning }: {
  active?: boolean;
  run?: ActiveAgentRun;
  sending?: boolean;
  reconnecting?: boolean;
  tools?: ChatToolCall[];
  recordedTools?: ChatToolCall[];
  reasoning?: boolean;
}) {
  const steps = stepList(tools.length ? tools : recordedTools);
  const running = tools.findLast(({ status }) => status === "running");
  const waiting = !reconnecting && (run?.phase === "waiting_for_answer" || run?.phase === "waiting_for_approval");
  const now = reconnecting ? "Reconnecting"
    : sending ? "Sending"
    : !run ? "Getting started"
    : run.phase !== "running" ? phaseWords[run.phase]
    : running ? (stepWords(running.name) ?? anyStep)[0]
    : !tools.length && run.tool ? (stepWords(run.tool) ?? anyStep)[0]
    : reasoning || tools.length ? "Thinking it through"
    : phaseWords.running;
  const Icon = waiting ? Clock3 : LoaderCircle;

  if (!active && !steps.length) return null;
  return (
    <div className="chat-steps">
      {active && <p className="chat-steps-now" role="status">
        <Icon size={14} aria-hidden="true" className={waiting ? undefined : "chat-steps-spin"} />
        <span className={waiting ? undefined : "chat-steps-shine"}>{waiting ? now : now + "…"}</span>
      </p>}
      {steps.length > 0 && <details className="chat-steps-list">
        <summary><ChevronRight size={14} aria-hidden="true" />{steps.length === 1 ? "1 step" : `${steps.length} steps`}</summary>
        <ol>
          {steps.map((step) => <li key={step.key} data-status={step.status}>
            {step.status === "running" ? <LoaderCircle size={13} aria-hidden="true" className="chat-steps-spin" />
              : <Check size={13} aria-hidden="true" />}
            <span>{stepText(step)}</span>
          </li>)}
        </ol>
      </details>}
    </div>
  );
}
