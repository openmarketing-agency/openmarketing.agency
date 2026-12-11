/** Saves the signed-in owner’s workspace and campaign settings edits back to oma-agent. */

"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireUser } from "@/lib/dal";
import { answerCampaignPublication, answerListingAccount, approveCampaignPublication, deleteCampaignPublication, editCampaignPublication, finishCampaignPersonStep, changeCampaignPublicationSchedule, postCampaignPublicationNow } from "@/lib/server/agent-publications";
import { completeAgentSetup, needsAgentSetup, requireAgentSetup } from "@/lib/server/agent-setup";
import { saveCampaignIntegrationConnection, updateCampaignIntegrations, type IntegrationBinding } from "@/lib/server/agent-workspace";
import { isProjectSetupComplete, readProjectSetup } from "@/lib/server/project-setup";
import { prepareCampaignDashboard } from "@/lib/server/analytics";
import { changeCampaignRunState, saveCampaignPlan, syncCampaignAgents, workspaceId, approveWorkspacePublication, listWorkspacePublications, publicationRevision, brandUpdate, knowledgeUpdate, playbookUpdate, saveCampaignConfiguration, saveCampaignMode, saveStandaloneModel, saveWorkspaceRecord, WorkspaceRequestError, type CampaignConfigurationResult, type StandaloneModelResult, type WorkspaceEdit } from "@/lib/server/agent-workspace";

export async function saveWorkspaceEdit(
  collection: WorkspaceEdit,
  id: string,
  _previous: { message: string },
  form: FormData,
) {
  await requireUser();
  if (collection !== "brands" && collection !== "playbooks" && collection !== "brand-knowledge") return { message: "This workspace record was not found." };
  const revision = form.get("revision");
  const parsed = collection === "brands"
    ? brandUpdate.safeParse({
      revision, name: form.get("name"), description: form.get("description"), knowledge_base: form.get("knowledge_base") ?? undefined,
    })
    : collection === "brand-knowledge"
      ? knowledgeUpdate.safeParse({ revision, knowledge_base: form.get("knowledge_base") })
      : playbookUpdate.safeParse({ revision, strategy: form.get("strategy") });
  if (!parsed.success) return { message: "Check the required fields and character limits." };

  try {
    await saveWorkspaceRecord(collection, id, parsed.data);
  } catch (error) {
    if (error instanceof WorkspaceRequestError) return { message: error.message };
    throw error;
  }

  const path = "/workspace/" + (collection === "brand-knowledge" ? "brands" : collection) + "/" + id;
  revalidatePath("/dashboard");
  revalidatePath("/campaigns/[id]", "page");
  revalidatePath(path);
  redirect(path + (collection === "brand-knowledge" ? "?saved=knowledge" : "?saved=1"));
}

function refreshCampaign(id: string) {
  if (!workspaceId.safeParse(id).success) return;
  revalidatePath("/campaigns/" + id);
  revalidatePath("/dashboard");
}

async function runCampaignAction(
  id: string, operation: (userId: string) => Promise<CampaignConfigurationResult>,
): Promise<CampaignConfigurationResult> {
  const user = await requireUser();
  requireAgentSetup(user.id);
  try {
    return await operation(user.id);
  } catch (error) {
    return { error: error instanceof WorkspaceRequestError ? error.message : "Couldn’t confirm the campaign change. Reload and retry." };
  } finally {
    refreshCampaign(id);
  }
}

export async function changeCampaignRunAction(id: string, _previous: CampaignConfigurationResult, form: FormData) {
  return runCampaignAction(id, () => changeCampaignRunState(id, Object.fromEntries(form)));
}

export async function saveCampaignPlanAction(id: string, _previous: CampaignConfigurationResult, form: FormData) {
  return runCampaignAction(id, () => saveCampaignPlan(id, {
    revision: form.get("revision"), name: form.get("name"), description: form.get("description"),
    goals: form.getAll("goals").filter((value) => typeof value !== "string" || value.trim()),
    plans: form.getAll("plans").filter((value) => typeof value !== "string" || value.trim()),
  }));
}

export async function saveCampaignIntegrationConnectionAction(
  id: string, integrationId: string, binding: IntegrationBinding | null, revision: string,
) {
  return runCampaignAction(id, () => saveCampaignIntegrationConnection(id, {
    revision, integration_id: integrationId, binding,
  }));
}

