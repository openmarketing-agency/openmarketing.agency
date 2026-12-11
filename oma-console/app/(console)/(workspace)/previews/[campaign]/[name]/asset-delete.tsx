/** Deletes the version shown, or the whole asset; each button asks once more on itself before it deletes. */

"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Trash2 } from "lucide-react";

import { removeAsset } from "@/app/actions/assets";
import { previewPath } from "@/lib/console-links";

export function AssetDelete({ campaign, name, version, versions, back }: {
  campaign: string; name: string; version: number; versions: number;
  /** Where to go once the last version is gone. */
  back: string;
}) {
  const router = useRouter();
  const [armed, setArmed] = useState<"version" | "asset">();
  const [error, setError] = useState("");
  const [pending, start] = useTransition();

  function remove(scope: "version" | "asset") {
    if (armed !== scope) { setArmed(scope); return; }
    setArmed(undefined);
    start(async () => {
      const result = await removeAsset(campaign, name, scope === "version" ? version : undefined);
      if (result.error) { setError(result.error); return; }
      router.push(result.versions?.length ? previewPath(campaign, name) : back);
      router.refresh();
    });
  }

  return <div className="ad-delete">
    {versions > 1 && <button type="button" disabled={pending} data-armed={armed === "version" ? "" : undefined}
      onClick={() => remove("version")} onBlur={() => setArmed(undefined)}>
      <Trash2 size={14} strokeWidth={2.4} aria-hidden="true" />{armed === "version" ? `Delete v${version}?` : `Delete v${version}`}
    </button>}
    <button type="button" disabled={pending} data-armed={armed === "asset" ? "" : undefined}
      onClick={() => remove("asset")} onBlur={() => setArmed(undefined)}>
      <Trash2 size={14} strokeWidth={2.4} aria-hidden="true" />{pending ? "Deleting…" : armed === "asset"
        ? (versions > 1 ? `Delete all ${versions} versions?` : "Delete this asset?") : "Delete this asset"}
    </button>
    {error && <p role="alert" className="ds-problem">{error}</p>}
  </div>;
}
