/**
 * A campaign's Overview: what needs the reviewer (tools to connect, blocked tasks and held publications, details for
 * directory listings, drafts to approve or reword) above a timeline of the agents' recent work, whose sessions open
 * as a trace.
 */

"use client";

import { useActionState, useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Check, ChevronDown, MessageSquare, Pencil, Send, TriangleAlert } from "lucide-react";

import type { answerBlockedTask } from "@/app/actions/tasks";
import type { updateCampaignPublicationAction } from "@/app/actions/workspace";
import { CrewAvatar, Cushion, objects } from "@/components/design-system";
import { CampaignChatContext, type ChatAbout } from "@/components/campaign-chat-context";
import { RunView } from "@/components/campaign-run-view";
import { ToolSyncFailed } from "@/components/campaign-tool-sync";
import { NativePreview, PlatformMark } from "@/components/native-preview";
import { PublicationEditor } from "@/components/publication-editor";
import { useCampaignFeed } from "@/components/use-campaign-feed";
import {
  activityDays, draftLabels, listingAsk, publicationIssues, waitingForYou,
  type ActivityRow, type CampaignBlocker, type ListingAsk, type PublicationIssue,
} from "@/lib/campaign-overview";
import { approvalPath, approvalsPath, campaignPath, campaignTasksPath } from "@/lib/console-links";
import { taskTally } from "@/lib/campaign-task-groups";
import { agentRole } from "@/lib/onboarding-progress";
import { maxTaskComment } from "@/lib/tasks";
import { useCampaignToolsContext, type CampaignToolsState } from "@/lib/use-campaign-tools-state";
import type { CampaignPublication } from "@/lib/server/agent-publications";
import type { CampaignKanbanStatus } from "@/lib/server/agent-workspace";
import type { CampaignActivityIndex } from "@/lib/server/campaign-activity";

type UpdatePublication = typeof updateCampaignPublicationAction;
/** The Tasks page's own actions, passed in so this client component never loads the server modules. */
export type TaskActions = { answer: typeof answerBlockedTask };

const noCrew: string[] = [];

/** What "Ask for changes" tells the agents about a draft: which one, and its words as the reviewer sees them. */
export function draftAbout(item: CampaignPublication, key: number): ChatAbout {
  const { title } = draftLabels(item);
  const text = item.content.text.length > 4000 ? item.content.text.slice(0, 4000) + "…" : item.content.text;
  return { key, label: title, prefix: `[About the draft "${title}" waiting for my approval in this campaign `
    + `(publication ${item.id}, revision ${item.revision}). It reads:\n${text}\nWhat should change:]` };
}

