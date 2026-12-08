/** Loads a saved brand or playbook for its page; `RecordView` draws it. */

import { Suspense } from "react";
import { notFound } from "next/navigation";

import { Loading } from "@/components/ui";
import { brandViews, RecordView } from "@/components/workspace-record-view";
import { boardColor, fontName } from "@/lib/brand-board";
import { requireUser } from "@/lib/dal";
import { loadAgentWorkspace, loadBrandDocument, workspaceId } from "@/lib/server/agent-workspace";
import { readDocumentLayout, type DocumentLayoutState } from "@/lib/server/document-layout";
import "@/components/workspace-record-detail.css";
import "@/components/workspace-document.css";
import "@openuidev/react-ui/components.css";
import "@/components/designed-document.css";
import "@/components/document-reader.css";
import "@/components/workspace-record-view.css";

type Props = {
  params: Promise<{ collection: string; id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

function isPreviewableLogo(name: string, file: string) {
  return /^[A-Za-z0-9_-]{1,64}$/.test(name) && /[.](?:png|jpe?g|webp|gif)$/i.test(file);
}

/** Supplies the cached program and revision while keeping model prompts out of the record view. */
function recordDesign(userId: string, markdown?: string): DocumentLayoutState | undefined {
  if (!markdown?.trim()) return;
  const { contentHash, generating, layout } = readDocumentLayout(userId, markdown);
  return { contentHash, generating, layout: layout && { source: layout.source, generatedAt: layout.generatedAt } };
}

export default function WorkspaceRecordPage(props: Props) {
  return <Suspense fallback={<Loading label="Loading workspace record…" />}><RecordDetail {...props} /></Suspense>;
}

async function RecordDetail({ params, searchParams }: Props) {
  const [{ collection, id }, query] = await Promise.all([params, searchParams]);
  if ((collection !== "brands" && collection !== "playbooks") || !workspaceId.safeParse(id).success) notFound();
  const user = await requireUser();
  const { records, error } = await loadAgentWorkspace();
  const record = records?.[collection].find((item) => item.id === id);
  if (!record && !error) notFound();

  const path = "/workspace/" + collection + "/" + id;
  const brand = record && "knowledge" in record ? record : undefined;
  const playbook = record && "strategy" in record ? record : undefined;
  const editingKnowledge = query.edit === "knowledge" && Boolean(brand?.knowledgeRevision);
  const editing = query.edit === "1" || editingKnowledge;
  const requestedDocument = typeof query.document === "string" ? query.document : undefined;
  const view = requestedDocument !== undefined ? "research" : brandViews.find(({ id }) => id === query.view)?.id ?? "overview";
  // The research reader opens its first document, so reading never starts with an extra click.
  const documentId = requestedDocument ?? (view === "research" ? brand?.documents?.[0]?.id : undefined);
  const selectedDocument = brand && !editing && documentId !== undefined ? await loadBrandDocument(id, documentId) : undefined;
  const research = selectedDocument?.document?.content;
  const brandMark = brand?.logos.mark;
  const markAsset = brand?.assetFiles?.find(({ category, label, mediaType }) => category === "logos" && label === "mark" && mediaType.startsWith("image/"));
  // A brand picture makes the cover; a website screenshot doesn't, so without one the cover is the brand's own board.
  const coverAsset = ["backgrounds", "illustrations", "images"].map((category) =>
    brand?.assetFiles?.find((asset) => asset.category === category && asset.mediaType.startsWith("image/"))).find(Boolean);
  const palette = Object.entries(brand?.palette ?? {}).filter(([, hex]) => /^#[a-f\d]{6}$/i.test(hex));
  const color = boardColor(palette);
  const fontAsset = brand?.assetFiles?.find(({ category, mediaType }) => category === "fonts" && mediaType.startsWith("font/"));
  const relatedBrand = playbook && records?.brands.find(({ id }) => id === playbook.brandId);

  return <RecordView path={path} brand={brand} playbook={playbook} error={error} view={view} editing={editing}
    editingKnowledge={editingKnowledge} saved={query.saved === "1" || query.saved === "knowledge" ? query.saved : undefined}
    selectedDocument={selectedDocument}
    knowledgeLayout={view === "overview" && !editing ? recordDesign(user.id, brand?.knowledge) : undefined}
    strategyLayout={!editing ? recordDesign(user.id, playbook?.strategy) : undefined}
    researchLayout={research?.trim() ? readDocumentLayout(user.id, research) : undefined}
    relatedBrand={relatedBrand} relatedPlaybooks={brand ? records?.playbooks.filter(({ brandId }) => brandId === brand.id) ?? [] : []}
    relatedCampaigns={playbook ? records?.campaigns.filter(({ playbookId }) => playbookId === playbook.id) ?? [] : []}
    markUrl={markAsset ? "/api" + path + "/assets/" + markAsset.id
      : brandMark && isPreviewableLogo("mark", brandMark) ? "/api" + path + "/logos/mark" : undefined}
    coverUrl={coverAsset && "/api" + path + "/assets/" + coverAsset.id} palette={palette}
    board={color ? { color, font: fontAsset && { url: "/api" + path + "/assets/" + fontAsset.id, name: fontName(fontAsset.file) } } : undefined}
    brandAccent={(palette.find(([label]) => /^(?:primary|brand|accent)$/i.test(label)) ?? palette[0])?.[1]} />;
}
