"use client";

/**
 * The blocks a team-lead message can carry: setup progress, accounts to connect, the ground rules, a draft to approve,
 * places to go. Each takes IDs only and draws its data from the workspace through `ChatBlockContext`, so a block reads
 * the same wherever it shows. Buttons call the console's own server actions, which check the person and the IDs again.
 * After an action a block folds to its done line and moves focus there, so the person keeps their place on the page.
 * Their styles are in `chat-blocks.css`, which the page that shows them loads, as `plan-page.css` is for the plan.
 */

import {
  CalendarDays, ChartNoAxesColumn, Check, ClipboardCheck, Eye, Flag, Lightbulb, MessageSquare, Pencil, type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import {
  createContext, startTransition, useActionState, useContext, useEffect, useRef, useState,
  type CSSProperties, type FormEvent, type ReactNode, type Ref,
} from "react";

import type { closeTip, saveGroundRules } from "@/app/actions/home";
import type { changeCampaignRunAction, updateCampaignPublicationAction } from "@/app/actions/workspace";
import { ChannelMark, Cushion } from "@/components/design-system";
import { NativePreview, PlatformMark } from "@/components/native-preview";
import { useNow } from "@/components/use-now";
import { draftLabels, goesOutAt, missedTime, wasDueAt } from "@/lib/campaign-overview";
import { approvalPath, askAboutDraftPath, campaignPath, draftEditorPath } from "@/lib/console-links";
import { draftShape, sendVerb } from "@/lib/draft-identity";
import {
  approvalLevel, approvalOptions, connected, focusCampaign, reachApps, reachNames, rulesLine, sharedApprovalLevel, unconnected,
  type ApprovalLevel, type FirstApproval, type FirstSessionState, type SessionCampaign, type TipName,
} from "@/lib/first-session";
import type { CampaignPublication } from "@/lib/server/agent-publications";

/** The server actions the blocks' buttons call. The page passes them in, so the blocks hold no server code. */
export type ChatBlockActions = {
  saveRules: typeof saveGroundRules;
  closeTip: typeof closeTip;
  changeRun: typeof changeCampaignRunAction;
  updatePublication: typeof updateCampaignPublicationAction;
};

export type ChatBlockData = {
  session: FirstSessionState;
  actions: ChatBlockActions;
  /** Reads the workspace again after a block changed it. */
  refresh: () => void;
};

export const ChatBlockContext = createContext<ChatBlockData | null>(null);

function useBlockData() {
  return useContext(ChatBlockContext);
}

const listed = (names: string[]) => new Intl.ListFormat("en-GB", { type: "conjunction" }).format(names);

/**
 * Where the person connects a campaign's accounts: its Setup tab, as the campaign's Overview links there. A campaign
 * that hasn't started yet and still misses an account goes on from there to its connect step. None while the campaign
 * is being set up: both pages offer Start, which would install it before its setup finishes.
 */
function setupPath(campaign: SessionCampaign) {
  return campaign.state === "setting-up" ? null : campaignPath(campaign.id, "tools");
}

/** A block whose campaign or draft is gone, or that has no workspace to draw from. */
function Gone({ what }: { what: string }) {
  return <p className="cb-gone">{what} isn’t here anymore.</p>;
}

/** A block's done line: what the action did. It takes focus after the person's own action, so they keep their place. */
function DoneLine({ line, className, children }: { line: Ref<HTMLParagraphElement>; className?: string; children: ReactNode }) {
  return (
    <p className={"ds-done-line" + (className ? " " + className : "")} role="status" tabIndex={-1} ref={line}>
      <Check size={15} strokeWidth={2.8} aria-hidden="true" />{children}
    </p>
  );
}

const stateLabels: Record<SessionCampaign["state"], { text: string; tone: "good" | "plain" | "busy" }> = {
  "setting-up": { text: "Setting up", tone: "busy" },
  ready: { text: "Set up, paused", tone: "plain" },
  running: { text: "Running", tone: "good" },
  stopping: { text: "Pausing", tone: "busy" },
};

function CampaignStatus({ campaign }: { campaign: SessionCampaign }) {
  const { text, tone } = stateLabels[campaign.state];
  return <span className="ds-status" data-tone={tone}><i aria-hidden="true" />{text}</span>;
}

/** Each campaign as the second stage sets it up: done, being briefed, or next in line. */
export function SetupProgress() {
  const data = useBlockData();
  if (!data) return <Gone what="Setup progress" />;
  const { campaigns, setup } = data.session;
  const ready = campaigns.filter(({ state }) => state !== "setting-up").length;
  return (
    <section className="cb-card ds-card" aria-label="Setting up your campaigns">
      <header className="cb-head"><b>Setting up your campaigns</b><span className="cb-meta">{ready} of {campaigns.length} ready</span></header>
      <ul className="cb-rows">
        {campaigns.map((campaign) => {
          const step = setup.steps.find(({ campaignId }) => campaignId === campaign.id);
          const mark = campaign.state !== "setting-up" ? "done" : step?.state === "running" ? "running"
            : step?.state === "blocked" ? "blocked" : "waiting";
          const detail = campaign.state === "running" ? "Running" : campaign.state === "stopping" ? "Pausing"
            : campaign.state === "ready" ? "Ready to start"
            : mark === "running" ? "Briefing its agents" : step?.state === "done" ? "Almost ready"
            : mark === "blocked" ? "Stopped. It needs a look" : "Next in line";
          return (
            <li key={campaign.id} className="cb-row" data-state={mark}>
              <span className="cb-mark" data-state={mark} aria-hidden="true">
                {mark === "done" ? <Check size={14} strokeWidth={3} /> : mark === "running"
                  ? <span className="ds-ring" style={{ "--ring-size": "18px" } as CSSProperties} /> : null}
              </span>
              <span className="cb-text"><b>{campaign.name}</b>
                {mark === "blocked" ? <span className="ds-problem">{detail}</span> : <small>{detail}</small>}</span>
            </li>
          );
        })}
      </ul>
      {setup.problem && <p className="cb-foot ds-problem" role="alert">
        Setup stopped on one step. <Link className="ds-quiet-link" href="/dashboard">See it in Campaigns</Link>
      </p>}
    </section>
  );
}

/** The campaign to start with: its accounts, each connected or with a way to connect it, then Start once it can run. */
export function ConnectAccounts({ campaignId }: { campaignId: string }) {
  const data = useBlockData();
  const campaign = data?.session.campaigns.find(({ id }) => id === campaignId);
  if (!data || !campaign) return <Gone what="This campaign" />;
  return <ConnectCard data={data} campaign={campaign} />;
}

/** What stands before Start, in one line, or "" when nothing does. */
function startHint(campaign: SessionCampaign) {
  const missing = unconnected(campaign);
  if (campaign.state === "setting-up") {
    return missing.length ? "You can connect these accounts and start it once setup finishes."
      : "You can start it when its setup finishes.";
  }
  if (missing.length) return `Connect ${listed(missing.map(({ name }) => name))}, then start it here.`;
  if (campaign.state === "stopping") return "It’s pausing. You can start it again once it has stopped.";
  if (campaign.tools !== null && !campaign.revision) return "Couldn’t read its settings. Reload the page to try again.";
  return "";
}

function ConnectCard({ data, campaign }: { data: ChatBlockData; campaign: SessionCampaign }) {
  const [result, start, starting] = useActionState(data.actions.changeRun.bind(null, campaign.id), {});
  const started = !starting && !result.error && result.state === "resumed";
  const refused = !starting && Boolean(result.error);
  const handled = useRef<typeof result | null>(null);
  const doneLine = useRef<HTMLParagraphElement>(null);
  const { refresh } = data;
  useEffect(() => {
    if ((!started && !refused) || handled.current === result) return;
    handled.current = result;
    if (started) doneLine.current?.focus();
    // Read the workspace again: a started campaign runs now, and a refused start can leave the campaign on a newer
    // revision, which the next Start has to name.
    refresh();
  }, [started, refused, result, refresh]);
  const tools = campaign.tools ?? [];
  const missing = unconnected(campaign);
  const setup = setupPath(campaign);
  const canStart = campaign.state === "ready" && connected(campaign) && Boolean(campaign.revision);
  const careful = approvalLevel(campaign) === "all";
  const hint = startHint(campaign);
  const problem = result.error && !starting ? <p className="ds-problem" role="alert">{result.error}</p> : null;
  return (
    <section className="cb-card ds-card" aria-label={campaign.name}>
      <header className="cb-head"><b>{campaign.name}</b><CampaignStatus campaign={campaign} /></header>
      {campaign.tools === null ? <p className="cb-row cb-note">Couldn’t check this campaign’s accounts.
        {setup && <Link className="ds-quiet-link" href={setup}>Open its setup</Link>}</p>
        : !tools.length ? <p className="cb-row cb-note">It needs no accounts.</p>
        : <ul className="cb-rows">
          {tools.map((tool) => (
            <li key={tool.id} className="cb-row cb-row-act">
              <span className="cb-logo" aria-hidden="true"><ChannelMark name={tool.name} size={16} /></span>
              <span className="cb-text"><b>{tool.name}</b>{!tool.connected && <small>Needed before it can start</small>}</span>
              {tool.connected
                ? <span className="ds-status" data-tone="good"><i aria-hidden="true" />Connected</span>
                // The first account still missing is the step to take now.
                : setup && <Cushion asChild size="sm" tone={tool.id === missing[0]?.id ? "navy" : "white"}>
                  <Link href={setup}>Connect</Link></Cushion>}
            </li>
          ))}
        </ul>}
      {campaign.state === "running" || started
        ? <DoneLine line={doneLine}>Running. The agents are at work, and its first draft comes to you here.</DoneLine>
        : canStart ? (
          <form action={start} className="cb-foot">
            <input type="hidden" name="revision" value={campaign.revision ?? ""} />
            <input type="hidden" name="state" value="resumed" />
            <Cushion type="submit" size="sm" tone="navy" disabled={starting}>{starting ? "Starting…" : "Start this campaign"}</Cushion>
            {careful && <span className="cb-hint">Nothing goes out without your OK.</span>}
            {problem}
          </form>
        ) : hint || problem ? <div className="cb-foot">{hint && <span className="cb-hint">{hint}</span>}{problem}</div> : null}
    </section>
  );
}

/** Campaigns that can wait: what each still needs, with a way to do it. */
export function CampaignsWaiting({ campaignIds }: { campaignIds: string[] }) {
  const data = useBlockData();
  if (!data) return <Gone what="These campaigns" />;
  const campaigns = campaignIds.flatMap((id) => data.session.campaigns.find((campaign) => campaign.id === id) ?? []);
  if (!campaigns.length) return <Gone what="These campaigns" />;
  return (
    <section className="cb-card ds-card" aria-label="Campaigns that can wait">
      <ul className="cb-rows">
        {campaigns.map((campaign) => {
          const missing = unconnected(campaign);
          const needs = missing.length ? `needs ${listed(missing.map(({ name }) => name))} before it can start` : "";
          const setup = setupPath(campaign);
          const detail = campaign.state === "running" ? "Running" : campaign.state === "stopping" ? "Pausing"
            : campaign.state === "setting-up" ? (needs ? `Being set up. It ${needs}` : "Being set up")
            : needs ? needs[0].toUpperCase() + needs.slice(1) : "Ready to start";
          return (
            <li key={campaign.id} className="cb-row cb-row-act">
              <span className="cb-logo" aria-hidden="true"><ChannelMark name={missing[0]?.name ?? campaign.tools?.[0]?.name ?? campaign.name} size={16} /></span>
              <span className="cb-text"><b>{campaign.name}</b><small>{detail}</small></span>
              {/* While it is being set up its pages would offer Start too early, so it waits here without a link. */}
              {!setup ? null : missing.length > 0 && campaign.state !== "running"
                ? <Cushion asChild size="sm" tone="white"><Link href={setup}>Connect</Link></Cushion>
                : <Cushion asChild size="sm" tone="white"><Link href={campaignPath(campaign.id)}>Open</Link></Cushion>}
            </li>
          );
        })}
      </ul>
      {campaigns.some(({ state }) => state !== "running") && <p className="cb-foot cb-hint">Later is fine. They stay paused until then.</p>}
    </section>
  );
}

/** The approval choice inside the ground rules: the level the person picked, and how they pick another. */
const RulesChoice = createContext<{ level: ApprovalLevel; choose: (level: ApprovalLevel) => void } | null>(null);

/** The ground rules as one form: the choices inside it, and Save. Saved rules show as a line, with Change. */
export function GroundRules({ children }: { children: ReactNode }) {
  const data = useBlockData();
  if (!data) return <Gone what="The ground rules" />;
  return <RulesForm data={data}>{children}</RulesForm>;
}

function RulesForm({ data, children }: { data: ChatBlockData; children: ReactNode }) {
  const { refresh, session } = data;
  const saved = sharedApprovalLevel(session.campaigns);
  const [result, save, saving] = useActionState(data.actions.saveRules, {});
  const [editing, setEditing] = useState(!session.rules.saved);
  // Controlled, so a save that fails leaves the choice as the person set it.
  const [level, setLevel] = useState(saved);
  const [shown, setShown] = useState(result);
  if (shown !== result) {
    setShown(result);
    if (result.saved) setEditing(false);
  }
  // The workspace changed while the rules weren't open, such as on a campaign's page: show what it has now.
  const [known, setKnown] = useState(saved);
  if (known !== saved) {
    setKnown(saved);
    if (!editing) setLevel(saved);
  }
  const fields = useRef<HTMLFieldSetElement>(null);
  const doneLine = useRef<HTMLParagraphElement>(null);
  const changing = useRef(false);
  const handled = useRef<typeof result | null>(null);
  useEffect(() => {
    if (!result.saved || handled.current === result) return;
    handled.current = result;
    doneLine.current?.focus();
    refresh();
  }, [result, refresh]);
  useEffect(() => {
    if (!editing || !changing.current) return;
    changing.current = false;
    fields.current?.querySelector<HTMLInputElement>("input:checked")?.focus();
  }, [editing]);
  // Sent from here rather than as the form's action: React resets a form after its action runs, which would put the
  // choice back where the page first drew it.
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    startTransition(() => save(form));
  }
  return (
    <form onSubmit={submit} className="cb-card ds-card cb-rules" aria-label="Ground rules">
      <RulesChoice.Provider value={{ level, choose: setLevel }}>
        <fieldset ref={fields} disabled={!editing || saving}>{children}</fieldset>
      </RulesChoice.Provider>
      {editing ? (
        <div className="cb-foot">
          <Cushion type="submit" size="sm" tone="navy" disabled={saving}>
            <Check size={15} strokeWidth={2.8} aria-hidden="true" />{saving ? "Saving…" : "Save these rules"}
          </Cushion>
          <span className="cb-hint">Change them any time, or just tell me.</span>
          {result.error && !saving && <p className="ds-problem" role="alert">{result.error}</p>}
        </div>
      ) : (
        <DoneLine line={doneLine}>
          <span>{result.saved ?? rulesLine(saved)}</span>
          <button type="button" className="cb-link" onClick={() => {
            changing.current = true;
            setLevel(saved);
            setEditing(true);
          }}>Change</button>
        </DoneLine>
      )}
    </form>
  );
}

