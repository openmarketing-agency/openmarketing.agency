/** Edit (a new chat about this asset, on the right) and delete; each delete asks once more on the button itself. */

"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Pencil, Trash2 } from "lucide-react";

import { removeAsset } from "@/app/actions/assets";
import { Cushion } from "@/components/design-system";
import { assetEditHref, previewPath } from "@/lib/console-links";

export function AssetControls({ campaign, name, version, versions }: {
  campaign: string; name: string; version: number; versions: number;
}) {
  const router = useRouter();
  const [armed, setArmed] = useState<"version" | "asset">();
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const edit = assetEditHref(campaign, name, version);

  function remove(scope: "version" | "asset") {
    if (armed !== scope) { setArmed(scope); return; }
    setArmed(undefined);
    start(async () => {
      const result = await removeAsset(campaign, name, scope === "version" ? version : undefined);
      if (result.error) { setError(result.error); return; }
      router.push(result.versions?.length ? previewPath(campaign, name) : "/previews?" + new URLSearchParams({ campaign }));
      router.refresh();
    });
  }

  return <div className="asset-controls">
    <Cushion asChild tone="navy" size="xs"><Link href={edit} data-preview-page="" scroll={false}>
      <Pencil size={14} strokeWidth={2.4} aria-hidden="true" /> Edit in chat</Link></Cushion>
    {versions > 1 && <Cushion type="button" size="xs" tone={armed === "version" ? "peach" : "white"} disabled={pending}
      onClick={() => remove("version")} onBlur={() => setArmed(undefined)}>
      <Trash2 size={14} strokeWidth={2.4} aria-hidden="true" />{armed === "version" ? `Delete v${version}?` : `Delete v${version}`}</Cushion>}
    <Cushion type="button" size="xs" tone={armed === "asset" ? "peach" : "white"} disabled={pending}
      onClick={() => remove("asset")} onBlur={() => setArmed(undefined)}>
      <Trash2 size={14} strokeWidth={2.4} aria-hidden="true" />{pending ? "Deleting…" : armed === "asset"
        ? (versions > 1 ? `Delete all ${versions} versions?` : "Delete asset?") : "Delete asset"}</Cushion>
    {error && <p role="alert" className="ds-problem">{error}</p>}
  </div>;
}
