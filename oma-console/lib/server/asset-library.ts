/**
 * Loads the Assets page: every asset agents made, with its type, its series, its status and the picture its card
 * shows, and one asset with the files and publications its own page shows.
 */

import { z } from "zod";

import {
  assetStatus, assetType, channelType, docKind, imageFile, imageSet, pageFile, seriesOf, seriesTitle, videoFile, type LibraryAsset,
} from "@/lib/asset-library";
import { loadAgentWorkspace, workspaceRequest, WorkspaceRequestError, type AgentWorkspace } from "./agent-workspace";
import { listPreviews, previewFileUrl, readAssetVersion, type Preview } from "./previews";

const publication = z.object({
  id: z.string(), status: z.string(), platform: z.string(), created_at: z.string().optional(),
  scheduled_at: z.string().nullish(),
  content: z.object({
    title: z.string().optional(),
    media: z.array(z.object({ preview: z.object({ name: z.string(), version: z.number() }).optional() })).nullish(),
  }),
  result: z.object({ published_at: z.string().optional() }).nullish(),
});

/** A publication that shows one of the campaign's assets. */
export type AssetUse = {
  id: string; status: string; platform: string; title: string; asset: string; version: number;
  scheduledAt?: string; publishedAt?: string;
};

type CampaignUses = { uses: AssetUse[]; channel?: string };

/**
 * The campaign's latest publications that show one of its assets, newest first, and the platform it publishes to
 * most. A campaign the agent can't list reads as one with none.
 */
async function campaignUses(campaign: string): Promise<CampaignUses> {
  let page: unknown;
  try {
    page = await workspaceRequest(`/workspace/campaigns/${campaign}/publications?limit=50`);
  } catch (error) {
    if (error instanceof WorkspaceRequestError) return { uses: [] };
    throw error;
  }
  const items = z.object({ publications: z.array(z.unknown()) }).safeParse(page);
  const uses: AssetUse[] = [];
  const platforms = new Map<string, number>();
  for (const item of items.success ? items.data.publications : []) {
    const parsed = publication.safeParse(item);
    if (!parsed.success) continue;
    const { id, status, platform, scheduled_at, content, result } = parsed.data;
    platforms.set(platform, (platforms.get(platform) ?? 0) + 1);
    for (const media of content.media ?? []) {
      if (!media.preview || uses.some((use) => use.id === id && use.asset === media.preview?.name)) continue;
      uses.push({
        id, status, platform, title: content.title?.trim() ?? "", asset: media.preview.name, version: media.preview.version,
        ...(scheduled_at && { scheduledAt: scheduled_at }), ...(result?.published_at && { publishedAt: result.published_at }),
      });
    }
  }
  const channel = [...platforms].sort((a, b) => b[1] - a[1])[0]?.[0];
  return { uses, ...(channel && { channel }) };
}

/** The campaign's name, and the name of the brand its playbook belongs to. */
function campaignContext(records: AgentWorkspace | undefined, id: string) {
  const campaign = records?.campaigns.find((item) => item.id === id);
  const playbook = records?.playbooks.find((item) => item.id === campaign?.playbookId);
  const brand = records?.brands.find((item) => item.id === playbook?.brandId) ?? records?.brands[0];
  const name = campaign?.name || id.split("-").map((word) => word[0].toUpperCase() + word.slice(1)).join(" ");
  return { name, brand: brand?.name ?? "" };
}

/** The file paths of one version; a version the agent can't read has none. */
async function versionFiles(campaign: string, name: string, version: number) {
  try {
    return (await readAssetVersion(campaign, name, version))?.files ?? [];
  } catch (error) {
    if (error instanceof WorkspaceRequestError) return [];
    throw error;
  }
}

/** A video's thumbnail among its files: a picture named for one. */
const thumbnailOf = (paths: string[]) => paths.filter((path) => imageFile.test(path) && /thumb/i.test(path)).sort().at(-1);

export type AssetLibrary = { assets: LibraryAsset[]; campaigns: { id: string; name: string }[]; error?: string };

