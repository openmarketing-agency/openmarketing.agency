/**
 * A campaign's Overview: what needs the reviewer (tools to connect, then one deck of blocked tasks, held publications,
 * directory-listing details and drafts to approve or reword) above a timeline of the agents' recent work, whose
 * sessions open as a trace. Blocked tasks and stuck publications lead the deck on red tabs. With nothing waiting, it
 * shows the first run's steps while the campaign is new, and otherwise what went out today and what comes next.
 */

"use client";

import { useActionState, useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Check, ChevronDown, ChevronLeft, ChevronRight, Clock, Pencil, Send, TriangleAlert } from "lucide-react";

import type { answerBlockedTask, operateTask } from "@/app/actions/tasks";
import type { updateCampaignPublicationAction } from "@/app/actions/workspace";
import { CrewAvatar, Cushion, objects } from "@/components/design-system";
import { CampaignChatContext, type ChatAbout } from "@/components/campaign-chat-context";
import { RunView } from "@/components/campaign-run-view";
import { ToolSyncFailed } from "@/components/campaign-tool-sync";
import { NativePreview, PlatformMark } from "@/components/native-preview";
import { PublicationEditor } from "@/components/publication-editor";
import { useCampaignFeed } from "@/components/use-campaign-feed";
import {
  activityDays, comingUp, draftLabels, goesOutAt, justStarted, listingAsk, publicationIssues, waitedFor, waitingForYou, wentOutToday,
  type ActivityRow, type CampaignBlocker, type ListingAsk, type PublicationIssue, type ScheduledRun,
} from "@/lib/campaign-overview";
import { approvalPath, approvalsPath, campaignPath, campaignTasksPath, taskPath } from "@/lib/console-links";
import { taskTally } from "@/lib/campaign-task-groups";
import { agentRole } from "@/lib/onboarding-progress";
import { platformName } from "@/lib/publication-labels";
import { maxTaskComment } from "@/lib/tasks";
import { useCampaignToolsContext, type CampaignToolsState } from "@/lib/use-campaign-tools-state";
import type { CampaignPublication } from "@/lib/server/agent-publications";
import type { CampaignKanbanStatus } from "@/lib/server/agent-workspace";
import type { CampaignActivityIndex } from "@/lib/server/campaign-activity";
import type { CampaignProgressSnapshot } from "@/lib/server/campaign-progress";

type UpdatePublication = typeof updateCampaignPublicationAction;
/** The Tasks page's own actions, passed in so this client component never loads the server modules. */
export type TaskActions = { answer: typeof answerBlockedTask; operate: typeof operateTask };

/** The person's answer when they try a stopped task again without saying what to change. */
const retryNote = "Try again from where the last run stopped.";

const noCrew: string[] = [];
const noRuns: ScheduledRun[] = [];
type ActivityFeed = ReturnType<typeof useCampaignFeed<CampaignActivityIndex>>;

/** What "Ask for changes" tells the agents about a draft: which one, and its words as the reviewer sees them. */
export function draftAbout(item: CampaignPublication, key: number): ChatAbout {
  const { title } = draftLabels(item);
  const text = item.content.text.length > 4000 ? item.content.text.slice(0, 4000) + "…" : item.content.text;
  return { key, label: title, prefix: `[About the draft "${title}" waiting for my approval in this campaign `
    + `(publication ${item.id}, revision ${item.revision}). It reads:\n${text}\nWhat should change:]` };
}

