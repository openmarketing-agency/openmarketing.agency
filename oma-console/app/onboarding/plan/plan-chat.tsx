/**
 * Step 3's chat with the team lead. Each message asks oma-agent to revise the plan; while a revision runs, a message
 * guides it instead. Once the revision lands, the team lead's reply says what changed, read from the plan itself. The
 * conversation, the campaigns taken out and the folded state live in this tab's session, so a reload keeps them.
 */

"use client";

import { Maximize2, MessageSquare, Minimize2, Minus, Plus, Send } from "lucide-react";
import { useEffect, useId, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent } from "react";

import { CrewAvatar, Cushion } from "@/components/design-system";
import type { CampaignPreview } from "@/lib/onboarding-findings";

import { planDiff, revisionReply, type PlanChange } from "./plan-diff";

export type PlanMessage = { id: number; from: "you" | "lead"; text: string; changes?: PlanChange[]; steer?: true };
export type PlanChatState = {
  messages: PlanMessage[];
  /** Campaigns a revision took out, kept so they can be ticked back in. */
  removed: CampaignPreview[];
  /** Campaigns a revision added or changed, by name. */
  marks: Record<string, "added" | "updated">;
  /** The plan as it was when the last request went out, until its revision lands. */
  pending: { before: CampaignPreview[]; sent: boolean } | null;
  /** Every campaign name in the order it first appeared, so a card keeps its place and colour across revisions. */
  order?: string[];
  /** The team lead's first line, as the plan stood when the conversation began. */
  opening?: string;
  folded?: boolean;
};

const empty: PlanChatState = { messages: [], removed: [], marks: {}, pending: null };
const changed = "oma:plan-chat";
const storeKey = (site: string) => `oma:plan-chat:${site}`;

function subscribe(notify: () => void) {
  window.addEventListener("storage", notify);
  window.addEventListener(changed, notify);
  return () => {
    window.removeEventListener("storage", notify);
    window.removeEventListener(changed, notify);
  };
}

function readRaw(site: string) {
  try {
    return window.sessionStorage.getItem(storeKey(site));
  } catch {
    return null;
  }
}

const parsed = new Map<string, PlanChatState>();
function parse(raw: string | null): PlanChatState {
  if (!raw) return empty;
  const known = parsed.get(raw);
  if (known) return known;
  let state = empty;
  try {
    const value = JSON.parse(raw) as Partial<PlanChatState>;
    if (Array.isArray(value.messages) && Array.isArray(value.removed)) state = { ...empty, ...value } as PlanChatState;
  } catch {
    // A damaged entry starts the conversation over.
  }
  parsed.set(raw, state);
  return state;
}

/** Narrow screens open with the chat folded, so the plan comes first. */
function useNarrow() {
  return useSyncExternalStore((notify) => {
    const query = window.matchMedia("(max-width: 1100px)");
    query.addEventListener("change", notify);
    return () => query.removeEventListener("change", notify);
  }, () => window.matchMedia("(max-width: 1100px)").matches, () => false);
}

export function usePlanChat(site: string) {
  const raw = useSyncExternalStore(subscribe, () => readRaw(site), () => null);
  const state = parse(raw);
  const narrow = useNarrow();
  const update = (change: (state: PlanChatState) => PlanChatState) => {
    try {
      window.sessionStorage.setItem(storeKey(site), JSON.stringify(change(parse(readRaw(site)))));
    } catch {
      // Without storage the conversation can't be kept; the plan itself is unaffected.
    }
    window.dispatchEvent(new Event(changed));
  };
  return { state, folded: state.folded ?? narrow, update };
}

const nextId = (messages: PlanMessage[]) => (messages.at(-1)?.id ?? 0) + 1;

/** The names in first-seen order, with any new campaign after the ones already placed. */
export function placed(order: string[] | undefined, campaigns: CampaignPreview[]) {
  const known = order ?? [];
  return [...known, ...campaigns.map(({ name }) => name).filter((name) => !known.includes(name))];
}

