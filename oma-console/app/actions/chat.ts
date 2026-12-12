/** Authenticates conversation reads and run controls before forwarding them to oma-agent. */

"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/dal";
import { requireAgentSetup } from "@/lib/server/agent-setup";
import { loadAgentWorkspace, readCampaignChanges, syncCampaignChatChanges, WorkspaceRequestError, workspaceId } from "@/lib/server/agent-workspace";
import { AgentChatError, answerAgentPrompt, getAgentRun, steerAgentRun } from "@/lib/server/agent-chat";
import { loadOlderChatMessages, sendNativeChatTurn } from "@/lib/server/chat-history";
import { readReplyData } from "@/lib/server/reply-data";
import { readCampaignPublication } from "@/lib/server/agent-publications";
import { readBlockedTask } from "@/lib/server/blocked-tasks";
import { taskKey } from "@/lib/tasks";

async function withUser<T>(operation: (userId: string) => Promise<T>) {
  const user = await requireUser();
  try {
    return { ok: true as const, data: await operation(user.id) };
  } catch (error) {
    if (error instanceof AgentChatError) {
      return { ok: false as const, status: error.status, message: error.message };
    }
    console.error("Agent chat failed", error instanceof Error ? error.name : "Unknown error");
    return { ok: false as const, status: 500, message: "The chat request failed. Try again." };
  }
}

export async function sendChatMessage(threadId: string, turnId: string, message: string, campaignId?: string) {
  return withUser(async (userId) => {
    const changes = campaignId ? await readCampaignChanges(campaignId) : undefined;
    const run = await sendNativeChatTurn(userId, { threadId, turnId, message, campaignId });
    return { ...run, changes };
  });
}

export async function steerChatMessage(handle: string, message: string, campaignId?: string) {
  return withUser((userId) => steerAgentRun(userId, handle, { message, campaignId }));
}

export async function readOlderChatMessages(threadId: string, offset: number, campaignId?: string) {
  return withUser((userId) => loadOlderChatMessages(userId, threadId, offset, campaignId));
}

export async function readChatTurn(handle: string) {
  return withUser((userId) => getAgentRun(userId, handle, "default"));
}

export async function syncCompletedCampaignChat(id: string, handle: string, previous: unknown) {
  const user = await requireUser();
  requireAgentSetup(user.id);
  if (!workspaceId.safeParse(id).success) return { error: "Campaign not found." };
  try {
    if ((await getAgentRun(user.id, handle, "default")).status !== "completed") return undefined;
    return await syncCampaignChatChanges(id, previous);
  } catch (error) {
    return { error: error instanceof WorkspaceRequestError ? error.message : "Couldn’t sync the agent’s changes. Open Agents to retry." };
  } finally {
    revalidatePath("/campaigns/" + id);
    revalidatePath("/dashboard");
  }
}

export async function answerChatPrompt(handle: string, prompt: unknown) {
  return withUser((userId) => answerAgentPrompt(userId, handle, prompt, "default"));
}

/** What the team lead's OMA blocks show in this chat: the campaigns, the publications a week either side, and the tasks that wait for the person. */
export async function readReplyBlocks() {
  return withUser(() => readReplyData());
}

/** One blocked task for a reply's task card, as Approvals shows it, with the answers its agent offered. */
export async function readReplyTask(board: string, id: string) {
  return withUser(async () => {
    if (!taskKey.safeParse(board).success || !taskKey.safeParse(id).success) throw new AgentChatError(404, "This task isn’t on its board any more.");
    try {
      const { records } = await loadAgentWorkspace();
      const task = await readBlockedTask(records?.campaigns ?? [], board, id);
      if (!task) throw new AgentChatError(404, "This task doesn’t wait for you any more.");
      return task;
    } catch (error) {
      if (error instanceof WorkspaceRequestError) throw new AgentChatError(502, "Couldn’t read this task. Try again.");
      throw error;
    }
  });
}

/** One publication for a reply's Publication block, with what Approvals shows of it. */
export async function readReplyPublication(campaign: string, id: string) {
  return withUser(async () => {
    try {
      const item = await readCampaignPublication(String(campaign), String(id));
      if (!item) throw new AgentChatError(404, "This item isn’t in the campaign any more.");
      return item;
    } catch (error) {
      if (error instanceof WorkspaceRequestError) throw new AgentChatError(502, "Couldn’t read this item. Try again.");
      throw error;
    }
  });
}
