/**
 * Step 3: the plan. The playbook's positioning and priorities, then the campaigns oma-agent drafted, each with its
 * team and the tools it needs. The user can ask for changes, which oma-agent applies before anything is set up, or
 * confirm the plan, which sets up every campaign paused.
 */

"use client";

import { ArrowRight, Check, ChevronDown, MessageSquare, Plug, Plus, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { startTransition, useActionState, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";

import {
  confirmPlan, requestPlanChanges, steerPlanChanges, type ChangesState, type ConfirmState,
} from "@/app/actions/onboarding";
import {
  ChannelChip, HarborWord, CrewAvatar, CrewStack, Cushion, mascots, objects, roleLabel, Scene, type HarborTone, type ObjectName,
} from "@/components/design-system";
import type { CampaignPreview } from "@/lib/onboarding-findings";
import type { OnboardingProgress } from "@/lib/server/onboarding-progress";

import { campaignCount, campaignLook, campaignWord } from "../campaign-look";
import { asked, landed, placed, PlanChat, PlanChatDock, steered, unsteered, usePlanChat } from "./plan-chat";
import { OnboardingHeader } from "../onboarding-header";
import { useOnboardingProgress, useTabTitle } from "../use-onboarding-progress";

/** The props that mark the priorities, in order. */
const priorityLooks: { tone: HarborTone; object: ObjectName }[] = [
  { tone: "peach", object: "boat" }, { tone: "lilac", object: "wheel" }, { tone: "sky", object: "posts" }, { tone: "lemon", object: "lighthouse" },
];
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
  const chat = usePlanChat(site);
  const [steering, setSteering] = useState(false);
  const [steerError, setSteerError] = useState<string>();

  if (changes !== shown) {
    setShown(changes);
    if (changes.sent) {
      setAwaiting(true);
      setPanel(null);
      const added = /^Add a campaign: (.+)$/s.exec(changes.sent)?.[1];
      if (added) setDrafts([...drafts, added.length > 60 ? `${added.slice(0, 57)}…` : added]);
    }
  }
  if (awaiting && progress.revising) setAwaiting(false);
  const revising = progress.revising || awaiting;
  if (!revising && drafts.length) setDrafts([]);

  // The request reached oma-agent (or failed); once its revision lands, the team lead says what changed.
  const { pending } = chat.state;
  useEffect(() => {
    if (!pending) return;
    if (changes.error) chat.update((state) => ({ ...state, pending: null }));
    else if (changes.sent && !pending.sent) chat.update((state) => state.pending ? { ...state, pending: { ...state.pending, sent: true } } : state);
  }, [changes]); // eslint-disable-line react-hooks/exhaustive-deps -- only a new answer from the action moves the request on
  useEffect(() => {
    if (pending?.sent && !revising && !sending) chat.update((state) => landed(state, campaigns));
  }, [pending?.sent, revising, sending]); // eslint-disable-line react-hooks/exhaustive-deps -- the plan is read as it stands when the revision lands

  const opening = campaigns.length ? `Here’s your plan: ${campaignCount(campaigns.length).toLowerCase()} to start with. Tell me what to add, drop or change, and I’ll update the plan.`
    : "Tell me what to add, drop or change, and I’ll update the plan.";
  const ask = (text: string) => {
    setSteerError(undefined);
    chat.update((state) => asked(state, text, campaigns, opening));
    const form = new FormData();
    form.set("changes", text);
    startTransition(() => send(form));
  };
  const steer = async (text: string) => {
    setSteering(true);
    setSteerError(undefined);
    // Shown at once, so a revision that lands meanwhile replies after it.
    chat.update((state) => steered(state, text));
    try {
      const result = await steerPlanChanges(text);
      if (result.ok) return true;
      setSteerError(result.idle ? "The revision already finished. Send that as a new change." : result.error);
    } catch {
      setSteerError("Couldn’t send your guidance. Try again.");
    } finally {
      setSteering(false);
    }
    chat.update((state) => unsteered(state, text));
    return false;
  };
  const askToAdd = (form: FormData) => {
    chat.update((state) => asked(state, `Add a campaign: ${String(form.get("changes") ?? "").trim()}`, campaigns, opening));
    send(form);
  };
  const removed = chat.state.removed.filter(({ name }) => !campaigns.some((campaign) => campaign.name === name));
  // Cards keep the place and colour they first had, so a campaign taken out stays where it was, greyed.
  const order = placed(chat.state.order, [...campaigns, ...removed]);
  const cards = [...campaigns.map((campaign) => ({ campaign, off: false })), ...removed.map((campaign) => ({ campaign, off: true }))]
    .map((card) => ({ ...card, place: order.indexOf(card.campaign.name) })).sort((a, b) => a.place - b.place);
  const changeCount = chat.state.messages.reduce((count, message) => count + (message.changes?.length ?? 0), 0);
  const lastReply = chat.state.messages.findLast(({ from }) => from === "lead")?.text;
  const ideas = [
    ...(campaigns.length > 1 ? [`Drop ${campaigns.at(-1)?.name} for now`] : []),
    "Add a launch campaign for our next release", "Start with one market first",
  ];

  return (
    <div className="flow-plan-page" data-chat={chat.folded ? "folded" : "open"}>
      <Scene scene="plan" className="flow-plan-hero">
        <OnboardingHeader current={3} />
        <div className="flow-plan-head">
          <span className="ds-pill">
            {/* eslint-disable-next-line @next/next/no-img-element -- a decorative object from public/ */}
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

      <div className="flow-plan-body">
      <div className="flow-plan-col">
      <main id="main-content" tabIndex={-1} className="flow-plan">
        {priorities.length > 0 && (
          <section aria-labelledby="flow-plan-priorities" className="flow-plan-section">
            <h2 id="flow-plan-priorities" className="ds-kicker">Priorities</h2>
            <ol className="flow-plan-trail" style={{ "--stops": priorities.length } as CSSProperties}>
              {priorities.map((item, index) => {
                const look = priorityLooks[index];
                return (
                  <li key={item}>
                    <span className="flow-plan-stop" data-tint={look.tone} aria-hidden="true">
                      {/* eslint-disable-next-line @next/next/no-img-element -- a decorative object from public/ */}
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
            {cards.map(({ campaign, off, place }) => <CampaignCard key={`${off ? "off" : "on"}-${campaign.id}`} campaign={campaign} index={place}
              mark={off ? undefined : chat.state.marks[campaign.name]} off={off} busy={revising || sending}
              onToggle={() => ask(off ? `Bring back the ${campaign.name} campaign.` : `Take the ${campaign.name} campaign out of the plan.`)} />)}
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
        <div className="flow-planbar">
          <div className="flow-planbar-copy">
            <strong>{campaigns.length} {campaigns.length === 1 ? "campaign" : "campaigns"} selected</strong>
            <span>Nothing runs yet. Next you connect their apps and start each one.</span>
            {(confirmation.error || (chat.folded && changes.error)) && <span className="flow-plan-error" role="alert">{confirmation.error ?? changes.error}</span>}
          </div>
          <form action={confirm}>
            <Cushion type="submit" tone={revising || !campaigns.length ? "idle" : "navy"}
              disabled={confirming} aria-disabled={revising || !campaigns.length || undefined}
              title={revising ? "Confirm once oma-agent finishes revising the plan" : undefined}
              onClick={(event) => { if (revising || !campaigns.length) event.preventDefault(); }}>
              <Check size={18} strokeWidth={2.8} aria-hidden="true" />{revising ? "Revising the plan…" : "Confirm plan"}
            </Cushion>
          </form>
        </div>
        {chat.folded && <PlanChatDock last={lastReply} count={changeCount} revising={revising}
          onOpen={() => chat.update((state) => ({ ...state, folded: false }))} />}
      </div>
      </div>
      {!chat.folded && <PlanChat messages={chat.state.messages} opening={chat.state.opening ?? opening} ideas={ideas} revising={revising} sending={sending}
        steering={steering} error={steerError ?? changes.error} onSend={ask} onSteer={steer}
        onFold={() => chat.update((state) => ({ ...state, folded: true }))} />}
      </div>

      {panel === "add" && <AddCampaign send={askToAdd} sending={sending} onClose={() => setPanel(null)} />}
      {confirming && (
        <div className="flow-plan-working" role="status">
          <div className="ds-card"><span className="ds-ring" style={{ "--ring-size": "20px" } as CSSProperties} aria-hidden="true" />
            Setting up {campaignCount(campaigns.length).toLowerCase()}…</div>
        </div>
      )}
      {confirmation.confirmed && <Confirmed count={campaigns.length} />}
    </div>
  );
}

const markLabels = { added: "Added in chat", updated: "Updated in chat" } as const;

function CampaignCard({ campaign, index, mark, off, busy, onToggle }: {
  campaign: CampaignPreview; index: number; mark?: "added" | "updated"; off?: boolean; busy: boolean; onToggle: () => void;
}) {
  const look = campaignLook(index);
  const team = teamOf(campaign);
  const shownNames = team.slice(0, 2).join(", ") + (team.length > 2 ? ` +${team.length - 2}` : "");
  const tag = off ? "Removed in chat" : mark && markLabels[mark];
  return (
    <article className="flow-camp ds-card" data-off={off || undefined}>
      <div className="flow-camp-tile" data-tint={look.tone}>
        {tag && <span className="flow-camp-mark" data-kind={off ? "removed" : mark}><MessageSquare size={13} strokeWidth={2.6} aria-hidden="true" />{tag}</span>}
        <span className="ds-wake"><HarborWord word={campaignWord(campaign.name)} tone={look.tone} /></span>
        {off && <span className="flow-camp-skip">Not added</span>}
        <button type="button" className="flow-camp-pick" aria-pressed={!off} disabled={busy}
          aria-label={off ? `Bring ${campaign.name} back into the plan` : `Take ${campaign.name} out of the plan`}
          title={busy ? "Wait for the team lead to finish revising the plan" : off ? "Bring it back" : "Take it out"} onClick={onToggle}>
          {!off && <Check size={17} strokeWidth={3} aria-hidden="true" />}
        </button>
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
      <div className="flow-camp-tile" data-tint="lemon">
        <span className="flow-camp-yours">Yours</span>
        <span className="ds-wake"><HarborWord word={campaignWord(title)} tone="lemon" /></span>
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
        <p className="flow-drawer-hint">For any other change, message the team lead in the chat.</p>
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
