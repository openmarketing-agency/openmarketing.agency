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
/** One blocked Kanban card, open in Approvals where a person answers it. */
export const blockedTaskPath = (board: string, taskId: string) => "/approvals?" + new URLSearchParams({ task: `${board}/${taskId}` });
/** An asset's page with a new chat beside it, started with that asset to edit. */
export const assetEditHref = (campaign: string, name: string, version: number) =>
  `${previewPath(campaign, name, version)}&${new URLSearchParams({ chat: "new", asset: `${campaign}/${name}/${version}` })}`;
/** One run of a Kanban card: what the agent thought and did. */
export const taskRunPath = (board: string, taskId: string, runId: number) => `/tasks/${part(board)}/${part(taskId)}/runs/${runId}`;
/** A campaign, on one of its tabs. */
export const campaignPath = (campaignId: string, view?: string) => `/campaigns/${part(campaignId)}` + (view ? "?" + new URLSearchParams({ view }) : "");
/** A campaign's task list, opened on one group (such as done) when given. */
export const campaignTasksPath = (campaignId: string, status?: string) =>
  `/campaigns/${part(campaignId)}?` + new URLSearchParams(status ? { view: "tasks", status } : { view: "tasks" });
/** A campaign's Overview with its chat opened on one draft, for "Ask for changes" from elsewhere. */
export const askAboutDraftPath = (campaignId: string, publicationId: string) =>
  `/campaigns/${part(campaignId)}?` + new URLSearchParams({ ask: publicationId }) + "#ask-the-agents";
/** The pages a draft's editor can be opened from, which its back button returns to; otherwise it returns to Overview. */
export type EditorFrom = "approvals" | "calendar";
/** A draft's own editor page; `from` says where its back button returns to. */
export const draftEditorPath = (campaignId: string, publicationId: string, from?: EditorFrom) =>
  `/campaigns/${part(campaignId)}/drafts/${part(publicationId)}` + (from ? "?" + new URLSearchParams({ from }) : "");
/** The calendar with one publication open beside the days. */
export const calendarItemPath = (campaignId: string, publicationId: string) =>
  "/calendar?" + new URLSearchParams({ item: `${campaignId}/${publicationId}` });
/** One chat conversation. */
export const chatPath = (chatId: string) => "/chat?" + new URLSearchParams({ chat: chatId });
/** A published preview, such as a newsletter template, at its newest version or the one given. */
export const previewPath = (campaignId: string, name: string, version?: number) =>
  `/previews/${part(campaignId)}/${part(name)}` + (version ? "?" + new URLSearchParams({ version: String(version) }) : "");
