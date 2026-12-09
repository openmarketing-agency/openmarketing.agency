/** One approval's own link: the campaign's queue with that exact publication open for review. */

import { Suspense } from "react";

import { Loading } from "@/components/ui";
import { requireUser } from "@/lib/dal";

import { ApprovalQueue } from "../../approval-queue";
import { loadApprovalQueue } from "../../load-queue";
import "@/components/workspace-document.css";
import "@/components/publication-editor.css";
import "@/components/native-preview.css";
import "../../approvals.css";

export const metadata = { title: "Approval" };
type Props = { params: Promise<{ campaign: string; publication: string }> };

async function Approval({ params }: Props) {
  await requireUser();
  const { campaign, publication } = await params;
  const { groups, blocked, error } = await loadApprovalQueue({ campaign, publication });
  return <ApprovalQueue groups={groups} campaign={campaign} error={error} blocked={blocked}
    initial={{ campaignId: campaign, publicationId: publication }} />;
}

export default function ApprovalPage(props: Props) {
  return <Suspense fallback={<Loading label="Loading approval…" />}><Approval {...props} /></Suspense>;
}
