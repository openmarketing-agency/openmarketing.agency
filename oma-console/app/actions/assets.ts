"use server";

/** The owner's deletes of generated assets: one version, or the whole asset. */
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/dal";
import { WorkspaceRequestError } from "@/lib/server/agent-workspace";
import { deleteAsset, validPreviewName } from "@/lib/server/previews";

export type AssetResult = { error?: string; versions?: number[] };

const failed = (error: unknown, fallback: string): AssetResult =>
  ({ error: error instanceof WorkspaceRequestError && error.status < 500 ? error.message : fallback });

export async function removeAsset(campaign: string, name: string, version?: number): Promise<AssetResult> {
  await requireUser();
  if (!validPreviewName(campaign) || !validPreviewName(name)) return { error: "Unknown asset." };
  try {
    const versions = await deleteAsset(campaign, name, version);
    revalidatePath("/previews", "layout");
    return { versions };
  } catch (error) {
    return failed(error, "Couldn’t delete this asset. Refresh and try again.");
  }
}