export async function updateCampaignToolAction(
  id: string, integrationId: string, action: "add" | "remove", revision: string,
) {
  return runCampaignAction(id, () => updateCampaignIntegrations(id, {
    revision, integration_id: integrationId, action,
  }));
}

export async function syncCampaignAgentsAction(id: string, _previous: CampaignConfigurationResult, form: FormData) {
  return runCampaignAction(id, () => syncCampaignAgents(id, form.get("revision")));
}

export async function saveCampaignSettingsAction(
  id: string,
  _previous: CampaignConfigurationResult,
  form: FormData,
): Promise<CampaignConfigurationResult> {
  return runCampaignAction(id, () => saveCampaignConfiguration(id, Object.fromEntries(form)));
}

export async function saveCampaignModeAction(
  id: string, _previous: { error?: string; saved?: boolean }, form: FormData,
): Promise<{ error?: string; saved?: boolean }> {
  const user = await requireUser();
  requireAgentSetup(user.id);
  try {
    const mode = form.get("mode");
    const captchas = form.get("captchas") === "ask" ? "ask" : "skip";
    await saveCampaignMode(id, { revision: form.get("revision"), mode,
      ...(mode === "approve" && { replies: form.get("replies") === "auto" ? "auto" : "approve" }),
      // Saved only when switched: turning the live tab on also queues listings that stopped at a CAPTCHA again.
      ...(captchas !== form.get("savedCaptchas") && { captchas }) });
    return { saved: true };
  } catch (error) {
    return { error: error instanceof WorkspaceRequestError ? error.message : "Couldn’t save the campaign mode." };
  } finally {
    refreshCampaign(id);
  }
}

type PublicationApprovalResult = { error?: string; message?: string };

function publicationVersion(value: FormDataEntryValue | null) {
  return typeof value === "string" && /^[0-9]+$/.test(value) ? Number(value) : undefined;
}

export async function updateCampaignPublicationAction(
  campaignId: string, publicationId: string, _previous: PublicationApprovalResult, form: FormData,
): Promise<PublicationApprovalResult> {
  const user = await requireUser();
  requireAgentSetup(user.id);
  const operation = form.get("operation");
  const reviewed = { revision: publicationVersion(form.get("revision")),
    schedule_version: publicationVersion(form.get("schedule_version")), status: form.get("status") };
  try {
    if (operation === "schedule") {
      await changeCampaignPublicationSchedule(campaignId, publicationId, { ...reviewed, scheduled_at: form.get("scheduled_at") });
      return { message: "Release time saved." };
    }
    if (operation === "edit" || operation === "edit-approve") {
      const text = form.get("text");
      const title = form.get("title");
      const edited = await editCampaignPublication(campaignId, publicationId, { revision: reviewed.revision, approver: user.id,
        text: typeof text === "string" ? text : undefined, ...(typeof title === "string" && { title }) });
      if (operation === "edit") return { message: "Edit saved. Approve it when it reads right." };
      // The reviewer approves the words they just wrote: the edit's own revision, so nobody else's change slips in.
      const accountId = form.get("account_id");
      const approved = await approveCampaignPublication(campaignId, publicationId, { revision: edited.revision,
        schedule_version: edited.schedule_version || undefined, approver: user.id,
        ...(typeof accountId === "string" && accountId && { account_id: accountId }) });
      return { message: approved.task_id ? "Edit saved and approved. Publisher task saved." : "Edit saved and approved." };
    }
    if (operation === "person-done") {
      await finishCampaignPersonStep(campaignId, publicationId, { revision: reviewed.revision, approver: user.id });
      return { message: "Thanks. The publisher is carrying on." };
    }
    if (operation === "delete") {
      await deleteCampaignPublication(campaignId, publicationId, { revision: reviewed.revision, approver: user.id });
      return { message: "Deleted. It won’t go out." };
    }
    if (operation === "account") {
      const password = form.get("password");
      const answered = await answerListingAccount(campaignId, publicationId, form.get("reset") === "true"
        ? { revision: reviewed.revision, approver: user.id, reset: true }
        : { revision: reviewed.revision, approver: user.id, password: typeof password === "string" ? password : "" });
      return { message: answered.task_id ? "Thanks. The listing is queued again." : "Saved · waiting for publisher" };
    }
    if (operation === "answer") {
      const questions = form.getAll("question");
      const replies = form.getAll("answer");
      if (questions.length !== replies.length || [...questions, ...replies].some((value) => typeof value !== "string")) {
        return { error: "Answer every question." };
      }
      const answers = Object.fromEntries(questions.map((question, index) => [question, String(replies[index]).trim()]));
      const answered = await answerCampaignPublication(campaignId, publicationId,
        { revision: reviewed.revision, approver: user.id, answers });
      return { message: answered.task_id ? "Thanks. The listing is queued again." : "Saved · waiting for publisher" };
    }
    const approval = { ...reviewed, approver: user.id };
    const publication = operation === "post-now" ? await postCampaignPublicationNow(campaignId, publicationId, approval)
      : operation === "approve" ? await approveCampaignPublication(campaignId, publicationId, {
        ...approval, schedule_version: approval.schedule_version || undefined,
        ...(typeof form.get("account_id") === "string" && form.get("account_id") && { account_id: form.get("account_id") }),
      }) : null;
    if (!publication) return { error: "Invalid publication action." };
    return { message: publication.task_id ? "Publisher task saved." : "Approved · waiting for publisher" };
  } catch (error) {
    return { error: error instanceof WorkspaceRequestError ? error.message : "Couldn’t update the publication." };
  } finally {
    revalidatePath("/approvals");
    revalidatePath("/calendar");
    revalidatePath("/campaigns/[id]", "page");
  }
}