/** Records the user's message and the plan it applies to, before the request goes out. */
export function asked(state: PlanChatState, text: string, campaigns: CampaignPreview[], opening?: string): PlanChatState {
  return { ...state, messages: [...state.messages, { id: nextId(state.messages), from: "you", text }],
    pending: { before: campaigns, sent: false }, order: placed(state.order, campaigns), opening: state.opening ?? opening };
}

/**
 * Guidance for the running revision, shown where it was sent: before the team lead's reply even when the revision
 * lands while the guidance is still on its way. The request it guides stays pending.
 */
export function steered(state: PlanChatState, text: string): PlanChatState {
  return { ...state, messages: [...state.messages, { id: nextId(state.messages), from: "you", text, steer: true }] };
}

/** Takes back guidance the revision didn't take, so it goes back in the box instead. */
export function unsteered(state: PlanChatState, text: string): PlanChatState {
  const index = state.messages.findLastIndex((message) => message.steer && message.text === text);
  return index < 0 ? state : { ...state, messages: state.messages.toSpliced(index, 1) };
}

/** Once the revision lands: the team lead's reply, and the cards' marks and removed campaigns brought up to date. */
export function landed(state: PlanChatState, campaigns: CampaignPreview[]): PlanChatState {
  if (!state.pending) return state;
  const changes = planDiff(state.pending.before, campaigns);
  const marks = { ...state.marks };
  const inPlan = new Set(campaigns.map(({ name }) => name.toLowerCase()));
  const removed = state.removed.filter(({ name }) => !inPlan.has(name.toLowerCase()));
  for (const change of changes) {
    if (change.kind === "removed") {
      delete marks[change.name];
      const campaign = state.pending.before.find(({ name }) => name === change.name);
      if (campaign && !removed.some(({ name }) => name === campaign.name)) removed.push(campaign);
    } else if (!(change.kind === "updated" && marks[change.name] === "added")) marks[change.name] = change.kind;
  }
  return { ...state, marks, removed, pending: null, order: placed(state.order, campaigns),
    messages: [...state.messages, { id: nextId(state.messages), from: "lead", text: revisionReply(changes), changes }] };
}

const changeIcons = { added: Plus, removed: Minus, updated: MessageSquare } as const;

function Changes({ changes }: { changes: PlanChange[] }) {
  if (!changes.length) return null;
  return <ul className="flow-pc-changes" aria-label="What changed">
    {changes.map((change) => {
      const Icon = changeIcons[change.kind];
      return <li key={`${change.kind}-${change.name}`} data-kind={change.kind}>
        <Icon size={12} strokeWidth={3} aria-hidden="true" /><span className="sr-only">{change.kind}: </span>{change.name}
      </li>;
    })}
  </ul>;
}

function Message({ message }: { message: PlanMessage }) {
  if (message.from === "you") {
    return <li className="flow-pc-msg" data-from="you" data-steer={message.steer || undefined}>
      <div><span className="flow-pc-who">{message.steer ? "You · while revising" : "You"}</span><p>{message.text}</p></div>
    </li>;
  }
  return <li className="flow-pc-msg" data-from="lead">
    <CrewAvatar role="Team lead" size={30} />
    <div><span className="flow-pc-who">Team lead</span><p>{message.text}</p>{message.changes && <Changes changes={message.changes} />}</div>
  </li>;
}

