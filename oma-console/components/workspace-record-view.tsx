/** Shows a saved brand or playbook: its cover, sections and focused edit forms. The route loads the data. */

import type { CSSProperties, ReactNode } from "react";
import Link from "next/link";
import Image from "next/image";
import { ArrowRight, Pencil } from "lucide-react";

import { BrandAssets } from "@/components/brand-assets";
import { BrandChannels, BrandResearch } from "@/components/brand-sources";
import { DesignedDocument } from "@/components/designed-document";
import { RecordCover, type CoverBoard } from "@/components/record-cover";
import { WorkspaceRecordEditor } from "@/components/workspace-record-editor";
import { Cushion, objects } from "@/components/design-system";
import type { SavedBrand, SavedBrandDocument, SavedPlaybook } from "@/lib/server/agent-workspace";
import type { DocumentLayoutState } from "@/lib/server/document-layout";

export const brandViews = [
  { id: "overview", label: "Overview" },
  { id: "channels", label: "Channels" },
  { id: "research", label: "Research" },
  { id: "assets", label: "Assets" },
] as const;

export type BrandView = typeof brandViews[number]["id"];

export function brandViewPath(path: string, view: BrandView) {
  return view === "overview" ? path : path + "?view=" + view;
}

type Linked = { id: string; name: string };

export type RecordViewProps = {
  path: string;
  brand?: SavedBrand;
  playbook?: SavedPlaybook;
  error?: string;
  view: BrandView;
  editing: boolean;
  editingKnowledge: boolean;
  saved?: "1" | "knowledge";
  selectedDocument?: { document?: SavedBrandDocument; error?: string };
  knowledgeLayout?: DocumentLayoutState;
  strategyLayout?: DocumentLayoutState;
  researchLayout?: DocumentLayoutState;
  relatedBrand?: Linked;
  relatedPlaybooks: Linked[];
  relatedCampaigns: Linked[];
  markUrl?: string;
  coverUrl?: string;
  board?: CoverBoard;
  palette: [string, string][];
  brandAccent?: string;
};

export function RecordView(props: RecordViewProps) {
  const { path, brand, playbook, error, view, editing, editingKnowledge, saved, markUrl, palette, brandAccent } = props;
  const record = brand ?? playbook;
  const sectionPath = brand ? brandViewPath(path, view) : path;
  const editPath = sectionPath + (sectionPath === path ? "?" : "&") + "edit=1";

  return (
    <>
      {/* The campaign page's frame: the breadcrumb in a ruled bar across the page, with Edit at its far end. */}
      <header className="rec-topbar">
        <nav className="rec-crumb" aria-label="Breadcrumb">
          <Link href="/dashboard">Campaigns</Link> <span aria-hidden="true">/</span>{" "}
          {props.relatedBrand && <><Link href={"/workspace/brands/" + props.relatedBrand.id}>{props.relatedBrand.name}</Link> <span aria-hidden="true">/</span>{" "}</>}
          <strong>{record?.name ?? "Workspace record"}</strong>
        </nav>
        {record && !editing && <Cushion size="xs" className="rec-edit" asChild><Link href={editPath}>
          <Pencil size={14} strokeWidth={2.4} aria-hidden="true" />{brand ? "Edit brand" : "Edit strategy"}
        </Link></Cushion>}
      </header>
      <div className="rec-page record-detail record-document-detail" data-kind={brand ? "brand" : "playbook"}
        data-brand-color={brandAccent ? "" : undefined}
        style={brandAccent ? { "--guide-brand": brandAccent } as CSSProperties : undefined}>
        {record ? (
          <>
            {!editing ? <RecordCover key={path} kind={brand ? "brand" : "playbook"} name={record.name} description={record.description}
              artwork={props.coverUrl} mark={markUrl} palette={palette} board={props.board}
              assetsHref={brand ? brandViewPath(path, "assets") : undefined}
              brandLink={props.relatedBrand ? { name: props.relatedBrand.name, href: "/workspace/brands/" + props.relatedBrand.id } : undefined} />
              : <header className="rec-edit-head">
                <span className="record-cover-tile" aria-hidden="true">
                  {markUrl ? <Image src={markUrl} alt="" width={34} height={34} unoptimized />
                    // Decorative clay object from public/.
                    // eslint-disable-next-line @next/next/no-img-element
                    : <img src={objects[brand ? "brand" : "playbook"].src ?? undefined} alt="" />}
                </span>
                <div>
                  <h1>{editingKnowledge ? "Edit brand knowledge" : brand ? "Edit brand" : "Edit strategy"}</h1>
                  <p>{record.name}</p>
                </div>
              </header>}
            {saved && !editing && (
              <p className="ds-saved" role="status">
                {saved === "knowledge" ? "Brand knowledge saved." : brand ? "Brand saved." : "Strategy saved."}
              </p>
            )}
            {editing ? (
              <div className="record-editor ds-panel ds-section">
                {brand
                  ? <WorkspaceRecordEditor key={editingKnowledge ? "knowledge" : "brand"} collection={editingKnowledge ? "brand-knowledge" : "brands"} path={sectionPath} record={brand} />
                  : playbook && <WorkspaceRecordEditor collection="playbooks" path={path} record={playbook} />}
              </div>
            ) : (
              <>
                {brand && (
                  <nav className="rec-tabs" aria-label="Brand sections">
                    {brandViews.map(({ id, label }) => (
                      <Link key={id} href={brandViewPath(path, id)} className="rec-tab" aria-current={view === id ? "page" : undefined} scroll={false} prefetch={false}>{label}</Link>
                    ))}
                  </nav>
                )}
                {brand && view === "overview" && (
                  <RecordColumns related={props.relatedPlaybooks.length > 0 && (
                    <RecordLinks heading="Playbooks" items={props.relatedPlaybooks} base="/workspace/playbooks/" />
                  )}>
                    <BrandKnowledge brand={brand} path={path} layout={props.knowledgeLayout} />
                  </RecordColumns>
                )}
                {brand && view === "channels" && <BrandChannels brand={brand} />}
                {brand && view === "research" && <BrandResearch brand={brand} path={path} selected={props.selectedDocument} layout={props.researchLayout} />}
                {brand && view === "assets" && <BrandAssets brand={brand} />}
                {playbook && (
                  <RecordColumns related={props.relatedCampaigns.length > 0 && <RecordLinks heading="Campaigns" items={props.relatedCampaigns} base="/campaigns/" />}>
                    <section className="record-structured" aria-labelledby="strategy-heading">
                      <DesignedDocument target={{ kind: "playbook", id: playbook.id }} {...props.strategyLayout}
                        heading={<SectionHeading id="strategy-heading" art="wheel">Strategy</SectionHeading>}
                        markdown={playbook.strategy} name={playbook.name} empty="No strategy saved yet." />
                    </section>
                  </RecordColumns>
                )}
              </>
            )}
          </>
        ) : (
          <header className="rec-edit-head">
            <div>
              <h1>Workspace record unavailable</h1>
              <p className="ds-problem" role="alert">{error}</p>
            </div>
          </header>
        )}
      </div>
    </>
  );
}

