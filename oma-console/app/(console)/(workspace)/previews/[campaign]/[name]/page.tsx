/**
 * One asset on its own page: the asset the way it will look, at the newest version or the one in the link; its
 * details, the publications that use it and its versions; edit in chat, download and delete.
 */

import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ArrowLeft, ChevronRight, Download, Pencil } from "lucide-react";

import { Cushion } from "@/components/design-system";
import { LocalTime } from "@/components/local-time";
import { Loading } from "@/components/ui";
import { imageFile, publicationStatus } from "@/lib/asset-library";
import { assetEditHref, campaignPath, previewPath } from "@/lib/console-links";
import { requireUser } from "@/lib/dal";
import { platformLabels } from "@/lib/publication-labels";
import { WorkspaceRequestError } from "@/lib/server/agent-workspace";
import { loadAsset, type LoadedAsset } from "@/lib/server/asset-library";
import { previewFileUrl, previewSandbox, validPreviewName } from "@/lib/server/previews";

import { seconds, StatusPill, TypeBadge } from "../../asset-parts";
import { AssetDelete } from "./asset-delete";
import { AssetStage, type Piece } from "./asset-stage";
import "../../previews.css";

export const metadata = { title: "Asset" };
type Props = {
  params: Promise<{ campaign: string; name: string }>;
  searchParams: Promise<{ version?: string | string[]; piece?: string | string[] }>;
};

/** "PNG · 286 KB" for a file. */
function facts(file: { path: string; size?: number } | undefined) {
  if (!file) return [];
  const kind = file.path.split(".").at(-1)?.toUpperCase() ?? "";
  if (file.size === undefined) return [kind];
  const size = file.size >= 1024 * 1024 ? `${(file.size / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(file.size / 1024))} KB`;
  return [`${kind} · ${size}`];
}

function When({ at }: { at?: string }) {
  const time = at === undefined ? undefined : seconds(at);
  return time === undefined ? null : <LocalTime at={time} />;
}

/** Where the publication that uses the asset is followed next: Approvals, the Calendar or the campaign's Results. */
function nextStep(asset: LoadedAsset) {
  const use = asset.uses[0];
  if (use?.status === "pending_approval") return { href: "/approvals", label: "Open in Approvals" };
  if (use?.status === "approved" || use?.status === "publishing") return { href: "/calendar", label: "See it in Calendar" };
  if (use?.status === "published") return { href: campaignPath(asset.campaign, "analytics"), label: "See how it did in Results" };
}

