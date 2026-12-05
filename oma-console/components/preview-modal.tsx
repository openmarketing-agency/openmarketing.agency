/**
 * Opens preview links in a modal. Any same-origin link to /previews/<campaign>/<name> — in chat, a task, a comment
 * or a page — opens here in the sandboxed frame instead of navigating away. Modified clicks still open a new tab.
 */

"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import * as Dialog from "@radix-ui/react-dialog";
import { Maximize2, Pencil, X } from "lucide-react";

import { PreviewFrame } from "@/components/preview-frame";
import { assetEditHref, previewPath } from "@/lib/console-links";
import { previewTarget, type PreviewTarget as Target } from "@/lib/preview-links";
import "./preview-modal.css";
import "./preview-frame.css";

type Loaded = {
  title: string; version: number; latest: number; src: string; sandbox: string;
  versions: { version: number; createdAt: string }[];
};

export function PreviewModal() {
  const [target, setTarget] = useState<Target>();
  const [loaded, setLoaded] = useState<Loaded>();
  const [error, setError] = useState("");

  useEffect(() => {
    function open(event: MouseEvent) {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = (event.target as Element | null)?.closest?.("a[href]");
      if (!(anchor instanceof HTMLAnchorElement) || anchor.hasAttribute("download") || anchor.dataset.previewPage !== undefined) return;
      const found = previewTarget(anchor.getAttribute("href") ?? "", window.location.href);
      if (!found) return;
      event.preventDefault();
      setLoaded(undefined);
      setError("");
      setTarget(found);
    }
    // Capture, so links rendered with target="_blank" (chat markdown) also open here.
    document.addEventListener("click", open, true);
    return () => document.removeEventListener("click", open, true);
  }, []);

  useEffect(() => {
    if (!target) return;
    const controller = new AbortController();
    const query = target.version ? "?" + new URLSearchParams({ version: String(target.version) }) : "";
    fetch(`/api/previews/${target.campaign}/${target.name}${query}`, { signal: controller.signal, cache: "no-store" })
      .then(async (response) => {
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : "Couldn’t open this preview.");
        setError("");
        setLoaded(body as Loaded);
      })
      .catch((caught: unknown) => {
        if (controller.signal.aborted) return;
        setLoaded(undefined);
        setError(caught instanceof Error ? caught.message : "Couldn’t open this preview.");
      });
    return () => controller.abort();
  }, [target]);

  const close = () => { setTarget(undefined); setLoaded(undefined); setError(""); };

  return <Dialog.Root open={Boolean(target)} onOpenChange={(open) => { if (!open) close(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="preview-modal-overlay" />
      <Dialog.Content className="preview-modal" aria-describedby={undefined}>
        <header className="preview-modal-heading">
          <div>
            <Dialog.Title>{loaded?.title ?? (error ? "Preview unavailable" : "Loading preview…")}</Dialog.Title>
            {target && <p>{target.campaign} · {target.name}{loaded ? ` · version ${loaded.version}` : ""}
              {loaded && loaded.version !== loaded.latest ? " (not the newest)" : ""}</p>}
          </div>
          <div className="preview-modal-actions">
            {loaded && loaded.versions.length > 1 && <nav className="previews-versions" aria-label="Versions">
              {loaded.versions.map((item) => <button key={item.version} type="button"
                aria-current={item.version === loaded.version ? "page" : undefined}
                onClick={() => target && setTarget({ ...target, version: item.version })}>v{item.version}</button>)}
            </nav>}
            {target && loaded && <Link data-preview-page="" onClick={close} className="preview-modal-edit"
              href={assetEditHref(target.campaign, target.name, loaded.version)}>
              <Pencil size={14} aria-hidden="true" /> Edit in chat
            </Link>}
            {target && <Link href={previewPath(target.campaign, target.name, loaded?.version)} data-preview-page=""
              className="preview-modal-icon" onClick={close} aria-label="Open the preview page" title="Open the preview page">
              <Maximize2 size={16} aria-hidden="true" />
            </Link>}
            <Dialog.Close className="preview-modal-icon" aria-label="Close preview"><X size={18} aria-hidden="true" /></Dialog.Close>
          </div>
        </header>
        {error && <p role="alert" className="form-error">{error}</p>}
        {loaded && <PreviewFrame key={loaded.src} src={loaded.src} sandbox={loaded.sandbox} title={loaded.title} />}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
