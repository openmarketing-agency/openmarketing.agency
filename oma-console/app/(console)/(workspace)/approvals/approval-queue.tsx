/**
 * The approvals queue: every campaign's drafts, filtered by campaign, by where they stand and by platform, beside the
 * open draft drawn the way its platform will show it, with the actions to edit, talk it over or approve it.
 */

"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowUpRight, Check, ChevronLeft, ChevronRight, MessageSquare, Pencil } from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { updateCampaignPublicationAction } from "@/app/actions/workspace";
import { PublicationEditor, canEditCopy } from "@/components/publication-editor";
import { NativePreview, PlatformMark, characterBudget, previewKind } from "@/components/native-preview";
import { approvalPath, approvalsPath, askAboutDraftPath, blockedTaskPath } from "@/lib/console-links";
import { draftLabels } from "@/lib/campaign-overview";
import { platformLabels, platformName } from "@/lib/publication-labels";
import type { CampaignPublication, CampaignPublicationGroup } from "@/lib/server/agent-publications";
import type { BlockedTask, BlockedTasks } from "@/lib/server/blocked-tasks";
import { markdownText } from "@/lib/workspace-document";
import { BlockedTaskItem, BlockedTaskReview, blockedTaskKey } from "./blocked-tasks";
import { PublicationApproval } from "./publication-approval";
import { ListingQuestions } from "./listing-questions";
import { ListingPassword, ListingSignIn } from "./listing-account";
import { directoryProgress, type DirectoryOwner } from "./directory-progress";
import { LiveBrowser } from "./live-browser";
import { Cushion, objects } from "@/components/design-system";

const statusLabels: Partial<Record<string, string>> = {
  draft: "Draft", pending_approval: "Needs approval", approved: "Approved", queued: "Queued",
  publishing: "Publishing", published: "Published", failed: "Publishing failed",
  rejected: "Rejected", superseded: "Superseded",
};
const kindLabels: Record<string, string> = { post: "Post", reply: "Reply", comment: "Comment", email: "Email",
  "directory-listing": "Directory listing", "product-launch": "Product launch", "pull-request": "Pull request" };
const isSubmission = ({ kind }: CampaignPublication) => kind === "directory-listing" || kind === "product-launch";
const numberFormat = new Intl.NumberFormat("en");

type Entry = { campaignId: string; campaignName: string; publication: CampaignPublication };
/** One row of the list: a draft, or a blocked task that waits on the reviewer the same way. */
type Item = Entry | { task: BlockedTask };

const entryKey = ({ campaignId, publication }: { campaignId: string; publication: CampaignPublication }) => campaignId + "/" + publication.id;
const itemKey = (item: Item) => "task" in item ? "task:" + blockedTaskKey(item.task) : entryKey(item);
const taskAgo = ({ createdAt }: BlockedTask) => createdAt ? ago(new Date(createdAt * 1000).toISOString()) : "";
/** Blocked tasks first, as the oldest things waiting on the reviewer, then the drafts. */
const listItems = (tasks: BlockedTask[], drafts: Entry[]): Item[] => [...tasks.map((task) => ({ task })), ...drafts];
const skipLabels = { paid: "Paid only · skipped", sign_in: "Google/GitHub sign-in only · skipped",
  broken: "Form broken · skipped", captcha: "CAPTCHA · later" } as const;
const skipNotes = {
  paid: "OMA lists only free tiers. Once every free listing is done, it asks whether to go ahead with paid ones.",
  sign_in: "OMA signs up with the listing inbox, and this directory has no email sign-up.",
  broken: "OMA tried again a day later and the directory's own form still failed.",
  captcha: "OMA couldn't clear this CAPTCHA itself, even after trying again in a fresh tab and later on. It finishes every other listing first, then asks once whether you want to clear these.",
} as const;
function statusLabel(publication: CampaignPublication) {
  const { status, awaitingPublisher, scheduledHold, platformWait, alreadyListed, skipped, needsInput, needsPassword, personStep } = publication;
  if (alreadyListed) return "Already listed · skipped";
  if (skipped) return skipLabels[skipped.reason];
  if (needsPassword) return "Needs the account password";
  if (needsInput) return "Needs your input";
  if (personStep) return "Needs you in the browser";
  if (scheduledHold && platformWait) return "Waiting for a platform limit";
  const progress = listingProgress(publication);
  if (progress) return progress.label;
  if (awaitingPublisher) return "Approved · waiting for publisher";
  if (scheduledHold) return "Approved · scheduled";
  if (publication.kind === "pull-request" && status === "published") return "Pull request open · merge it or ask OMA to";
  if (publication.kind === "pull-request" && status === "publishing") return "Opening the pull request";
  return statusLabels[status] ?? status.replaceAll("_", " ");
}

