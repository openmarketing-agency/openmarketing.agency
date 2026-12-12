"use client";

/**
 * Home: the team lead's thread, and beside it the "Getting started" list. Right after the plan is confirmed the thread
 * is the first session: setup, the campaign to start with, the ground rules, the first draft. Steps finished before
 * this visit fold under "Earlier". Once all five are done the list gives way to today. The workspace chat sits under
 * the thread, docked to the bottom of the screen.
 */

import { Renderer } from "@openuidev/react-lang";
import { Check, ChevronDown, ChevronUp } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState, useTransition, type CSSProperties, type ReactNode } from "react";

import { CampaignChatContext, type CampaignChat } from "@/components/campaign-chat-context";
import { ChatBlockContext, type ChatBlockActions, type ChatBlockData } from "@/components/chat-blocks";
import { CrewAvatar, Cushion, mascots } from "@/components/design-system";
import { PlatformMark } from "@/components/native-preview";
import { useNow } from "@/components/use-now";
import { chatLibrary } from "@/lib/chat-library";
import {
  checklist, firstSessionThread, focusCampaign, sessionDone, unconnected,
  type ChecklistItem, type FirstSessionState, type ThreadMessage,
} from "@/lib/first-session";

const second = 1_000;
const minute = 60 * second;
// In the person’s own format, as the rest of the console and the draft cards show times.
const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

/** The heading and the line under it, for where the person is. */
export function homeHeading(session: FirstSessionState | null, items: ChecklistItem[]) {
  if (!session?.confirmed) return { title: "Home", line: "Your campaigns, drafts and agents, in one place." };
  const now = session.finished ? undefined : items.find(({ state }) => state === "now");
  if (!now) {
    const running = session.campaigns.filter(({ state }) => state === "running").length;
    const blocked = session.campaigns.filter((campaign) => campaign.state !== "running" && unconnected(campaign).length).length;
    const total = session.campaigns.length;
    return {
      title: "You’re all set",
      line: blocked ? `${running} ${running === 1 ? "campaign" : "campaigns"} running, ${blocked} waiting for a connection`
        : `${running} of ${total} ${total === 1 ? "campaign" : "campaigns"} running`,
    };
  }
  if (now.key === "rules") return { title: "Getting you started", line: "Step 4 of 5 · your ground rules" };
  if (now.key === "draft") {
    return { title: "Getting you started", line: `Step 5 of 5 · your first draft ${session.draft ? "is ready" : "is on its way"}` };
  }
  return {
    title: "Welcome aboard",
    line: `Your plan${session.brand ? ` for ${session.brand}` : ""} is confirmed. Let’s get your first campaign running.`,
  };
}

/** The messages to fold under "Earlier": those of finished steps, once there is something newer to show. */
export function foldedMessages(messages: ThreadMessage[], items: ChecklistItem[]) {
  const done = new Set(items.flatMap(({ key, state }) => state === "done" ? [key] : []));
  const finished = (message: ThreadMessage) => message.step !== "done" && done.has(message.step);
  const last = messages.findLastIndex((message) => !finished(message));
  return new Set(messages.flatMap((message, index) => finished(message) && index < last ? [message.id] : []));
}

/**
 * What folds under "Earlier" on this visit: what folded when the page loaded and is still finished. A message that was
 * open then, or that came since, stays open until the next visit, so a step just done keeps its done line in view.
 */
export function foldedThisVisit(atLoad: ReadonlySet<string>, now: ReadonlySet<string>) {
  return new Set([...now].filter((id) => atLoad.has(id)));
}

/** What Home waits for while it reads the workspace again on its own. */
export type HomeWait = "setup" | "draft";

/** What Home waits for, if anything: the campaigns being set up, or the first draft once a campaign runs. */
export function homeWait(session: FirstSessionState | null): HomeWait | null {
  if (!session?.confirmed || sessionDone(session)) return null;
  if (session.setup.running) return "setup";
  return !session.draft && !session.approved && focusCampaign(session.campaigns)?.state === "running" ? "draft" : null;
}

