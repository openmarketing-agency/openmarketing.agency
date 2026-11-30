/** Authenticates project setup submissions and opens the workspace after agent delivery or a skip. */

"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireUser } from "@/lib/dal";
import { AgentChatError, answerAgentPrompt } from "@/lib/server/agent-chat";
import { requireAgentSetup } from "@/lib/server/agent-setup";
import {
  readProjectSetup, retrySavedProjectSetup, sendProjectSetup, skipSavedProjectSetup, splitProjectLink, validateProjectLinks,
} from "@/lib/server/project-setup";

export type ProjectSetupFormState = { error?: string; message?: string; saved?: boolean };

function goToWorkspace(showProgress = false): never {
  revalidatePath("/dashboard");
  revalidatePath("/onboarding");
  redirect(showProgress ? "/onboarding/progress" : "/dashboard", "replace");
}

/** One message for the single link field, written for the way the link was entered. */
function linkError(value: unknown, errors: { websiteUrl?: string; githubUrl?: string }) {
  if (typeof value !== "string" || !value.trim()) return "Add your website or GitHub link to begin.";
  if (errors.githubUrl) return "Use a GitHub repository link, such as github.com/owner/project.";
  return "That doesn’t look like a web address. Try something like yourbrand.com.";
}

export async function submitProjectSetup(
  _previous: ProjectSetupFormState,
  form: FormData,
): Promise<ProjectSetupFormState> {
  const user = await requireUser();
  requireAgentSetup(user.id);
  const link = form.get("projectUrl");
  const result = validateProjectLinks(splitProjectLink(link));
  if (!result.ok) return { error: linkError(link, result.errors) };
  try {
    const delivery = await sendProjectSetup(user.id, result.setup);
    if (!delivery.ok) {
      revalidatePath("/onboarding");
      return { saved: true, message: delivery.error };
    }
  } catch (error) {
    console.error("Project setup failed", error instanceof Error ? error.name : "Unknown error");
    return { message: "Something went wrong while starting. Try again." };
  }
  goToWorkspace(true);
}

export async function retryProjectSetup() {
  const user = await requireUser();
  requireAgentSetup(user.id);
  try {
    const result = await retrySavedProjectSetup(user.id);
    if (result.error) return result;
  } catch (error) {
    console.error("Project setup retry failed", error instanceof Error ? error.name : "Unknown error");
    return { error: "Couldn’t retry project setup. Try again." };
  }
  goToWorkspace(true);
}

/** Answers a prompt for the account's current saved setup run. */
export async function answerProjectSetupPrompt(input: unknown) {
  const user = await requireUser();
  requireAgentSetup(user.id);
  const handle = readProjectSetup(user.id)?.delivery?.runHandle;
  if (!handle) return "This project setup run is no longer available.";
  try {
    await answerAgentPrompt(user.id, handle, input, "default");
  } catch (error) {
    if (error instanceof AgentChatError) return error.message;
    console.error("Project setup response failed", error instanceof Error ? error.name : "Unknown error");
    return "Couldn’t send your response to project setup. Try again.";
  }
}

export async function skipProjectSetup() {
  const user = await requireUser();
  requireAgentSetup(user.id);
  skipSavedProjectSetup(user.id);
  goToWorkspace();
}