export function CampaignOverviewPanel({ campaignId, publications, publicationsError, missingTools, connectHref, agents, update, blockers, taskCounts, tasks, chat, crew = noCrew, askDraft }: {
  campaignId: string;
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
      {(blockers.items.length > 0 || blockers.error || issues.length > 0) &&
        <Blocked campaignId={campaignId} blockers={blockers} issues={issues} agents={agents} tasks={tasks} />}
      {ask && <ListingQuestions key={ask.listings.map(({ id, revision }) => `${id}:${revision}`).join()} campaignId={campaignId} ask={ask} update={update} />}
      <section className="cmp-waiting" aria-labelledby="cmp-waiting-h">
        <div className="cmp-section-head">
          {/* Decorative objects from public/; next/image would add nothing here. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={objects.boat.src ?? undefined} alt="" aria-hidden="true" className="cmp-head-art" style={{ height: 36 }} />
          <h2 id="cmp-waiting-h" className="cmp-h2">Waiting for you</h2>
        </div>
        {publicationsError && <p className="cmp-problem" role="alert">{publicationsError}</p>}
        {waiting.length > 0
          ? <WaitingDeck key={waiting.map(({ id }) => id).join()} campaignId={campaignId} items={waiting} update={update} onAsk={askAbout} />
          : !publicationsError && <CaughtUp />}
      </section>
      {taskCounts?.state === "ready" && <TaskTally campaignId={campaignId} counts={taskCounts.counts} />}
      {!chat && <Activities campaignId={campaignId} agents={agents} onOpen={setTrace} />}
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
      {!trace && !expanded && <Activities campaignId={campaignId} agents={agents} onOpen={setTrace} />}
    </div>
  );
}

/** What stopped and waits for the reviewer: blocked tasks, which they answer here, and held publications. */
function Blocked({ campaignId, blockers, issues, agents, tasks }: {
  campaignId: string;
  blockers: { items: CampaignBlocker[]; more: number; error?: string };
  issues: PublicationIssue[];
  agents: Record<string, string>;
  tasks: TaskActions;
}) {
  const count = blockers.items.length + blockers.more + issues.length;
  const board = blockers.items[0]?.board;
  return (
    <section className="cmp-blocked" aria-labelledby="cmp-blocked-h">
      <div className="cmp-section-head">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={objects.lifebuoy.src ?? undefined} alt="" aria-hidden="true" className="cmp-head-art" style={{ height: 34 }} />
        <h2 id="cmp-blocked-h" className="cmp-h2">Blocked</h2>
        {count > 0 && <span className="cmp-count">{count}</span>}
        {board && <Link className="cmp-link" href={approvalsPath(campaignId)}>Open in Approvals</Link>}
      </div>
      {blockers.error && <p className="cmp-problem" role="alert">{blockers.error}</p>}
      <ul className="cmp-blist">
        {blockers.items.map((blocker) => {
          const role = blocker.assignee ? agentRole(blocker.assignee) : "Team lead";
          return <BlockedTask key={blocker.id} blocker={blocker} role={role}
            who={(blocker.assignee && agents[blocker.assignee]) || role} tasks={tasks} />;
        })}
        {issues.map((issue) => <IssueRow key={issue.id} campaignId={campaignId} issue={issue} />)}
      </ul>
      {blockers.more > 0 && <p className="cmp-note">{blockers.more} more blocked {blockers.more === 1 ? "task" : "tasks"} on the board.</p>}
    </section>
  );
}

/** One blocked task: why it stopped, the answers its agent offered, and a reply that goes to the agent before the task carries on. */
function BlockedTask({ blocker, who, role, tasks }: { blocker: CampaignBlocker; who: string; role: string; tasks: TaskActions }) {
  const router = useRouter();
  const prefix = useId();
  const [replying, setReplying] = useState(false);
  const [busy, setBusy] = useState<string>();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const { board, id, title, reason, latest, block } = blocker;
  const options = block?.options ?? [];

  // The answer and the task continuing are one step on the agent's side, so a refused one leaves no stray reply.
  async function answer(key: string, choice: { option: number } | { body: string }) {
    setBusy(key);
    setError("");
    const result = block
      ? await tasks.answer(board, id, block.event, choice).catch(() => ({ error: "Couldn’t reach OMA. Try again.", message: undefined }))
      : { error: "Refresh the page, then answer this task.", message: undefined };
    setBusy(undefined);
    if (result.error) return setError(result.error);
    setReplying(false);
    setDone(result.message ?? "Sent. The task continues.");
    router.refresh();
  }

  return (
    <li className="cmp-block" data-done={done ? "" : undefined}>
      <span className="cmp-block-face"><CrewAvatar role={role} size={40} title={who} /></span>
      <div className="cmp-block-body">
        <span className="cmp-block-who">{who}<span className="cmp-wchip" data-bad="">Blocked</span></span>
        <strong className="cmp-block-title">{title}</strong>
        {reason && <p className="cmp-block-why" data-open={open || undefined}>{reason}</p>}
        {latest && <div className="cmp-block-latest"><p data-open={open || undefined}><strong>Latest</strong> {latest}</p></div>}
        {(reason.length > 140 || (latest?.length ?? 0) > 120) && <button type="button" className="cmp-block-more" onClick={() => setOpen(!open)}>
          {open ? "Show less" : "Show all"}</button>}
        {!done && options.length > 0 && <div className="cmp-block-options" role="group" aria-label="Answers the task offers">
          {options.map((option, index) => <Cushion key={option} type="button" tone="navy" size="control" disabled={Boolean(busy)}
            onClick={() => void answer(`option-${index}`, { option: index })}>
            {busy === `option-${index}` ? "Sending…" : option}
          </Cushion>)}
        </div>}
        {replying && (
          <form className="cmp-block-reply" onSubmit={(event) => {
            event.preventDefault();
            const reply = String(new FormData(event.currentTarget).get("reply") ?? "").trim();
            if (!reply) return setError("Write a reply first.");
            void answer("reply", { body: reply });
          }}>
            <label htmlFor={`${prefix}-reply`}>{options.length ? `Or tell ${who} what to do instead` : `Reply to ${who}`}</label>
            <textarea id={`${prefix}-reply`} name="reply" className="ds-input" rows={3} maxLength={maxTaskComment} required
              disabled={Boolean(busy)} autoFocus placeholder="Answer the question, or say what to do instead." />
            <div className="cmp-block-reply-go">
              <Cushion type="submit" tone="navy" size="control" disabled={Boolean(busy)}>{busy === "reply" ? "Sending…" : "Send and continue"}</Cushion>
              <button type="button" className="ds-quiet" disabled={Boolean(busy)} onClick={() => { setReplying(false); setError(""); }}>Cancel</button>
            </div>
          </form>
        )}
        {error && <p className="cmp-problem" role="alert">{error}</p>}
        {done && <p className="cmp-block-done" role="status"><Check size={15} strokeWidth={3} aria-hidden="true" />{done}</p>}
      </div>
      {!replying && !done && (
        <div className="cmp-block-actions">
          <Cushion type="button" tone={options.length ? "white" : "navy"} size="control" disabled={Boolean(busy)} onClick={() => setReplying(true)}>
            <MessageSquare size={15} strokeWidth={2.4} aria-hidden="true" />Reply</Cushion>
        </div>
      )}
    </li>
  );
}

/** A publication held on the reviewer, opened on its own page where its step is done. */
function IssueRow({ campaignId, issue }: { campaignId: string; issue: PublicationIssue }) {
  return (
    <li className="cmp-block" data-kind="publication">
      <span className="cmp-block-face cmp-block-mark"><PlatformMark platform={issue.platform} size={20} /></span>
      <div className="cmp-block-body">
        <strong className="cmp-block-title">{issue.title}</strong>
        {issue.detail && <p className="cmp-block-why">{issue.detail}</p>}
      </div>
      <div className="cmp-block-actions">
        <Cushion asChild tone="navy" size="control"><Link href={approvalPath(campaignId, issue.id)}>{issue.action}</Link></Cushion>
      </div>
    </li>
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

/** Brand details the directory listings asked for. Answers go to every listing that asked, and each is queued again. */
function ListingQuestions({ campaignId, ask, update }: { campaignId: string; ask: ListingAsk; update: UpdatePublication }) {
  const router = useRouter();
  const prefix = useId();
  const [state, setState] = useState<"open" | "later" | "sending" | "sent">("open");
  const [error, setError] = useState("");
  const count = ask.questions.length;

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

  if (state === "later") {
    return (
      <div className="cmp-dq-mini" role="status">
        <TriangleAlert size={16} aria-hidden="true" />
        <span>Publisher is waiting on {count} {count === 1 ? "detail" : "details"} for directory listings.</span>
        <button type="button" className="cmp-q" onClick={() => setState("open")}>Answer now</button>
      </div>
    );
  }
  if (state === "sent") {
    return (
      <section className="cmp-dq" data-done="" role="status">
        <span className="cmp-dq-face" aria-hidden="true"><CrewAvatar role="publisher" size={44} /></span>
        <div className="cmp-dq-copy">
          <strong>Thanks. Publisher is submitting the listings again.</strong>
          <span>Each listing’s progress shows in Approvals.</span>
        </div>
      </section>
    );
  }
  return (
    <form className="cmp-dq" aria-labelledby={`${prefix}-h`} onSubmit={send}>
      <div className="cmp-dq-head">
        <span className="cmp-dq-face" aria-hidden="true"><CrewAvatar role="publisher" size={44} /></span>
        <div className="cmp-dq-copy">
          <strong id={`${prefix}-h`}>Publisher needs a few details</strong>
          <span>{ask.message}</span>
        </div>
        <span className="cmp-dq-count">{count} needed</span>
      </div>
      {ask.directories.length > 0 && (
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
        <Cushion type="submit" tone="navy" className="cmp-dq-send" disabled={state === "sending"}>
          <Send size={16} strokeWidth={2.4} aria-hidden="true" />{state === "sending" ? "Sending…" : "Send to Publisher"}
        </Cushion>
        <button type="button" className="cmp-q" onClick={() => setState("later")} disabled={state === "sending"}>Later</button>
        <span>Saved for the campaign’s other listings too.</span>
      </div>
    </form>
  );
}

const directoryStates = { done: "Listed", you: "Needs you", queued: "Queued", failed: "Failed" } as const;

/** The drafts waiting for approval as a deck: one tab per draft, the chosen one open as a card. */
function WaitingDeck({ campaignId, items, update, onAsk }: {
  campaignId: string; items: CampaignPublication[]; update: UpdatePublication; onAsk?: (item: CampaignPublication) => void;
}) {
  const [selected, setSelected] = useState(items[0].id);
  const index = Math.max(0, items.findIndex(({ id }) => id === selected));
  const current = items[index];
  const left = items.length - index - 1;
  return (
    <div className="cmp-deck">
      <div className="cmp-ftabs" role="tablist" aria-label="Waiting for you">
        {items.map((item) => (
          <button key={item.id} type="button" role="tab" aria-selected={item.id === current.id} className="cmp-ftab"
            data-selected={item.id === current.id || undefined} onClick={() => setSelected(item.id)}>
            <PlatformMark platform={item.platform} size={15} /><span>{draftLabels(item).tab}</span>
          </button>
        ))}
      </div>
      {left > 1 && <span aria-hidden="true" className="cmp-dlayer" data-depth="2" />}
      {left > 0 && <span aria-hidden="true" className="cmp-dlayer" data-depth="1" />}
      <DraftCard key={current.id} campaignId={campaignId} item={current} position={index + 1} total={items.length}
        update={update} onAsk={onAsk} onDone={() => setSelected(items[index + 1]?.id ?? items[0].id)} />
    </div>
  );
}

function DraftCard({ campaignId, item, position, total, update, onDone, onAsk }: {
  campaignId: string; item: CampaignPublication; position: number; total: number; update: UpdatePublication; onDone: () => void;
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
  const when = item.scheduledAt ? `goes out ${new Date(item.scheduledAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}` : "";
  return (
    <article className="cmp-dcard" aria-live="polite">
      <div className="cmp-dcard-head">
        <PlatformMark platform={item.platform} size={18} />
        <strong>{title}</strong>
        {when && <span>{when}</span>}
        <span className="cmp-dcard-pos">{position} of {total}</span>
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

function CaughtUp() {
  return (
    <div className="cmp-caught ds-pop">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className="ds-bob" src={objects.bottle.src ?? undefined} alt="" aria-hidden="true" />
      <div><strong>All caught up</strong><span>Drafts that need your approval show up here.</span></div>
    </div>
  );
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
function Activities({ campaignId, agents, onOpen }: { campaignId: string; agents: Record<string, string>; onOpen: (row: ActivityRow) => void }) {
  const state = useCampaignFeed<CampaignActivityIndex>(`/api/campaigns/${encodeURIComponent(campaignId)}/activity?offset=0&sessions=1`, 0);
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