export async function loadAssetLibrary(): Promise<AssetLibrary> {
  let previews: Preview[];
  try {
    previews = await listPreviews();
  } catch (error) {
    if (error instanceof WorkspaceRequestError) return { assets: [], campaigns: [], error: error.message };
    throw error;
  }
  const ids = [...new Set(previews.map((item) => item.campaign))];
  const [{ records }, ...found] = await Promise.all([loadAgentWorkspace(), ...ids.map(campaignUses)]);
  const uses = new Map(ids.map((id, index) => [id, found[index]]));
  const series = seriesOf(previews);
  const assets = await Promise.all(previews.map(async (preview): Promise<LibraryAsset> => {
    const [latest] = preview.versions;
    const { campaign, name, title } = preview;
    const { uses: used, channel } = uses.get(campaign) ?? { uses: [] };
    // A page's files are read only where they can change its type: a recorded video makes a video campaign's page a
    // video, and pictures alone make a page of slides or a gallery an image.
    const kind = channelType(channel);
    const paths = (kind === undefined || kind === "video") && !imageFile.test(latest.entry) && !videoFile.test(latest.entry)
      ? (await versionFiles(campaign, name, latest.version)).map((file) => file.path) : [];
    const type = assetType({ entry: latest.entry, name, title, files: paths, channel });
    const context = campaignContext(records, campaign);
    const stem = series(preview);
    const picture = type === "image" ? (imageFile.test(latest.entry) ? latest.entry : imageSet(latest.entry, paths)[0])
      : type === "video" ? thumbnailOf(paths) : undefined;
    const video = type === "video"
      ? (videoFile.test(latest.entry) ? latest.entry : paths.filter((path) => videoFile.test(path)).sort().at(-1)) : undefined;
    const status = assetStatus(type, used.find((use) => use.asset === name));
    return {
      campaign, campaignName: context.name, brand: context.brand, name, title, type, version: latest.version,
      versions: preview.versions.length, createdAt: latest.createdAt,
      ...(stem && { series: stem, seriesTitle: seriesTitle(stem, context.name) }),
      ...(status && { status }),
      ...(type === "doc" && { kind: docKind(title) }),
      ...(picture && { image: previewFileUrl(campaign, name, latest.version, picture) }),
      ...(type !== "image" && pageFile.test(latest.entry) && { page: previewFileUrl(campaign, name, latest.version, latest.entry) }),
      ...(video && !picture && { video: previewFileUrl(campaign, name, latest.version, video) }),
      ...(type === "video" && { recorded: Boolean(video) }),
    };
  }));
  const campaigns = ids.map((id) => ({ id, name: campaignContext(records, id).name }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { assets, campaigns };
}

/** One asset at the version asked for (the newest by default), with what its own page shows; undefined if none. */
export async function loadAsset(campaign: string, name: string, wanted?: number) {
  const previews = await listPreviews(campaign);
  const preview = previews.find((item) => item.name === name);
  if (!preview) return;
  const shown = preview.versions.find((item) => item.version === wanted) ?? preview.versions[0];
  const [{ records }, { uses, channel }, files] = await Promise.all([
    loadAgentWorkspace(), campaignUses(campaign), versionFiles(campaign, name, shown.version),
  ]);
  const paths = files.map((file) => file.path);
  const type = assetType({ entry: shown.entry, name, title: preview.title, files: paths, channel });
  const used = uses.filter((use) => use.asset === name);
  const context = campaignContext(records, campaign);
  const stem = seriesOf(previews)(preview);
  const video = videoFile.test(shown.entry) ? shown.entry : paths.filter((path) => videoFile.test(path)).sort().at(-1);
  const thumbnail = type === "video" ? thumbnailOf(paths) : undefined;
  const size = (path: string) => files.find((file) => file.path === path)?.size;
  // What Download saves: the picture or the video itself, otherwise the page.
  const main = type === "image" ? shown.entry : video ?? shown.entry;
  return {
    campaign, name, title: shown.title, type, shown, latest: preview.versions[0], versions: preview.versions,
    campaignName: context.name, brand: context.brand, status: assetStatus(type, used[0]), uses: used,
    ...(stem && { series: { stem, title: seriesTitle(stem, context.name) } }),
    ...(type === "doc" && { kind: docKind(preview.title) }),
    entry: { path: shown.entry, size: size(shown.entry) },
    ...(video && { video: { path: video, size: size(video) } }),
    ...(thumbnail && { thumbnail: { path: thumbnail, size: size(thumbnail) } }),
    main: { path: main, size: size(main) },
  };
}

export type LoadedAsset = NonNullable<Awaited<ReturnType<typeof loadAsset>>>;
