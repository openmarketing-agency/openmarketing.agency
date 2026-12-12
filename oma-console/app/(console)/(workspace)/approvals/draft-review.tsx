/**
 * One draft open in Approvals, as its platform will show it: why the agent wrote it, a way to change it in the editor
 * or ask the agents for a new version, and Approve, which says when it goes out. A draft whose time passed while it
 * waited says so, since Approve then sends it at once, and offers a new time. A draft opened by its own link that
 * waits on nobody shows where it stands instead.
 */

"use client";

import Link from "next/link";
import { useId, useState, useSyncExternalStore, useTransition, type ReactNode } from "react";
import { ArrowUpRight, Check, MessageSquare, Pencil } from "lucide-react";

import { updateCampaignPublicationAction } from "@/app/actions/workspace";
import { NativePreview, characterBudget, titleBudget } from "@/components/native-preview";
import { canEditCopy } from "@/components/publication-editor";
import { useNow } from "@/components/use-now";
import { goesOutAt, missedTime } from "@/lib/campaign-overview";
import { draftEditorPath } from "@/lib/console-links";
import { platformName } from "@/lib/publication-labels";
import type { CampaignPublication } from "@/lib/server/agent-publications";

import { markAsked } from "./asked";
import { keylessRoutes } from "./blockers";
import { canDelete, DeletePublication } from "./delete-publication";
import { AskBox } from "./detail-parts";
import { directoryProgress } from "./directory-progress";
import { ListingSignIn } from "./listing-account";
import { approveLabel, approvedLine, entryKey, isSubmission, missedTimeLine, sameTimeAhead, type Entry } from "./queue";
import { sendDraftNote } from "./send-note";

const numbers = new Intl.NumberFormat("en");
const subscribe = () => () => {};
const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Where a draft that waits on nobody stands, in one sentence. */
function standing(item: CampaignPublication, now: number) {
  const name = platformName(item.platform);
  if (item.alreadyListed) return item.alreadyListed.message;
  if (item.skipped) return item.skipped.message;
  const progress = isSubmission(item) ? directoryProgress(item, name, now) : null;
  if (progress) return `${progress.label}. ${progress.explanation}`;
  const at = item.scheduledAt ? Date.parse(item.scheduledAt) : NaN;
  if (item.status === "published") return item.kind === "pull-request" ? "The pull request is open. Merge it, or ask OMA to." : `It went out on ${name}.`;
  if (item.status === "approved" && Number.isFinite(at) && at > now) return `Approved. It goes out ${goesOutAt(new Date(at), new Date(now))}.`;
  if (item.platformWait) return `Approved. It waits for ${name}’s limit (${item.platformWait.waits} of 3): ${item.platformWait.reason}`;
  if (item.status === "approved" || item.status === "publishing") return "Approved. The publisher is sending it.";
  if (item.status === "failed") return item.deliveryIssue?.error ?? "It didn’t go out.";
  return "";
}