export function PlanChat({ messages, opening, ideas, revising, sending, steering, error, onSend, onSteer, onFold }: {
  messages: PlanMessage[]; opening: string; ideas: string[]; revising: boolean; sending: boolean; steering: boolean; error?: string;
  onSend: (text: string) => void;
  /** Guides the running revision; false when it didn't take, so the text goes back in the box. */
  onSteer: (text: string) => Promise<boolean>;
  onFold: () => void;
}) {
  const [text, setText] = useState("");
  const id = useId();
  const list = useRef<HTMLOListElement>(null);
  const busy = revising || sending;
  // While a revision runs, a message guides it rather than waiting for it to finish.
  const steers = revising && !sending;
  const ready = text.trim().length > 0 && !sending && !steering;
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [messages.length, busy]);
  const submit = () => {
    if (!ready) return;
    const value = text.trim();
    setText("");
    if (steers) void onSteer(value).then((taken) => { if (!taken) setText((current) => current || value); });
    else onSend(value);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  };
  return (
    <aside className="flow-pc" aria-labelledby={`${id}-title`}>
      <div className="flow-pc-head">
        <CrewAvatar role="Team lead" size={42} />
        <div><h2 id={`${id}-title`}>Change the plan</h2><span>Chat with the team lead. The plan updates as you go.</span></div>
        <button type="button" className="flow-pc-fold" aria-label="Minimize the chat" title="Minimize" onClick={onFold}>
          <Minimize2 size={16} strokeWidth={2.4} aria-hidden="true" />
        </button>
      </div>
      <ol ref={list} className="flow-pc-list" aria-live="polite">
        <Message message={{ id: 0, from: "lead", text: opening }} />
        {messages.map((message) => <Message key={message.id} message={message} />)}
        {busy && <li className="flow-pc-msg" data-from="lead" role="status">
          <CrewAvatar role="Team lead" size={30} />
          <div><span className="flow-pc-who">Team lead</span>
            <p className="flow-pc-working"><span className="ds-ring" style={{ "--ring-size": "14px" } as CSSProperties} aria-hidden="true" />
              Revising your plan. It updates here when it’s done. You can keep guiding it.</p></div>
        </li>}
      </ol>
      {error && <p className="ds-problem" role="alert">{error}</p>}
      {ideas.length > 0 && <div className="flow-pc-ideas" aria-label="Ideas">
        {ideas.map((idea) => <Cushion key={idea} type="button" size="sm" className="flow-pc-idea" onClick={() => setText(idea)}>{idea}</Cushion>)}
      </div>}
      <form className="flow-pc-compose" onSubmit={(event) => { event.preventDefault(); submit(); }}>
        <label htmlFor={`${id}-box`} className="sr-only">{steers ? "Guide the revision" : "Message the team lead"}</label>
        <textarea id={`${id}-box`} rows={2} maxLength={3900} value={text} disabled={sending} readOnly={steering} onKeyDown={onKeyDown}
          onChange={(event) => setText(event.target.value)}
          placeholder={sending ? "Sending your change…" : steers ? "Guide the revision while it runs…" : "Message the team lead"} />
        <div className="flow-pc-tools">
          <span>{steers ? "Enter to guide the revision" : "Enter to send"}</span>
          <button type="submit" className={ready ? "ds-cushion flow-pc-send" : "flow-pc-send"} data-tone="navy"
            aria-label={steering ? "Guiding the revision…" : steers ? "Guide the revision" : "Send to the team lead"}
            title={steers ? "Guide the revision" : undefined}
            aria-disabled={!ready || undefined}>
            {sending || steering ? <span className="ds-ring" style={{ "--ring-size": "14px" } as CSSProperties} aria-hidden="true" />
              : <Send size={16} strokeWidth={2.2} aria-hidden="true" />}
          </button>
        </div>
      </form>
    </aside>
  );
}

/** The folded chat: a pill beside the bar with the last reply and how many changes the chat made. */
export function PlanChatDock({ last, count, revising, onOpen }: { last?: string; count: number; revising: boolean; onOpen: () => void }) {
  return (
    <button type="button" className="flow-pc-dock" onClick={onOpen} aria-label="Open the chat to change the plan">
      <CrewAvatar role="Team lead" size={36} />
      <span className="flow-pc-dock-text">
        <span><strong>Change the plan</strong>{count > 0 && <span className="flow-pc-dock-count">{count} {count === 1 ? "change" : "changes"}</span>}</span>
        <span className="flow-pc-dock-last">{revising ? "Revising your plan…" : last ?? "Chat with the team lead"}</span>
      </span>
      <span className="flow-pc-dock-open" aria-hidden="true"><Maximize2 size={14} strokeWidth={2.4} /></span>
    </button>
  );
}