async function Viewer({ params, searchParams }: Props) {
  await requireUser();
  const { campaign, name } = await params;
  const { version, piece } = await searchParams;
  if (!validPreviewName(campaign) || !validPreviewName(name)) notFound();
  const wanted = typeof version === "string" && /^[1-9][0-9]{0,5}$/.test(version) ? Number(version) : undefined;
  let asset: LoadedAsset | undefined;
  try {
    asset = await loadAsset(campaign, name, wanted);
  } catch (error) {
    if (!(error instanceof WorkspaceRequestError)) throw error;
    return <p role="alert" className="ds-problem">{error.message}</p>;
  }
  if (!asset) notFound();

  const { shown, latest, type } = asset;
  const file = (path: string) => previewFileUrl(campaign, name, shown.version, path);
  // One picture shows on its own; a set of them shows on its page, all together.
  const picture = type === "image" && imageFile.test(asset.entry.path);
  const back = asset.series
    ? { href: "/previews?" + new URLSearchParams({ series: `${campaign}/${asset.series.stem}` }), label: asset.series.title }
    : { href: "/previews", label: "All assets" };
  const use = asset.uses[0];
  const next = nextStep(asset);
  // A recorded video has its pieces: the video, its thumbnail, and the page with its script and details.
  const pieces: { id: Piece; label: string; file: { path: string; size?: number } }[] | undefined = type === "video" && asset.video ? [
    { id: "video", label: "Video", file: asset.video },
    ...(asset.thumbnail ? [{ id: "thumbnail" as const, label: "Thumbnail", file: asset.thumbnail }] : []),
    { id: "page", label: "Script and details", file: asset.entry },
  ] : undefined;
  const shownPiece: Piece = pieces?.find((item) => item.id === piece)?.id ?? (pieces ? "video" : "page");
  const pieceFile = pieces?.find((item) => item.id === shownPiece)?.file;

  return <>
    <Link href={back.href} className="ad-back" data-preview-page=""><ArrowLeft size={16} strokeWidth={2.5} aria-hidden="true" />{back.label}</Link>
    <div className="ad-head">
      <div>
        <h1>{shown.title}</h1>
        <div className="ad-meta">
          <TypeBadge type={type} kind={asset.kind} className="ad-type" />
          <span>{asset.campaignName}</span>
          {asset.status && <StatusPill status={asset.status} />}
        </div>
      </div>
      <div className="ad-actions">
        <Cushion asChild tone="navy" size="control"><Link href={assetEditHref(campaign, name, shown.version)} data-preview-page="" scroll={false}>
          <Pencil size={15} strokeWidth={2.4} aria-hidden="true" /> Edit in chat</Link></Cushion>
        <Cushion asChild tone="white" size="control"><a href={file(asset.main.path)} download={asset.main.path.split("/").at(-1)}>
          <Download size={15} strokeWidth={2.4} aria-hidden="true" /> Download</a></Cushion>
      </div>
    </div>
    {shown.version !== latest.version && <p className="ad-old">
      You’re looking at v{shown.version}, an older version.
      <Link href={previewPath(campaign, name)} data-preview-page="">Back to the latest</Link>
    </p>}
    <div className="ad-grid">
      <AssetStage type={type} title={shown.title} sandbox={previewSandbox} piece={shownPiece} page={file(asset.entry.path)}
        {...(asset.video && { video: file(asset.video.path) })} {...(asset.thumbnail && { thumbnail: file(asset.thumbnail.path) })}
        {...(picture && { image: file(asset.entry.path) })}
        facts={picture ? facts(asset.entry) : pieceFile && shownPiece !== "page" ? facts(pieceFile) : []} />
      <aside className="ad-aside">
        <section className="ad-card">
          <h3>Details</h3>
          <dl className="ad-kv">
            <dt>Campaign</dt><dd><Link href={campaignPath(campaign)}>{asset.campaignName}</Link></dd>
            {use && <><dt>{use.status === "published" ? "Went to" : "Goes to"}</dt><dd>{platformLabels[use.platform] ?? use.platform}</dd></>}
            {use?.publishedAt ? <><dt>Went out</dt><dd><When at={use.publishedAt} /></dd></>
              : use?.scheduledAt && use.status !== "failed" ? <><dt>Goes out</dt><dd><When at={use.scheduledAt} /></dd></> : null}
            <dt>Updated</dt><dd><When at={latest.createdAt} /></dd>
          </dl>
          {next && <Link href={next.href} className="ad-next">{next.label}<ChevronRight size={16} strokeWidth={2.4} aria-hidden="true" /></Link>}
        </section>
        {pieces && <section className="ad-card">
          <h3>In this video</h3>
          {pieces.map((item) => <Link key={item.id} className="ad-piece" data-preview-page="" scroll={false}
            href={`${previewPath(campaign, name, shown.version)}&${new URLSearchParams({ piece: item.id })}`}
            aria-current={item.id === shownPiece ? "page" : undefined}>
            {item.label}<small>{facts(item.file)[0]}</small>
          </Link>)}
        </section>}
        {asset.uses.length > 0 && <section className="ad-card">
          <h3>Used in</h3>
          {asset.uses.slice(0, 5).map((item) => <p key={item.id} className="ad-use">
            <b>{item.title || `${platformLabels[item.platform] ?? item.platform} post`}</b>
            <small>{platformLabels[item.platform] ?? item.platform} · {publicationStatus(item.status, type, Boolean(item.scheduledAt))?.text}</small>
          </p>)}
        </section>}
        <section className="ad-card">
          <h3>Versions</h3>
          {asset.versions.map((item) => <Link key={item.version} href={previewPath(campaign, name, item.version)} className="ad-version"
            data-preview-page="" aria-current={item.version === shown.version ? "page" : undefined}>
            <span className="ad-vn">v{item.version}</span>
            <b><When at={item.createdAt} />{item.version === latest.version && <i>Latest</i>}</b>
            {item.title !== latest.title && <small>{item.title}</small>}
          </Link>)}
        </section>
        <AssetDelete campaign={campaign} name={name} version={shown.version} versions={asset.versions.length} back={back.href} />
      </aside>
    </div>
  </>;
}

export default function AssetPage(props: Props) {
  return <div className="ds-page assets-page">
    <Suspense fallback={<Loading label="Loading asset…" />}><Viewer {...props} /></Suspense>
  </div>;
}