function localInput(instant: Date) {
  return new Date(instant.getTime() - instant.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

/** The release time, with a way to change it in the reviewer's own time zone, to send it now, and the draft's other
 * quiet actions after them, such as Reject. */
function Timing({ item, busy, run, late = false, children }: {
  item: CampaignPublication; busy: boolean; run: (form: Record<string, string>, done: (message?: string) => void) => void;
  /** Its time passed while it waited for approval. Approve sends it now, so this offers a new time instead of Post now. */
  late?: boolean;
  children?: ReactNode;
}) {
  const zone = useSyncExternalStore(subscribe, browserZone, () => null);
  const id = useId();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const [problem, setProblem] = useState("");
  const at = item.scheduledAt ? new Date(item.scheduledAt) : null;
  const shown = at && zone ? new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short", timeZone: zone }).format(at) : "";
  if (!at && !item.scheduleEditable && !item.canPostNow && !children) return null;
  return (
    <div className="ap-time">
      {editing ? <form onSubmit={(event) => {
        event.preventDefault();
        const date = new Date(value);
        if (!Number.isFinite(date.getTime()) || localInput(date) !== value) return setProblem("Choose a valid date and time.");
        setProblem("");
        run({ operation: "schedule", scheduled_at: date.toISOString() }, () => setEditing(false));
      }}>
        <label htmlFor={id}>Goes out (your time{zone ? `, ${zone}` : ""})</label>
        <input className="ds-input" id={id} type="datetime-local" value={value} required disabled={busy} onChange={(event) => setValue(event.target.value)} />
        <button type="submit" className="cb wh sm q-cush" disabled={busy}>Save time</button>
        <button type="button" className="qb" disabled={busy} onClick={() => { setEditing(false); setProblem(""); }}>Cancel</button>
      </form> : <>
        <span suppressHydrationWarning>{at ? <>{late ? "Was due" : "Goes out"} <time dateTime={item.scheduledAt ?? undefined}>{shown || at.toISOString()}</time>{zone ? " your time" : " UTC"}</>
          : "Goes out as soon as you approve it."}</span>
        {item.scheduleEditable && <button type="button" className="qb" disabled={busy || !zone}
          onClick={() => { setValue(at ? localInput(late ? sameTimeAhead(at, Date.now()) : at) : ""); setEditing(true); }}>
          {late ? "Pick a new time" : at ? "Change time" : "Set a time"}</button>}
        {item.canPostNow && !late && <button type="button" className="qb" disabled={busy} onClick={() => {
          const ask = item.status === "pending_approval"
            ? "Approve this version and send it now? Campaign pauses and publishing checks still apply."
            : "Send this approved draft now? Campaign pauses and publishing checks still apply.";
          if (window.confirm(ask)) run({ operation: "post-now" }, () => undefined);
        }}>Post now</button>}
        {children}
      </>}
      {problem && <p role="alert" className="ds-problem">{problem}</p>}
    </div>
  );
}

export function DraftReview({ entry, head, linked, asked, others = [], onDone }: {
  entry: Entry; head: ReactNode; linked?: boolean;
  /** The reviewer already asked for changes to this revision. */
  asked: boolean;
  /** The campaign's other publications: a late draft names another of its kind that goes out the same day. */
  others?: CampaignPublication[];
  onDone: (message: string) => void;
}) {
  const { campaignId, publication } = entry;
  const { id, revision, status, scheduleVersion, content, rationale, checks } = publication;
  // The browser's minute, once the page runs there; times that depend on it wait for it.
  const now = useNow();
  const [why, setWhy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, start] = useTransition();
  const [sending, setSending] = useState(false);
  const accountField = useId();
  const [account, setAccount] = useState("");
  const pending = status === "pending_approval";
  const choosing = pending && publication.accountChoice === "choose";
  const late = now !== null && missedTime(publication, now) !== null;
  const missed = now === null ? "" : missedTimeLine(publication, others, now);
  const budget = characterBudget(publication);
  const titles = titleBudget(publication);

  function run(fields: Record<string, string>, done: (message?: string) => void) {
    const form = new FormData();
    for (const [key, value] of Object.entries({ revision: String(revision), schedule_version: String(scheduleVersion), status, ...fields })) form.set(key, value);
    setError("");
    setNotice("");
    start(async () => {
      const outcome = await updateCampaignPublicationAction(campaignId, id, {}, form)
        .catch(() => ({ error: "Couldn’t reach OMA. Try again.", message: undefined }));
      if (outcome.error) return setError(outcome.error);
      if (fields.operation === "approve" || fields.operation === "post-now") onDone(approvedLine(publication, Date.now()));
      else setNotice(outcome.message ?? "");
      done(outcome.message);
    });
  }

  async function ask(note: string) {
    setSending(true);
    setError("");
    const problem = await sendDraftNote(campaignId, publication, note);
    setSending(false);
    if (problem) {
      setError(problem);
      return false;
    }
    markAsked(entryKey(campaignId, id), revision);
    setAsking(false);
    onDone("Sent to the team lead. The new version comes back here when it’s ready.");
    return true;
  }

  return <>
    {head}
    {linked && <p className="ap-standing" role="status">{now !== null && standing(publication, now)}
      {publication.result?.url && <> <a href={publication.result.url} target="_blank" rel="noreferrer">
        View it on {platformName(publication.platform)} <ArrowUpRight size={13} aria-hidden="true" /></a></>}</p>}
    {pending && publication.directoryTermsUrl && <p className="ap-note">Approving this submission accepts the{" "}
      <a href={publication.directoryTermsUrl} target="_blank" rel="noreferrer">directory’s terms</a>.</p>}
    {isSubmission(publication) && publication.account.id && <p className="ap-note">
      {publication.kind === "product-launch" ? "Maker email" : "Listing contact"}: {publication.account.id}</p>}
    {publication.launchUrl && <p className="ap-note">{publication.launchDate ? `Launch day ${publication.launchDate}. ` : ""}
      <a href={publication.launchUrl} target="_blank" rel="noreferrer">View the launch <ArrowUpRight size={13} aria-hidden="true" /></a></p>}
    {asked && pending && <p className="ap-note" data-tone="asked">You asked for changes to this version. The new one replaces it here when it’s ready.</p>}

    <NativePreview item={publication} />

    {(checks.length > 0 || budget || titles) && <div className="nchecks" aria-label="Checks">
      {budget && <span className="nck" data-bad={budget.over || undefined}>
        {numbers.format(budget.used)} / {numbers.format(budget.limit)} characters</span>}
      {titles && <span className="nck" data-bad={titles.over || undefined}>Title {titles.used} / {titles.limit}</span>}
      {checks.map((check) => <span className="nck" key={check}><Check size={13} strokeWidth={3} aria-hidden="true" />{check}</span>)}
    </div>}
    {budget?.over && <p role="status" className="ds-problem">
      {platformName(publication.platform)} allows {numbers.format(budget.limit)} characters and this is {numbers.format(budget.used)}.
      Edit it down before you approve it, or the platform may refuse it.</p>}

    {isSubmission(publication) && !keylessRoutes.has(publication.platform) && <ListingSignIn key={id} campaignId={campaignId} publicationId={id} />}

    {why && rationale && <p className="why">{rationale}</p>}
    {asking && <AskBox label="What should change?" placeholder="What should change?" busy={sending} onSend={ask} autoFocus />}
    {choosing && <p className="ap-account">
      <label htmlFor={accountField}>Post from</label>
      <select className="ds-input" id={accountField} value={account} required disabled={busy} onChange={(event) => setAccount(event.target.value)}>
        <option value="" disabled>Choose a connected account</option>
        {publication.accountOptions.map((option) => <option key={option.id} value={option.id}>
          {[option.displayName, option.handle && `@${option.handle.replace(/^@/, "")}`].filter(Boolean).join(" · ") || option.id}
        </option>)}
      </select>
      <span>None of the connected accounts matches the brand, so choose the one it goes out from.</span>
    </p>}
    {missed && <p className="ap-note" data-tone="late">{missed}</p>}

    {pending && <div className="ap-acts">
      {rationale && <button type="button" className="qb" onClick={() => setWhy(!why)} aria-expanded={why}>Why this one?</button>}
      {canEditCopy(publication) && <Link className="cb wh q-cush ml" href={draftEditorPath(campaignId, id, "approvals")}>
        <Pencil size={15} aria-hidden="true" />Edit</Link>}
      {content.text && <button type="button" className={"cb wh q-cush" + (canEditCopy(publication) ? "" : " ml")} onClick={() => setAsking(!asking)}
        aria-expanded={asking}><MessageSquare size={15} aria-hidden="true" />Ask for changes</button>}
      <button type="button" className="cb pri q-cush" disabled={busy || (choosing && !account)}
        onClick={() => run({ operation: "approve", ...(choosing && { account_id: account }) }, () => undefined)}>
        <Check size={16} strokeWidth={2.8} aria-hidden="true" />{busy ? "Approving…" : now === null ? "Approve" : approveLabel(publication, now)}</button>
    </div>}
    {!pending && canDelete(publication) && <div className="ap-acts">
      <DeletePublication campaignId={campaignId} publication={publication} className="cb wh q-cush ml" onDone={onDone} onError={setError} />
    </div>}
    {(pending || publication.scheduleEditable || publication.canPostNow) && <Timing item={publication} busy={busy} run={run} late={late}>
      {pending && <DeletePublication campaignId={campaignId} publication={publication} label="Reject" className="qb ap-reject"
        onDone={onDone} onError={setError} />}
    </Timing>}
    {error && <p role="alert" className="ds-problem">{error}</p>}
    {notice && <p role="status" className="ap-note">{notice}</p>}
  </>;
}
