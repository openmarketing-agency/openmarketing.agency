/** Authenticates project setup submissions and opens the workspace after agent delivery or a skip. */

"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireUser } from "@/lib/dal";
import { AgentChatError, answerAgentPrompt } from "@/lib/server/agent-chat";
import { requireAgentSetup } from "@/lib/server/agent-setup";
import {
  describesProject, filesOnlySetup, readProjectFiles, readProjectSetup, retrySavedProjectSetup, sendProjectSetup,
  skipSavedProjectSetup, splitProjectLink, validateProjectDescription, validateProjectLinks, type ProjectSetupAnswers,
} from "@/lib/server/project-setup";

export type ProjectSetupFormState = { error?: string; message?: string; saved?: boolean };

function goToWorkspace(showProgress = false): never {
  revalidatePath("/dashboard");
  revalidatePath("/onboarding");
  redirect(showProgress ? "/onboarding/progress" : "/dashboard", "replace");
}

/** One message for the single field, written for the way it was filled in. */
function linkError(value: unknown, errors: { websiteUrl?: string; githubUrl?: string }) {
  if (typeof value !== "string" || !value.trim()) return "Add your website or GitHub link, a few words about your business, or files.";
  if (errors.githubUrl) return "Use a GitHub repository link, such as github.com/owner/project.";
  return "That doesn’t look like a web address. Try yourbrand.com, or describe your business in a sentence.";
}

export async function submitProjectSetup(
  _previous: ProjectSetupFormState,
  form: FormData,
): Promise<ProjectSetupFormState> {
  const user = await requireUser();
  requireAgentSetup(user.id);
  const value = form.get("projectUrl");
  const attached = readProjectFiles(form.get("files"));
  if (!attached.ok) return { error: attached.error };
  const { files } = attached;
  // No link: the business described in the user's own words, or the files alone, start onboarding instead.
  const described = describesProject(value) ? validateProjectDescription(value) : undefined;
  if (described && !described.ok) return { error: described.error };
  const filesOnly = files.length > 0 && (typeof value !== "string" || !value.trim());
  let setup: ProjectSetupAnswers;
  if (filesOnly) setup = filesOnlySetup(files);
  else if (described) setup = described.setup;
  else {
    const links = validateProjectLinks(splitProjectLink(value));
    if (!links.ok) return { error: linkError(value, links.errors) };
    setup = links.setup;
  }
  if (files.length) setup = { ...setup, files };
  try {
    const delivery = await sendProjectSetup(user.id, setup);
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
