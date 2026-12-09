/**
 * The campaign's full activity: what its agents did and are doing, day by day, in plain words. Each item opens as the
 * same readable trace the Overview shows; log files and raw transcripts stay out of it.
 */
"use client";

import { useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

import type { CampaignActivityIndex } from "@/lib/server/campaign-activity";
import { activityDays, type ActivityRow } from "@/lib/campaign-overview";
import { ActivityLog, Trace } from "./campaign-overview";
import { useCampaignFeed } from "./use-campaign-feed";
import { Cushion, objects } from "@/components/design-system";

export function CampaignAgentActivity({ campaign, agents }: { campaign: string; agents: Record<string, string> }) {
  const [offset, setOffset] = useState(0);
  const [agent, setAgent] = useState("");
  const [open, setOpen] = useState<ActivityRow>();
  const query = new URLSearchParams({ offset: String(offset), sessions: "1", ...(agent && { agent }) });
  const state = useCampaignFeed<CampaignActivityIndex>(`/api/campaigns/${encodeURIComponent(campaign)}/activity?${query}`, 0, offset === 0);
  const days = state?.data ? activityDays(state.data.entries, agents) : [];
  const people = Object.entries(agents).filter(([profile]) => profile !== "default");

  if (open) return <section className="cmp-activities" aria-label="Activity"><Trace row={open} campaignId={campaign} onBack={() => setOpen(undefined)} /></section>;
  return (
    <section className="cmp-activities" aria-labelledby="campaign-activity-h">
      <div className="cmp-section-head">
        {/* Decorative object from public/; next/image would add nothing here. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={objects.market.src ?? undefined} alt="" aria-hidden="true" className="cmp-head-art" style={{ height: 30 }} />
        <h2 id="campaign-activity-h" className="cmp-h2" style={{ fontSize: 16 }}>Activity</h2>
        {state?.data && !state.error && offset === 0 && <span className="cmp-live"><i className="ds-live" />Live</span>}
        {people.length > 1 && <label className="cmp-activity-agent">
          <span className="sr-only">Agent</span>
          <select className="ds-input" value={agent} onChange={(event) => { setAgent(event.target.value); setOffset(0); }}>
            <option value="">Everyone</option>
            {people.map(([profile, name]) => <option key={profile} value={profile}>{name}</option>)}
          </select>
        </label>}
      </div>
      {!state && <p className="cmp-note" role="status">Loading activity…</p>}
      {state?.error && <p className="cmp-problem" role="status">{state.error}</p>}
      {state?.data?.partial && <p className="cmp-note" role="status">Some of the agents’ activity couldn’t be read just now.</p>}
      {state?.data && !days.length && <p className="cmp-note">
        {agent ? "Nothing from this agent here yet." : "The agents’ work shows up here once the campaign is running."}</p>}
      {days.map((day) => (
        <div key={day.label}>
          <div className="cmp-lgh">{day.label}</div>
          <ActivityLog rows={day.rows} onOpen={setOpen} />
        </div>
      ))}
      {state?.data && (offset > 0 || state.data.nextOffset !== null) && <div className="cmp-activity-pages">
        {offset > 0 && <Cushion size="control" type="button" onClick={() => setOffset(Math.max(0, offset - 30))}>
          <ChevronLeft size={16} aria-hidden="true" />Newer</Cushion>}
        {state.data.nextOffset !== null && <Cushion size="control" type="button" onClick={() => setOffset(state.data!.nextOffset!)}>
          Older<ChevronRight size={16} aria-hidden="true" /></Cushion>}
      </div>}
    </section>
  );
}