const directoryName = (platform: string) => platformLabels[platform] ?? platform.replaceAll("-", " ");
const listingProgress = (publication: CampaignPublication) => directoryProgress(publication, directoryName(publication.platform));
// Who the wait is on sets the pill's colour: the reviewer, an OMA problem, or done.
const ownerLabels: Record<DirectoryOwner, (directory: string) => string> = {
  oma: () => "OMA is on it.", "oma-problem": () => "OMA problem.", directory: (name) => `Waiting on ${name}.`,
  you: () => "Waiting on you.", done: () => "Done.",
};
const ownerPill: Partial<Record<DirectoryOwner, string>> = { you: "pending_approval", "oma-problem": "failed", done: "published" };

/** A skipped duplicate listing is not a delivery failure, so it gets a neutral pill. */
const pillStatus = (publication: CampaignPublication) => {
  const { status, alreadyListed, skipped, needsInput, needsPassword, personStep } = publication;
  if (alreadyListed || skipped) return "skipped";
  if (needsInput || needsPassword || personStep) return "pending_approval";
  const owner = listingProgress(publication)?.owner;
  return (owner && ownerPill[owner]) ?? status;
};
/** Waiting on the reviewer: a draft to approve, a listing's questions to answer, or a CAPTCHA in the browser. */
const awaitsReviewer = ({ status, needsInput, needsPassword, personStep }: CampaignPublication) =>
  status === "pending_approval" || !!needsInput || !!needsPassword || !!personStep;

/** Where a publication stands, for the page's tabs. */
type Stage = "waiting" | "going" | "posted" | "missed";
const stages: { id: Stage | "all"; label: string; always?: true }[] = [
  { id: "waiting", label: "Waiting for you", always: true },
  { id: "going", label: "On the way" },
  { id: "posted", label: "Posted" },
  { id: "missed", label: "Didn’t go out" },
  { id: "all", label: "All", always: true },
];
function stageOf(publication: CampaignPublication): Stage {
  if (awaitsReviewer(publication)) return "waiting";
  if (publication.status === "published" || publication.alreadyListed || listingProgress(publication)?.owner === "done") return "posted";
  if (publication.status === "failed" || publication.skipped || listingProgress(publication)?.owner === "oma-problem") return "missed";
  return "going";
}

// Routed directories without a username and password: their routes keep no sign-in to show.
const keylessRoutes = new Set(["toolfound-mcp", "another-directory", "curlship", "nowfound", "awesome-tools", "saas-page",
  "shapeless-directory", "feedmystartup", "indielineup", "theaitoolsdir", "thedevtoolsdir", "product-hunt", "tinylaunch"]);
// These looks draw the post being answered themselves; the others show it above the preview.
const drawsTarget = new Set(["x", "twitter", "reddit", "discord", "slack", "generic"]);

const accountChoiceLabels: Record<string, string> = {
  only: "Only connected account", brand: "Matches the brand", chosen: "Chosen in Approvals",
};
const nextStepLabels: Record<string, string> = {
  manual: "A person can still send this from the platform’s app.",
  wait_for_message: "It can go out after the person sends a new message.",
  revise: "The platform refused the content or media; the campaign should revise it.",
  reconnect: "The account, permission or app access needs fixing in Campaign → Tools.",
};

function describe(publication: CampaignPublication) {
  const { account, platform, kind } = publication;
  const managedCms = platform === "wordpress" || platform === "ghost";
  const accountName = publication.accountChoice === "choose" ? "Choose an account"
    : account.displayName || account.handle || (managedCms ? platformLabels[platform] : account.id);
  return { accountName, meta: `${directoryName(platform)} · ${kindLabels[kind] ?? kind}` };
}

/** "5 min ago", worked out in the reviewer's browser. */
function ago(iso: string | undefined) {
  const time = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(time)) return "";
  const minutes = Math.round((Date.now() - time) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days < 14) return `${days} ${days === 1 ? "day" : "days"} ago`;
  return new Date(time).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function when(iso: string | null) {
  return iso ? new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";
}

