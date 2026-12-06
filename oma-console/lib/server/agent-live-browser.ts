/** Shows the publisher's open browser tab to a person and passes their clicks and typing to it. */

import { z } from "zod";
import { publicationId, workspaceId, workspaceRequest, WorkspaceRequestError } from "./agent-workspace";

const picture = z.object({
  image: z.string().regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/),
  width: z.number().positive(), height: z.number().positive(), url: z.string(), reason: z.string(),
});
export type LiveBrowserPicture = z.infer<typeof picture>;

export const liveBrowserAction = z.discriminatedUnion("type", [
  z.object({ type: z.literal("click"), x: z.number().min(0).max(10_000), y: z.number().min(0).max(10_000) }).strict(),
  z.object({ type: z.literal("text"), text: z.string().min(1).max(500) }).strict(),
  z.object({ type: z.literal("key"), key: z.enum(["Enter", "Tab", "Backspace", "Escape", "ArrowUp", "ArrowDown", "Space"]) }).strict(),
  z.object({ type: z.literal("scroll"), dy: z.number().int().min(-5_000).max(5_000) }).strict(),
]);
export type LiveBrowserAction = z.infer<typeof liveBrowserAction>;

function browserPath(campaignId: string, id: string) {
  if (!workspaceId.safeParse(campaignId).success || !publicationId.safeParse(id).success) {
    throw new WorkspaceRequestError(404, "Publication not found.");
  }
  return `/workspace/campaigns/${campaignId}/publications/${id}/browser`;
}

function checked(value: unknown) {
  const result = picture.safeParse(value);
  if (!result.success) throw new WorkspaceRequestError(502, "The agent workspace returned an invalid browser picture.");
  return result.data;
}

export async function readLiveBrowser(campaignId: string, id: string) {
  return checked(await workspaceRequest(browserPath(campaignId, id)));
}

export async function actInLiveBrowser(campaignId: string, id: string, input: unknown) {
  const action = liveBrowserAction.safeParse(input);
  if (!action.success) throw new WorkspaceRequestError(422, "Send a click, text, key or scroll.");
  return checked(await workspaceRequest(browserPath(campaignId, id), action.data, "POST"));
}

const directoryBrowser = z.object({ campaign_id: workspaceId, real_browser: z.boolean() });

function directoryBrowserPath(campaignId: string) {
  if (!workspaceId.safeParse(campaignId).success) throw new WorkspaceRequestError(404, "Campaign not found.");
  return `/workspace/campaigns/${campaignId}/directory-browser`;
}

/** Whether the campaign's publisher browses with the user's Chrome sign-ins. */
export async function readDirectoryBrowser(campaignId: string) {
  const result = directoryBrowser.safeParse(await workspaceRequest(directoryBrowserPath(campaignId)));
  if (!result.success || result.data.campaign_id !== campaignId) {
    throw new WorkspaceRequestError(502, "The agent workspace returned an invalid browser setting.");
  }
  return result.data.real_browser;
}

export async function saveDirectoryBrowser(campaignId: string, realBrowser: boolean) {
  const result = directoryBrowser.safeParse(
    await workspaceRequest(directoryBrowserPath(campaignId), { real_browser: realBrowser }, "POST"));
  if (!result.success || result.data.real_browser !== realBrowser) {
    throw new WorkspaceRequestError(502, "The agent workspace returned an invalid browser setting.");
  }
  return result.data.real_browser;
}
