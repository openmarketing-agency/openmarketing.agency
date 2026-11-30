/** Reads oma-agent's onboarding board with the workspace records it fills, and confirms the first stage. */

import { z } from "zod";

import { onboardingView, phaseHome, siteLabel, type OnboardingView } from "@/lib/onboarding-progress";
import { AgentChatError, getAgentRunProgress } from "./agent-chat";
import { loadAgentWorkspace, workspaceId, workspaceRequest, WorkspaceRequestError, type AgentWorkspace } from "./agent-workspace";
import { readProjectSetup } from "./project-setup";

const card = z.object({
  key: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
  status: z.string().max(40),
  startedAt: z.number().int().positive().nullable(),
  completedAt: z.number().int().positive().nullable(),
  failure: z.string().max(500),
  blockReason: z.string().max(1000),
});
const board = z.object({
  state: z.enum(["missing", "ready"]), cards: z.array(card).max(200), campaignIds: z.array(workspaceId).max(5),
  confirmed: z.boolean(), provisioningComplete: z.boolean(), provisioningFailed: z.boolean(),
});

/**
 * While the board is missing, the run that received the link tells why:
 * still starting, asking the user something, stopped, or finished without starting the board.
 */
export type SetupRun = "active" | "question" | "stopped" | "finished";

export type OnboardingProgress = OnboardingView & {
  site: string; brandName: string | null; setupRun: SetupRun;
};

const setupRunStates: Record<string, SetupRun> = {
  waiting_for_answer: "question", waiting_for_approval: "question",
  failed: "stopped", cancelled: "stopped", unavailable: "stopped", completed: "finished",
};

async function setupRunState(userId: string): Promise<SetupRun> {
  const delivery = readProjectSetup(userId)?.delivery;
  const handle = delivery?.runHandle;
  if (!handle || delivery.boardStarted) return "stopped";
  try {
    return setupRunStates[(await getAgentRunProgress(userId, handle, "default")).status] ?? "active";
  } catch (error) {
    if (error instanceof AgentChatError) return error.status === 404 ? "stopped" : "active";
    throw error;
  }
}

/** The submitted link, as the screens name it. */
export function onboardingSite(userId: string) {
  const setup = readProjectSetup(userId)?.setup;
  return siteLabel(setup?.status === "done" ? setup.websiteUrl ?? setup.githubUrl : null);
}

/** The progress, with the workspace records it was read from for screens that show them. */
export async function readOnboarding(userId: string): Promise<{
  progress: OnboardingProgress; records: AgentWorkspace; campaignIds: string[];
}> {
  const [reply, workspace] = await Promise.all([workspaceRequest("/workspace/onboarding"), loadAgentWorkspace()]);
  const parsed = board.safeParse(reply);
  if (!parsed.success) throw new WorkspaceRequestError(502, "oma-agent returned an invalid onboarding board.");
  if (workspace.error || !workspace.records) {
    throw new WorkspaceRequestError(503, workspace.error ?? "Connect oma-agent to follow onboarding.");
  }
  const { state, ...snapshot } = parsed.data;
  const site = onboardingSite(userId);
  const setupRun = state === "missing" ? await setupRunState(userId) : "active";
  const brandName = snapshot.cards.some(({ key, status }) => key === "brand-core" && status === "done")
    ? workspace.records.brands[0]?.name.trim() || null : null;
  return { progress: { ...onboardingView({ board: state, ...snapshot }, site), site, brandName, setupRun },
    records: workspace.records, campaignIds: snapshot.campaignIds };
}

export async function readOnboardingProgress(userId: string): Promise<OnboardingProgress> {
  return (await readOnboarding(userId)).progress;
}

/** The screen for a user whose link was delivered: progress, review, or the dashboard once they confirmed. */
export async function onboardingHome(userId: string) {
  try {
    return phaseHome[(await readOnboardingProgress(userId)).phase];
  } catch (error) {
    // The progress screen explains a lost connection and keeps checking.
    if (error instanceof WorkspaceRequestError) return phaseHome.starting;
    throw error;
  }
}

/** Starts the second stage: visuals, design system, playbook refresh, agent briefs, then the campaigns. */
export async function confirmOnboarding() {
  const reply = board.safeParse(await workspaceRequest("/workspace/onboarding/confirm", {}, "POST"));
  if (!reply.success) throw new WorkspaceRequestError(502, "oma-agent returned an invalid onboarding board.");
}