function ReplyTarget({ target }: { target: NonNullable<CampaignPublication["target"]> }) {
  const [open, setOpen] = useState(false);
  const long = target.text.length > 280;
  return <figure className="publication-target">
    <figcaption>
      Replying to {target.author || target.providerId}
      {target.url && <a href={target.url} target="_blank" rel="noreferrer">View original <ArrowUpRight size={13} aria-hidden="true" /></a>}
    </figcaption>
    {target.text && <blockquote data-clamped={long && !open || undefined}>{target.text}</blockquote>}
    {long && <button type="button" className="publication-more" onClick={() => setOpen(!open)}>
      {open ? "Show less" : "Show full message"}
    </button>}
  </figure>;
}

/** Shows one publication as its platform will, with what it needs from the reviewer and the actions to take. */
export function PublicationReview({ campaignId, campaignName, publication, position, onMove, onBack }: {
  campaignId: string;
  campaignName?: string;
  publication: CampaignPublication;
  position?: { index: number; total: number };
  onMove?: (step: number) => void;
  onBack?: () => void;
}) {
  const router = useRouter();
  const [plain, setPlain] = useState(false);
  const [editing, setEditing] = useState(false);
  const [edited, setEdited] = useState("");
  const saved = useCallback((message: string) => {
    setEditing(false);
    setEdited(message);
    router.refresh();
  }, [router]);
  const { account, content, target, result, status, id, revision, approval } = publication;
  const pending = status === "pending_approval";
  const editable = canEditCopy(publication);
  const structuredListing = isSubmission(publication) && !["toolfound-mcp", "curlship"].includes(publication.platform);
  const usesVerificationInbox = ["toolfound-mcp", "azn8", "nowfound"].includes(publication.platform);
  const { accountName, meta } = describe(publication);
  const { title } = draftLabels(publication);
  const progress = listingProgress(publication);
  const budget = characterBudget(publication);
  const look = previewKind(publication);
  const characters = [...content.text].length;
  const goesOut = when(publication.scheduledAt);
  const asked = ago(publication.createdAt);
  return (
    <article className="publication-review aq-card" id={`publication-${campaignId}-${id}`} aria-labelledby={`publication-${id}-title`}>
      <header className="aq-card-head">
        {onBack && <button type="button" className="publication-back" onClick={onBack}>
          <ArrowLeft size={15} aria-hidden="true" /> All drafts
        </button>}
        <PlatformMark platform={publication.platform} size={18} />
        <h2 id={`publication-${id}-title`}>{content.title && isSubmission(publication) ? content.title : title}</h2>
        {asked && <span className="aq-card-when" suppressHydrationWarning>drafted {asked}</span>}
        {goesOut && <span className="aq-card-when" suppressHydrationWarning>· goes out {goesOut}</span>}
        {!pending && <span className="approval-status" data-status={pillStatus(publication)}>{statusLabel(publication)}</span>}
        {position && onMove && position.total > 1 && <div className="publication-stepper">
          <span>{position.index + 1} of {position.total}</span>
          <Cushion size="xs" className="publication-step" type="button" aria-label="Previous draft" disabled={position.index === 0}
            onClick={() => onMove(-1)}><ChevronLeft size={16} aria-hidden="true" /></Cushion>
          <Cushion size="xs" className="publication-step" type="button" aria-label="Next draft" disabled={position.index === position.total - 1}
            onClick={() => onMove(1)}><ChevronRight size={16} aria-hidden="true" /></Cushion>
        </div>}
      </header>

      <div className="aq-card-sub">
        <span>{meta}</span>
        {campaignName && <span>{campaignName}</span>}
        {publication.accountChoice && publication.accountChoice !== "choose"
          ? <span className="publication-account-choice">
            Posting from {account.handle ? `@${account.handle.replace(/^@/, "")}` : account.displayName || account.id} ·{" "}
            {accountChoiceLabels[publication.accountChoice]}
          </span>
          : accountName && !isSubmission(publication) && <span>{publication.accountChoice === "choose" ? accountName : `Posting as ${accountName}`}</span>}
        {budget
          ? <span className="aq-budget" data-over={budget.over || undefined}>{numberFormat.format(budget.used)} / {numberFormat.format(budget.limit)}</span>
          : content.text && <span>{numberFormat.format(characters)} {characters === 1 ? "character" : "characters"}</span>}
        {content.text && !editing && !structuredListing && <div className="publication-view-toggle" role="group" aria-label="Copy view">
          <button type="button" aria-pressed={!plain} onClick={() => setPlain(false)}>Preview</button>
          <button type="button" aria-pressed={plain} onClick={() => setPlain(true)}>Exact text</button>
        </div>}
      </div>

      <div className="publication-review-body" role="region" aria-label="Publication content" tabIndex={0}>
        {pending && publication.directoryTermsUrl && <p>
          Approving this submission accepts the{" "}
          <a href={publication.directoryTermsUrl} target="_blank" rel="noreferrer">directory terms</a>.
        </p>}
        {target && ((look === "blog" && publication.kind === "post") || isSubmission(publication) || publication.kind === "pull-request"
          ? <figure className="publication-target"><figcaption>
            {isSubmission(publication) ? "Product website" : publication.kind === "pull-request" ? `Into ${target.providerId} on`
              : "Destination"}{target.author ? `: ${target.author}` : ""}
            {target.url && <a href={target.url} target="_blank" rel="noreferrer">{target.url} <ArrowUpRight size={13} aria-hidden="true" /></a>}
            {!target.url && !target.author && `: ${directoryName(publication.platform)} site`}
          </figcaption></figure>
          : (plain || !drawsTarget.has(look)) && <ReplyTarget target={target} />)}
        {isSubmission(publication) && <p>
          {usesVerificationInbox ? "Verification inbox" : publication.kind === "product-launch" ? "Maker email" : "Listing contact"} {account.id}
        </p>}
        {publication.launchUrl && <p role="status">
          {publication.launchDate ? `Launch day ${publication.launchDate}. ` : ""}
          <a href={publication.launchUrl} target="_blank" rel="noreferrer">
            View the launch <ArrowUpRight size={13} aria-hidden="true" /></a>
        </p>}
        {publication.kind === "directory-listing" && publication.platform === "curlship" &&
          <p>CurlShip builds the public listing from the approved product page.</p>}
        {publication.kind === "directory-listing" && publication.platform === "feedmystartup" &&
          <p>Recipient contact@feedmystartup.com</p>}
        {progress && !publication.alreadyListed && !publication.skipped && !publication.needsInput && !publication.needsPassword && !publication.personStep &&
          <p role="status" className="directory-progress" data-owner={progress.owner} suppressHydrationWarning>
            <strong>{ownerLabels[progress.owner](directoryName(publication.platform))}</strong> {progress.explanation}
          </p>}
        {publication.directoryIssue && <p role="status">{publication.directoryIssue}</p>}
        {publication.personStep && <LiveBrowser key={publication.personStep.askedAt} campaignId={campaignId}
          publicationId={publication.id} revision={revision} reason={publication.personStep.reason}
          url={publication.personStep.url} />}
        {publication.directoryCaptcha && !publication.personStep && ["pending_approval", "approved", "publishing"].includes(status) && <p>
          This directory shows a bot check ({publication.directoryCaptcha}). If a puzzle appears, OMA asks you to solve
          it here, in the publisher&rsquo;s browser.</p>}
        {publication.needsPassword && <ListingPassword key={revision} campaignId={campaignId} publicationId={publication.id}
          revision={revision} message={publication.needsPassword.message} directory={directoryName(publication.platform)} />}
        {isSubmission(publication) && !publication.needsPassword && !keylessRoutes.has(publication.platform)
          && <ListingSignIn key={publication.id} campaignId={campaignId} publicationId={publication.id} />}
        {publication.needsInput && <ListingQuestions key={revision} campaignId={campaignId} publicationId={publication.id}
          revision={revision} message={publication.needsInput.message} questions={publication.needsInput.questions} />}
        {publication.skipped && <p role="status">
          {publication.skipped.message}{" "}
          {skipNotes[publication.skipped.reason]}
        </p>}
        {publication.alreadyListed && <p role="status">
          {publication.alreadyListed.message}
          {publication.alreadyListed.url && <> <a href={publication.alreadyListed.url} target="_blank" rel="noreferrer">
            View the listing <ArrowUpRight size={13} aria-hidden="true" /></a></>}
        </p>}
        {publication.platformWait && <p role="status">
          Waiting for the platform ({publication.platformWait.waits} of 3): {publication.platformWait.reason}
        </p>}
        {publication.deliveryIssue && <p role="status" className="aq-problem">
          {publication.deliveryIssue.error}
          {publication.deliveryIssue.nextStep && ` ${nextStepLabels[publication.deliveryIssue.nextStep]}`}
        </p>}
        {budget?.over && <p role="status" className="aq-problem">
          {platformName(publication.platform)} allows {numberFormat.format(budget.limit)} characters and this is{" "}
          {numberFormat.format(budget.used)}. Edit it down before approving, or it may be refused.
        </p>}
        {editing && <section className="publication-copy-section" aria-label="Edit the copy">
          <PublicationEditor campaignId={campaignId} item={publication} update={updateCampaignPublicationAction}
            onSaved={saved} onCancel={() => setEditing(false)} />
        </section>}
        {edited && !editing && <p role="status" className="publication-edited"><Check size={15} strokeWidth={3} aria-hidden="true" />{edited}</p>}
        {(content.text || content.media.length > 0) && !editing && (plain || structuredListing && !content.text
          ? <section className="publication-copy-section" aria-label="Exact text">
            <pre className="publication-copy-plain">{content.text}</pre>
            {content.media.length > 0 && <ul className="publication-media" aria-label="Publication media">
              {content.media.map(({ assetId, url, alt }, index) => <li key={`${index}-${assetId}`}>
                {url ? <a href={url} target="_blank" rel="noreferrer">Open attachment {index + 1} <ArrowUpRight size={13} aria-hidden="true" /></a>
                  : <p>Attachment {index + 1} · {assetId}</p>}
                {alt && <p>{alt}</p>}
              </li>)}
            </ul>}
          </section>
          : <section className="publication-copy-section" aria-label="Preview"><NativePreview item={publication} /></section>)}
      </div>

      {!editing && (editable || pending || publication.scheduledAt) && <footer className="aq-card-actions">
        {editable && <span className="aq-card-buttons">
          <Cushion size="sm" type="button" className="publication-edit" onClick={() => { setEdited(""); setEditing(true); }}>
            <Pencil size={15} aria-hidden="true" />Edit</Cushion>
          <Cushion size="sm" asChild><Link href={askAboutDraftPath(campaignId, id)}>
            <MessageSquare size={15} aria-hidden="true" />Ask for changes</Link></Cushion>
        </span>}
        {(pending || publication.scheduledAt) && <PublicationApproval
          key={`${revision}:${publication.scheduleVersion}:${status}`} campaignId={campaignId} publication={publication} />}
      </footer>}

      <details className="aq-card-details">
        <summary>Details</summary>
        <div>
          {account.id && <span>Account ID {account.id}</span>}
          <span>Revision {revision}</span>
          {result?.url && <a href={result.url} target="_blank" rel="noreferrer">View published item <ArrowUpRight size={13} aria-hidden="true" /></a>}
          {result?.providerId && <span>Published ID {result.providerId}</span>}
          {approval?.approvedAt && (
            <span>{approval.source === "automatic" ? "Automatically approved" : `Approved by ${approval.approvedBy}`} · <time dateTime={approval.approvedAt}>
              {approval.approvedAt.slice(0, 10)}
            </time></span>
          )}
        </div>
      </details>
    </article>
  );
}

