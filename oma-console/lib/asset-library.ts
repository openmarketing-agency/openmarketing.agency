/**
 * How the Assets page reads what agents made. Agents record no kind for an asset, so its type comes from its entry
 * file, its name and the channel its campaign publishes to; its status comes from a publication that uses it.
 */

export const assetTypes = ["email", "video", "image", "page", "doc", "template"] as const;
export type AssetType = (typeof assetTypes)[number];

export const typeLabels: Record<AssetType, string> = {
  email: "Email", video: "Video", image: "Image", page: "Page", doc: "Doc", template: "Template",
};
export const tabLabels: Record<AssetType, string> = {
  email: "Emails", video: "Videos", image: "Images", page: "Pages", doc: "Docs", template: "Templates",
};

export const imageFile = /\.(?:png|jpe?g|gif|webp|avif|svg)$/i;
export const videoFile = /\.(?:mp4|webm|mov|m4v)$/i;
/** Files a page that only shows pictures carries besides them: its fonts, styles and records such as preview.json. */
const supportFile = /\.(?:woff2?|ttf|otf|css|json)$/i;

/**
 * The pictures of a set of images shown on a page of their own, such as a carousel's slides or a board's gallery, in
 * file order; none when the page carries anything besides pictures, fonts and styles.
 */
export function imageSet(entry: string, files: string[] = []) {
  const rest = files.filter((path) => path !== entry && !supportFile.test(path));
  return rest.length > 0 && rest.every((path) => imageFile.test(path)) ? [...rest].sort() : [];
}

export const pageFile = /\.html?$/i;

const channels: [RegExp, AssetType][] = [
  [/^(?:listmonk|email|mailchimp|sendgrid|brevo|beehiiv|convertkit|kit|resend|mailerlite|klaviyo|substack|buttondown|loops|postmark)$/, "email"],
  [/^(?:youtube|tiktok|vimeo|wistia)$/, "video"],
  [/^(?:wordpress|ghost|webflow|framer|contentful|sanity|strapi|hashnode|devto|medium)$/, "page"],
];

/** The kind of asset a publishing platform takes, such as email for Listmonk. */
export function channelType(platform: string | undefined): AssetType | undefined {
  return platform ? channels.find(([pattern]) => pattern.test(platform))?.[1] : undefined;
}

/** What an asset is: its entry file first, then its name, a recorded video among its files, its campaign's channel, then
 * a page that only shows pictures. */
export function assetType({ entry, name, title, files, channel }: {
  entry: string; name: string; title: string; files?: string[]; channel?: string;
}): AssetType {
  if (imageFile.test(entry)) return "image";
  if (videoFile.test(entry)) return "video";
  if (/\btemplates?\b/i.test(`${name.replaceAll("-", " ")} ${title}`)) return "template";
  if (files?.some((path) => videoFile.test(path))) return "video";
  return channelType(channel) ?? (imageSet(entry, files).length ? "image" : "doc");
}

const kinds: [RegExp, string][] = [
  [/\bfix spec\b/i, "Fix spec"], [/\bspec\b/i, "Spec"], [/\bbrief\b/i, "Brief"], [/\baudit\b/i, "Audit"],
  [/\b(?:report|baseline)\b/i, "Report"], [/\bplan\b/i, "Plan"], [/\bscript\b/i, "Script"],
];

/** A doc's kind from its title, such as "Brief"; "Doc" when the title doesn't say. */
export function docKind(title: string) {
  return kinds.find(([pattern]) => pattern.test(title.replaceAll("-", " ")))?.[1] ?? "Doc";
}

const numbered = /-(?:\d{4}-\d{2}-\d{2}|\d{1,4})$/;

/** The shared start of a dated or numbered name, such as "issue" for issue-2026-12-07. */
export function seriesStem(name: string) {
  const stem = name.replace(numbered, "");
  return stem && stem !== name ? stem : undefined;
}

/** The plural of a series' last word, such as "issues". */
export function seriesNoun(stem: string) {
  const words = stem.split("-");
  const last = words.at(-1) ?? stem;
  return /(?:s|x|ch|sh)$/.test(last) ? `${last}es` : /[^aeiou]y$/.test(last) ? `${last.slice(0, -1)}ies` : `${last}s`;
}

/** A series' name: "Presentation Pulse issues", or its own words when they already name the campaign. */
export function seriesTitle(stem: string, campaignName: string) {
  const words = [...stem.split("-").slice(0, -1), seriesNoun(stem)].join(" ");
  if (words.toLowerCase().includes(campaignName.toLowerCase())) return words[0].toUpperCase() + words.slice(1);
  return `${campaignName} ${words}`;
}

/** The series of each asset that shares its stem with another asset of its campaign, so the page stacks them. */
export function seriesOf(assets: { campaign: string; name: string }[]) {
  const count = new Map<string, number>();
  for (const { campaign, name } of assets) {
    const stem = seriesStem(name);
    if (stem) count.set(`${campaign}/${stem}`, (count.get(`${campaign}/${stem}`) ?? 0) + 1);
  }
  return ({ campaign, name }: { campaign: string; name: string }) => {
    const stem = seriesStem(name);
    return stem && (count.get(`${campaign}/${stem}`) ?? 0) > 1 ? stem : undefined;
  };
}

export type StatusTone = "wait" | "sch" | "draft" | "ref" | "done";
export type AssetStatus = { tone: StatusTone; text: string };

/** Where the publication that uses an asset stands, in the owner's words. */
export function publicationStatus(status: string, type: AssetType, scheduled: boolean): AssetStatus | undefined {
  if (status === "draft") return { tone: "draft", text: "Draft" };
  if (status === "pending_approval") return { tone: "wait", text: "Waiting for you" };
  if (status === "approved" || status === "publishing") return { tone: "sch", text: scheduled ? "Scheduled" : "Approved" };
  if (status === "published") return { tone: "done", text: type === "email" ? "Sent" : "Posted" };
  if (status === "failed") return { tone: "wait", text: "Didn’t go out" };
}

/** An asset's status: its publication's, or "For reference" for docs and templates, which go out in nothing of their own. */
export function assetStatus(type: AssetType, use?: { status: string; scheduledAt?: string }): AssetStatus | undefined {
  if (use) return publicationStatus(use.status, type, Boolean(use.scheduledAt));
  if (type === "doc" || type === "template") return { tone: "ref", text: "For reference" };
}

/** One asset on the Assets page, as its card shows it. */
export type LibraryAsset = {
  campaign: string; campaignName: string; brand: string; name: string; title: string; type: AssetType;
  version: number; versions: number; createdAt: string; series?: string; seriesTitle?: string; status?: AssetStatus;
  /** A doc's kind, such as "Brief". */
  kind?: string;
  /** A signed link to the picture the card shows: the image itself, or a video's thumbnail. */
  image?: string;
  /** A signed link to the asset's page, which the card shows as it is, scaled down. */
  page?: string;
  /** For a recorded video without a thumbnail: a signed link to the video, whose first frame the card shows. */
  video?: string;
  /** For a video: whether it is recorded, or only its script is ready. */
  recorded?: boolean;
};
