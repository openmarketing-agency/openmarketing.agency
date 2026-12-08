/**
 * Step 3: the plan. The playbook's positioning and priorities, then the campaigns oma-agent drafted, each with its
 * team and the tools it needs. The user can ask for changes, which oma-agent applies before anything is set up, or
 * confirm the plan, which sets up every campaign paused.
 */

"use client";

import { ArrowRight, Check, ChevronDown, MessageSquare, Plug, Plus, Send, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";

import {
  confirmPlan, requestPlanChanges, type ChangesState, type ConfirmState,
} from "@/app/actions/onboarding";
import {
  ChannelChip, ClayWord, CrewAvatar, CrewStack, Cushion, mascots, objects, roleLabel, Scene, type ClayTone, type ObjectName,
} from "@/components/design-system";
import type { CampaignPreview } from "@/lib/onboarding-findings";
import type { OnboardingProgress } from "@/lib/server/onboarding-progress";

import { campaignCount, campaignLook, campaignWord } from "../campaign-look";
import { OnboardingHeader } from "../onboarding-header";
import { useOnboardingProgress, useTabTitle } from "../use-onboarding-progress";

/** The props that mark the priorities, in order. */
const priorityLooks: { tone: ClayTone; object: ObjectName }[] = [
  { tone: "peach", object: "boat" }, { tone: "lilac", object: "wheel" }, { tone: "sky", object: "posts" }, { tone: "lemon", object: "lighthouse" },
];
const changeIdeas = ["Put LinkedIn ahead of YouTube", "Skip digital PR for now", "Start with one market first"];
const campaignIdeas = ["Announce our next release", "Grow our community", "Win more demos"];

const noChanges: ChangesState = {};
const notConfirmed: ConfirmState = {};

const teamOf = (campaign: CampaignPreview) => campaign.team.map(({ role, lead }) => lead ? "Team lead" : roleLabel(role));

export function PlanView({ initial, site }: { initial: OnboardingProgress; site: string }) {
  const { progress = initial } = useOnboardingProgress(initial);
  const playbook = progress.findings?.find(({ step }) => step === "playbook");
  const campaigns = playbook?.campaigns ?? [];
  const priorities = playbook?.groups.find(({ label }) => label === "Priorities")?.items.slice(0, 4) ?? [];
  const roles = [...new Set(campaigns.flatMap(teamOf))];
  const name = progress.brandName ?? site;
  useTabTitle(`Your plan · ${name}`);

  const [changes, send, sending] = useActionState(requestPlanChanges, noChanges);
  const [confirmation, confirm, confirming] = useActionState(confirmPlan, notConfirmed);
  const router = useRouter();
  const elsewhere = !confirmation.confirmed && !confirming && (progress.phase === "launching" || progress.phase === "saved");

  // Confirmed from another tab: the second stage is followed on the dashboard.
  useEffect(() => {
    if (elsewhere) router.replace("/dashboard");
  }, [elsewhere, router]);
  const [panel, setPanel] = useState<"add" | null>(null);
  // Between sending a change and the next poll, the board hasn't shown the revision yet.
  const [awaiting, setAwaiting] = useState(false);
  const [drafts, setDrafts] = useState<string[]>([]);
  const [shown, setShown] = useState(changes);
  const [noteHidden, setNoteHidden] = useState(false);

  if (changes !== shown) {
    setShown(changes);
    if (changes.sent) {
      setAwaiting(true);
      setNoteHidden(false);
      setPanel(null);
      const added = /^Add a campaign: (.+)$/s.exec(changes.sent)?.[1];
      if (added) setDrafts([...drafts, added.length > 60 ? `${added.slice(0, 57)}…` : added]);
    }
  }
  if (awaiting && progress.revising) setAwaiting(false);
  const revising = progress.revising || awaiting;
  if (!revising && drafts.length) setDrafts([]);

  const note = changes.sent && !noteHidden && revising ? changes.sent : revising && !noteHidden ? "Your changes" : null;

  return (
    <>
      <Scene scene="plan" className="flow-plan-hero">
        <OnboardingHeader current={3} />
        <div className="flow-plan-head">
          <span className="ds-pill">
            {/* eslint-disable-next-line @next/next/no-img-element -- a decorative clay object from public/ */}
            <img src={objects.playbook.src ?? undefined} alt="" aria-hidden="true" />
            Your playbook for {site}
          </span>
          <h1>{playbook?.summary || playbook?.title || `Your plan for ${name}`}</h1>
          {roles.length > 0 && (
            <span className="ds-pill"><CrewStack roles={roles} size={20} />{roles.length} {roles.length === 1 ? "agent" : "agents"}</span>
          )}
        </div>
        <span className="flow-plan-fade" aria-hidden="true" />
      </Scene>

      <main id="main-content" tabIndex={-1} className="flow-plan">
        {priorities.length > 0 && (
          <section aria-labelledby="flow-plan-priorities" className="flow-plan-section">
            <h2 id="flow-plan-priorities" className="ds-kicker">Priorities</h2>
            <ol className="flow-plan-trail" style={{ "--stops": priorities.length } as CSSProperties}>
              {priorities.map((item, index) => {
                const look = priorityLooks[index];
                return (
                  <li key={item}>
                    <span className="flow-plan-stop" data-clay={look.tone} aria-hidden="true">
                      {/* eslint-disable-next-line @next/next/no-img-element -- a decorative clay object from public/ */}
                      <img src={objects[look.object].src ?? undefined} alt="" />
                    </span>
                    <strong>{item}</strong>
                  </li>
                );
              })}
            </ol>
          </section>
        )}

        <section aria-labelledby="flow-plan-campaigns" className="flow-plan-section">
          <div className="flow-plan-intro">
            <h2 id="flow-plan-campaigns">Campaigns to start with</h2>
            <p>OMA recommends these. Each one is set up paused, so nothing runs until you connect its tools and press resume.</p>
          </div>
          <div className="flow-plan-grid">
            {campaigns.map((campaign, index) => <CampaignCard key={campaign.id} campaign={campaign} index={index} />)}
            {drafts.map((title) => <DraftCard key={title} title={title} />)}
            <button type="button" className="flow-plan-add" onClick={() => setPanel("add")} disabled={revising}>
              <span className="ds-cushion flow-plan-add-icon" data-tone="white" aria-hidden="true"><Plus size={28} strokeWidth={2.6} /></span>
              <span className="flow-plan-add-title">Add a campaign</span>
              <span className="flow-plan-add-copy">Describe what you want. oma-agent drafts it and gives it its own agents.</span>
            </button>
          </div>
        </section>
      </main>

      <div className="flow-planbar-dock">
        {note && (
          <div role="status" className="flow-plan-note ds-pop">
            {/* eslint-disable-next-line @next/next/no-img-element -- a decorative mascot from public/ */}
            <img src={mascots.boat.src ?? undefined} alt="" aria-hidden="true" />
            <div><q>{note}</q><span>oma-agent is revising your plan. This page updates when it’s done.</span></div>
            <button type="button" aria-label="Dismiss" onClick={() => setNoteHidden(true)}><X size={13} strokeWidth={2.8} aria-hidden="true" /></button>
          </div>
        )}
        <div className="flow-planbar">
          <div className="flow-planbar-copy">
            <strong>{campaignCount(campaigns.length)} in your plan</strong>
            <span>Nothing runs yet. Next you connect their apps and start each one.</span>
            {(changes.error || confirmation.error) && <span className="flow-plan-error" role="alert">{changes.error ?? confirmation.error}</span>}
          </div>
          <ChangeBox send={send} sending={sending} revising={revising} />
          <form action={confirm}>
            <Cushion type="submit" tone={revising || !campaigns.length ? "idle" : "navy"}
              disabled={confirming} aria-disabled={revising || !campaigns.length || undefined}
              title={revising ? "Confirm once oma-agent finishes revising the plan" : undefined}
              onClick={(event) => { if (revising || !campaigns.length) event.preventDefault(); }}>
              <Check size={18} strokeWidth={2.8} aria-hidden="true" />{revising ? "Revising the plan…" : "Confirm plan"}
            </Cushion>
          </form>
        </div>
      </div>

      {panel === "add" && <AddCampaign send={send} sending={sending} onClose={() => setPanel(null)} />}
      {confirming && (
        <div className="flow-plan-working" role="status">
          <div className="ds-card"><span className="ds-ring" style={{ "--ring-size": "20px" } as CSSProperties} aria-hidden="true" />
            Setting up {campaignCount(campaigns.length).toLowerCase()}…</div>
        </div>
      )}
      {confirmation.confirmed && <Confirmed count={campaigns.length} />}
    </>
  );
}

function CampaignCard({ campaign, index }: { campaign: CampaignPreview; index: number }) {
  const look = campaignLook(index);
  const team = teamOf(campaign);
  const shownNames = team.slice(0, 2).join(", ") + (team.length > 2 ? ` +${team.length - 2}` : "");
  return (
    <article className="flow-camp ds-card">
      <div className="flow-camp-tile" data-clay={look.tone}>
        <span className="ds-wake"><ClayWord word={campaignWord(campaign.name)} tone={look.tone} /></span>
      </div>
      <div className="flow-camp-body">
        <h3>{campaign.name}</h3>
        {campaign.description && <p>{campaign.description}</p>}
        <dl>
          {campaign.tools.length > 0 && (
            <div className="flow-camp-tools">
              <dt><Plug size={14} aria-hidden="true" />Connect before it runs</dt>
              <dd>{campaign.tools.map((tool) => <ChannelChip key={tool} name={tool} />)}</dd>
            </div>
          )}
          {team.length > 0 && (
            <div>
              <dt className="sr-only">Team</dt>
              <dd>
                <details className="flow-team">
                  <summary><CrewStack roles={team} /><span>{shownNames}</span><ChevronDown size={15} strokeWidth={2.4} aria-hidden="true" /></summary>
                  <ul>
                    {team.map((role, member) => <li key={member}><CrewAvatar role={role} /><strong>{role}</strong></li>)}
                  </ul>
                </details>
              </dd>
            </div>
          )}
        </dl>
      </div>
    </article>
  );
}

/** A campaign the user asked for, shown while oma-agent drafts it into the plan. */
function DraftCard({ title }: { title: string }) {
  return (
    <article className="flow-camp ds-card ds-card-in">
      <div className="flow-camp-tile" data-clay="lemon">
        <span className="flow-camp-yours">Yours</span>
        <span className="ds-wake"><ClayWord word={campaignWord(title)} tone="lemon" /></span>
      </div>
      <div className="flow-camp-body">
        <h3>{title}</h3>
        <p>From your note. You can edit the plan from Campaigns after setup.</p>
        <span role="status" className="flow-camp-drafting">
          <span className="ds-ring" style={{ "--ring-size": "14px" } as CSSProperties} aria-hidden="true" />oma-agent is drafting this campaign
        </span>
      </div>
    </article>
  );
}

/** The bar's chat box: one line to ask oma-agent for a change. */
function ChangeBox({ send, sending, revising }: { send: (form: FormData) => void; sending: boolean; revising: boolean }) {
  const [text, setText] = useState("");
  const id = useId();
  const ready = text.trim().length > 0 && !sending && !revising;
  return (
    <form className="flow-plan-chat" action={(form) => { send(form); setText(""); }}>
      <MessageSquare size={17} strokeWidth={2.2} aria-hidden="true" />
      <label htmlFor={id} className="sr-only">Ask for a change to the plan</label>
      <input id={id} name="changes" autoComplete="off" value={text} maxLength={4000} onChange={(event) => setText(event.target.value)}
        placeholder={revising ? "oma-agent is revising the plan…" : "Ask oma-agent to change the plan"} disabled={revising} />
      <button type="submit" aria-label="Send to oma-agent" className={ready ? "ds-cushion" : undefined} data-tone="navy"
        aria-disabled={!ready || undefined} onClick={(event) => { if (!ready) event.preventDefault(); }}>
        {sending ? <span className="ds-ring" style={{ "--ring-size": "14px" } as CSSProperties} /> : <Send size={16} strokeWidth={2.2} aria-hidden="true" />}
      </button>
    </form>
  );
}

/** The drawer for a new campaign, described in a sentence. */
function AddCampaign({ send, sending, onClose }: { send: (form: FormData) => void; sending: boolean; onClose: () => void }) {
  const [text, setText] = useState("");
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => box.current?.focus(), []);
  const ready = text.trim().length > 0 && !sending;
  const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
  return (
    <div className="flow-drawer" onKeyDown={closeOnEscape}>
      <button type="button" className="flow-drawer-scrim" aria-label="Close" onClick={onClose} />
      <aside className="flow-drawer-panel" role="dialog" aria-modal="true" aria-labelledby="flow-add-title">
        <div className="flow-drawer-top">
          <span className="ds-eyebrow">Your plan</span>
          <Cushion type="button" aria-label="Close" onClick={onClose} className="flow-drawer-close"><X size={18} strokeWidth={2.4} aria-hidden="true" /></Cushion>
        </div>
        <h2 id="flow-add-title">Add a campaign</h2>
        <p>Say what it should do in a sentence. oma-agent drafts the plan, picks its agents and adds it to your list.</p>
        <form action={send} className="flow-drawer-form">
          <input type="hidden" name="kind" value="add" />
          <label htmlFor="flow-add-box">What should this campaign do?</label>
          <textarea id="flow-add-box" ref={box} name="changes" rows={4} maxLength={3900} value={text}
            onChange={(event) => setText(event.target.value)} placeholder="For example: get more teams to try the self-hosted version" />
          <div className="flow-drawer-ideas">
            <span>Or start from one of these</span>
            <div>{campaignIdeas.map((idea) => (
              <Cushion key={idea} type="button" size="sm" className="flow-drawer-idea" onClick={() => setText(idea)}>{idea}</Cushion>
            ))}</div>
          </div>
          <div className="flow-drawer-actions">
            <Cushion type="submit" tone={ready ? "navy" : "idle"} aria-disabled={!ready || undefined}
              onClick={(event) => { if (!ready) event.preventDefault(); }}>
              {sending ? <span className="ds-ring" style={{ "--ring-size": "16px" } as CSSProperties} aria-hidden="true" />
                : <Plus size={17} strokeWidth={2.6} aria-hidden="true" />}Draft this campaign
            </Cushion>
          </div>
        </form>
        <p className="flow-drawer-hint">You can also ask for any other change from the bar, such as “{changeIdeas[0]}”.</p>
      </aside>
    </div>
  );
}