/** Waiting drafts go oldest first, by when they go out or else when they were drafted; the rest newest first. */
function order(entries: Entry[], stage: Stage | "all") {
  if (stage !== "waiting") return entries;
  const at = ({ publication }: Entry) => Date.parse(publication.scheduledAt ?? publication.createdAt ?? "") || 0;
  return [...entries].sort((a, b) => at(a) - at(b));
}

function Chip({ pressed, onClick, children, count, hot }: {
  pressed: boolean; onClick: () => void; children: ReactNode; count?: number; hot?: boolean;
}) {
  return <button type="button" className="aq-chip" aria-pressed={pressed} onClick={onClick}>
    {children}{count !== undefined && <span className="aq-chip-n" data-hot={hot || undefined}>{count}</span>}
  </button>;
}

export function ApprovalQueue({ groups, campaign, error, initial, blocked, focusTask }: {
  groups: CampaignPublicationGroup[];
  /** The campaign the page's address names: shown first, the others a click away. */
  campaign?: string;
  error?: string;
  /** The publication this page's own link names: open it, whatever its status. */
  initial?: { campaignId: string; publicationId: string };
  /** Tasks stopped until someone answers them; they are answered here beside the drafts. */
  blocked?: BlockedTasks;
  /** The blocked task this page's own link names (`board/id`): scrolled to and marked. */
  focusTask?: string;
}) {
  const shown = groups.filter(({ items, error, skipped }) => items.length > 0 || error || skipped);
  const entries: Entry[] = shown.flatMap((group) => group.items.map((publication) => ({ campaignId: group.id, campaignName: group.name, publication })));
  const linked = initial && entries.find((entry) => entry.campaignId === initial.campaignId && entry.publication.id === initial.publicationId);
  const named = initial?.campaignId ?? campaign;
  const [chosen, setChosen] = useState<string>(named && shown.some(({ id }) => id === named) ? named : "all");
  const inCampaign = entries.filter(({ campaignId }) => chosen === "all" || campaignId === chosen);
  const blockedItems = (blocked?.items ?? []).filter((task) => chosen === "all" || task.campaign?.id === chosen);
  const [platform, setPlatform] = useState("all");
  const platforms = [...new Set(inCampaign.map(({ publication }) => publication.platform))];
  const onPlatform = inCampaign.filter(({ publication }) => platform === "all" || publication.platform === platform);
  // A blocked task waits on the reviewer and is on no platform: it lists under "Waiting for you" and "All".
  const tasksIn = (stage: Stage | "all") => platform === "all" && (stage === "waiting" || stage === "all") ? blockedItems : [];
  const count = (stage: Stage | "all") => tasksIn(stage).length
    + (stage === "all" ? onPlatform.length : onPlatform.filter(({ publication }) => stageOf(publication) === stage).length);
  const waiting = count("waiting");
  const focused = focusTask ? blockedItems.find((task) => blockedTaskKey(task) === focusTask) : undefined;
  const [stage, setStage] = useState<Stage | "all">(linked ? stageOf(linked.publication) : waiting ? "waiting" : "all");
  // The list shows campaign by campaign, so stepping through it goes in the same order.
  const visible = shown.flatMap(({ id }) => order(onPlatform.filter(({ campaignId, publication }) =>
    campaignId === id && (stage === "all" || stageOf(publication) === stage)), stage));
  const tasks = tasksIn(stage);
  const items = listItems(tasks, visible);
  const [active, setActive] = useState<string | undefined>(linked ? entryKey(linked) : focused && itemKey({ task: focused }));
  const [detail, setDetail] = useState(Boolean(linked || focused));
  // When the open item leaves the list (it was approved or answered), the one that took its place opens.
  const [lastIndex, setLastIndex] = useState(0);
  const found = items.findIndex((item) => itemKey(item) === active);
  const index = found >= 0 ? found : Math.min(lastIndex, items.length - 1);
  const current = index >= 0 ? items[index] : undefined;
  if (found >= 0 && found !== lastIndex) setLastIndex(found);
  const listPath = approvalsPath(chosen === "all" ? undefined : chosen);
  const multiple = shown.length > 1;
  const draftsWaiting = entries.filter(({ publication }) => awaitsReviewer(publication)).length;
  const tasksOf = (campaignId: string) => (blocked?.items ?? []).filter((task) => task.campaign?.id === campaignId).length;

  // The address bar always names what is open, so it can be copied and sent to someone.
  const show = useCallback((item: Item | undefined) => {
    window.history.replaceState(null, "", !item ? listPath
      : "task" in item ? blockedTaskPath(item.task.board, item.task.id) : approvalPath(item.campaignId, item.publication.id));
  }, [listPath]);

  const open = useCallback((item: Item) => {
    setActive(itemKey(item));
    setDetail(true);
    show(item);
  }, [show]);

  function filter(update: () => void) {
    update();
    setActive(undefined);
    setLastIndex(0);
  }

  // Links from before approvals had their own URL point at "/approvals#publication-<campaign>-<id>".
  useEffect(() => {
    const hash = decodeURIComponent(window.location.hash.slice(1));
    const entry = hash && entries.find(({ campaignId, publication }) => `publication-${campaignId}-${publication.id}` === hash);
    if (entry) window.location.replace(approvalPath(entry.campaignId, entry.publication.id));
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
      const next = step && items[index + step];
      if (!next) return;
      event.preventDefault();
      open(next);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [items, index, open]);

  const listGroups = chosen === "all" && multiple
    ? shown.map((group) => ({ group, items: visible.filter(({ campaignId }) => campaignId === group.id) }))
      .filter(({ group, items }) => items.length || group.error || group.skipped)
    : shown.filter(({ id }) => chosen === "all" || id === chosen).map((group) => ({ group, items: visible }));

  return (
    <div className="page-content approvals-page publication-queue" data-view={detail && current ? "detail" : "list"}>
      <header className="approvals-heading">
        {/* Decorative object from public/; next/image would add nothing here. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={objects.boat.src ?? undefined} alt="" aria-hidden="true" className="aq-art" />
        <div>
          <h1>Approvals</h1>
          <p>{entries.length || blocked?.items.length ? waitingLine(draftsWaiting, (blocked?.items.length ?? 0) + (blocked?.more ?? 0))
            : "Nothing goes out without you."}</p>
        </div>
      </header>
      {error && <p role="alert" className="ds-problem">{error}</p>}
      {blocked?.error && <p role="alert" className="ds-problem">{blocked.error}</p>}

      {(shown.length > 0 || blockedItems.length > 0) && <>
        {shown.length > 0 && <div className="aq-filters">
          {multiple && <div className="aq-chips" role="group" aria-label="Campaign">
            <Chip pressed={chosen === "all"} onClick={() => filter(() => { setChosen("all"); setPlatform("all"); window.history.replaceState(null, "", approvalsPath()); })}
              count={draftsWaiting + (blocked?.items.length ?? 0)} hot>All campaigns</Chip>
            {shown.map((group) => {
              const pending = group.items.filter(awaitsReviewer).length + tasksOf(group.id);
              return <Chip key={group.id} pressed={chosen === group.id} count={pending || undefined} hot
                onClick={() => filter(() => { setChosen(group.id); setPlatform("all"); window.history.replaceState(null, "", approvalsPath(group.id)); })}>
                {group.name}</Chip>;
            })}
          </div>}
          <div className="aq-filter-row">
            <div className="approval-filters" role="group" aria-label="Show drafts">
              {stages.filter(({ id, always }) => always || count(id) > 0).map(({ id, label }) => (
                <button key={id} type="button" aria-pressed={stage === id} onClick={() => filter(() => setStage(id))}>
                  {label} <span>{count(id)}</span>
                </button>
              ))}
            </div>
            {platforms.length > 1 && <div className="aq-chips aq-platforms" role="group" aria-label="Platform">
              <Chip pressed={platform === "all"} onClick={() => filter(() => setPlatform("all"))}>All platforms</Chip>
              {platforms.map((name) => <Chip key={name} pressed={platform === name} onClick={() => filter(() => setPlatform(name))}
                count={inCampaign.filter(({ publication }) => publication.platform === name).length}>
                <PlatformMark platform={name} size={15} />{directoryName(name)}</Chip>)}
            </div>}
          </div>
        </div>}

        <div className="approval-workspace">
          <nav className="approval-list" aria-label="Waiting items">
            {tasks.length > 0 && <section className="approval-group" aria-labelledby="approval-group-blocked">
              <h2 id="approval-group-blocked">Blocked tasks<span>{tasks.length + (blocked?.more ?? 0)}</span></h2>
              <ul>
                {tasks.map((task) => <li key={blockedTaskKey(task)}>
                  <BlockedTaskItem task={task} when={taskAgo(task)} current={Boolean(current && "task" in current && current.task === task)}
                    onOpen={() => open({ task })} />
                </li>)}
              </ul>
              {(blocked?.more ?? 0) > 0 && <p className="aq-blocked-more">
                {blocked?.more} more blocked {blocked?.more === 1 ? "task" : "tasks"}. Answer these first and the rest show up here.
              </p>}
            </section>}
            {listGroups.map(({ group, items }) => (
              <section className="approval-group" key={group.id} aria-labelledby={"approval-group-" + group.id}>
                {(chosen === "all" && multiple) && <h2 id={"approval-group-" + group.id}>{group.name}<span>{items.length}</span></h2>}
                {!(chosen === "all" && multiple) && <h2 id={"approval-group-" + group.id} className="sr-only">{group.name}</h2>}
                {group.error && <p role="alert" className="ds-problem">{group.error}</p>}
                {group.skipped > 0 && <p role="alert" className="ds-problem">
                  {group.skipped} {group.skipped === 1 ? "publication has" : "publications have"} unreadable preview data.
                </p>}
                {items.length > 0 && <ul>
                  {items.map((entry) => {
                    const { publication } = entry;
                    const { title } = draftLabels(publication);
                    const preview = markdownText(publication.content.text)
                      || (publication.content.media.length ? `${publication.content.media.length} attachment${publication.content.media.length === 1 ? "" : "s"}` : "");
                    const label = statusLabel(publication);
                    return <li key={publication.id}>
                      <button type="button" className="approval-list-item" aria-current={entry === current || undefined}
                        onClick={() => open(entry)}>
                        <span className="aq-item-mark"><PlatformMark platform={publication.platform} size={18} /></span>
                        <span className="approval-list-text">
                          <span className="approval-list-title">
                            <strong>{isSubmission(publication) && publication.content.title ? publication.content.title : title}</strong>
                            <time className="aq-item-time" dateTime={publication.createdAt} suppressHydrationWarning>{ago(publication.createdAt)}</time>
                          </span>
                          {label !== "Needs approval" && <span className="approval-status" data-status={pillStatus(publication)}>{label}</span>}
                          {preview && <span className="approval-list-preview">{preview}</span>}
                        </span>
                      </button>
                    </li>;
                  })}
                </ul>}
                {group.nextCursor && (chosen === group.id || !multiple) && <Cushion size="control" asChild><Link
                  href={`/approvals?campaign=${group.id}&before=${group.nextCursor}`}>Older drafts</Link></Cushion>}
              </section>
            ))}
            {!items.length && <p className="approval-list-empty">{stage === "waiting" ? "Nothing waiting for you here." : "No drafts here."}</p>}
            {items.length > 1 && <p className="aq-keys" aria-hidden="true"><kbd>J</kbd> <kbd>K</kbd> to move through the list</p>}
          </nav>

          {current && "task" in current
            ? <BlockedTaskReview key={itemKey(current)} task={current.task} when={taskAgo(current.task)}
              position={{ index, total: items.length }}
              onMove={(step) => { const next = items[index + step]; if (next) open(next); }}
              onBack={() => { setDetail(false); show(undefined); }} />
            : current
            ? <PublicationReview key={entryKey(current)} campaignId={current.campaignId} publication={current.publication}
              campaignName={chosen === "all" && multiple ? current.campaignName : undefined}
              position={{ index, total: items.length }}
              onMove={(step) => { const next = items[index + step]; if (next) open(next); }}
              onBack={() => { setDetail(false); show(undefined); }} />
            : <CaughtUp stage={stage} others={entries.length > 0} onAll={() => filter(() => setStage("all"))} />}
        </div>
      </>}

      {!error && !shown.length && !blockedItems.length && <CaughtUp stage="all" others={false} />}
    </div>
  );
}

function waitingLine(drafts: number, tasks: number) {
  if (!drafts && !tasks) return "You’re all caught up. Nothing goes out without you.";
  const parts = [
    drafts && `${drafts} ${drafts === 1 ? "draft" : "drafts"}`,
    tasks && `${tasks} blocked ${tasks === 1 ? "task" : "tasks"}`,
  ].filter(Boolean).join(" and ");
  return `${parts} ${drafts + tasks === 1 ? "is" : "are"} waiting for you. Nothing goes out without you.`;
}

function CaughtUp({ stage, others, onAll }: { stage: Stage | "all"; others: boolean; onAll?: () => void }) {
  return <div className="publication-review publication-review-empty aq-caught">
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <img className="ds-bob" src={objects.bottle.src ?? undefined} alt="" aria-hidden="true" />
    <div>
      <h2>{stage === "waiting" ? "All caught up" : others ? "Nothing here" : "No drafts yet"}</h2>
      <p>{stage === "waiting" ? "Drafts that need your approval show up here."
        : others ? "Nothing matches these filters." : "Drafts from your campaigns’ agents show up here for review before they go out."}</p>
      {stage !== "all" && others && onAll && <Cushion size="control" type="button" onClick={onAll}>Show every draft</Cushion>}
    </div>
  </div>;
}
