/**
 * The Console's shareable paths. Every screen an agent may send someone to has one, and oma-agent builds the
 * same paths (hermes_cli/oma_workspace/links.py), so change both together.
 */

// Path segments are percent-encoded and queries form-encoded, exactly as Python's quote() and urlencode() do.
const part = encodeURIComponent;

/** One approval, open for review. */
export const approvalPath = (campaignId: string, publicationId: string) => `/approvals/${part(campaignId)}/${part(publicationId)}`;
/** A campaign's approvals queue, or every campaign's. */
export const approvalsPath = (campaignId?: string) => campaignId ? "/approvals?" + new URLSearchParams({ campaign: campaignId }) : "/approvals";
/** One Kanban card, open in the task board. */
export const taskPath = (board: string, taskId: string) => "/tasks?" + new URLSearchParams({ task: `${board}/${taskId}` }) + "#task-detail";
/** A campaign, on one of its tabs. */
export const campaignPath = (campaignId: string, view?: string) => `/campaigns/${part(campaignId)}` + (view ? "?" + new URLSearchParams({ view }) : "");
/** One chat conversation. */
export const chatPath = (chatId: string) => "/chat?" + new URLSearchParams({ chat: chatId });
