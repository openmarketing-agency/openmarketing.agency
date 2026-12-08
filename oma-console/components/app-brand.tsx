"use client";

import { ArrowUpRight } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { HarborDialog, Cushion } from "@/components/design-system";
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
  return <HarborDialog title="Brand design for WordPress" busy={applying} onClose={onClose}
    onCloseAutoFocus={(event) => { event.preventDefault(); restoreFocus(); }}
    description="Restyles the WordPress landing page and blog with your saved brand. Posts and pages are not changed.">
    {loading && <p className="ds-note" role="status">Reading the brand…</p>}
    {error && <p className="ds-problem" role="alert">{error}</p>}
    {preview && !loading && <>
      <section className="ds-box apps-brand" aria-label="Brand preview">
        <div className="apps-brand-identity">
          {/* eslint-disable-next-line @next/next/no-img-element -- a local data: URL the Workspace produced */}
          {preview.logo && <img src={preview.logo} alt={`${preview.brand.name} logo`} />}
          <div>
            <strong style={preview.brand.fonts?.heading ? { fontFamily: `"${preview.brand.fonts.heading.name}", ${preview.brand.fonts.heading.generic}` } : undefined}>
              {preview.brand.name}
            </strong>
            {preview.brand.tagline && <p>{preview.brand.tagline}</p>}
          </div>
        </div>
        {colors && <ul className="apps-swatches" aria-label="Colors">
          {swatches.map(([role, label]) => colors[role] && <li key={role}>
            <span style={{ background: colors[role] }} aria-hidden="true" />
            <small>{label}<br />{colors[role]}</small>
          </li>)}
        </ul>}
      </section>
      <section className="ds-group" aria-label="What changes">
        <h3 className="ds-group-title">What changes</h3>
        <ul className="ds-list">{brandChanges(preview).map((line) => <li key={line}>{line}</li>)}</ul>
        <p className="ds-note">If the site uses another theme, it switches to the OMA Site theme and its landing page becomes the home page.
          Style changes made in the Site Editor take precedence over the brand.</p>
      </section>
      {preview.warnings.length > 0 && <section className="ds-warn" aria-label="Notes">
        <ul className="ds-list">{preview.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
      </section>}
      {!deployment && <p className="ds-warn" role="status">Install WordPress, or check the host app manager, before applying the brand.</p>}
      {deployment && !ready && <p className="ds-warn" role="status">Start WordPress and wait until it is running before applying the brand.</p>}
    </>}
    <div className="ds-dialog-foot">
      <p className={applying || applied ? "ds-saved" : "sr-only"} role="status">
        {applying ? "Building the theme and applying it in WordPress. This can take a minute…" : applied ? "WordPress now uses your brand design." : ""}
      </p>
      {applied?.url && <Cushion asChild size="control"><a href={applied.url} target="_blank" rel="noopener noreferrer">Open site <ArrowUpRight size={14} aria-hidden="true" /></a></Cushion>}
      <Cushion type="button" size="control" disabled={applying} onClick={onClose}>Close</Cushion>
      {!applied && <Cushion type="button" tone="navy" size="control" disabled={!ready || applying || loading} onClick={() => void apply()}>Apply brand design</Cushion>}
    </div>
  </HarborDialog>;
}
