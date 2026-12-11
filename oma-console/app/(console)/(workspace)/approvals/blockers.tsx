/**
 * What the agents can't finish without the reviewer, opened in Approvals. A blocked task asks a question with the
 * answers its agent offered, and takes the person's own instructions instead; a publication asks for a password,
 * brand details, one step in the publisher's browser, or a decision on a post that didn't go out.
 */

"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { ArrowRight, ArrowUpRight, CalendarClock, Check, Coins, KeyRound, Plug, RotateCcw, SkipForward, Upload, X } from "lucide-react";

import { answerBlockedTask, operateTask } from "@/app/actions/tasks";
import { NativePreview } from "@/components/native-preview";
import { agentDisplayName } from "@/lib/agent-name";
import { taskPath } from "@/lib/console-links";
import { platformName } from "@/lib/publication-labels";
import type { BlockedTask } from "@/lib/server/blocked-tasks";
import { maxTaskComment, type TaskActionResult } from "@/lib/tasks";

import { AskBox, Technical } from "./detail-parts";
import { ListingPassword, ListingSignIn } from "./listing-account";
import { ListingQuestions } from "./listing-questions";
import { LiveBrowser } from "./live-browser";
import { markAsked } from "./asked";
import { canDelete, DeletePublication } from "./delete-publication";
import { entryKey, isSubmission, issueTitle, type Entry } from "./queue";
import { sendDraftNote } from "./send-note";
import { TaskPreviews } from "./task-previews";

/** The person's answer when they try a paused task again without saying what to change. */
const retryNote = "Try again from where the last run stopped.";

// Routed directories without a username and password: their routes keep no sign-in to show.
export const keylessRoutes = new Set(["toolfound-mcp", "another-directory", "curlship", "nowfound", "awesome-tools", "saas-page",
  "shapeless-directory", "feedmystartup", "indielineup", "theaitoolsdir", "thedevtoolsdir", "product-hunt", "tinylaunch"]);

const nextSteps: Record<string, string> = {
  manual: "A person can still send it from the platform’s own app.",
  wait_for_message: "It can go out once the person sends a new message.",
  revise: "The platform refused the words or the media, so it needs a new version.",
  reconnect: "The account, its permissions or the app’s access need fixing in the campaign’s Tools.",
};

