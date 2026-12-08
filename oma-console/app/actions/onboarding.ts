/** The plan screen's actions: send changes for oma-agent to make, or confirm the plan to set up its campaigns. */

"use server";

import { revalidatePath } from "next/cache";

import { requireUser } from "@/lib/dal";
import { requireAgentSetup } from "@/lib/server/agent-setup";
import { WorkspaceRequestError } from "@/lib/server/agent-workspace";
import { confirmOnboarding, requestOnboardingChanges } from "@/lib/server/onboarding-progress";
import { readProjectSetup } from "@/lib/server/project-setup";

export type ConfirmState = { error?: string; confirmed?: boolean };
export type ChangesState = { error?: string; sent?: string };

/** Matches the agent's limit on a change request. */
const changeLimit = 4000;

async function requireLinkedUser() {
  const user = await requireUser();
  requireAgentSetup(user.id);
  return readProjectSetup(user.id)?.setup.status === "done";
}

/** Starts the second onboarding stage, which sets up the campaigns paused. The screen then shows where to go next. */
export async function confirmPlan(): Promise<ConfirmState> {
  if (!await requireLinkedUser()) return { error: "Add your project link first." };
  try {
    await confirmOnboarding();
  } catch (error) {
    if (error instanceof WorkspaceRequestError) return { error: error.message };
    console.error("Onboarding confirmation failed", error instanceof Error ? error.name : "Unknown error");
    return { error: "Couldn’t confirm your plan. Try again." };
  }
  revalidatePath("/dashboard");
  return { confirmed: true };
}

/** Asks oma-agent to revise the plan before it's confirmed. */
export async function requestPlanChanges(_previous: ChangesState, form: FormData): Promise<ChangesState> {
  if (!await requireLinkedUser()) return { error: "Add your project link first." };
  const asked = String(form.get("changes") ?? "").trim();
  if (!asked) return { error: "Say what you’d like to change." };
  // The plan screen's "Add a campaign" sends a request for one more campaign.
  const text = form.get("kind") === "add" ? `Add a campaign: ${asked}` : asked;
  if (text.length > changeLimit) return { error: `Keep it under ${changeLimit.toLocaleString("en")} characters.` };
  try {
    await requestOnboardingChanges(text);
  } catch (error) {
    if (error instanceof WorkspaceRequestError) return { error: error.message };
    console.error("Plan change request failed", error instanceof Error ? error.name : "Unknown error");
    return { error: "Couldn’t send your changes. Try again." };
  }
  return { sent: text };
}