export function CampaignOverviewPanel({ campaignId, publications, publicationsError, missingTools, connectHref, agents, update, blockers, taskCounts, tasks, chat, crew = noCrew, askDraft, running = false, approves = true }: {
  campaignId: string;
  /** The campaign runs now, so a new one shows its first run's steps. */
  running?: boolean;
  /** Drafts wait for the reviewer's approval, rather than going out as the agents write them. */
  approves?: boolean;
  publications: CampaignPublication[];
  publicationsError?: string;
  /** Tools the campaign uses that aren't connected. */
  missingTools: { id: string; name: string }[];
  /** Where Connect goes: the connect step before the campaign runs, its Setup tab once it does. */
  connectHref?: string;
  agents: Record<string, string>;
  update: UpdatePublication;
  /** The blocked tasks on the campaign's board, and how many more there are than shown. */
  blockers: { items: CampaignBlocker[]; more: number; error?: string };
  /** How many tasks the board holds in each status, for the tally of done, in progress and to do. */
  taskCounts?: CampaignKanbanStatus;
  tasks: TaskActions;
  /** The campaign's chat, held beside what needs the reviewer as "Ask the agents". */
  chat?: ReactNode;
  /** The campaign's agents by role label, the lead first, for the chat's faces. */
  crew?: string[];
  /** A draft another page asked about ("Ask for changes" in Approvals): the chat opens on it. */
  askDraft?: string;
}) {
  const [trace, setTrace] = useState<ActivityRow>();
  const [expanded, setExpanded] = useState(false);
  // What the reviewer's last answer to a blocked task did; it stays after the task leaves the deck.
  const [unblocked, setUnblocked] = useState<{ role: string; heading: string; text: string }>();
  const [about, setAbout] = useState<ChatAbout | undefined>(() => {
    const asked = chat && askDraft ? publications.find(({ id, status }) => id === askDraft && status === "pending_approval") : undefined;
    return asked && draftAbout(asked, 1);
  });
  const chatRef = useRef<HTMLElement>(null);
  // Arriving to ask about a draft puts the person straight in the chat's box, the draft already named.
  const arrivedAsking = useRef(Boolean(about));
  useEffect(() => {
    if (!arrivedAsking.current) return;
    arrivedAsking.current = false;
    chatRef.current?.scrollIntoView({ block: "center" });
    const timer = window.setTimeout(() => chatRef.current?.querySelector("textarea")?.focus({ preventScroll: true }), 120);
    return () => window.clearTimeout(timer);
  }, []);
  const waiting = waitingForYou(publications);
  // The campaign's live tools state, once its page has checked; the page's own check until then.
  const tools = useCampaignToolsContext();
  const missing = tools?.status.data ? tools.missing.map(({ id, name }) => ({ id, name })) : missingTools;
  const ask = listingAsk(publications);
  const issues = publicationIssues(publications);
  // Blocked tasks and held publications wait on the reviewer like drafts do, so they share one section and count.
  const held = blockers.items.length + blockers.more + issues.length;
  const waitingCount = held + waiting.length + (ask ? 1 : 0);
  // One read of the agents' work feeds the timeline and the first run's steps; it rests while a trace or the chat fills the page.
  const activity = useCampaignFeed<CampaignActivityIndex>(`/api/campaigns/${encodeURIComponent(campaignId)}/activity?offset=0&sessions=1`, 0, !trace && !expanded);
  const connected = (tools?.status.data?.integrations ?? [])
    .filter(({ id }) => !tools?.missing.some((tool) => tool.id === id)).map(({ name }) => name);
  const panel = useMemo(() => ({ crew, expanded, about, toggleExpanded: () => setExpanded((open) => !open) }), [crew, expanded, about]);
  const askAbout = chat ? (item: CampaignPublication) => {
    setAbout((previous) => draftAbout(item, (previous?.key ?? 0) + 1));
    chatRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    // The chip and placeholder render first; then the person types what should change.
    window.setTimeout(() => chatRef.current?.querySelector("textarea")?.focus({ preventScroll: true }), 60);
  } : undefined;

  const main = trace ? <Trace row={trace} campaignId={campaignId} onBack={() => setTrace(undefined)} /> : (
    <div className="cmp-overview">
      {missing.length > 0 && <ToolsAlert href={connectHref ?? `/campaigns/${campaignId}/connect`} tools={missing}
        held={tools?.notice?.kind === "waiting" ? tools : undefined} />}
      <ToolSyncFailed />
      <section className="cmp-waiting" aria-labelledby="cmp-waiting-h">
        <div className="cmp-section-head">
          {/* Decorative objects from public/; next/image would add nothing here. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={objects.boat.src ?? undefined} alt="" aria-hidden="true" className="cmp-head-art" style={{ height: 36 }} />
          <h2 id="cmp-waiting-h" className="cmp-h2">Waiting for you</h2>
          {waitingCount > 0 && <span className="cmp-count">{waitingCount}</span>}
          {held > 0 && <Link className="cmp-link" href={approvalsPath(campaignId)}>Open in Approvals</Link>}
        </div>
        {publicationsError && <p className="cmp-problem" role="alert">{publicationsError}</p>}
        {blockers.error && <p className="cmp-problem" role="alert">{blockers.error}</p>}
        {unblocked && (
          <section className="cmp-dcard cmp-dq" data-done="" role="status">
            <span className="cmp-dq-face" aria-hidden="true"><CrewAvatar role={unblocked.role} size={44} /></span>
            <div className="cmp-dq-copy"><strong>{unblocked.heading}</strong><span>{unblocked.text}</span></div>
            <Cushion type="button" tone="white" size="control" onClick={() => setUnblocked(undefined)}>Dismiss</Cushion>
          </section>
        )}
        {blockers.items.length > 0 || issues.length > 0 || waiting.length > 0 || ask
          ? <WaitingDeck key={[...issues.map(({ id }) => id), ...(ask?.listings.map(({ id, revision }) => `${id}:${revision}`) ?? []),
            ...waiting.map(({ id }) => id)].join()} campaignId={campaignId} blockers={blockers.items} issues={issues} ask={ask}
            items={waiting} agents={agents} update={update} tasks={tasks} onAsk={askAbout} onUnblocked={setUnblocked} />
          : !publicationsError && !blockers.error && !unblocked && <NothingWaiting campaignId={campaignId} publications={publications} agents={agents}
            activity={activity} running={running} approves={approves} connected={connected} />}
        {blockers.more > 0 && <p className="cmp-note">{blockers.more} more {blockers.more === 1 ? "task needs" : "tasks need"} your answer on the board.</p>}
      </section>
      {taskCounts?.state === "ready" && <TaskTally campaignId={campaignId} counts={taskCounts.counts} />}
      {!chat && <Activities campaignId={campaignId} agents={agents} state={activity} onOpen={setTrace} />}
    </div>
  );
  if (!chat) return main;
  // The chat keeps its place in the tree whatever the main column shows, so a conversation is never reset.
  return (
    <div className="cmp-overview">
      <div className="cmp-ovg" data-trace={trace ? "" : undefined} data-expanded={expanded ? "" : undefined}>
        <div className="cmp-ovg-main">{main}</div>
        <aside ref={chatRef} id="ask-the-agents" className="cmp-chat" aria-label="Ask the agents">
          <CampaignChatContext.Provider value={panel}>{chat}</CampaignChatContext.Provider>
        </aside>
      </div>
      {!trace && !expanded && <Activities campaignId={campaignId} agents={agents} state={activity} onOpen={setTrace} />}
    </div>
  );
}

/** Tools that aren't connected. `held`: saved tool changes wait for them, and can sync now instead. */
function ToolsAlert({ href, tools, held }: { href: string; tools: { id: string; name: string }[]; held?: CampaignToolsState }) {
  const names = tools.length === 1 ? tools[0].name : `${tools.length} tools`;
  return (
    <section className="cmp-alert" role="alert">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className="ds-wake" src={objects.lifebuoy.src ?? undefined} alt="" aria-hidden="true" />
      <div>
        <strong>{tools.length === 1 ? `${names} isn’t connected` : `${names} aren’t connected`}</strong>
        <span>{tools.length === 1 ? "Connect it, or remove it from the campaign, to start or resume."
          : `${tools.map(({ name }) => name).join(", ")}. Connect them, or remove them from the campaign, to start or resume.`}</span>
        {held && <span className="cmp-alert-held">
          Your saved tool changes sync once {tools.length === 1 ? "it’s" : "they’re"} connected.{" "}
          <button type="button" className="ds-quiet-link" disabled={held.applying} onClick={held.syncNow}>Sync now</button>
        </span>}
      </div>
      <Cushion asChild tone="navy" className="cmp-alert-go"><Link href={href}>Connect</Link></Cushion>
    </section>
  );
}

/**
 * Brand details the directory listings asked for, as a card in the deck. Answers go to every listing that asked, and
 * each is queued again. Later moves on to the next card; the details stay asked until they're sent.
 */
function ListingCard({ campaignId, ask, update, pager, onLater }: {
  campaignId: string; ask: ListingAsk; update: UpdatePublication; pager: ReactNode; onLater?: () => void;
}) {
  const router = useRouter();
  const prefix = useId();
  const [state, setState] = useState<"open" | "sending" | "sent">("open");
  const [error, setError] = useState("");
  const count = ask.questions.length;
  const [first] = ask.listings;
  const single = ask.listings.length === 1;

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const answers = new Map(ask.questions.map((question, index) => [question, String(form.get(`answer-${index}`) ?? "").trim()]));
    if ([...answers.values()].some((answer) => !answer)) {
      setError("Answer every question.");
      return;
    }
    setState("sending");
    setError("");
    for (const listing of ask.listings) {
      const body = new FormData();
      body.set("operation", "answer");
      body.set("revision", String(listing.revision));
      for (const question of listing.questions) {
        body.append("question", question);
        body.append("answer", answers.get(question) ?? "");
      }
      const result = await update(campaignId, listing.id, {}, body).catch(() => ({ error: "Couldn’t send the answers. Try again." }));
      if (result.error) {
        setError(result.error);
        setState("open");
        return;
      }
    }
    setState("sent");
    router.refresh();
  }

  if (state === "sent") {
    return (
      <section className="cmp-dcard cmp-dq" data-done="" role="status">
        <span className="cmp-dq-face" aria-hidden="true"><CrewAvatar role="publisher" size={44} /></span>
        <div className="cmp-dq-copy">
          <strong>Thanks. Publisher is submitting the listings again.</strong>
          <span>Each listing’s progress shows in Approvals.</span>
        </div>
      </section>
    );
  }
  return (
    <form className="cmp-dcard cmp-dq" aria-labelledby={`${prefix}-h`} onSubmit={send}>
      <div className="cmp-dcard-head">
        <PlatformMark platform={first.platform} size={18} />
        <strong id={`${prefix}-h`}>{single ? `List on ${platformName(first.platform)}` : `List on ${ask.listings.length} directories`}</strong>
        <span className="cmp-dq-count">{count} {count === 1 ? "detail" : "details"} needed</span>
        {pager}
      </div>
      <div className="cmp-dq-head">
        <span className="cmp-dq-face" aria-hidden="true"><CrewAvatar role="publisher" size={40} /></span>
        <p className="cmp-dq-copy"><span>{ask.message}</span></p>
      </div>
      {ask.directories.length > 1 && (
        <ul className="cmp-dq-dirs" aria-label="Directories">
          {ask.directories.map(({ id, name, state: where }) => (
            <li key={id} className="cmp-dq-dir" data-state={where}>{name}<em>{directoryStates[where]}</em></li>
          ))}
        </ul>
      )}
      <div className="cmp-dq-grid">
        {ask.questions.map((question, index) => (
          <div key={question} className="cmp-dq-field">
            <label htmlFor={`${prefix}-${index}`}>{question}<span className="cmp-dq-tag">Needed</span></label>
            <input id={`${prefix}-${index}`} name={`answer-${index}`} className="cmp-dq-input" required maxLength={1000}
              disabled={state === "sending"} />
          </div>
        ))}
      </div>
      {error && <p className="cmp-dq-error" role="alert"><TriangleAlert size={15} aria-hidden="true" /><span>{error}</span></p>}
      <div className="cmp-dq-actions">
        <Cushion type="submit" tone="navy" className="cmp-act" disabled={state === "sending"}>
          <Send size={15} strokeWidth={2.4} aria-hidden="true" />{state === "sending" ? "Sending…" : "Send to Publisher"}
        </Cushion>
        {onLater && <Cushion type="button" tone="white" className="cmp-act" onClick={onLater} disabled={state === "sending"}>Later</Cushion>}
        <span>Saved for the campaign’s other listings too.</span>
      </div>
    </form>
  );
}

const directoryStates = { done: "Listed", you: "Needs you", queued: "Queued", failed: "Failed" } as const;

/**
 * The deck's cards, in the order they hold someone up: blocked tasks and stuck publications first, on red tabs; then
 * the listings' details, since Publisher waits on them; then listings to check and the drafts, oldest first.
 */
type DeckCard =
  | { id: string; kind: "task"; blocker: CampaignBlocker }
  | { id: string; kind: "issue"; issue: PublicationIssue }
  | { id: string; kind: "listing"; ask: ListingAsk }
  | { id: string; kind: "draft"; item: CampaignPublication };
const listingCard = "listing-details";
/** With more cards than this, a tab that isn't red shows only its mark, so the row stays one line. */
const namedTabs = 4;

/** Who a blocked task waits with: the agent's name and role, the team lead when it has none. */
function blockedBy({ assignee }: CampaignBlocker, agents: Record<string, string>) {
  const role = assignee ? agentRole(assignee) : "Team lead";
  return { role, who: (assignee && agents[assignee]) || role };
}

/** What waits for the reviewer as a deck: one tab per card, the chosen one open. */
function WaitingDeck({ campaignId, blockers, issues, ask, items, agents, update, tasks, onAsk, onUnblocked }: {
  campaignId: string; blockers: CampaignBlocker[]; issues: PublicationIssue[]; ask?: ListingAsk; items: CampaignPublication[];
  agents: Record<string, string>; update: UpdatePublication; tasks: TaskActions; onAsk?: (item: CampaignPublication) => void;
  onUnblocked: (note: { role: string; heading: string; text: string }) => void;
}) {
  // Answered tasks leave the deck at once; the page's refresh then drops them for good.
  const [answered, setAnswered] = useState<string[]>([]);
  const cards: DeckCard[] = [
    ...blockers.map((blocker): DeckCard => ({ id: `task:${blocker.board}/${blocker.id}`, kind: "task", blocker })),
    ...issues.filter(({ stuck }) => stuck).map((issue): DeckCard => ({ id: `issue:${issue.id}`, kind: "issue", issue })),
    ...(ask ? [{ id: listingCard, kind: "listing" as const, ask }] : []),
    ...issues.filter(({ stuck }) => !stuck).map((issue): DeckCard => ({ id: `issue:${issue.id}`, kind: "issue", issue })),
    ...items.map((item): DeckCard => ({ id: item.id, kind: "draft", item })),
  ].filter(({ id }) => !answered.includes(id));
  const [selected, setSelected] = useState(cards[0]?.id);
  if (!cards.length) return null;
  const index = Math.max(0, cards.findIndex(({ id }) => id === selected));
  const current = cards[index];
  const left = cards.length - index - 1;
  const next = () => setSelected(cards[index + 1]?.id ?? cards[0].id);
  const pager = <DeckPager position={index + 1} total={cards.length} onMove={(step) => setSelected(cards[index + step]?.id ?? current.id)} />;
  return (
    <div className="cmp-deck">
      <div className="cmp-ftabs" role="tablist" aria-label="Waiting for you">
        {cards.map((card) => {
          const { mark, label, blocked } = deckTab(card, agents);
          const named = blocked || cards.length <= namedTabs;
          return (
            <button key={card.id} type="button" role="tab" aria-selected={card.id === current.id} className="cmp-ftab"
              data-selected={card.id === current.id || undefined} data-blocked={blocked || undefined} data-icon={named ? undefined : ""}
              aria-label={named ? undefined : label} title={label} onClick={() => setSelected(card.id)}>
              {mark}{named && <span>{label}</span>}
            </button>
          );
        })}
      </div>
      {left > 1 && <span aria-hidden="true" className="cmp-dlayer" data-depth="2" />}
      {left > 0 && <span aria-hidden="true" className="cmp-dlayer" data-depth="1" />}
      {current.kind === "task"
        ? <BlockerCard key={current.id} blocker={current.blocker} {...blockedBy(current.blocker, agents)} tasks={tasks} pager={pager}
          onAnswered={(note) => {
            setSelected(cards[index + 1]?.id ?? cards[0].id);
            setAnswered((done) => [...done, current.id]);
            onUnblocked(note);
          }} />
        : current.kind === "issue"
          ? <IssueCard key={current.id} campaignId={campaignId} issue={current.issue} pager={pager} />
          : current.kind === "listing"
            ? <ListingCard key={current.id} campaignId={campaignId} ask={current.ask} update={update} pager={pager}
              onLater={cards.length > 1 ? next : undefined} />
            : <DraftCard key={current.id} campaignId={campaignId} item={current.item} pager={pager}
              update={update} onAsk={onAsk} onDone={next} />}
    </div>
  );
}

/** A card's tab: its mark and a short name, and whether it holds something up. */
function deckTab(card: DeckCard, agents: Record<string, string>): { mark: ReactNode; label: string; blocked: boolean } {
  switch (card.kind) {
    case "task": {
      const { role, who } = blockedBy(card.blocker, agents);
      return { mark: <CrewAvatar role={role} size={18} title={who} />, label: card.blocker.title, blocked: true };
    }
    case "issue":
      return { mark: <PlatformMark platform={card.issue.platform} size={15} />, label: platformName(card.issue.platform), blocked: card.issue.stuck };
    case "listing": {
      const { platform } = card.ask.listings[0];
      return { mark: <PlatformMark platform={platform} size={15} />, label: card.ask.listings.length === 1 ? platformName(platform) : "Listings", blocked: false };
    }
    case "draft":
      return { mark: <PlatformMark platform={card.item.platform} size={15} />, label: draftLabels(card.item).tab, blocked: false };
  }
}

/** "‹ 2 of 5 ›" in a card's head: which card this is, and a step to the one before or after. */
function DeckPager({ position, total, onMove }: { position: number; total: number; onMove: (step: -1 | 1) => void }) {
  return (
    <span className="cmp-pager">
      <button type="button" aria-label="Previous" disabled={position <= 1} onClick={() => onMove(-1)}>
        <ChevronLeft size={14} strokeWidth={2.6} aria-hidden="true" /></button>
      <span>{position} of {total}</span>
      <button type="button" aria-label="Next" disabled={position >= total} onClick={() => onMove(1)}>
        <ChevronRight size={14} strokeWidth={2.6} aria-hidden="true" /></button>
    </span>
  );
}

/**
 * A task that stopped until the reviewer answers: the agent's question and why, the answers it offered as cards, and a
 * line for anything else. An answer is recorded and the task continues in one step, so a refused one leaves no stray reply.
 */
function BlockerCard({ blocker, who, role, tasks, pager, onAnswered }: {
  blocker: CampaignBlocker; who: string; role: string; tasks: TaskActions; pager: ReactNode;
  onAnswered: (note: { role: string; heading: string; text: string }) => void;
}) {
  const router = useRouter();
  const prefix = useId();
  const [busy, setBusy] = useState<string>();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const { board, id, title, assignee, summary, stopped, reason, latest, technical, block } = blocker;
  const options = block?.options ?? [];
  const since = block?.at ? waitedFor(block.at) : "";

  async function settle(key: string, send: () => Promise<{ error?: string; message?: string }>, done: string, heading = "Unblocked") {
    setBusy(key);
    setError("");
    const result = await send().catch(() => ({ error: "Couldn’t reach OMA. Try again.", message: undefined }));
    setBusy(undefined);
    if (result.error) return setError(result.error);
    onAnswered({ role, heading, text: `${title}: ${result.message ?? done}` });
    router.refresh();
  }
  const answer = (key: string, choice: { option: number } | { body: string }) => settle(key, async () => block
    ? tasks.answer(board, id, block.event, choice) : { error: "Refresh the page, then answer this task." }, "Sent. The task continues.");

  const tech = [`Task: ${id}`, `Board: ${board}`, ...(assignee ? [`Agent: ${assignee}`] : []),
    ...(block?.at ? [`Blocked since: ${new Date(block.at * 1000).toISOString().replace("T", " ").slice(0, 16)} UTC`] : []),
    ...(reason && reason !== summary ? ["", stopped ? "Last error:" : "Reason:", reason] : []),
    ...(technical ? ["", "Latest comment:", technical] : [])].join("\n");
  return (
    <article className="cmp-dcard" aria-labelledby={`${prefix}-h`}>
      <div className="cmp-dcard-head">
        <CrewAvatar role={role} size={22} title={who} />
        <strong>{who}</strong>
        <span>{stopped ? "paused by OMA" : since ? `stuck ${since}` : "blocked"}</span>
        {pager}
      </div>
      <div className="cmp-bq">
        <h3 id={`${prefix}-h`} className="cmp-bq-h">{title}</h3>
        <p className="cmp-bq-p" data-open={open || undefined}>{summary}</p>
        {latest && <p className="cmp-bq-latest" data-open={open || undefined}><strong>Latest</strong> {latest}</p>}
        {(summary.length > 220 || (latest?.length ?? 0) > 120) && <button type="button" className="cmp-bq-more" onClick={() => setOpen(!open)}>
          {open ? "Show less" : "Show all"}</button>}
        {stopped && <div className="cmp-dcard-actions">
          <span className="cmp-dcard-buttons">
            <Cushion type="button" tone="navy" className="cmp-act" disabled={Boolean(busy)} onClick={() => void answer("retry", { body: retryNote })}>
              {busy === "retry" ? "Starting…" : "Try again"}</Cushion>
            <Cushion type="button" tone="white" className="cmp-act" disabled={Boolean(busy)}
              onClick={() => void settle("close", () => tasks.operate(board, id, "archive"), "Task archived.", "Closed")}>
              {busy === "close" ? "Closing…" : "Close task"}</Cushion>
          </span>
        </div>}
        {options.length > 0 && <div className="cmp-bq-c" role="group" aria-label="Answers the task offers">
          {options.map((option, index) => (
            <button key={option} type="button" className="cmp-bq-o" disabled={Boolean(busy)} onClick={() => void answer(`option-${index}`, { option: index })}>
              <span className="cmp-bq-i" aria-hidden="true">{String.fromCharCode(65 + index)}</span>
              <strong>{option}</strong>
              <em>{busy === `option-${index}` ? "Sending…" : "Choose →"}</em>
            </button>
          ))}
        </div>}
        <form className="cmp-bq-ask" onSubmit={(event) => {
          event.preventDefault();
          const reply = String(new FormData(event.currentTarget).get("reply") ?? "").trim();
          if (!reply) return setError("Write a reply first.");
          void answer("reply", { body: reply });
        }}>
          <input name="reply" maxLength={maxTaskComment} disabled={Boolean(busy)} autoComplete="off"
            aria-label={stopped ? `Or tell ${who} what to change` : options.length ? `Or tell ${who} something else` : `Reply to ${who}`}
            placeholder={stopped ? `Or tell ${who} what to change, then try again` : options.length ? `Or tell ${who} something else`
              : `Reply to ${who}: answer, or say what to do instead`} />
          <button type="submit" className="cmp-bq-send" disabled={Boolean(busy)} aria-label={busy === "reply" ? "Sending…" : "Send and continue"}>
            <Send size={16} strokeWidth={2.4} aria-hidden="true" /></button>
        </form>
        {error && <p className="cmp-problem" role="alert">{error}</p>}
        <div className="cmp-bq-foot">
          <details className="cmp-bq-tech"><summary>Technical details<ChevronDown size={14} strokeWidth={2.6} aria-hidden="true" /></summary><pre>{tech}</pre></details>
          <Link className="cmp-link" href={taskPath(board, id)}>Open task</Link>
        </div>
      </div>
    </article>
  );
}

/** A publication held on the reviewer, done on its own page: a password, a step in the publisher's browser, a failure. */
function IssueCard({ campaignId, issue, pager }: { campaignId: string; issue: PublicationIssue; pager: ReactNode }) {
  return (
    <article className="cmp-dcard">
      <div className="cmp-dcard-head">
        <PlatformMark platform={issue.platform} size={18} />
        <strong>{platformName(issue.platform)}</strong>
        {issue.stuck && <span>needs you</span>}
        {pager}
      </div>
      <div className="cmp-bq">
        <h3 className="cmp-bq-h">{issue.title}</h3>
        {issue.detail && <p className="cmp-bq-p">{issue.detail}</p>}
        <div className="cmp-dcard-actions">
          <span className="cmp-dcard-buttons">
            <Cushion asChild tone="navy" className="cmp-act"><Link href={approvalPath(campaignId, issue.id)}>{issue.action}</Link></Cushion>
          </span>
        </div>
      </div>
    </article>
  );
}

function DraftCard({ campaignId, item, pager, update, onDone, onAsk }: {
  campaignId: string; item: CampaignPublication; pager: ReactNode; update: UpdatePublication; onDone: () => void;
  /** Talk the draft over in the campaign's chat. */
  onAsk?: (item: CampaignPublication) => void;
}) {
  const router = useRouter();
  const [result, action, pending] = useActionState(update.bind(null, campaignId, item.id), {});
  const [editing, setEditing] = useState(false);
  const [edited, setEdited] = useState("");
  const approved = Boolean(result.message) && !result.error;
  const saved = useCallback((message: string) => {
    setEditing(false);
    setEdited(message);
    router.refresh();
  }, [router]);
  // Move on once per approval; the refresh it triggers re-renders this card with a new onDone.
  const handled = useRef(false);
  useEffect(() => {
    if (!approved || handled.current) return;
    handled.current = true;
    onDone();
    router.refresh();
  }, [approved, onDone, router]);
  const { title } = draftLabels(item);
  const review = approvalPath(campaignId, item.id);
  const when = item.scheduledAt ? `goes out ${goesOutAt(new Date(item.scheduledAt))}` : "";
  return (
    <article className="cmp-dcard" aria-live="polite">
      <div className="cmp-dcard-head">
        <PlatformMark platform={item.platform} size={18} />
        <strong>{title}</strong>
        {when && <span>{when}</span>}
        {pager}
      </div>
      {editing
        ? <PublicationEditor campaignId={campaignId} item={item} update={update} onSaved={saved} onCancel={() => setEditing(false)} />
        : <NativePreview item={item} />}
      {!editing && <div className="cmp-dcard-actions">
        {result.error && !pending && <p className="cmp-problem" role="alert">{result.error}</p>}
        {edited && !result.error && <p className="cmp-dcard-saved" role="status"><Check size={15} strokeWidth={3} aria-hidden="true" />{edited}</p>}
        <span className="cmp-dcard-buttons">
          <Cushion type="button" tone="white" className="cmp-act" disabled={pending || approved} onClick={() => { setEdited(""); setEditing(true); }}>
            <Pencil size={15} aria-hidden="true" />Edit</Cushion>
          {onAsk && <Cushion type="button" tone="white" className="cmp-act" disabled={pending || approved} onClick={() => onAsk(item)}>Ask for changes</Cushion>}
          {item.accountChoice === "choose"
            ? <Cushion asChild tone="navy" className="cmp-act"><Link href={review}>Choose account</Link></Cushion>
            : (
              <form action={action}>
                <input type="hidden" name="operation" value="approve" />
                <input type="hidden" name="revision" value={item.revision} />
                <input type="hidden" name="schedule_version" value={item.scheduleVersion} />
                <input type="hidden" name="status" value={item.status} />
                <Cushion type="submit" tone="navy" className="cmp-act" disabled={pending || approved}>
                  <Check size={16} strokeWidth={2.6} aria-hidden="true" />{pending ? "Approving…" : "Approve"}
                </Cushion>
              </form>
            )}
        </span>
      </div>}
    </article>
  );
}

/** Nothing waits for the reviewer: a new campaign's first run, step by step, or what went out and what comes next. */
function NothingWaiting({ campaignId, publications, agents, activity, running, approves, connected }: {
  campaignId: string; publications: CampaignPublication[]; agents: Record<string, string>; activity: ActivityFeed;
  running: boolean; approves: boolean; connected: string[];
}) {
  const progress = useCampaignFeed<CampaignProgressSnapshot>(`/api/campaigns/${encodeURIComponent(campaignId)}/progress`, 0, false);
  const runs = progress?.data?.schedule.jobs ?? noRuns;
  const now = new Date();
  const fresh = justStarted(running, publications, activity?.data, now);
  // Until the activity is read, a campaign with nothing drafted yet may be new or quiet; an unreadable one is quiet.
  if (fresh === undefined && !activity?.error) return <p className="cmp-note" role="status">Checking the campaign…</p>;
  if (fresh) return <FirstRun campaignId={campaignId} activity={activity?.data} agents={agents} runs={runs} approves={approves} connected={connected} now={now} />;
  const out = wentOutToday(publications, now);
  const next = comingUp(publications, runs, agents, now);
  return (
    <div className="cmp-caught ds-pop">
      <div className="cmp-caught-head">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className="ds-bob" src={objects.bottle.src ?? undefined} alt="" aria-hidden="true" />
        <div><strong>All caught up</strong><span>Nothing needs you right now. New drafts show up here as soon as the agents write them.</span></div>
      </div>
      {out.length > 0 && (
        <section className="cmp-glance" aria-label="Went out today">
          <h3 className="cmp-glance-h"><Check size={13} strokeWidth={3} aria-hidden="true" />Went out today<span className="cmp-glance-n">{out.length}</span></h3>
          <ul className="cmp-glance-list">
            {out.map(({ id, platform, title, time, url }) => (
              <li key={id}>
                <span className="cmp-glance-mark"><PlatformMark platform={platform} size={14} /></span>
                <span className="cmp-glance-what">{title}</span>
                <span className="cmp-glance-when">{time}</span>
                {url ? <a className="cmp-link" href={url} target="_blank" rel="noreferrer">View</a>
                  : <Link className="cmp-link" href={approvalPath(campaignId, id)}>View</Link>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {next.length > 0 && <ComingUp items={next} />}
    </div>
  );
}

function ComingUp({ items }: { items: ReturnType<typeof comingUp> }) {
  return (
    <section className="cmp-glance" aria-label="Coming up">
      <h3 className="cmp-glance-h"><Clock size={14} strokeWidth={2.4} aria-hidden="true" />Coming up</h3>
      <ul className="cmp-glance-list">
        {items.map(({ key, what, when, platform, role, who }) => (
          <li key={key}>
            <span className="cmp-glance-mark">{platform ? <PlatformMark platform={platform} size={14} /> : <CrewAvatar role={role ?? ""} size={24} title={who} />}</span>
            <span className="cmp-glance-what">{who ? <><strong>{who}</strong> · {what}</> : what}</span>
            <span className="cmp-glance-when">{when}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A new campaign's first run: what's done, what the agents do now, and what comes to the reviewer next. */
export function FirstRun({ campaignId, activity, agents, runs, approves, connected, now }: {
  campaignId: string; activity?: CampaignActivityIndex; agents: Record<string, string>; runs: ScheduledRun[];
  approves: boolean; connected: string[]; now: Date;
}) {
  const rows = activity ? activityDays(activity.entries, agents, now).flatMap((day) => day.rows) : [];
  const working = rows.find(({ live }) => live);
  const [run] = comingUp([], runs, agents, now, 1);
  const steps: { key: string; state: "done" | "now" | "next"; text: ReactNode; when?: string }[] = [
    { key: "start", state: "done", text: "Campaign started" },
    ...(connected.length ? [{ key: "tools", state: "done" as const, text: `${listed(connected)} connected` }] : []),
    working ? { key: "work", state: "now", text: <><strong>{working.who}</strong> · {working.what}</>, when: "now" }
      : rows[0] ? { key: "work", state: "done", text: <><strong>{rows[0].who}</strong> · {rows[0].what}</>, when: rows[0].time }
        : { key: "work", state: "next", text: "The agents start their first run" },
    approves
      ? { key: "drafts", state: "next", text: "First drafts show up here for you to approve" }
      : { key: "drafts", state: "next", text: "First posts go out as the agents write them" },
    ...(approves ? [{ key: "live", state: "next" as const, text: "Each one goes out once you approve it" }] : []),
    ...(run ? [{ key: "run", state: "next" as const, text: <><strong>{run.who}</strong> · first {run.what.toLowerCase()}</>, when: run.when }] : []),
  ];
  return (
    <div className="cmp-caught cmp-first ds-pop">
      <div className="cmp-caught-head">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className="ds-bob" src={objects.search.src ?? undefined} alt="" aria-hidden="true" />
        <div><strong>Your campaign just started</strong>
          <span>Nothing to approve yet. {approves ? "The first drafts show up here as soon as the agents write them." : "The agents post as they go."}</span></div>
      </div>
      <section className="cmp-glance" aria-label="First run">
        <h3 className="cmp-glance-h">First run</h3>
        <ol className="cmp-steps">
          {steps.map(({ key, state, text, when }) => (
            <li key={key} data-state={state}>
              <i aria-hidden="true">{state === "done" && <Check size={13} strokeWidth={3.2} />}</i>
              <span className="cmp-glance-what">{text}</span>
              {when && <span className="cmp-glance-when">{when}</span>}
            </li>
          ))}
        </ol>
      </section>
      <div className="cmp-first-go">
        <Cushion asChild tone="white" size="xs"><Link href={campaignPath(campaignId, "overview")}>Review the plan</Link></Cushion>
        <Cushion asChild tone="white" size="xs"><Link href={campaignPath(campaignId, "tools")}>Check setup</Link></Cushion>
        <span>You can close this page. {approves ? "Drafts wait here until you approve them." : "The agents keep working without it."}</span>
      </div>
    </div>
  );
}

/** Names as a sentence: "Reddit, X and WordPress". */
function listed(names: string[]) {
  return names.length < 3 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/**
 * Every task on the campaign's board in one quiet line: how many are done, in progress, to do and need attention,
 * each opening the task list on that group. Blocked tasks already ask for the reviewer above; this is the rest.
 */
function TaskTally({ campaignId, counts }: { campaignId: string; counts: Record<string, number> }) {
  const { total, groups } = taskTally(counts);
  return (
    <nav className="cmp-tally" aria-label="Tasks">
      <span className="cmp-tally-h">Tasks</span>
      {total === 0 ? <span className="cmp-tally-none">None yet</span>
        : groups.map(({ id, label }) => (
          <Link key={id} className="cmp-tally-group" href={campaignTasksPath(campaignId, id)} prefetch={false}>
            <i data-group={id} aria-hidden="true" />{label}
          </Link>
        ))}
      {total > 0 && <Link className="cmp-link" href={campaignTasksPath(campaignId)} prefetch={false}>All {total} tasks</Link>}
    </nav>
  );
}

/** The agents' recent work, newest first and grouped by day; older days fold away. */
function Activities({ campaignId, agents, state, onOpen }: {
  campaignId: string; agents: Record<string, string>; state: ActivityFeed; onOpen: (row: ActivityRow) => void;
}) {
  const days = state?.data ? activityDays(state.data.entries, agents) : [];
  return (
    <section className="cmp-activities" aria-labelledby="cmp-activities-h">
      <div className="cmp-section-head">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={objects.market.src ?? undefined} alt="" aria-hidden="true" className="cmp-head-art" style={{ height: 30 }} />
        <h2 id="cmp-activities-h" className="cmp-h2" style={{ fontSize: 16 }}>Activities</h2>
        {state?.data && !state.error && <span className="cmp-live"><i className="ds-live" />Live</span>}
        <Link className="cmp-link" href={campaignPath(campaignId, "activity")}>See all activity</Link>
      </div>
      {!state && <p className="cmp-note" role="status">Loading activity…</p>}
      {state?.error && <p className="cmp-problem" role="status">{state.error}</p>}
      {state?.data && !days.length && <p className="cmp-note">The agents’ work shows up here once the campaign is running.</p>}
      {days.map((day, index) => index === 0 ? (
        <div key={day.label}>
          <div className="cmp-lgh">{day.label}</div>
          <ActivityLog rows={day.rows} onOpen={onOpen} />
        </div>
      ) : (
        <details key={day.label} className="cmp-lgrp">
          <summary className="cmp-lgh">{day.label}<span className="cmp-lgh-n">· {day.rows.length} {day.rows.length === 1 ? "activity" : "activities"}</span>
            <ChevronDown size={14} aria-hidden="true" /></summary>
          <ActivityLog rows={day.rows} onOpen={onOpen} />
        </details>
      ))}
    </section>
  );
}

export function ActivityLog({ rows, onOpen }: { rows: ActivityRow[]; onOpen: (row: ActivityRow) => void }) {
  return (
    <ol className="cmp-log">
      {rows.map((row) => {
        const { entry, who, role, time, live, stuck, what } = row;
        const opens = entry.kind === "session";
        return (
          <li key={`${entry.kind}:${entry.profile}:${entry.ref}`} className="cmp-lrow" data-live={live || undefined}
            data-stuck={stuck || undefined} data-opens={opens || undefined}>
            {opens && <button type="button" className="cmp-lopen" onClick={() => onOpen(row)} aria-label={`Open the trace: ${who}, ${time}`} />}
            <span className="cmp-lt" data-now={live || undefined}>{time}</span>
            <span className="cmp-ring"><CrewAvatar role={role} size={32} title={who} /></span>
            <div className="cmp-lb">
              <span className="cmp-lh"><span className="cmp-who">{who}</span>{stuck && <span className="cmp-wchip" data-bad="">Stuck</span>}</span>
              <span className="cmp-what">{what}</span>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** One session's trace: every thought and tool call, in order. */
export function Trace({ row, campaignId, onBack }: { row: ActivityRow; campaignId: string; onBack: () => void }) {
  const { entry, who, role, time, live, stuck, what } = row;
  return (
    <div className="cmp-trace">
      <div className="cmp-trace-nav">
        <button type="button" className="cmp-q" onClick={onBack}><ArrowLeft size={15} aria-hidden="true" />Overview</button>
        <span className="cmp-trace-crumb">Activities <span aria-hidden="true">/</span> <strong>{who}{time && `, ${time}`}</strong></span>
      </div>
      <RunView path={`/api/campaigns/${encodeURIComponent(campaignId)}/activity`} labelledBy="cmp-trace-h"
        fields={{ kind: entry.kind, profile: entry.profile, ref: entry.ref }} refresh={0} status={entry.status} head={
        <div className="cmp-trace-top">
          <CrewAvatar role={role} size={44} title={who} />
          <div><span className="cmp-trace-who">{who}</span><h2 id="cmp-trace-h" className="cmp-h2">{what}</h2></div>
          {live ? <span className="cmp-live"><i className="ds-live" />Running</span>
            : stuck ? <span className="cmp-wchip" data-bad="">Stuck</span>
              : <span className="cmp-done"><Check size={14} strokeWidth={3} aria-hidden="true" />Done</span>}
        </div>} />
    </div>
  );
}
