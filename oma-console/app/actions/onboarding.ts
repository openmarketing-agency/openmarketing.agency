/** Confirms the reviewed plan, which starts the second onboarding stage, and opens the dashboard. */

"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireUser } from "@/lib/dal";
import { requireAgentSetup } from "@/lib/server/agent-setup";
import { WorkspaceRequestError } from "@/lib/server/agent-workspace";
import { confirmOnboarding } from "@/lib/server/onboarding-progress";
import { readProjectSetup } from "@/lib/server/project-setup";

export type ConfirmState = { error?: string };

export async function confirmPlan(_state: ConfirmState, formData: FormData): Promise<ConfirmState> {
  const user = await requireUser();
  requireAgentSetup(user.id);
  if (readProjectSetup(user.id)?.setup.status !== "done") return { error: "Add your project link first." };
  const choice = formData.get("startCampaigns");
  if (choice !== "start" && choice !== "paused") return { error: "Choose whether to start your campaigns." };
  const startCampaigns = choice === "start";
  try {
    await confirmOnboarding(startCampaigns);
  } catch (error) {
    if (error instanceof WorkspaceRequestError) return { error: error.message };
    console.error("Onboarding confirmation failed", error instanceof Error ? error.name : "Unknown error");
    return { error: "Couldn’t confirm your plan. Try again." };
  }
  revalidatePath("/dashboard");
  redirect(`/dashboard?onboarding=${startCampaigns ? "started" : "saved"}`, "replace");
}
