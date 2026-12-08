/** Displays saved brand channels, public research signals, and referenced workspace documents. */

import Link from "next/link";
import { ArrowLeft, ArrowRight, ArrowUpRight, FileText, FolderGit2, Radar, Swords } from "lucide-react";
import type { ReactNode } from "react";

import { DesignedDocument } from "@/components/designed-document";
import { ResearchNav } from "@/components/research-nav";
import { ChannelMark } from "@/components/design-system";
import type { DocumentLayoutState } from "@/lib/server/document-layout";
import type { SavedBrand, SavedBrandDocument } from "@/lib/server/agent-workspace";

const discoveryLabels = {
  verified: "Verified", not_checked: "Unchecked", not_found: "Not found",
};
const signalLabels = {
  observed: "Observed", not_checked: "Unchecked", not_detected: "Not detected",
};
/** Found reads as good; anything else is a plain pill, since a missing channel is a fact, not a fault. */
const tones: Record<string, "good" | "plain"> = { verified: "good", observed: "good" };

function labelFor(value: string) {
  const text = value.replaceAll(/[-_]/g, " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function publicUrl(value: string) {
  const url = URL.parse(value);
  return url && (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url : undefined;
}

function ExternalLink({ url, label }: { url: string; label?: string }) {
  const parsed = publicUrl(url);
  if (!parsed) return null;
  return <a href={parsed.href} target="_blank" rel="noreferrer">
    {label ?? parsed.hostname}<ArrowUpRight size={13} aria-hidden="true" />
  </a>;
}

type Discovery = NonNullable<SavedBrand["channels"]>[number];

/** A white panel of rows, each with its mark, what it is, its links, and a status pill at the far end. */
function SourcePanel({ heading, note, children }: { heading: string; note?: string; children: ReactNode }) {
  return (
    <section className="record-group workspace-sources ds-panel ds-section">
      <div className="ds-section-title"><h2>{heading}</h2>{note && <span className="rec-count">{note}</span>}</div>
      <ul className="rec-rows">{children}</ul>
    </section>
  );
}

function Row({ mark, title, status, tone, children }: {
  mark: ReactNode; title: ReactNode; status?: string; tone?: "good" | "plain"; children?: ReactNode;
}) {
  return (
    <li className="ds-item rec-row">
      <span className="ds-ball" data-size="sm" aria-hidden="true">{mark}</span>
      <div>
        <strong>{title}</strong>
        {children}
      </div>
      {status && <span className="ds-status" data-tone={tone ?? "plain"}>{tone === "good" && <i aria-hidden="true" />}{status}</span>}
    </li>
  );
}

function Discoveries({ heading, items }: { heading: string; items: Discovery[] | undefined }) {
  if (!items?.length) return null;
  const found = items.filter(({ status }) => status === "verified").length;
  return (
    <SourcePanel heading={heading} note={`${found} of ${items.length} found`}>
      {items.map(({ label, status, url, feedUrl, signupUrl }, index) => (
        <Row key={index} mark={<ChannelMark name={label} size={18} />} title={labelFor(label)}
          status={discoveryLabels[status]} tone={tones[status]}>
          {(url || feedUrl || signupUrl) && <span className="rec-links">
            {url && <ExternalLink url={url} />}
            {feedUrl && <ExternalLink url={feedUrl} label="Feed" />}
            {signupUrl && <ExternalLink url={signupUrl} label="Sign up" />}
          </span>}
        </Row>
      ))}
    </SourcePanel>
  );
}

type Props = {
  brand: SavedBrand;
  path: string;
  selected?: { document?: SavedBrandDocument; error?: string };
  layout?: DocumentLayoutState;
};

export function BrandChannels({ brand }: { brand: SavedBrand }) {
  return (
    <div className="record-groups" id="brand-channels">
      <Discoveries heading="Channels" items={brand.channels} />
      <Discoveries heading="Launches" items={brand.launches} />
      {!brand.channels?.length && !brand.launches?.length && <p className="record-empty ds-note">No channels or launches saved yet.</p>}
    </div>
  );
}

function ResearchDocument({ brandId, document, layout }: { brandId: string; document: SavedBrandDocument; layout?: DocumentLayoutState }) {
  return <DesignedDocument target={{ kind: "research", id: brandId, documentId: document.id }} {...layout}
    markdown={document.content} name={labelFor(document.title)} empty="This document is empty." />;
}

export function BrandResearch({ brand, path, selected, layout }: Props) {
  const hasDocuments = Boolean(brand.designSource || brand.documents?.length || brand.internalDocumentation);
  const researchPath = path + "?view=research";
  const documentHref = (id: string) => researchPath + "&document=" + id + "#brand-document";
  const reference = (file: string, label: string) => {
    const document = brand.documents?.find(({ path }) => path === file.split("#")[0]);
    return document
      ? <Link href={documentHref(document.id)} title={file} prefetch={false}>{label}</Link>
      : <small>{file}</small>;
  };
  const items = (brand.documents ?? []).map(({ id, title, path: file }) => ({ id, label: labelFor(title), file }));
  const index = items.findIndex(({ id }) => id === selected?.document?.id);
  const previous = index > 0 ? items[index - 1] : undefined;
  const next = index >= 0 ? items[index + 1] : undefined;
  return (
    <div className="record-groups" id="brand-research">
      {(brand.designSource || brand.internalDocumentation) && (
        <p className="research-meta">
          <FileText size={15} strokeWidth={2.2} aria-hidden="true" />
          {brand.designSource && <ExternalLink url={brand.designSource} label="Design system source" />}
          {brand.internalDocumentation && <>Internal documentation: {labelFor(brand.internalDocumentation.mode)} · {reference(brand.internalDocumentation.index, "Read index")}</>}
        </p>
      )}
      {items.length > 0 && (
        <div className="research-reader">
          <ResearchNav items={items} selectedId={selected?.document?.id} basePath={researchPath} />
          <section id="brand-document" className="research-document record-structured" aria-labelledby="document-title">
            <header className="research-document-heading">
              <div>
                <h2 id="document-title">{selected?.document ? labelFor(selected.document.title) : "Brand document"}</h2>
                {selected?.document && <small className="record-knowledge-source">{selected.document.path}</small>}
              </div>
              {index >= 0 && items.length > 1 && (
                <nav className="research-pager" aria-label="Document pages">
                  {previous
                    ? <Link href={researchPath + "&document=" + previous.id} scroll={false} prefetch={false} aria-label={"Previous: " + previous.label}><ArrowLeft size={15} aria-hidden="true" /></Link>
                    : <span aria-hidden="true"><ArrowLeft size={15} /></span>}
                  <span>{index + 1} of {items.length}</span>
                  {next
                    ? <Link href={researchPath + "&document=" + next.id} scroll={false} prefetch={false} aria-label={"Next: " + next.label}><ArrowRight size={15} aria-hidden="true" /></Link>
                    : <span aria-hidden="true"><ArrowRight size={15} /></span>}
                </nav>
              )}
            </header>
            {selected?.document
              ? <ResearchDocument brandId={brand.id} document={selected.document} layout={layout} />
              : <p className="ds-problem" role="alert">{selected?.error ?? "Choose a document to read."}</p>}
          </section>
        </div>
      )}
      {!!brand.repositories?.length && (
        <SourcePanel heading="Repositories">
          {brand.repositories.map(({ label, url, commit, notes }, index) => (
            <Row key={index} mark={<FolderGit2 size={18} strokeWidth={2.2} />} title={labelFor(label)}
              status={commit ? "Analyzed " + commit.slice(0, 7) : undefined}>
              <span className="rec-links"><ExternalLink url={url} />{notes && reference(notes, "Read repository notes")}</span>
            </Row>
          ))}
        </SourcePanel>
      )}
      {!!brand.competitors?.length && (
        <SourcePanel heading="Competitors">
          {brand.competitors.map(({ id, label, url, sources, report }, index) => (
            <Row key={index} mark={<Swords size={18} strokeWidth={2.2} />} title={<>{label}{id && id !== label && <small>{id}</small>}</>}>
              <span className="rec-links">
                {url && <ExternalLink url={url} />}
                {sources.map((source, i) => <ExternalLink key={i} url={source} label={"Source " + (i + 1)} />)}
                {report && reference(report, "Read competitor report")}
              </span>
            </Row>
          ))}
        </SourcePanel>
      )}
      {!!brand.signals?.length && (
        <SourcePanel heading="Public website signals">
          {brand.signals.map(({ label, status, signal, evidence }) => (
            <Row key={label} mark={<Radar size={18} strokeWidth={2.2} />} title={labelFor(label)} status={signalLabels[status]} tone={tones[status]}>
              {signal && <p>{signal}</p>}
              {evidence && <span className="rec-links">{reference(evidence, evidence.includes("#") ? "Read evidence · " + evidence.split("#")[1] : "Read evidence")}</span>}
            </Row>
          ))}
        </SourcePanel>
      )}
      {!hasDocuments && !brand.repositories?.length && !brand.competitors?.length && !brand.signals?.length && (
        <p className="record-empty ds-note">No brand research saved yet.</p>
      )}
    </div>
  );
}