/** After confirmation: the campaigns are set up paused, and Campaigns is where they're resumed. */
function Confirmed({ count }: { count: number }) {
  const next = useRef<HTMLAnchorElement>(null);
  useEffect(() => next.current?.focus(), []);
  return (
    <div className="flow-plan-done">
      <div role="dialog" aria-modal="true" aria-labelledby="flow-done-title" className="ds-pop">
        <Scene scene="plan" className="flow-plan-done-scene">
          {/* eslint-disable-next-line @next/next/no-img-element -- a decorative mascot from public/ */}
          <img className="ds-wake" src={mascots.boat.src ?? undefined} alt="" />
        </Scene>
        <div className="flow-plan-done-copy">
          <h2 id="flow-done-title">You’re all set.</h2>
          <p>{campaignCount(count)} {count === 1 ? "is" : "are"} being set up, paused. Connect the tools each one needs, then resume it from Campaigns.</p>
          <div>
            <Cushion asChild tone="navy"><Link ref={next} href="/campaigns">Go to Campaigns<ArrowRight size={18} strokeWidth={2.6} aria-hidden="true" /></Link></Cushion>
            <Cushion asChild><Link href="/dashboard">Open the dashboard</Link></Cushion>
          </div>
        </div>
      </div>
    </div>
  );
}
