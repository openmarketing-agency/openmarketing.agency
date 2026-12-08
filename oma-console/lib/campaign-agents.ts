/**
 * How the Agents tab describes a campaign's team: each agent's short name, its place in the flow of work, what it's
 * doing now, when it runs and its status, worked out from the saved agents, the Kanban board and the schedules.
 */

import { roleLabel } from "@/components/design-system/crew";
import { describeSchedule } from "./job-schedule";
import { agentRole } from "./onboarding-progress";
import type { CampaignProgressSnapshot } from "./server/campaign-progress";

export type TeamAgent = {
  id: string;
  /** The saved name, such as "Authority & Digital PR Writer". */
  name: string;
  description: string;
  toolsets: string[];
  jobs: { id?: string; name: string; schedule: string; timezone?: string; repeat?: number }[];
  revision?: string;
};

/** An agent's short name: "Team lead" for the campaign's coordinator, otherwise its role, such as "Researcher". */
export function agentLabel(id: string, orchestrator: string | undefined) {
  return id === orchestrator ? "Team lead" : roleLabel(agentRole(id));
}

/** The role that picks an agent's face: the coordinator is always the lead. */
export function agentFaceRole(id: string, orchestrator: string | undefined) {
  return id === orchestrator ? "lead" : agentRole(id);
}

type Stage = "find" | "lead" | "make" | "publish" | "aside";

function stage(id: string, orchestrator: string | undefined): Stage {
  if (id === orchestrator) return "lead";
  const role = agentRole(id);
  if (/analy|report|metric/i.test(role)) return "aside";
  if (/publish|schedul|distribut|send/i.test(role)) return "publish";
  if (/research|scout|prospect|monitor|listen|find/i.test(role)) return "find";
  if (/lead|orchestrat|coordinat/i.test(role)) return "lead";
  return "make";
}

const order: Stage[] = ["find", "lead", "make", "publish"];

/**
 * The team in the order work passes through it: finding, leading, making, then publishing, with the reviewer's
 * approval before publishing when the campaign asks for it. Agents outside that chain, such as an analyst, stand aside.
 */
export function agentFlow(agents: TeamAgent[], orchestrator: string | undefined, approves: boolean) {
  const steps: ({ kind: "agent"; agent: TeamAgent } | { kind: "approve" })[] = [];
  for (const at of order) {
    if (at === "publish" && approves) steps.push({ kind: "approve" });
    for (const agent of agents) if (stage(agent.id, orchestrator) === at) steps.push({ kind: "agent", agent });
  }
  // With no publisher, the approval still comes last.
  if (approves && !steps.some(({ kind }) => kind === "approve")) steps.push({ kind: "approve" });
  return { steps, aside: agents.filter(({ id }) => stage(id, orchestrator) === "aside") };
}

export type AgentStatus = "working" | "waiting" | "stuck" | "idle" | "paused";
export const statusLabels: Record<AgentStatus, string> = {
  working: "Working", waiting: "Waiting for you", stuck: "Stuck", idle: "Idle", paused: "Paused",
};

const nextRunFormat = new Intl.DateTimeFormat(undefined, { weekday: "long", hour: "numeric", minute: "2-digit" });

/** What an agent is doing now and its status, from its Kanban tasks, its schedule and the drafts waiting for approval. */
export function agentNow(agent: TeamAgent, { snapshot, running, waiting, orchestrator }: {
  snapshot?: CampaignProgressSnapshot;
  /** Whether the campaign is running; a paused campaign's agents are paused too. */
  running: boolean;
  /** Drafts waiting for the reviewer's approval, which the publisher holds. */
  waiting: number;
  orchestrator?: string;
}): { status: AgentStatus; now: string } {
  const tasks = snapshot?.board.state === "ready" ? snapshot.board.tasks.filter(({ assignee }) => assignee === agent.id) : [];
  const busy = tasks.find(({ status }) => status === "running");
  const blocked = tasks.find(({ status }) => status === "blocked" || status === "failed");
  const queued = tasks.filter(({ status }) => ["todo", "ready", "triage"].includes(status)).length;
  const next = (snapshot?.schedule.jobs ?? []).filter((job) => job.agent === agent.id && job.nextRun)
    .map(({ nextRun }) => new Date(nextRun)).filter((date) => !Number.isNaN(date.getTime()))
    .sort((a, b) => a.getTime() - b.getTime())[0];
  const holding = stage(agent.id, orchestrator) === "publish" && waiting > 0;
  const now = busy ? busy.title || "Working on a task"
    : blocked ? `Blocked on “${blocked.title || "a task"}”`
      : holding ? `Holding ${waiting} until you approve`
        : queued ? `${queued} ${queued === 1 ? "task" : "tasks"} queued`
          : next ? `Next run ${nextRunFormat.format(next)}`
            : "Nothing queued";
  const status: AgentStatus = !running ? "paused" : busy ? "working" : blocked ? "stuck" : holding ? "waiting" : "idle";
  return { status, now };
}

/** When an agent runs: its schedules in words, or on demand. */
export function agentRuns(agent: TeamAgent, orchestrator: string | undefined, approves: boolean) {
  const schedules = agent.jobs.map(({ schedule }) => schedule && describeSchedule(schedule)).filter(Boolean);
  if (schedules.length) return [...new Set(schedules)].join(" · ");
  if (approves && stage(agent.id, orchestrator) === "publish") return "When you approve";
  return agent.id === orchestrator ? "When work comes in" : "When given a task";
}

const toolsetLabels: Record<string, string> = {
  web: "Web", browser: "Browser", camofox: "Browser", kanban: "Task board", image_gen: "Images", vision: "Images",
  tts: "Voice", email: "Email", delegation: "Other agents", code_execution: "Code",
};

/** The tools an agent works with, in words, leaving out the plumbing every agent has (files, memory, terminal…). */
export function agentTools(toolsets: string[]) {
  return [...new Set(toolsets.map((toolset) => toolsetLabels[toolset]).filter(Boolean))];
}
