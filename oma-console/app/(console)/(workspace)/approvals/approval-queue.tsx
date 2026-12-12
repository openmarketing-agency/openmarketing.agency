/**
 * Approvals: everything that waits on the reviewer, in two tabs. "To approve" lists the drafts by when they go out,
 * each drawn the way its platform will show it; "Blockers" lists what the agents can't finish without the reviewer,
 * oldest first, each with the answers that unblock it. With nothing waiting, it shows what went out today and what
 * comes next.
 */

"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Ban, ChevronDown, CircleAlert, CircleCheck, ClipboardCheck, Globe } from "lucide-react";

import { objects } from "@/components/design-system";
import { PlatformMark } from "@/components/native-preview";
import { useNow } from "@/components/use-now";
import { agentDisplayName, agentRole } from "@/lib/agent-name";
import { approvalPath, approvalsPath, blockedTaskPath } from "@/lib/console-links";
import { draftPlace, shapeLabel } from "@/lib/draft-identity";
import type { OpenStep } from "@/lib/first-session";
import { platformName } from "@/lib/publication-labels";
import type { CampaignPublicationGroup } from "@/lib/server/agent-publications";
import type { BlockedTasks } from "@/lib/server/blocked-tasks";

import { useAsked } from "./asked";
import { PublicationBlocker, TaskBlocker } from "./blockers";
import { CaughtUp } from "./caught-up";
import { ByLine, DetailHead, type Pager } from "./detail-parts";
import { DraftReview } from "./draft-review";
import {
  channelName, entryKey, headLine, isSubmission, queueRows, rowChannel, rowSummary, rowTimes, type Row, type Tab,
} from "./queue";

const statusWords: Partial<Record<string, string>> = {
  approved: "Approved", publishing: "Going out", published: "Went out", failed: "Didn’t go out",
};

/** The mark at the start of a row: the platform's, or a red alert for a task that stopped. */
function RowMark({ row, size }: { row: Row; size: number }) {
  if (row.type === "task") return <CircleAlert size={size - 4} strokeWidth={2.4} aria-hidden="true" className="ap-alert" />;
  return <PlatformMark platform={row.entry.publication.platform} size={size} />;
}

/** Where a row goes or who stopped: "r/selfhosted", "Newsletter", "Publisher". */
function rowPlace(row: Row) {
  if (row.type === "task") return row.task.assignee ? agentDisplayName({ id: row.task.assignee, name: row.task.assignee }) : "A task";
  const { publication } = row.entry;
  return isSubmission(publication) ? platformName(publication.platform) : draftPlace(publication);
}

const rowCampaign = (row: Row) => row.type === "task" ? row.task.campaign?.name ?? row.task.boardName : row.entry.campaignName;

/** Where a row belongs, as the person reads it: a task's board says nothing new when it has its agent's name, as "Maintenance" does. */
function rowWhere(row: Row) {
  if (row.type !== "task") return row.entry.campaignName;
  const where = rowCampaign(row);
  return where.toLowerCase() === rowPlace(row).toLowerCase() ? "" : where;
}

/** The tag beside a row's campaign, when there is something to flag. */
function rowTag(row: Row, asked: Record<string, number>) {
  if (row.type === "task") return row.task.stopped ? "Paused" : "";
  const { publication } = row.entry;
  if (row.type === "draft" && row.linked) return statusWords[publication.status] ?? "";
  if (asked[row.key] === publication.revision) return row.type === "draft" ? "Changes asked" : "Sent";
  return "";
}

function ChannelMark({ channel, platform }: { channel: string; platform: string }) {
  if (channel === "directories") return <Globe size={16} aria-hidden="true" />;
  return <PlatformMark platform={channel === "web" || channel === "email" ? platform : channel} size={18} />;
}

