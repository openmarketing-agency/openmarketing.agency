/** One draft's editor: the draft as its platform shows it, changed in place, beside a chat with the agent that wrote it. */

import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";

import { DraftEditor } from "@/components/draft-editor";
import { roleLabel } from "@/components/design-system";
import { HermesChat } from "@/components/hermes-chat";
import { Loading } from "@/components/ui";
import { agentDisplayName, agentRole } from "@/lib/agent-name";
import { campaignPath } from "@/lib/console-links";
import { requireUser } from "@/lib/dal";
import { draftThreadId } from "@/lib/draft-chat";
import { agentStatus } from "@/lib/server/agent-chat";
import { readCampaignPublication } from "@/lib/server/agent-publications";
import { requireAgentSetup } from "@/lib/server/agent-setup";
import { loadAgentWorkspace, workspaceId } from "@/lib/server/agent-workspace";
import { loadChatHistory } from "@/lib/server/chat-history";
import "@/components/campaign-pages.css";
import "@/components/publication-editor.css";
import "@/components/native-preview.css";
import "@/components/workspace-document.css";
import "@/app/(console)/(workspace)/approvals/approvals.css";
import "@/components/draft-editor.css";

export const metadata = { title: "Edit draft" };

type Props = {
  params: Promise<{ id: string; publication: string }>;
  searchParams: Promise<{ from?: string | string[] }>;
};

export default function Page(props: Props) {
  return <Suspense fallback={<Loading label="Loading the draft…" />}><Editor {...props} /></Suspense>;
}

async function Editor({ params, searchParams }: Props) {
  const user = await requireUser();
  requireAgentSetup(user.id);
  const [{ id, publication }, { from }] = await Promise.all([params, searchParams]);
  if (!workspaceId.safeParse(id).success) notFound();
  const { records, error } = await loadAgentWorkspace();
  const saved = records?.campaigns.find((item) => item.id === id);
  if (!saved || !records) {
    if (!error) notFound();
    return <Unavailable campaignId={id} problem={error} />;
  }
  const item = await readCampaignPublication(id, publication).catch(() => undefined);
  if (item === null) notFound();
  if (!item) return <Unavailable campaignId={id} problem="Couldn’t load this draft. Refresh to try again." />;

  const writer = item.author || saved.orchestrator;
  const agent = records.agents.find((candidate) => candidate.id === writer);
  const name = writer === saved.orchestrator ? "Team lead" : agentDisplayName(agent ?? { id: writer, name: writer });
  const [status, history] = await Promise.all([agentStatus("default"), loadChatHistory(user.id, id, draftThreadId(item.id))]);
  // Keyed by the draft alone: a new revision keeps the editor and its chat open and puts the new words in place.
  return <DraftEditor key={item.id} campaign={{ id, name: saved.name }} item={item}
    from={from === "approvals" || from === "calendar" ? from : "overview"}
    author={{ name, role: writer === saved.orchestrator ? "lead" : roleLabel(agentRole(writer)) }}
    chat={<HermesChat key={history.active?.id ?? "new"} status={status} history={history} campaignId={id} />} />;
}

function Unavailable({ campaignId, problem }: { campaignId: string; problem?: string }) {
  return (
    <div className="page-content">
      <Link className="back-link" href={campaignPath(campaignId)}><ArrowLeft size={14} aria-hidden="true" /> Campaign</Link>
      <p className="form-error" role="alert">{problem}</p>
    </div>
  );
}
