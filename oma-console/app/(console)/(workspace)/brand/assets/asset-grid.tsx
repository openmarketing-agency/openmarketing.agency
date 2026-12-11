/** The brand's assets as cards, with a filter by kind and an Upload button for the owner's own files. */

"use client";

import { useRef, useState, useTransition, type ChangeEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowUpRight, Download, Upload } from "lucide-react";

import { BrandAssetPreview } from "@/components/brand-asset-preview";
import { uploadAttachment } from "@/lib/chat-attachments";

export type AssetShow = "logos" | "colours" | "images" | "fonts" | "files";

export type BrandAssetItem = {
  key: string; show: AssetShow; badge: string; name: string; meta: string;
  url?: string; kind?: "image" | "font"; download?: string;
  /** "cover" fills the preview; "top" fills it from the top, for page screenshots. Logos and icons fit inside. */
  fit?: "cover" | "top";
  /** A white logo, shown on a dark preview. */
  dark?: true;
  swatches?: { name: string; hex: string }[];
};

const filters: { id: AssetShow; label: string }[] = [
  { id: "logos", label: "Logos" }, { id: "colours", label: "Colours" }, { id: "images", label: "Images" },
  { id: "fonts", label: "Fonts" }, { id: "files", label: "Your files" },
];

export function BrandAssetGrid({ items, made }: { items: BrandAssetItem[]; made: number }) {
  const router = useRouter();
  const picker = useRef<HTMLInputElement>(null);
  const [show, setShow] = useState<AssetShow | "all">("all");
  const [uploading, setUploading] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const [problem, setProblem] = useState<string>();
  const present = filters.filter(({ id }) => items.some((item) => item.show === id));
  const shown = show === "all" ? items : items.filter((item) => item.show === show);

  async function upload(event: ChangeEvent<HTMLInputElement>) {
    const files = [...(event.target.files ?? [])];
    event.target.value = "";
    if (!files.length) return;
    setUploading(true);
    setProblem(undefined);
    try {
      // The same store as the files given at onboarding: brand research reads them, and Assets lists them.
      for (const file of files) await uploadAttachment(file, "/api/onboarding/files");
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "Couldn’t upload the file. Try again.");
    }
    setUploading(false);
    startRefresh(() => router.refresh());
  }

  return (
    <section className="bp-card bp-assets" aria-labelledby="bp-assets">
      <h2 id="bp-assets" className="sr-only">Assets</h2>
      <div className="bp-af">
        <div className="bp-seg" role="group" aria-label="Show">
          <button type="button" aria-pressed={show === "all"} onClick={() => setShow("all")}>All</button>
          {present.map(({ id, label }) => (
            <button key={id} type="button" aria-pressed={show === id} onClick={() => setShow(id)}>{label}</button>
          ))}
        </div>
        <button type="button" className="bp-up" onClick={() => picker.current?.click()} disabled={uploading || refreshing}>
          <Upload size={16} strokeWidth={2.4} aria-hidden="true" />{uploading ? "Uploading…" : "Upload"}
        </button>
        <input ref={picker} type="file" multiple hidden onChange={upload} />
      </div>
      {problem && <p className="ds-problem" role="alert">{problem}</p>}
      {shown.length ? (
        <ul className="bp-ag">
          {shown.map((item) => (
            <li key={item.key} className="bp-as">
              <div className="bp-pv" data-fit={item.fit} data-dark={item.dark}>
                {item.swatches ? (
                  <div className="bp-sw" data-many={item.swatches.length > 6 || undefined}>
                    {item.swatches.map(({ name, hex }) => (
                      <span key={name + hex} style={{ background: hex }} title={`${name} ${hex}`}>
                        <span className="sr-only">{name} {hex}</span>
                      </span>
                    ))}
                  </div>
                ) : <BrandAssetPreview url={item.url} label={item.name} kind={item.kind} />}
                <span className="bp-kind">{item.badge}</span>
              </div>
              <div className="bp-mt">
                <span><b title={item.name}>{item.name}</b><small>{item.meta}</small></span>
                {item.download && (
                  <a className="bp-dl" href={item.download} aria-label={`Download ${item.name}`}>
                    <Download size={15} strokeWidth={2.4} aria-hidden="true" />
                  </a>
                )}
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="bp-empty">
          No assets saved yet. oma-agent saves the logos, colours and images it finds when it researches your brand.
          Upload your own files, and it uses them too.
        </p>
      )}
      <Link href="/previews" className="bp-made">
        <span>
          <b>Made by your agents</b>
          <small>{made ? `${made} ${made === 1 ? "page, image or video" : "pages, images and videos"}` : "Pages, images and videos they make show here"}</small>
        </span>
        <ArrowUpRight size={16} strokeWidth={2.4} aria-hidden="true" />
      </Link>
    </section>
  );
}