/** A picture for an answer, from what it says, as the design gives each choice its own. */
function answerIcon(text: string) {
  const size = 22;
  if (/sign ?in|log ?in|password|key/i.test(text)) return <KeyRound size={size} aria-hidden="true" />;
  // Doing it yourself comes first: "I'll upload the mu-plugin files myself" is an upload, not a plugin to connect.
  if (/\bupload|\bmyself\b/i.test(text)) return <Upload size={size} aria-hidden="true" />;
  if (/connect|plug|install/i.test(text)) return <Plug size={size} aria-hidden="true" />;
  if (/budget|raise|spend|\$|€|£|pay/i.test(text)) return <Coins size={size} aria-hidden="true" />;
  if (/wait|later|until|tomorrow|next week|month/i.test(text)) return <CalendarClock size={size} aria-hidden="true" />;
  if (/skip|drop|ignore/i.test(text)) return <SkipForward size={size} aria-hidden="true" />;
  if (/^(no|don[’']t|stop|cancel)\b/i.test(text)) return <X size={size} aria-hidden="true" />;
  if (/^(yes|ok|approve|go ahead|continue|do it)\b/i.test(text)) return <Check size={size} aria-hidden="true" />;
  return <ArrowRight size={size} aria-hidden="true" />;
}
const answerTones = ["lemon", "mint", "sand"] as const;

/**
 * A task that stopped until someone answers it. The card says in plain words what the agent asks, or why OMA paused
 * it; a worker's error output, ids and raw comments stay in the technical details.
 */
export function TaskBlocker({ task, head, onDone }: { task: BlockedTask; head: ReactNode; onDone: (message: string) => void }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState("");
  const { board, id, title, summary, stopped, reason, details, previews, latest, technical, block, assignee } = task;
  const options = stopped ? [] : block?.options ?? [];
  const agent = assignee ? agentDisplayName({ id: assignee, name: assignee }) : "the agent";

  async function settle(key: string, send: () => Promise<TaskActionResult>, done: string) {
    setBusy(key);
    setError("");
    const outcome = await send().catch((): TaskActionResult => ({ error: "Couldn’t reach OMA. Try again." }));
    setBusy(undefined);
    if (!outcome.message) {
      setError(outcome.error ?? "Couldn’t send the answer. Try again.");
      return false;
    }
    onDone(done);
    router.refresh();
    return true;
  }
  const answer = (key: string, choice: { option: number } | { body: string }, done: string) => block
    ? settle(key, () => answerBlockedTask(board, id, block.event, choice), done)
    : (setError("Refresh the page, then answer this task."), Promise.resolve(false));

  return <>
    {head}
    <h2 className="q-h">{title}</h2>
    <p className="q-p">{summary}</p>
    {details && <p className="q-details">{details}</p>}
    {previews && previews.length > 0 && <TaskPreviews previews={previews} />}
    {latest && <p className="q-latest"><strong>Latest</strong> {latest}</p>}
    {stopped && <div className="ap-acts">
      <button type="button" className="cb pri q-cush" disabled={Boolean(busy)}
        onClick={() => void answer("retry", { body: retryNote }, `${agent} tries “${title}” again.`)}>
        <RotateCcw size={16} strokeWidth={2.6} aria-hidden="true" />{busy === "retry" ? "Starting…" : "Try again"}</button>
      <button type="button" className="cb wh q-cush" disabled={Boolean(busy)}
        onClick={() => void settle("close", () => operateTask(board, id, "archive"), `Closed “${title}”.`)}>
        {busy === "close" ? "Closing…" : "Close task"}</button>
    </div>}
    {options.length > 0 && <div className="q-c" role="group" aria-label="Answers the agent offered">
      {options.map((option, index) => <button key={option} type="button" className="q-o" disabled={Boolean(busy)}
        onClick={() => void answer(`option-${index}`, { option: index }, `Answered “${option}”. ${agent} carries on.`)}>
        <span className="qi" data-tone={answerTones[index % answerTones.length]}>{answerIcon(option)}</span>
        <strong>{option}</strong>
        <em>{busy === `option-${index}` ? "Sending…" : "Choose this →"}</em>
      </button>)}
    </div>}
    <AskBox label={`Tell ${agent} something else`} placeholder={stopped ? `Or tell ${agent} what to do differently`
      : options.length ? `Or tell ${agent} something else` : `Tell ${agent} what to do`}
      busy={Boolean(busy)} maxLength={maxTaskComment}
      onSend={(body) => answer("note", { body }, `Sent to ${agent}. It’s off your list until they reply.`)} />
    {error && <p className="ds-problem" role="alert">{error}</p>}
    <Technical lines={[`Task ${board}/${id}`, assignee ? `Assigned to ${assignee}` : "",
      block ? `Open question: event ${block.event}, ${block.options.length} ${block.options.length === 1 ? "answer" : "answers"} offered`
        : "The open question couldn’t be read.",
      reason && reason !== summary && !details ? `\n${stopped ? "Last error" : "Reason"}:\n${reason}` : "",
      technical ? `\nLatest comment:\n${technical}` : ""]}>
      <Link className="ap-open" href={taskPath(board, id)} prefetch={false}>Open the task <ArrowUpRight size={13} aria-hidden="true" /></Link>
    </Technical>
  </>;
}

/** A publication held on the reviewer: a password, brand details, a step in the browser, or a post that failed. */
export function PublicationBlocker({ entry, head, onDone }: { entry: Entry; head: ReactNode; onDone: (message: string) => void }) {
  const { campaignId, publication } = entry;
  const { id, revision, needsPassword, needsInput, personStep, deliveryIssue, platform } = publication;
  const directory = platformName(platform);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const explain = needsPassword ? `OMA can’t open the ${directory} account it needs to finish the listing.`
    : needsInput ? `The ${directory} form asks for details about your brand that nobody has given yet.`
      : personStep ? "The publisher is stuck on a check in its browser tab. Do that one step here and it carries on."
        : deliveryIssue ? [deliveryIssue.error, deliveryIssue.nextStep && nextSteps[deliveryIssue.nextStep]].filter(Boolean).join(" ") : "";
  return <>
    {head}
    <h2 className="q-h">{issueTitle(publication)}</h2>
    {explain && <p className="q-p">{explain}</p>}
    {personStep && <LiveBrowser key={personStep.askedAt} campaignId={campaignId} publicationId={id} revision={revision}
      reason={personStep.reason} url={personStep.url} />}
    {needsPassword && <ListingPassword key={revision} campaignId={campaignId} publicationId={id} revision={revision}
      message={needsPassword.message} directory={directory} />}
    {needsInput && <ListingQuestions key={revision} campaignId={campaignId} publicationId={id} revision={revision}
      message={needsInput.message} questions={needsInput.questions} />}
    {isSubmission(publication) && !needsPassword && !keylessRoutes.has(platform)
      && <ListingSignIn key={id} campaignId={campaignId} publicationId={id} />}
    {deliveryIssue && !isSubmission(publication) && <>
      <NativePreview item={publication} />
      <AskBox label="Tell the team lead what to do" placeholder="Tell the team lead what to do with it" busy={busy}
        onSend={async (note) => {
          setBusy(true);
          setError("");
          const problem = await sendDraftNote(campaignId, publication, note, deliveryIssue.error);
          setBusy(false);
          if (problem) {
            setError(problem);
            return false;
          }
          markAsked(entryKey(campaignId, id), revision);
          onDone("Sent to the team lead. They take it from here.");
          return true;
        }} />
    </>}
    {canDelete(publication) && <div className="ap-acts">
      <DeletePublication campaignId={campaignId} publication={publication} className="cb wh q-cush ml" onDone={onDone} onError={setError} />
    </div>}
    {error && <p className="ds-problem" role="alert">{error}</p>}
    <Technical lines={[`Publication ${id}, revision ${revision}, on ${directory}`,
      publication.account.id ? `Account ${publication.account.id}` : "",
      deliveryIssue ? `Platform said: ${deliveryIssue.error}` : "", deliveryIssue?.nextStep ? `Next step: ${deliveryIssue.nextStep}` : ""]} />
  </>;
}
