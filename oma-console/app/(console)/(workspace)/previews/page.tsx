/** Assets: everything agents made for the owner to review, by type and campaign, newest first. */

import { Suspense } from "react";

import { Loading } from "@/components/ui";
import { requireUser } from "@/lib/dal";
import { loadAssetLibrary } from "@/lib/server/asset-library";

import { AssetLibrary, AssetsIntro } from "./asset-library";
import "./previews.css";

export const metadata = { title: "Assets" };

async function Library() {
  await requireUser();
  const { assets, campaigns, error } = await loadAssetLibrary();
  if (error) return <><AssetsIntro /><p role="alert" className="ds-problem">{error}</p></>;
  return <AssetLibrary assets={assets} campaigns={campaigns} />;
}

export default function AssetsPage() {
  return <div className="ds-page assets-page">
    <Suspense fallback={<><AssetsIntro /><Loading label="Loading assets…" /></>}><Library /></Suspense>
  </div>;
}