/**
 * How long Home waits before it reads the workspace again, or null to stop. Every 15 s while setup runs; every 30 s
 * while the first draft is on its way, and every minute once that has been quiet for five minutes. After half an hour
 * without a change it stops.
 */
export function pollDelay(wait: HomeWait | null, quiet: number): number | null {
  if (!wait || quiet >= 30 * minute) return null;
  if (wait === "setup") return 15 * second;
  return quiet < 5 * minute ? 30 * second : minute;
}

/** The first sentence of a paragraph, for a line read aloud. */
function firstSentence(text: string) {
  return /^.+?[.!?](?=\s|$)/s.exec(text)?.[0] ?? text;
}

/** One short line for a screen reader when messages show up in the thread during a visit; empty when none did. */
export function newMessagesLine(added: ThreadMessage[]) {
  const [first] = added;
  if (!first) return "";
  if (added.length === 1) return `${first.from.name}: ${firstSentence(first.paragraphs[0] ?? "") || "new message."}`;
  const one = added.every(({ from }) => from.name === first.from.name);
  return `${one ? `${first.from.name}: ` : ""}${added.length} new messages.`;
}

/** What the page knew when the visit began: each message by ID, and those folded then. */
type Visit = { seen: ReadonlySet<string>; folded: ReadonlySet<string> };

function visitOf(messages: ThreadMessage[], items: ChecklistItem[]): Visit {
  return { seen: new Set(messages.map(({ id }) => id)), folded: foldedMessages(messages, items) };
}

/**
 * Reads the workspace again while Home waits for something, and only while the tab shows. The quiet time counts from
 * the last change, or from the person's return to the tab; back after a read was due, Home reads at once.
 */
function usePolling(wait: HomeWait | null, change: string, refresh: () => void) {
  useEffect(() => {
    if (!wait) return;
    // A new `change` starts this again, so the quiet time and the last read count from now.
    let since = Date.now();
    let read = since;
    let timer: number | undefined;
    const plan = () => {
      window.clearTimeout(timer);
      if (document.hidden) return;
      const delay = pollDelay(wait, Date.now() - since);
      if (delay === null) return;
      timer = window.setTimeout(() => {
        read = Date.now();
        refresh();
        plan();
      }, Math.max(0, read + delay - Date.now()));
    };
    const shown = () => {
      if (!document.hidden) since = Date.now();
      plan();
    };
    document.addEventListener("visibilitychange", shown);
    plan();
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", shown);
    };
  }, [wait, change, refresh]);
}

