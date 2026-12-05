/** Shows one generated asset in its sandboxed frame, at the newest version or the one in the link, with edit and delete. */

import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { Loading } from "@/components/ui";
import { previewPath } from "@/lib/console-links";
import { requireUser } from "@/lib/dal";
import { findPreview, previewSandbox, previewToken, readAssetVersion, validPreviewName } from "@/lib/server/previews";
import { AssetControls } from "@/components/asset-controls";

import { PreviewFrame } from "@/components/preview-frame";
import "../../previews.css";
import "@/components/preview-frame.css";

export const metadata = { title: "Generated asset" };
type Props = {
  params: Promise<{ campaign: string; name: string }>;
  searchParams: Promise<{ version?: string | string[] }>;
};

async function Viewer({ params, searchParams }: Props) {
  await requireUser();
  const { campaign, name } = await params;
  const { version } = await searchParams;
  if (!validPreviewName(campaign) || !validPreviewName(name)) notFound();
  const preview = await findPreview(campaign, name);
  if (!preview) notFound();
  const wanted = typeof version === "string" && /^[1-9][0-9]{0,5}$/.test(version) ? Number(version) : undefined;
  const shown = preview.versions.find((item) => item.version === wanted) ?? preview.versions[0];
  const token = previewToken(campaign, name, shown.version);
  const entry = shown.entry.split("/").map(encodeURIComponent).join("/");
  const detail = await readAssetVersion(campaign, name, shown.version);

  return <>
    <header className="previews-heading">
      <div>
        <Link href={"/previews?" + new URLSearchParams({ campaign })} className="previews-back">{campaign}</Link>
        <h1>{shown.title}</h1>
        <p>{name} · version {shown.version}{shown.version !== preview.versions[0].version ? " (not the newest)" : ""}
          {detail?.editedBy ? ` · edited by ${detail.editedBy}${detail.basedOn ? ` from v${detail.basedOn}` : ""}` : ""}</p>
        <AssetControls campaign={campaign} name={name} version={shown.version} versions={preview.versions.length} />
      </div>
      {preview.versions.length > 1 && <nav className="previews-versions" aria-label="Versions">
        {preview.versions.map((item) => <Link key={item.version} href={previewPath(campaign, name, item.version)} data-preview-page=""
          aria-current={item.version === shown.version ? "page" : undefined}>v{item.version}</Link>)}
      </nav>}
    </header>
    <PreviewFrame src={`/preview-files/${token}/${entry}`} sandbox={previewSandbox} title={shown.title} />
  </>;
}

export default function PreviewPage(props: Props) {
  return <div className="page-content previews-page">
    <Suspense fallback={<Loading label="Loading asset…" />}><Viewer {...props} /></Suspense>
  </div>;
}
