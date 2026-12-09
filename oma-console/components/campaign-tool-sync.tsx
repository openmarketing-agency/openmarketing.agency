/**
 * How a campaign's tools stand, from the campaign's shared tools state (`useCampaignToolsState`): a chip in its header
 * on every tab, a line on the Setup tab, and on the Overview an alert when a sync failed.
 */

"use client";

import Link from "next/link";
import { Check, RefreshCw, TriangleAlert } from "lucide-react";

import { Cushion } from "@/components/design-system";
import { toolsSummary } from "@/lib/campaign-tools-view";
import { useCampaignToolsContext, type CampaignToolsState } from "@/lib/use-campaign-tools-state";

const icons = { sky: RefreshCw, peach: TriangleAlert, mint: Check } as const;

/** The header's tools chip; it opens the Setup tab, where each tool connects. */
export function ToolsChip({ tools, href }: { tools: CampaignToolsState; href: string }) {
  const rows = tools.status.data?.integrations ?? [];
  const summary = toolsSummary({ checked: Boolean(tools.status.data), total: rows.length, missing: tools.missing.length, notice: tools.notice });
  if (!summary) return null;
  const Icon = icons[summary.tone];
  return (
    <Link className="cmp-tools-chip" data-tint={summary.tone} href={href} prefetch={false} scroll={false}>
      <Icon size={13} strokeWidth={2.6} aria-hidden="true" />{summary.label}
    </Link>
  );
}

function SyncNow({ tools }: { tools: CampaignToolsState }) {
  return <Cushion type="button" tone="navy" size="sm" disabled={tools.applying} onClick={tools.syncNow}>Sync tools</Cushion>;
}

/** On the Setup tab: saved changes syncing, failed, or waiting for a tool to be connected. */
export function SetupSyncNotice() {
  const tools = useCampaignToolsContext();
  const notice = tools?.notice;
  if (!tools || !notice) return null;
  if (notice.kind === "applying") return <p className="set-sync" role="status">{notice.text}</p>;
  return <div className="set-sync" role="alert"><span>{notice.text}</span><SyncNow tools={tools} /></div>;
}

/**
 * On the Overview: a failed sync. Syncing shows in the header, and changes that wait for a tool show with that tool's
 * own alert.
 */
export function ToolSyncFailed() {
  const tools = useCampaignToolsContext();
  if (!tools || tools.notice?.kind !== "failed") return null;
  return (
    <section className="cmp-alert" role="alert">
      <div>
        <strong>{tools.notice.title}</strong>
        <span>{tools.notice.text}</span>
      </div>
      <SyncNow tools={tools} />
    </section>
  );
}
