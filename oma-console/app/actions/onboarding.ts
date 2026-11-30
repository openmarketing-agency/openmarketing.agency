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

export async function confirmPlan(): Promise<ConfirmState> {
  const user = await requireUser();
  requireAgentSetup(user.id);
  if (readProjectSetup(user.id)?.setup.status !== "done") return { error: "Add your project link first." };
  try {
    await confirmOnboarding();
  } catch (error) {
    if (error instanceof WorkspaceRequestError) return { error: error.message };
    console.error("Onboarding confirmation failed", error instanceof Error ? error.name : "Unknown error");
    return { error: "Couldn’t start your campaigns. Try again." };
  }
  revalidatePath("/dashboard");
  redirect("/dashboard?onboarding=started", "replace");
}