export async function saveStandaloneModelAction(
  setup: boolean, _previous: StandaloneModelResult, form: FormData,
): Promise<StandaloneModelResult> {
  const user = await requireUser();
  const result = await saveStandaloneModel({
    revision: form.get("revision"), provider: form.get("provider"), modelId: form.get("modelId"), baseUrl: form.get("baseUrl"),
    modelKey: form.get("modelKey"),
    reasoningEffort: form.get("reasoningEffort"),
    composioUrl: form.get("composioUrl") ?? "", composioKey: form.get("composioKey") ?? "",
  }, { requireKey: setup || needsAgentSetup(user.id) });
  if (result.models && !result.error) {
    completeAgentSetup(user.id);
    revalidatePath("/settings");
    revalidatePath("/dashboard");
    if (setup) redirect(isProjectSetupComplete(readProjectSetup(user.id)) ? "/dashboard" : "/onboarding", "replace");
  }
  return result;
}

export async function deployCampaignAction(
  id: string,
  _previous: CampaignConfigurationResult,
  form: FormData,
): Promise<CampaignConfigurationResult> {
  return runCampaignAction(id, async (userId) => {
    const result = await saveCampaignConfiguration(id, Object.fromEntries(form), true);
    // Deploy writes the monitoring plan; the dashboard is designed from it in the background, ready with the campaign.
    if (!("error" in result && result.error)) void prepareCampaignDashboard({ userId, id });
    return result;
  });
}

export async function loadSavedCampaignPublications(id: string, before?: number) {
  await requireUser();
  if (before !== undefined && !publicationRevision.safeParse(before).success) {
    return { ok: false, status: 422, message: "Invalid publications page." };
  }
  try {
    return { ok: true, page: await listWorkspacePublications(id, before) };
  } catch (error) {
    if (error instanceof WorkspaceRequestError) return { ok: false, status: error.status, message: error.message };
    throw error;
  }
}

export async function approveSavedCampaignPublication(id: string, publicationId: string, revision: unknown) {
  const user = await requireUser();
  requireAgentSetup(user.id);
  const parsed = publicationRevision.safeParse(revision);
  if (!parsed.success) return { ok: false, status: 422, message: "A positive publication revision is required." };
  try {
    const publication = await approveWorkspacePublication(id, publicationId, parsed.data, user.id);
    revalidatePath("/campaigns/" + id);
    revalidatePath("/approvals");
    return { ok: true, publication };
  } catch (error) {
    if (error instanceof WorkspaceRequestError) return { ok: false, status: error.status, message: error.message };
    throw error;
  }
}