export function ApprovalQueue({ groups, campaign, error, initial, blocked, focusTask, step }: {
  groups: CampaignPublicationGroup[];
  /** The campaign the page's address names: chosen in the campaign filter. */
  campaign?: string;
  error?: string;
  /** The publication this page's own link names: open it, whatever its status. */
  initial?: { campaignId: string; publicationId: string };
  /** Tasks stopped until someone answers them. */
  blocked?: BlockedTasks;
  /** The blocked task this page's own link names (`board/id`): opened. */
  focusTask?: string;
  /** The first-session step still open, which the page passes only when nothing waits: "All caught up" names it. */
  step?: OpenStep | null;
}) {
  const now = useNow();
  const asked = useAsked();
  const tasks = blocked?.items;
  const { drafts, blockers } = useMemo(() => queueRows(groups, tasks ?? [], initial), [groups, tasks, initial]);
  const waitingDrafts = drafts.filter((row) => !(row.type === "draft" && row.linked)).length;
  const moreTasks = blocked?.more ?? 0;
  const campaigns = groups.map(({ id, name }) => ({ id, name }));

  const linkedKey = initial && entryKey(initial.campaignId, initial.publicationId);
  const focusKey = focusTask ? "task:" + focusTask : undefined;
  const opened = linkedKey ?? focusKey;
  const [tab, setTab] = useState<Tab>(() => opened && drafts.some(({ key }) => key === opened) ? "approve"
    : opened && blockers.some(({ key }) => key === opened) ? "blockers" : blockers.length ? "blockers" : "approve");
  const named = initial?.campaignId ?? campaign;
  const [chosen, setChosen] = useState(named && campaigns.some(({ id }) => id === named) ? named : "all");
  const [channel, setChannel] = useState("all");
  const [selected, setSelected] = useState(opened);
  const [lastIndex, setLastIndex] = useState(0);
  const [flash, setFlash] = useState("");

  const inTab = tab === "approve" ? drafts : blockers;
  const inCampaign = inTab.filter((row) => chosen === "all" || row.campaignId === chosen);
  const visible = inCampaign.filter((row) => channel === "all" || rowChannel(row) === channel);
  const found = visible.findIndex(({ key }) => key === selected);
  // When the open item leaves the list (it was approved or answered), the one that took its place opens.
  const index = found >= 0 ? found : Math.min(lastIndex, visible.length - 1);
  const current = index >= 0 ? visible[index] : undefined;
  if (found >= 0 && found !== lastIndex) setLastIndex(found);

  const channels = [...inCampaign.reduce((counts, row) => {
    const id = rowChannel(row);
    if (id === "none") return counts;
    const known = counts.get(id);
    counts.set(id, { count: (known?.count ?? 0) + 1, platform: known?.platform ?? (row.type === "task" ? "" : row.entry.publication.platform) });
    return counts;
  }, new Map<string, { count: number; platform: string }>())];
  if (channel !== "all" && !channels.some(([id]) => id === channel)) channels.push([channel, { count: 0, platform: channel }]);
  const listPath = approvalsPath(chosen === "all" ? undefined : chosen);

  // The address bar names what the reviewer opened, so it can be copied and sent to someone.
  const open = useCallback((row: Row) => {
    setSelected(row.key);
    window.history.replaceState(null, "", row.type === "task" ? blockedTaskPath(row.task.board, row.task.id)
      : approvalPath(row.campaignId, row.entry.publication.id));
  }, []);

  function pickTab(next: Tab) {
    setTab(next);
    setChannel("all");
    setSelected(undefined);
    setLastIndex(0);
    setFlash("");
  }

  function pickCampaign(next: string) {
    setChosen(next);
    setChannel("all");
    setSelected(undefined);
    setLastIndex(0);
    window.history.replaceState(null, "", approvalsPath(next === "all" ? undefined : next));
  }

  function done(message: string) {
    setFlash(message);
    window.history.replaceState(null, "", listPath);
  }

  // Links from before approvals had their own address point at "/approvals#publication-<campaign>-<id>".
  useEffect(() => {
    const hash = decodeURIComponent(window.location.hash.slice(1));
    const group = hash.startsWith("publication-") && groups.find(({ id, items }) => items.some((item) => hash === `publication-${id}-${item.id}`));
    const item = group && group.items.find(({ id }) => hash === `publication-${group.id}-${id}`);
    if (group && item) window.location.replace(approvalPath(group.id, item.id));
    // Only the address the page opened with counts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // J and K step through the list while nothing is being typed; the arrow keys keep scrolling the page.
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("input, textarea, select, [contenteditable], dialog")) return;
      const step = event.key === "j" ? 1 : event.key === "k" ? -1 : 0;
      const next = step ? visible[index + step] : undefined;
      if (!next) return;
      event.preventDefault();
      open(next);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [visible, index, open]);

  const hasAny = drafts.length + blockers.length > 0;
  const pager: Pager = { index, total: visible.length, move: (step) => { const next = visible[index + step]; if (next) open(next); } };
  const several = chosen === "all" && new Set(inTab.map(rowCampaign)).size > 1;
  const older = chosen !== "all" && tab === "approve" ? groups.find(({ id }) => id === chosen)?.nextCursor : undefined;
  // With nothing listed, the empty card takes the whole row rather than leaving a blank column beside it.
  const side = visible.length > 0 || (tab === "blockers" && moreTasks > 0) || Boolean(older);

  function detail(row: Row) {
    const times = now === null ? { short: "", long: "" } : rowTimes(row, now);
    if (row.type === "task") {
      const { task } = row;
      // A task has no page or platform to name, so the head says what state it is in, and the line below names its agent.
      return <TaskBlocker key={row.key} task={task} onDone={done} head={<>
        <DetailHead mark={<RowMark row={row} size={24} />} place={task.stopped ? "Paused by OMA" : "Blocked"}
          campaign={rowWhere(row) || undefined} pager={pager} />
        <ByLine role={task.assignee ? agentRole(task.assignee) : "lead"} name={rowPlace(row)} when={times.long} />
      </>} />;
    }
    const { publication } = row.entry;
    const head = <>
      <DetailHead mark={<RowMark row={row} size={24} />} place={rowPlace(row)} kind={row.type === "issue" ? "Blocked" : shapeLabel(publication)}
        campaign={several ? row.entry.campaignName : undefined} pager={pager} />
      <ByLine role={row.type === "issue" ? "publisher" : publication.author ? agentRole(publication.author) : "writer"}
        name={row.type === "issue" ? "Publisher" : publication.author ? agentDisplayName({ id: publication.author, name: publication.author }) : "OMA"}
        when={times.long} />
    </>;
    return row.type === "issue"
      ? <PublicationBlocker key={row.key} entry={row.entry} head={head} onDone={done} />
      : <DraftReview key={`${row.key}:${publication.revision}`} entry={row.entry} head={head} linked={row.linked}
        asked={asked[row.key] === publication.revision} others={groups.find(({ id }) => id === row.campaignId)?.items} onDone={done} />;
  }

  return (
    <div className="page-content ap">
      <header className="ap-h">
        {/* A decorative object from public/; next/image would add nothing here. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className="ds-bob" src={objects.boat.src ?? undefined} alt="" aria-hidden="true" />
        <div><h1>Approvals</h1><p>{headLine(waitingDrafts, blockers.length + moreTasks)}</p></div>
      </header>
      {error && <p role="alert" className="ds-problem">{error}</p>}
      {blocked?.error && <p role="alert" className="ds-problem">{blocked.error}</p>}
      {groups.filter((group) => group.error || group.skipped > 0).map((group) => <p key={group.id} role="alert" className="ds-problem">
        {group.name}: {group.error ?? `${group.skipped} ${group.skipped === 1 ? "draft has" : "drafts have"} data OMA couldn’t read.`}</p>)}

      {hasAny ? <>
        <div className="ap-tabs" role="tablist" aria-label="Approvals">
          <button type="button" role="tab" aria-selected={tab === "approve"} className={tab === "approve" ? "on" : undefined} onClick={() => pickTab("approve")}>
            <ClipboardCheck size={18} strokeWidth={2.2} aria-hidden="true" />To approve{waitingDrafts > 0 && <span className="tb">{waitingDrafts}</span>}</button>
          <button type="button" role="tab" aria-selected={tab === "blockers"} className={tab === "blockers" ? "on" : undefined} onClick={() => pickTab("blockers")}>
            <Ban size={18} strokeWidth={2.2} aria-hidden="true" />Blockers{blockers.length + moreTasks > 0 && <span className="tb" data-tone="red">{blockers.length + moreTasks}</span>}</button>
        </div>

        <div className="ap-f">
          {campaigns.length > 1 && <span className="ap-sel">
            <label htmlFor="ap-campaign" className="sr-only">Campaign</label>
            <select id="ap-campaign" value={chosen} onChange={(event) => pickCampaign(event.target.value)}>
              <option value="all">All campaigns</option>
              {campaigns.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            </select>
            <ChevronDown size={16} strokeWidth={2.4} aria-hidden="true" />
          </span>}
          {channels.length > 1 && <span className="ap-chs" role="group" aria-label="Channel">
            <button type="button" className={"ap-ch" + (channel === "all" ? " on" : "")} aria-pressed={channel === "all"}
              onClick={() => { setChannel("all"); setSelected(undefined); }}>All<em>{inCampaign.length}</em></button>
            {channels.map(([id, { count, platform }]) => <button key={id} type="button" className={"ap-ch" + (channel === id ? " on" : "")}
              aria-pressed={channel === id} onClick={() => { setChannel(id); setSelected(undefined); }}>
              <ChannelMark channel={id} platform={platform} />{channelName(id)}<em>{count}</em></button>)}
          </span>}
        </div>

        {flash && <div className="flash" role="status"><CircleCheck size={18} strokeWidth={2.4} aria-hidden="true" /><span>{flash}</span></div>}

        <div className="ap-g" data-empty={!side || undefined}>
          {side && <div className="ap-side">
            {visible.length > 0 && <nav aria-label={tab === "approve" ? "Drafts to approve" : "Blockers"}>
              <ul className="ap-l">{visible.map((row) => {
                const on = row === current;
                const times = now === null ? null : rowTimes(row, now);
                const tag = rowTag(row, asked);
                return <li key={row.key}>
                  <button type="button" className={"ap-i" + (on ? " on" : "")} aria-current={on || undefined} onClick={() => open(row)}
                    data-blocked={row.type !== "draft" || undefined}>
                    <span className="lg"><RowMark row={row} size={20} /></span>
                    <span className="tx">
                      <span className="r1"><strong>{rowPlace(row)}</strong>{times?.short && <span>{times.short}</span>}</span>
                      <span className="r2">{rowSummary(row)}</span>
                      <span className="r3">{rowWhere(row)}{tag && <span className="qtag">{tag}</span>}</span>
                    </span>
                  </button>
                </li>;
              })}</ul>
            </nav>}
            {visible.length > 0 && <p className="ap-hint">
              {tab === "blockers" ? "Things the agents can’t finish without you. Oldest first." : "Drafts by when they go out."}
              {visible.length > 1 && <span className="ap-keys" aria-hidden="true"> <kbd>J</kbd> <kbd>K</kbd> to move</span>}</p>}
            {tab === "blockers" && moreTasks > 0 && <p className="ap-hint">
              {moreTasks} more blocked {moreTasks === 1 ? "task" : "tasks"}. Answer these first and the rest show up here.</p>}
            {older && <Link className="cb wh sm q-cush ap-older" href={`/approvals?campaign=${encodeURIComponent(chosen)}&before=${older}`}>Older drafts</Link>}
          </div>}

          {current ? <section className="ap-d" data-type={current.type} aria-live="polite" aria-label={rowSummary(current)}>{detail(current)}</section>
            : <div className="ap-d ap-te">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img className="ds-bob" src={objects.boat.src ?? undefined} alt="" aria-hidden="true" />
              {inTab.length > 0 ? <>
                <strong>Nothing here</strong>
                <span>Nothing in this tab matches the campaign and channel you picked.</span>
                <button type="button" className="cb wh q-cush" onClick={() => pickCampaign("all")}>Show everything</button>
              </> : tab === "blockers" ? <>
                <strong>Nothing is blocked</strong>
                <span>Every agent can keep working. If one gets stuck, it shows up here with a way to fix it.</span>
              </> : <>
                <strong>No drafts waiting</strong>
                <span>New drafts show up here as soon as the agents write them.</span>
              </>}
            </div>}
        </div>
      </> : !error && <CaughtUp groups={groups} step={step} />}
    </div>
  );
}