/** A section's heading: its clay object, its name, and any action at the far end. */
function SectionHeading({ id, art, children, action }: { id: string; art: "brand" | "wheel"; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="guide-heading rec-section-head">
      {/* Decorative clay object from public/. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={objects[art].src ?? undefined} alt="" aria-hidden="true" />
      <h2 id={id}>{children}</h2>
      {action}
    </div>
  );
}

/** Keeps links to the next workspace record within reach at the end of the document. */
function RecordColumns({ children, related }: { children: ReactNode; related: ReactNode }) {
  return (
    <div className="record-single">
      {children}
      {related && <nav className="record-related-row" aria-label="Related workspace records">{related}</nav>}
    </div>
  );
}

function RecordLinks({ heading, items, base }: { heading: string; items: Linked[]; base: string }) {
  return (
    <p className="record-related-links">
      <span>{heading}</span>
      {items.map(({ id, name }) => <Link key={id} href={base + id} className="ds-tag">{name}<ArrowRight size={14} strokeWidth={2.4} aria-hidden="true" /></Link>)}
    </p>
  );
}

function BrandKnowledge({ brand, path, layout }: { brand: SavedBrand; path: string; layout?: DocumentLayoutState }) {
  const heading = <SectionHeading id="knowledge-heading" art="brand" action={brand.knowledgeRevision && <Cushion size="xs" className="rec-icon-btn" asChild>
    <Link href={path + "?edit=knowledge"} aria-label="Edit brand knowledge" title="Edit brand knowledge"><Pencil size={15} strokeWidth={2.4} aria-hidden="true" /></Link>
  </Cushion>}>Brand knowledge</SectionHeading>;
  return (
    <section className="record-structured" id="brand-knowledge" aria-labelledby="knowledge-heading">
      {brand.knowledgeFile !== undefined && !brand.knowledgeRevision
        ? <>{heading}<p className="ds-problem">The saved brand knowledge file could not be read.</p></>
        : <DesignedDocument target={{ kind: "brand", id: brand.id }} {...layout}
          heading={heading}
          markdown={brand.knowledge} name={brand.name} empty="No brand knowledge saved yet." />}
    </section>
  );
}