export function HomeView({ session: read, error, actions, chat }: {
  /** The session just read; null when that read failed. */
  session: FirstSessionState | null;
  /** Why the read failed, in the server's own words, for "Technical details". */
  error?: string;
  actions: ChatBlockActions;
  /** The workspace chat, rendered on the server. */
  chat: ReactNode;
}) {
  const router = useRouter();
  const [, startRefresh] = useTransition();
  const [retrying, startRetry] = useTransition();
  const refresh = useCallback(() => startRefresh(() => router.refresh()), [router]);
  // A read that fails leaves the last good session on screen, with any form half filled in it; the banner says so.
  const [kept, setKept] = useState(read);
  if (read && read !== kept) setKept(read);
  const session = read ?? kept;

  const data = useMemo<ChatBlockData | null>(() => session && { session, actions, refresh }, [session, actions, refresh]);
  const items = useMemo(() => session ? checklist(session) : [], [session]);
  const messages = useMemo(() => session ? firstSessionThread(session) : [], [session]);
  const change = useMemo(() => JSON.stringify(session), [session]);
  usePolling(homeWait(session), change, refresh);

  // The visit starts with the first session read: what shows then isn't news, and only what folds then may fold.
  const [visit, setVisit] = useState(() => session && visitOf(messages, items));
  const [heard, setHeard] = useState("");
  if (session && !visit) setVisit(visitOf(messages, items));
  const added = visit ? messages.filter(({ id }) => !visit.seen.has(id)) : [];
  if (visit && added.length) {
    setVisit({ ...visit, seen: new Set([...visit.seen, ...added.map(({ id }) => id)]) });
    setHeard(newMessagesLine(added));
  }
  const folded = useMemo(() => visit ? foldedThisVisit(visit.folded, foldedMessages(messages, items)) : new Set<string>(),
    [visit, messages, items]);
  const [showEarlier, setShowEarlier] = useState(false);

  const heading = homeHeading(session, items);
  const complete = session !== null && sessionDone(session);
  const starting = Boolean(session?.confirmed) && !complete;
  const panel = useMemo<CampaignChat>(() => ({
    // One conversation: the chat goes on under the team lead's messages, as the team lead, with no card of its own.
    crew: ["Team lead"], expanded: false, toggleExpanded: () => {}, fixed: true, page: true, agentName: "Team lead",
    heading: "Chat with your team lead",
    placeholder: session?.confirmed && !complete ? "Ask anything, or tell me what to change" : "Ask about results, or tell the team what to change",
  }), [session, complete]);

  return (
    <div className="hm">
      <div className="hm-main">
        <header className="hm-head">
          {/* eslint-disable-next-line @next/next/no-img-element -- the mascot from public/ */}
          <img className="hm-mascot ds-bob" src={mascots.boat.src ?? undefined} alt="" aria-hidden="true" />
          <div><h1>{heading.title}</h1><p>{heading.line}</p></div>
        </header>
        {error && <Unreachable error={error} retrying={retrying} retry={() => startRetry(() => router.refresh())} />}
        {starting && <StartLine items={items} />}
        {messages.length > 0 && (
          <ChatBlockContext.Provider value={data}>
            <section className="hm-thread" aria-label="Team lead">
              {folded.size > 0 && (
                <button type="button" className="hm-earlier" aria-expanded={showEarlier} onClick={() => setShowEarlier(!showEarlier)}>
                  <ChevronUp size={13} strokeWidth={2.6} aria-hidden="true" data-open={showEarlier || undefined} />
                  {showEarlier ? "Hide earlier messages" : `Earlier · ${folded.size} ${folded.size === 1 ? "message" : "messages"}`}
                </button>
              )}
              {messages.filter(({ id }) => showEarlier || !folded.has(id)).map((message) => <Message key={message.id} message={message} />)}
            </section>
          </ChatBlockContext.Provider>
        )}
        {/* New messages are read out here in one line, so a refresh or "Earlier" doesn't read the whole thread. */}
        <p className="sr-only" role="status">{heard}</p>
        <CampaignChatContext.Provider value={panel}>{chat}</CampaignChatContext.Provider>
      </div>
      {session?.confirmed && (
        <aside className="hm-side" aria-label={complete ? "Today" : "Getting started"}>
          {starting && <GettingStarted items={items} />}
          {complete && <Today session={session} />}
          {starting && (
            <section className="hm-card">
              <h2 className="ds-eyebrow">How this works</h2>
              <p>Your agents prepare everything. You approve what goes out, here or on the Approvals page. To change the plan, just say so in the chat.</p>
            </section>
          )}
        </aside>
      )}
    </div>
  );
}

/** The workspace couldn't be read: the plain line and Try again, with the server's own words folded away. */
function Unreachable({ error, retrying, retry }: { error: string; retrying: boolean; retry: () => void }) {
  return (
    <div className="ds-warn hm-alert">
      <span role="alert">Couldn’t reach your workspace just now.</span>
      <Cushion type="button" size="xs" tone="white" disabled={retrying} onClick={retry}>{retrying ? "Trying…" : "Try again"}</Cushion>
      <details className="ds-tech">
        <summary>Technical details<ChevronDown size={14} strokeWidth={2.6} aria-hidden="true" /></summary>
        <pre>{error}</pre>
      </details>
    </div>
  );
}

