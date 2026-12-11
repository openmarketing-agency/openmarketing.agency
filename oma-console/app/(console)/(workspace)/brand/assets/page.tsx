/** Brand · Assets: the brand's colours, logos, images and fonts, the files the owner gave, and the way to add more. */

import { Suspense } from "react";

import { assetLabel, brandAssetCards } from "@/components/brand-assets";
import { Loading } from "@/components/ui";
import { fileSize } from "@/lib/chat-attachments";
import { listPreviews } from "@/lib/server/previews";
import { listUploads } from "@/lib/server/uploads";
import { BrandFrame, BrandMissing, loadBrandPage } from "../brand-page";
import { BrandAssetGrid, type BrandAssetItem } from "./asset-grid";
import "../brand.css";

export const metadata = { title: "Brand assets" };

/** Each saved category, the filter it shows under, and the word on its card. */
const categories = [
  ["logos", "logos", "Logo"], ["icons", "logos", "Icon"],
  ["images", "images", "Image"], ["illustrations", "images", "Illustration"], ["backgrounds", "images", "Background"],
  ["screenshots", "images", "Screenshot"], ["fonts", "fonts", "Font"],
] as const;
const imageTypes = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** "logo.svg" reads "SVG". */
function fileType(name: string) {
  return /\.([a-z0-9]{1,8})$/i.exec(name)?.[1].toUpperCase() ?? "File";
}

export default function BrandAssetsPage() {
  return <Suspense fallback={<Loading label="Loading the brand’s assets…" />}><Assets /></Suspense>;
}

async function Assets() {
  const { brand, campaigns, error } = await loadBrandPage();
  if (!brand) return <BrandMissing error={error} />;
  // An agent built before onboarding files, or before previews, has no such list: the page shows what there is.
  const [uploads, previews] = await Promise.allSettled([listUploads(), listPreviews()]);
  const palette = Object.entries(brand.palette).filter(([, hex]) => /^#[0-9a-f]{6}$/i.test(hex));
  const items: BrandAssetItem[] = [];
  if (palette.length) items.push({
    key: "palette", show: "colours", badge: "Colours", name: "Brand colours",
    meta: palette.length === 1 ? "1 colour" : `${palette.length} colours`,
    swatches: palette.map(([name, hex]) => ({ name: assetLabel(name), hex })),
  });
  for (const [category, show, badge] of categories) {
    for (const card of brandAssetCards(brand, category)) {
      items.push({
        key: category + card.key, show, badge, name: card.label ? assetLabel(card.label) : card.file.split("/").at(-1) ?? card.file,
        meta: fileType(card.file), url: card.url, kind: card.kind, download: card.download,
      });
    }
  }
  for (const file of uploads.status === "fulfilled" ? uploads.value : []) {
    const url = "/api/uploads/" + file.id;
    items.push({
      key: "upload" + file.id, show: "files", badge: "Your file", name: file.name,
      meta: `${fileType(file.name)} · ${fileSize(file.size)}`, url, kind: imageTypes.has(file.type) ? "image" : undefined,
      download: url + "?download=1",
    });
  }

  return (
    <BrandFrame tab="assets" brand={brand} campaigns={campaigns}>
      <BrandAssetGrid items={items} made={previews.status === "fulfilled" ? previews.value.length : 0} />
    </BrandFrame>
  );
}
