"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { ArrowUpRight } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import type { WordPressBrandPreview } from "@/lib/apps";
import { appsClient, appsError } from "@/lib/apps-client";

const swatches = [
  ["primary", "Accent"], ["contrast", "Text"], ["base", "Background"], ["surface", "Surface"],
  ["primary_tint", "Tint"], ["highlight", "Highlight"], ["muted", "Muted text"], ["border", "Border"],
] as const;

/** Lists what applying the brand will change, so the owner knows before WordPress changes. */
export function brandChanges(preview: WordPressBrandPreview) {
  const { brand } = preview;
  const fonts = [brand.fonts?.heading?.name, brand.fonts?.body?.name].filter((name, index, all): name is string => !!name && all.indexOf(name) === index);
  return [
    `Site title: ${brand.name}${brand.tagline ? ` — “${brand.tagline}”` : ""}`,
    brand.colors ? "Colors from the brand palette" : null,
    fonts.length ? `Fonts: ${fonts.join(" and ")}` : null,
    preview.logo ? `Logo${preview.icon ? " and site icon" : ""}` : null,
    brand.website_url ? "A link to the brand website" : null,
    brand.newsletter_url ? "A newsletter sign-up call to action" : null,
  ].filter((line): line is string => !!line);
}

export function AppBrandDialog({ onClose, restoreFocus }: { onClose: () => void; restoreFocus: () => void }) {
  const [preview, setPreview] = useState<WordPressBrandPreview>();
  const [loading, setLoading] = useState(true);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string>();
  const [applied, setApplied] = useState<{ url: string | null }>();

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(undefined);
    try {
      const next = await appsClient.wordpressBrand(signal);
      if (!signal?.aborted) setPreview(next);
    } catch (err) {
      if (!signal?.aborted) setError(appsError(err, "Couldn’t read the brand. Try again."));
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => void load(controller.signal), 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [load]);

  async function apply() {
    const deployment = preview?.deployment;
    if (!deployment || applying) return;
    setApplying(true);
    setError(undefined);
    try {
      setApplied(await appsClient.applyWordPressBrand(deployment.deploymentId));
    } catch (err) {
      setError(appsError(err, "Couldn’t apply the brand. WordPress keeps its previous design."));
    } finally {
      setApplying(false);
    }
  }

  const colors = preview?.brand.colors;
  const deployment = preview?.deployment;
  const ready = deployment?.state === "running";
  return <Dialog.Root open onOpenChange={(open) => { if (!open && !applying) onClose(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="local-apps-overlay" />
      <Dialog.Content className="local-apps-dialog" onCloseAutoFocus={(event) => { event.preventDefault(); restoreFocus(); }}>
        <Dialog.Title>Brand design for WordPress</Dialog.Title>
        <Dialog.Description>
          Restyles the WordPress landing page and blog with your saved brand. Posts and pages are not changed.
        </Dialog.Description>
        <div className="local-apps-domains local-apps-config-scroll">
          {loading && <p role="status">Reading the brand…</p>}
          {applying && <p role="status">Building the theme and applying it in WordPress. This can take a minute…</p>}
          {error && <p className="local-apps-note" role="alert">{error}</p>}
          {applied && <p role="status">WordPress now uses your brand design.</p>}
          {preview && !loading && <>
            <section className="local-apps-plan local-apps-brand" aria-label="Brand preview">
              <div className="local-apps-brand-identity">
                {/* eslint-disable-next-line @next/next/no-img-element -- a local data: URL the Workspace produced */}
                {preview.logo && <img src={preview.logo} alt={`${preview.brand.name} logo`} />}
                <div>
                  <strong style={preview.brand.fonts?.heading ? { fontFamily: `"${preview.brand.fonts.heading.name}", ${preview.brand.fonts.heading.generic}` } : undefined}>
                    {preview.brand.name}
                  </strong>
                  {preview.brand.tagline && <p>{preview.brand.tagline}</p>}
                </div>
              </div>
              {colors && <ul className="local-apps-swatches" aria-label="Colors">
                {swatches.map(([role, label]) => colors[role] && <li key={role}>
                  <span style={{ background: colors[role] }} aria-hidden="true" />
                  <small>{label}<br />{colors[role]}</small>
                </li>)}
              </ul>}
            </section>
            <section className="local-apps-plan" aria-label="What changes">
              <h3>What changes</h3>
              <ul>{brandChanges(preview).map((line) => <li key={line}>{line}</li>)}</ul>
              <p>If the site uses another theme, it switches to the OMA Site theme and its landing page becomes the home page.
                Style changes made in the Site Editor take precedence over the brand.</p>
            </section>
            {preview.warnings.length > 0 && <section className="local-apps-plan" aria-label="Notes">
              <h3>Notes</h3>
              <ul>{preview.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
            </section>}
            {!deployment && <p className="local-apps-note" role="status">Install WordPress, or check the host app manager, before applying the brand.</p>}
            {deployment && !ready && <p className="local-apps-note" role="status">Start WordPress and wait until it is running before applying the brand.</p>}
          </>}
          <div className="local-apps-actions">
            {applied?.url && <Button asChild variant="outline"><a href={applied.url} target="_blank" rel="noopener noreferrer">Open site <ArrowUpRight aria-hidden="true" /></a></Button>}
            <Button type="button" variant="outline" disabled={applying} onClick={onClose}>Close</Button>
            {!applied && <Button type="button" disabled={!ready || applying || loading} onClick={() => void apply()}>Apply brand design</Button>}
          </div>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