/** "Getting started" in one line, for a narrow screen, where the list itself falls below the thread and the chat. */
function StartLine({ items }: { items: ChecklistItem[] }) {
  const done = items.filter(({ state }) => state === "done").length;
  const next = items.find(({ state }) => state === "now");
  const running = items.find(({ state }) => state === "running");
  const step = next ? ` · Next: ${next.label}` : running ? ` · ${running.label}` : "";
  return (
    <a className="hm-start-line" href="#hm-start">
      <span>{`Getting started · ${done} of ${items.length}${step}`}</span>
      <ChevronDown size={15} strokeWidth={2.6} aria-hidden="true" />
    </a>
  );
}

function Message({ message }: { message: ThreadMessage }) {
  return (
    <article className="hm-msg">
      <CrewAvatar role={message.from.role} size={40} title="" className="hm-msg-face" />
      <div className="hm-msg-body">
        <b className="hm-msg-from">{message.from.name}</b>
        {message.paragraphs.map((paragraph, index) => <p key={index}>{paragraph}</p>)}
        {message.program && <Renderer response={message.program} library={chatLibrary} isStreaming={false} publishObservability={false} />}
      </div>
    </article>
  );
}

function GettingStarted({ items }: { items: ChecklistItem[] }) {
  const done = items.filter(({ state }) => state === "done").length;
  return (
    <section className="hm-card" aria-labelledby="hm-start">
      <h2 className="ds-eyebrow" id="hm-start">Getting started<span>{done} of {items.length}</span></h2>
      <div className="hm-bar" role="progressbar" aria-valuemin={0} aria-valuemax={items.length} aria-valuenow={done}
        aria-label="Getting started"><i style={{ "--hm-done": `${(done / items.length) * 100}%` } as CSSProperties} /></div>
      <ol className="hm-steps">
        {items.map((item, index) => (
          <li key={item.key} data-state={item.state} aria-current={item.state === "now" ? "step" : undefined}>
            {/* Running, the whole circle turns. */}
            {item.state === "running" ? <i aria-hidden="true" className="ds-ring" style={{ "--ring-size": "26px" } as CSSProperties} />
              : <i aria-hidden="true">{item.state === "done" ? <Check size={13} strokeWidth={3} /> : index + 1}</i>}
            <span>{item.label}{item.detail && <small>{item.detail}</small>}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** After the first session: what goes out today, and what waits for the person. */
function Today({ session }: { session: FirstSessionState }) {
  const now = useNow();
  const today = now === null ? [] : session.today.filter(({ at }) => at && new Date(at).toDateString() === new Date(now).toDateString());
  return (
    <>
      <p className="hm-complete"><Check size={16} strokeWidth={2.8} aria-hidden="true" />Setup complete<small>5 of 5</small></p>
      <section className="hm-card" aria-labelledby="hm-today">
        <h2 className="ds-eyebrow" id="hm-today">Going out today<Link href="/calendar">Calendar</Link></h2>
        {today.length ? (
          <ul className="hm-today">
            {today.map((item) => (
              <li key={item.id}>
                <time dateTime={item.at ?? undefined}>{item.at ? clock.format(new Date(item.at)) : ""}</time>
                <PlatformMark platform={item.platform} size={16} />
                <span>{item.title}</span>
              </li>
            ))}
          </ul>
        ) : <p>{now === null ? "" : "Nothing goes out today."}</p>}
      </section>
      <section className="hm-card" aria-labelledby="hm-waiting">
        <h2 className="ds-eyebrow" id="hm-waiting">Waiting for you</h2>
        <p>{session.waiting ? `${session.waiting} ${session.waiting === 1 ? "draft waits" : "drafts wait"} for your OK.` : "Nothing waits for you."}</p>
        {session.waiting > 0 && <Cushion asChild size="sm" tone="white"><Link href="/approvals">Open Approvals</Link></Cushion>}
      </section>
    </>
  );
}