export type Setting = "approvals" | "budget" | "reach";

/** One ground rule inside `GroundRules`: what needs the person's OK, the AI budget, or where to reach them. */
export function SettingChoice({ setting }: { setting: Setting }) {
  const data = useBlockData();
  if (!data) return null;
  if (setting === "approvals") return <ApprovalChoice campaigns={data.session.campaigns} />;
  if (setting === "reach") return <ReachField session={data.session} />;
  return (
    <div className="cb-rule">
      <h4>Monthly AI budget</h4>
      <p className="cb-hint">OMA has no spending limit yet. To cap what the agents spend, set a limit with your model provider.</p>
    </div>
  );
}

function ApprovalChoice({ campaigns }: { campaigns: SessionCampaign[] }) {
  const rules = useContext(RulesChoice);
  // Outside the ground rules nothing would save a choice, so the rule shows as it stands.
  const level = rules?.level ?? sharedApprovalLevel(campaigns);
  return (
    <fieldset className="cb-rule" disabled={!rules || undefined}>
      <legend><h4>What needs your OK?</h4></legend>
      <div className="ds-options">
        {(Object.keys(approvalOptions) as ApprovalLevel[]).map((option) => (
          <label key={option} className="ds-option">
            <input type="radio" name="approvals" value={option} checked={option === level} onChange={() => rules?.choose(option)} />
            <b>{approvalOptions[option].label}</b>
            <span>{approvalOptions[option].text}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * Where the person hears from the team lead. Not a choice: drafts and questions always wait here and in Approvals, and
 * each chat app connected to OMA is one more place to talk. So it names those, and links to connect one.
 */
function ReachField({ session }: { session: FirstSessionState }) {
  const apps = session.apps;
  const linked = apps ? reachApps.filter((app) => apps[app]) : [];
  return (
    <div className="cb-rule">
      <h4>Where you’ll hear from me</h4>
      <p className="cb-hint">
        Drafts and questions wait for you here and in Approvals.
        {linked.length > 0 && ` You can also talk to me in ${listed(linked.map((app) => reachNames[app]))}.`}{" "}
        <Link className="ds-quiet-link" href="/settings/channels">{linked.length ? "Chat apps" : "Connect a chat app"}</Link>
      </p>
    </div>
  );
}

/** A draft shown the way it will look, with Approve, Ask for changes and Edit; once approved or sent, when it goes out. */
export function DraftPreview({ campaignId, publicationId }: { campaignId: string; publicationId: string }) {
  const data = useBlockData();
  if (!data) return <Gone what="This draft" />;
  return <DraftCard data={data} campaignId={campaignId} publicationId={publicationId} />;
}

/** When something went out, as words after "went out": "at 9:40 AM" today, else "yesterday at 9:40 AM" or "on Dec 9 at …". */
function wentOutAt(at: Date, now: number) {
  return at.toDateString() === new Date(now).toDateString() ? goesOutAt(at, new Date(now)) : wasDueAt(at, new Date(now));
}

/**
 * An approved draft's done line: when it went out, or when it goes out. A time needs the browser's clock, so the server
 * and the browser's first render leave it out and agree. Approved by the person, it says so; let through by the ground
 * rules, it says it went out on its own and why.
 */
function outLine({ status, at, sentAt, by }: Pick<FirstApproval, "status" | "at" | "sentAt" | "by">, now: number | null) {
  const own = by === "auto" ? " on its own" : "";
  const sentence = status === "published" ? `It went out${own}${sentAt && now !== null ? " " + wentOutAt(new Date(sentAt), now) : ""}`
    : status === "publishing" ? `It’s going out${own} now`
    : !at ? `It goes out${own} in a few minutes`
    : now === null ? ""
    : Date.parse(at) > now ? `It goes out${own} ${goesOutAt(new Date(at), new Date(now))}` : `It’s going out${own} now`;
  if (by === "auto") return `${sentence || "It goes out on its own"}, because your ground rules allow it.`;
  return sentence ? `Approved. ${sentence}.` : "Approved.";
}

/** The draft as the person just approved it, until the workspace is read again. */
function justApproved(campaignId: string, item: CampaignPublication): FirstApproval {
  return {
    id: item.id, campaignId, title: draftLabels(item).title, platform: item.platform, at: item.scheduledAt ?? null,
    status: "approved", sentAt: null, by: "person",
  };
}

function DraftCard({ data, campaignId, publicationId }: { data: ChatBlockData; campaignId: string; publicationId: string }) {
  const [result, approve, approving] = useActionState(data.actions.updatePublication.bind(null, campaignId, publicationId), {});
  const now = useNow();
  const approvedNow = Boolean(result.message) && !result.error && !approving;
  const handled = useRef(false);
  const doneLine = useRef<HTMLParagraphElement>(null);
  const { actions, refresh, session } = data;
  useEffect(() => {
    if (!approvedNow || handled.current) return;
    handled.current = true;
    doneLine.current?.focus();
    // Approving is what the tip explains, so it stays closed from here.
    void actions.closeTip("approving").catch(() => undefined).finally(refresh);
  }, [approvedNow, actions, refresh]);
  const campaign = session.campaigns.find(({ id }) => id === campaignId);
  const item = session.draft?.campaignId === campaignId && session.draft.item.id === publicationId ? session.draft.item : null;
  // Kept once approved: read again, the workspace no longer lists the draft as waiting, and may name another first.
  const [mine, setMine] = useState<FirstApproval | null>(null);
  if (approvedNow && item && mine?.id !== item.id) setMine(justApproved(campaignId, item));
  const out = (session.approved?.campaignId === campaignId && session.approved.id === publicationId ? session.approved : null) ?? mine;
  const head = (platform: string, title: string, when?: string) => (
    <header className="cb-head">
      <PlatformMark platform={platform} size={18} />
      <b>{title}</b>
      {campaign && <span className="cb-meta">{campaign.name}</span>}
      {when && <span className="cb-when">{when}</span>}
    </header>
  );
  if (out) {
    // Approved, or let out by the ground rules: nothing is left to approve, only when it goes out.
    return (
      <section className="cb-card ds-card" aria-label={out.title}>
        {head(out.platform, out.title)}
        <DoneLine line={doneLine}>{outLine(out, now)}</DoneLine>
      </section>
    );
  }
  if (!item) return <Gone what="This draft" />;
  const { title } = draftLabels(item);
  // Its time passed while it waited: Approve sends it at once, so the card says so and offers a new time in Approvals.
  const missed = now === null ? null : missedTime(item, now);
  const verb = sendVerb(draftShape(item));
  const late = missed !== null && now !== null
    ? `It was due ${wasDueAt(new Date(missed), new Date(now))}. ${verb[0].toUpperCase()}${verb.slice(1)} it now, or pick a new time.` : "";
  const when = !late && item.scheduledAt && now !== null ? `goes out ${goesOutAt(new Date(item.scheduledAt), new Date(now))}` : "";
  const review = approvalPath(campaignId, item.id);
  return (
    <article className="cb-card ds-card cb-draft" aria-label={title}>
      {head(item.platform, title, when)}
      <div className="cb-preview"><NativePreview item={item} /></div>
      <div className="cb-foot">
        {late && <p className="ds-warn">{late}</p>}
        {item.accountChoice === "choose"
          ? <Cushion asChild size="sm" tone="navy"><Link href={review}>Choose account</Link></Cushion>
          : (
            <form action={approve}>
              <input type="hidden" name="operation" value="approve" />
              <input type="hidden" name="revision" value={item.revision} />
              <input type="hidden" name="schedule_version" value={item.scheduleVersion} />
              <input type="hidden" name="status" value={item.status} />
              <Cushion type="submit" size="sm" tone="navy" disabled={approving}>
                <Check size={15} strokeWidth={2.8} aria-hidden="true" />
                {approving ? "Approving…" : late ? `Approve and ${verb} now` : "Approve"}
              </Cushion>
            </form>
          )}
        {late && <Cushion asChild size="sm" tone="white"><Link href={review}>Pick a new time</Link></Cushion>}
        <Cushion asChild size="sm" tone="white"><Link href={askAboutDraftPath(campaignId, item.id)}>
          <MessageSquare size={15} aria-hidden="true" />Ask for changes</Link></Cushion>
        <Cushion asChild size="sm" tone="white"><Link href={draftEditorPath(campaignId, item.id)}>
          <Pencil size={15} aria-hidden="true" />Edit</Link></Cushion>
        {result.error && !approving && <p className="ds-problem" role="alert">{result.error}</p>}
      </div>
    </article>
  );
}

const tipCopy: Record<TipName, { title: string; body: ReactNode }> = {
  approving: {
    title: "How approving works",
    body: <>
      <ul>
        <li><strong>Approve</strong> sends it at its planned time, or soon if it has none or that time has passed.</li>
        <li><strong>Ask for changes</strong> opens a chat with the agents about it.</li>
        <li><strong>Edit</strong> lets you fix the words yourself.</li>
      </ul>
      <span className="cb-tip-more">Every draft also waits on the <Link href="/approvals">Approvals</Link> page.</span>
    </>,
  },
};

/** A tip that shows once per person: "Got it" keeps it closed, and a done line takes its place. */
export function Tip({ tip }: { tip: TipName }) {
  const data = useBlockData();
  const [closed, setClosed] = useState(false);
  const doneLine = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (closed) doneLine.current?.focus();
  }, [closed]);
  const copy = tipCopy[tip];
  if (!copy) return null;
  if (closed) return <DoneLine line={doneLine} className="cb-tip-done">Got it. This tip won’t show again.</DoneLine>;
  if (data?.session.tips.includes(tip)) return null;
  return (
    <aside className="ds-tip" aria-label={copy.title}>
      <i aria-hidden="true"><Lightbulb size={18} strokeWidth={2.2} /></i>
      <div><b>{copy.title}</b>{copy.body}</div>
      <Cushion type="button" size="xs" tone="white" onClick={() => {
        setClosed(true);
        void data?.actions.closeTip(tip).catch(() => undefined);
      }}>Got it</Cushion>
    </aside>
  );
}

export type Place = "approvals" | "calendar" | "assets" | "brand" | "results";

const placeLooks: Record<Place, { label: string; text: string; icon: LucideIcon; tint: string }> = {
  approvals: { label: "Approvals", text: "Drafts and questions waiting for you", icon: ClipboardCheck, tint: "lemon" },
  calendar: { label: "Calendar", text: "What goes out, and when", icon: CalendarDays, tint: "sky" },
  assets: { label: "Assets", text: "Everything the agents made", icon: Eye, tint: "lilac" },
  brand: { label: "Brand", text: "What every agent reads first", icon: Flag, tint: "peach" },
  results: { label: "Results", text: "What each post brought in, once it’s out", icon: ChartNoAxesColumn, tint: "mint" },
};

/** Places in the console, as tiles to open. Results opens the campaign the person started with. */
export function PlaceMap({ places }: { places: Place[] }) {
  const data = useBlockData();
  const focus = data && focusCampaign(data.session.campaigns);
  const href = (place: Place) => place === "approvals" ? "/approvals" : place === "calendar" ? "/calendar"
    : place === "assets" ? "/previews" : place === "brand" ? "/brand" : focus ? campaignPath(focus.id, "analytics") : "/dashboard";
  return (
    <nav className="cb-places" aria-label="Places in OMA" data-count={places.length}>
      {places.map((place) => {
        const { label, text, icon: Icon, tint } = placeLooks[place];
        return (
          <Link key={place} href={href(place)} className="cb-place ds-card">
            <span className="cb-place-icon" data-tint={tint} aria-hidden="true"><Icon size={18} strokeWidth={2.2} /></span>
            <b>{label}</b><span>{text}</span>
          </Link>
        );
      })}
    </nav>
  );
}
